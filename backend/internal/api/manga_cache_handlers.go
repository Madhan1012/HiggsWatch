package api

import (
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"higgswatch/internal/service"
)

func (h *Handler) cacheMgr() *mangaCacheManager {
	if h.mangaCache == nil {
		h.mangaCache = newMangaCacheManager()
	}
	return h.mangaCache
}

// lookupCachedChapter returns the disk manifest + directory for chapterID if
// cached atomically on disk, verifying manifest.json exists.
func (h *Handler) lookupCachedChapter(chapterID int) (CachedChapterManifest, string, bool) {
	if chapterID <= 0 {
		return CachedChapterManifest{}, "", false
	}
	rec, ok, err := h.svc.GetCachedChapterByID(chapterID)
	if err != nil || !ok {
		return CachedChapterManifest{}, "", false
	}
	cfg := h.svc.GetMangaCacheConfig()
	return readChapterManifest(cfg.Dir, rec.PartID, chapterID)
}

// lookupCachedCoverByMangaID returns the disk file path and MIME type for a cached
// manga cover belonging to any part linked to mangaID.
func (h *Handler) lookupCachedCoverByMangaID(mangaID int) (string, string, bool) {
	if mangaID <= 0 {
		return "", "", false
	}
	partIDs, err := h.svc.ListPartIDsByMangaID(mangaID)
	if err != nil || len(partIDs) == 0 {
		return "", "", false
	}
	cfg := h.svc.GetMangaCacheConfig()
	for _, pid := range partIDs {
		if full, mime, ok := readCachedCover(cfg.Dir, pid); ok {
			return full, mime, true
		}
	}
	return "", "", false
}

func (h *Handler) serveCachedFile(w http.ResponseWriter, r *http.Request, filePath, mime, cacheControl string) bool {
	f, err := os.Open(filePath)
	if err != nil {
		return false
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil || stat.IsDir() {
		return false
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("X-HiggsWatch-Cache", "disk")
	http.ServeContent(w, r, stat.Name(), stat.ModTime(), f)
	return true
}

func (h *Handler) handlePartSuwayomiCacheStart(w http.ResponseWriter, r *http.Request) {
	partID := strings.TrimSpace(r.PathValue("id"))
	var body struct {
		Scope string   `json:"scope"`
		From  *float64 `json:"from"`
		To    *float64 `json:"to"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	if strings.TrimSpace(body.Scope) == "" {
		body.Scope = "all"
	}
	status, err := h.startPartCacheJob(partID, body.Scope, body.From, body.To)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{
		"partId": partID,
		"job":    status,
	})
}

func (h *Handler) handlePartSuwayomiCacheCancel(w http.ResponseWriter, r *http.Request) {
	partID := strings.TrimSpace(r.PathValue("id"))
	cancelled := h.cacheMgr().cancelJob(partID)
	writeJSON(w, http.StatusOK, map[string]any{
		"partId":    partID,
		"cancelled": cancelled,
		"job":       h.cacheMgr().getJobStatus(partID),
	})
}

func (h *Handler) handlePartSuwayomiCacheStatus(w http.ResponseWriter, r *http.Request) {
	partID := strings.TrimSpace(r.PathValue("id"))
	if err := validateCachePartID(partID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	// Snapshot job status BEFORE querying SQLite so a completed job always sees
	// all UpsertCachedChapter rows committed before Active transitioned to false.
	job := h.cacheMgr().getJobStatus(partID)
	recs, err := h.svc.ListCachedChaptersForPart(partID)
	if err != nil {
		writeError(w, err)
		return
	}
	cfg := h.svc.GetMangaCacheConfig()
	validRecs := make([]service.CachedChapterRecord, 0, len(recs))
	cachedIDs := make([]int, 0, len(recs))
	var totalBytes int64
	for _, rec := range recs {
		if _, _, ok := readChapterManifest(cfg.Dir, partID, rec.ChapterID); ok {
			validRecs = append(validRecs, rec)
			cachedIDs = append(cachedIDs, rec.ChapterID)
			totalBytes += rec.SizeBytes
		} else {
			// Disk directory was removed externally; prune stale index row non-destructively.
			_ = h.svc.DeleteCachedChapter(partID, rec.ChapterID)
		}
	}

	allChaps, _ := h.svc.ListPartChapters(partID)

	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{
		"partId":           partID,
		"cachedChapterIds": cachedIDs,
		"cachedChapters":   validRecs,
		"cachedCount":      len(validRecs),
		"totalChapters":    len(allChaps),
		"totalBytes":       totalBytes,
		"job":              job,
	})
}

func (h *Handler) handlePartSuwayomiCacheDelete(w http.ResponseWriter, r *http.Request) {
	partID := strings.TrimSpace(r.PathValue("id"))
	if err := validateCachePartID(partID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	var fromPtr, toPtr *float64
	if raw := strings.TrimSpace(r.URL.Query().Get("from")); raw != "" {
		if v, err := strconv.ParseFloat(raw, 64); err == nil {
			fromPtr = &v
		}
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("to")); raw != "" {
		if v, err := strconv.ParseFloat(raw, 64); err == nil {
			toPtr = &v
		}
	}
	if fromPtr == nil && toPtr == nil && r.ContentLength > 0 {
		var body struct {
			From *float64 `json:"from"`
			To   *float64 `json:"to"`
		}
		if err := decodeJSON(r, &body); err == nil {
			fromPtr = body.From
			toPtr = body.To
		}
	}

	// Cancel any active download for this part before deleting files.
	h.cacheMgr().cancelJob(partID)
	cfg := h.svc.GetMangaCacheConfig()
	partDir := filepath.Join(cfg.Dir, partID)

	removed := 0
	if fromPtr == nil && toPtr == nil {
		recs, _ := h.svc.ListCachedChaptersForPart(partID)
		removed = len(recs)
		if err := h.svc.DeleteCachedPart(partID); err != nil {
			writeError(w, err)
			return
		}
		_ = os.RemoveAll(partDir)
	} else {
		recs, err := h.svc.ListCachedChaptersForPart(partID)
		if err != nil {
			writeError(w, err)
			return
		}
		const eps = 1e-9
		remaining := 0
		for _, rec := range recs {
			inRange := true
			if fromPtr != nil && rec.ChapterNum < *fromPtr-eps {
				inRange = false
			}
			if toPtr != nil && rec.ChapterNum > *toPtr+eps {
				inRange = false
			}
			if inRange {
				_ = h.svc.DeleteCachedChapter(partID, rec.ChapterID)
				_ = os.RemoveAll(chapterCacheDir(cfg.Dir, partID, rec.ChapterID))
				removed++
			} else {
				remaining++
			}
		}
		if remaining == 0 {
			_ = os.RemoveAll(partDir)
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"partId":  partID,
		"removed": removed,
	})
}

func (h *Handler) handleSuwayomiCacheSummary(w http.ResponseWriter, _ *http.Request) {
	cfg := h.svc.GetMangaCacheConfig()
	series, totalBytes, err := h.svc.ListCachedSeriesSummary()
	if err != nil {
		writeError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{
		"config":     cfg,
		"totalBytes": totalBytes,
		"series":     series,
	})
}

func (h *Handler) handleSuwayomiCacheConfigPatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Dir   *string  `json:"dir"`
		MaxGB *float64 `json:"maxGb"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	cfg, err := h.svc.UpdateMangaCacheConfig(body.Dir, body.MaxGB)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, cfg)
}
