package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"higgswatch/internal/models"
	"higgswatch/internal/service"
	"higgswatch/internal/suwayomi"
)

const (
	mangaCachePageConcurrency = 2
	mangaCacheManifestFile    = "manifest.json"
	mangaCacheCoverMetaFile   = "cover.json"
)

// CachedPageManifestEntry describes one cached page file inside a chapter directory.
type CachedPageManifestEntry struct {
	File string `json:"file"`
	MIME string `json:"mime"`
	Size int64  `json:"size"`
}

// CachedChapterManifest is written to <cache_dir>/<partId>/<chapterId>/manifest.json.
type CachedChapterManifest struct {
	PartID     string                    `json:"partId"`
	ChapterID  int                       `json:"chapterId"`
	MangaID    int                       `json:"mangaId"`
	ChapterNum float64                   `json:"chapterNum"`
	PageCount  int                       `json:"pageCount"`
	SizeBytes  int64                     `json:"sizeBytes"`
	CachedAt   string                    `json:"cachedAt"`
	Pages      []CachedPageManifestEntry `json:"pages"`
}

// CachedCoverManifest is written to <cache_dir>/<partId>/cover.json.
type CachedCoverManifest struct {
	MangaID  int    `json:"mangaId"`
	File     string `json:"file"`
	MIME     string `json:"mime"`
	Size     int64  `json:"size"`
	CachedAt string `json:"cachedAt"`
}

// MangaCacheJobStatus describes an active or recently finished download job for a part.
type MangaCacheJobStatus struct {
	Active              bool     `json:"active"`
	Scope               string   `json:"scope,omitempty"`
	From                *float64 `json:"from,omitempty"`
	To                  *float64 `json:"to,omitempty"`
	CompletedChapters   int      `json:"completedChapters"`
	SkippedChapters     int      `json:"skippedChapters"`
	TotalChapters       int      `json:"totalChapters"`
	CurrentChapterNum   float64  `json:"currentChapterNum,omitempty"`
	CurrentChapterID    int      `json:"currentChapterId,omitempty"`
	CurrentPage         int      `json:"currentPage"`
	CurrentChapterPages int      `json:"currentChapterPages"`
	Error               string   `json:"error,omitempty"`
	Cancelled           bool     `json:"cancelled,omitempty"`
	UpdatedAt           string   `json:"updatedAt,omitempty"`
}

type activeCacheJob struct {
	cancel context.CancelFunc
	status MangaCacheJobStatus
}

// mangaCacheManager coordinates memory-safe background downloads to laptop disk.
type mangaCacheManager struct {
	mu      sync.Mutex
	jobs    map[string]*activeCacheJob
	pageSem chan struct{}
	client  *http.Client
}

func newMangaCacheManager() *mangaCacheManager {
	return &mangaCacheManager{
		jobs:    make(map[string]*activeCacheJob),
		pageSem: make(chan struct{}, mangaCachePageConcurrency),
		client: &http.Client{
			Transport: &http.Transport{
				ResponseHeaderTimeout: 25 * time.Second,
				IdleConnTimeout:       60 * time.Second,
				MaxIdleConnsPerHost:   4,
			},
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

func validateCachePartID(partID string) error {
	s := strings.TrimSpace(partID)
	if s == "" || len(s) > 128 {
		return errors.New("invalid part id")
	}
	if strings.ContainsAny(s, "/\\\x00") || s == "." || s == ".." {
		return errors.New("unsafe part id")
	}
	return nil
}

func mimeToExt(mime string) string {
	switch strings.ToLower(strings.TrimSpace(mime)) {
	case "image/jpeg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "image/webp":
		return ".webp"
	case "image/avif":
		return ".avif"
	case "image/gif":
		return ".gif"
	default:
		return ".img"
	}
}

func chapterCacheDir(cacheRoot, partID string, chapterID int) string {
	return filepath.Join(cacheRoot, partID, strconv.Itoa(chapterID))
}

// readChapterManifest loads and validates manifest.json from disk.
func readChapterManifest(cacheRoot, partID string, chapterID int) (CachedChapterManifest, string, bool) {
	if err := validateCachePartID(partID); err != nil || chapterID <= 0 {
		return CachedChapterManifest{}, "", false
	}
	dir := chapterCacheDir(cacheRoot, partID, chapterID)
	raw, err := os.ReadFile(filepath.Join(dir, mangaCacheManifestFile))
	if err != nil {
		return CachedChapterManifest{}, "", false
	}
	var m CachedChapterManifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return CachedChapterManifest{}, "", false
	}
	if m.PageCount <= 0 || len(m.Pages) != m.PageCount {
		return CachedChapterManifest{}, "", false
	}
	return m, dir, true
}

// readCachedCover checks if a cached cover exists on disk for partID.
func readCachedCover(cacheRoot, partID string) (string, string, bool) {
	if err := validateCachePartID(partID); err != nil {
		return "", "", false
	}
	partDir := filepath.Join(cacheRoot, partID)
	raw, err := os.ReadFile(filepath.Join(partDir, mangaCacheCoverMetaFile))
	if err != nil {
		return "", "", false
	}
	var meta CachedCoverManifest
	if err := json.Unmarshal(raw, &meta); err != nil || meta.File == "" || meta.MIME == "" {
		return "", "", false
	}
	if strings.ContainsAny(meta.File, "/\\\x00") || meta.File == "." || meta.File == ".." {
		return "", "", false
	}
	full := filepath.Join(partDir, meta.File)
	if st, err := os.Stat(full); err != nil || st.IsDir() {
		return "", "", false
	}
	return full, meta.MIME, true
}

// selectChaptersForCache filters part chapters by scope ("all" or "range").
// Range mode is inclusive on chapter_num (from <= chapterNum <= to), naturally
// including decimal chapters such as 24.5 when caching 20..30.
func selectChaptersForCache(chapters []models.PartChapter, scope string, from, to *float64) ([]models.PartChapter, error) {
	ordered := make([]models.PartChapter, len(chapters))
	copy(ordered, chapters)
	sort.Slice(ordered, func(i, j int) bool {
		if ordered[i].ChapterNum != ordered[j].ChapterNum {
			return ordered[i].ChapterNum < ordered[j].ChapterNum
		}
		return ordered[i].ChapterID < ordered[j].ChapterID
	})

	switch strings.ToLower(strings.TrimSpace(scope)) {
	case "", "all":
		return ordered, nil
	case "range":
		if from == nil && to == nil {
			return nil, errors.New("range scope requires from and/or to")
		}
		if from != nil && to != nil && *from > *to {
			return nil, errors.New("from must be <= to")
		}
		const eps = 1e-9
		var out []models.PartChapter
		for _, ch := range ordered {
			// Skip unnumbered extras (chapter_num < 0) unless explicitly requested.
			if ch.ChapterNum < 0 && (from == nil || *from >= 0) {
				continue
			}
			if from != nil && ch.ChapterNum < *from-eps {
				continue
			}
			if to != nil && ch.ChapterNum > *to+eps {
				continue
			}
			out = append(out, ch)
		}
		return out, nil
	default:
		return nil, fmt.Errorf("invalid cache scope %q (expected 'all' or 'range')", scope)
	}
}

func (m *mangaCacheManager) getJobStatus(partID string) *MangaCacheJobStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	j, ok := m.jobs[partID]
	if !ok {
		return nil
	}
	cp := j.status
	return &cp
}

func (m *mangaCacheManager) cancelJob(partID string) bool {
	m.mu.Lock()
	j, ok := m.jobs[partID]
	if !ok || !j.status.Active {
		m.mu.Unlock()
		return false
	}
	cancel := j.cancel
	j.status.Cancelled = true
	m.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return true
}

func (m *mangaCacheManager) updateJob(partID string, fn func(*MangaCacheJobStatus)) {
	m.mu.Lock()
	if j, ok := m.jobs[partID]; ok {
		fn(&j.status)
		j.status.UpdatedAt = models.NowISO()
	}
	m.mu.Unlock()
}

// startPartCacheJob launches a background download job for partID.
func (h *Handler) startPartCacheJob(partID, scope string, from, to *float64) (MangaCacheJobStatus, error) {
	if err := validateCachePartID(partID); err != nil {
		return MangaCacheJobStatus{}, err
	}
	link, err := h.svc.GetPartSuwayomiLink(partID)
	if err != nil {
		return MangaCacheJobStatus{}, err
	}
	chapters, err := h.svc.ListPartChapters(partID)
	if err != nil {
		return MangaCacheJobStatus{}, err
	}
	selected, err := selectChaptersForCache(chapters, scope, from, to)
	if err != nil {
		return MangaCacheJobStatus{}, err
	}
	if len(selected) == 0 {
		return MangaCacheJobStatus{}, errors.New("no chapters match the selected scope")
	}

	mgr := h.cacheMgr()
	mgr.mu.Lock()
	if existing, ok := mgr.jobs[partID]; ok && existing.status.Active {
		st := existing.status
		mgr.mu.Unlock()
		return st, errors.New("a download job is already running for this series")
	}

	ctx, cancel := context.WithCancel(context.Background())
	initStatus := MangaCacheJobStatus{
		Active:        true,
		Scope:         scope,
		From:          from,
		To:            to,
		TotalChapters: len(selected),
		UpdatedAt:     models.NowISO(),
	}
	mgr.jobs[partID] = &activeCacheJob{
		cancel: cancel,
		status: initStatus,
	}
	mgr.mu.Unlock()

	cacheCfg := h.svc.GetMangaCacheConfig()
	swCfg := h.suwayomiCfg()

	go h.runPartCacheJob(ctx, partID, link.MangaID, selected, cacheCfg, swCfg)
	return initStatus, nil
}

func (h *Handler) runPartCacheJob(
	ctx context.Context,
	partID string,
	mangaID int,
	chapters []models.PartChapter,
	cacheCfg service.MangaCacheConfig,
	swCfg suwayomi.Config,
) {
	mgr := h.cacheMgr()
	defer func() {
		mgr.updateJob(partID, func(s *MangaCacheJobStatus) {
			s.Active = false
		})
	}()

	partDir := filepath.Join(cacheCfg.Dir, partID)
	if err := os.MkdirAll(partDir, 0o755); err != nil {
		mgr.updateJob(partID, func(s *MangaCacheJobStatus) {
			s.Error = "failed creating cache directory: " + err.Error()
		})
		return
	}

	// Best-effort cleanup of any stale .tmp-* directories from a prior interrupted run.
	cleanupStaleTmpDirs(partDir)

	// Best-effort cache of the series cover alongside chapters so posters render offline.
	if _, _, hasCover := readCachedCover(cacheCfg.Dir, partID); !hasCover {
		_ = h.cacheSeriesCover(ctx, cacheCfg.Dir, partID, mangaID, swCfg)
	}

	maxBytes := int64(0)
	if cacheCfg.MaxGB > 0 {
		maxBytes = int64(math.Round(cacheCfg.MaxGB * 1024 * 1024 * 1024))
	}

	for _, ch := range chapters {
		if ctx.Err() != nil {
			mgr.updateJob(partID, func(s *MangaCacheJobStatus) {
				s.Cancelled = true
			})
			return
		}

		// Skip chapter if already atomically cached on disk.
		if m, _, ok := readChapterManifest(cacheCfg.Dir, partID, ch.ChapterID); ok {
			_ = h.svc.UpsertCachedChapter(service.CachedChapterRecord{
				PartID:     partID,
				ChapterID:  ch.ChapterID,
				ChapterNum: ch.ChapterNum,
				PageCount:  m.PageCount,
				SizeBytes:  m.SizeBytes,
				CachedAt:   m.CachedAt,
			})
			mgr.updateJob(partID, func(s *MangaCacheJobStatus) {
				s.CompletedChapters++
				s.SkippedChapters++
			})
			continue
		}

		if maxBytes > 0 {
			if curTotal, err := h.svc.TotalCachedMangaBytes(); err == nil && curTotal >= maxBytes {
				mgr.updateJob(partID, func(s *MangaCacheJobStatus) {
					s.Error = fmt.Sprintf("Cache size cap reached (%.1f GB)", cacheCfg.MaxGB)
				})
				return
			}
		}

		mgr.updateJob(partID, func(s *MangaCacheJobStatus) {
			s.CurrentChapterID = ch.ChapterID
			s.CurrentChapterNum = ch.ChapterNum
			s.CurrentPage = 0
			s.CurrentChapterPages = 0
		})

		manifest, err := h.downloadChapterAtomic(ctx, cacheCfg.Dir, partID, mangaID, ch, swCfg, func(done, total int) {
			mgr.updateJob(partID, func(s *MangaCacheJobStatus) {
				s.CurrentPage = done
				s.CurrentChapterPages = total
			})
		})
		if err != nil {
			if ctx.Err() != nil {
				mgr.updateJob(partID, func(s *MangaCacheJobStatus) {
					s.Cancelled = true
				})
				return
			}
			mgr.updateJob(partID, func(s *MangaCacheJobStatus) {
				s.Error = fmt.Sprintf("Ch. %v failed: %s", ch.ChapterNum, err.Error())
			})
			return
		}

		if err := h.svc.UpsertCachedChapter(service.CachedChapterRecord{
			PartID:     partID,
			ChapterID:  ch.ChapterID,
			ChapterNum: ch.ChapterNum,
			PageCount:  manifest.PageCount,
			SizeBytes:  manifest.SizeBytes,
			CachedAt:   manifest.CachedAt,
		}); err != nil {
			mgr.updateJob(partID, func(s *MangaCacheJobStatus) {
				s.Error = "failed recording cached chapter: " + err.Error()
			})
			return
		}

		mgr.updateJob(partID, func(s *MangaCacheJobStatus) {
			s.CompletedChapters++
		})
	}
}

func cleanupStaleTmpDirs(partDir string) {
	entries, err := os.ReadDir(partDir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".tmp-") {
			_ = os.RemoveAll(filepath.Join(partDir, e.Name()))
		}
	}
}

func (h *Handler) cacheSeriesCover(ctx context.Context, cacheRoot, partID string, mangaID int, swCfg suwayomi.Config) error {
	manga, err := h.suwayomiClient().GetManga(ctx, swCfg, mangaID)
	if err != nil {
		return err
	}
	rawThumb := strings.TrimSpace(manga.ThumbnailURL)
	if rawThumb == "" {
		rawThumb = fmt.Sprintf("/api/v1/manga/%d/thumbnail", manga.ID)
	}
	cleanPath, err := sanitizeSuwayomiUpstreamPath(rawThumb)
	if err != nil {
		return err
	}
	partDir := filepath.Join(cacheRoot, partID)
	tmpFile := filepath.Join(partDir, fmt.Sprintf(".tmp-cover-%d", time.Now().UnixNano()))
	mime, written, err := h.streamSuwayomiImageToFile(ctx, swCfg, cleanPath, tmpFile)
	if err != nil {
		_ = os.Remove(tmpFile)
		return err
	}
	ext := mimeToExt(mime)
	finalName := "cover" + ext
	finalPath := filepath.Join(partDir, finalName)
	if err := os.Rename(tmpFile, finalPath); err != nil {
		_ = os.Remove(tmpFile)
		return err
	}
	meta := CachedCoverManifest{
		MangaID:  mangaID,
		File:     finalName,
		MIME:     mime,
		Size:     written,
		CachedAt: models.NowISO(),
	}
	rawMeta, _ := json.Marshal(meta)
	tmpMeta := filepath.Join(partDir, fmt.Sprintf(".tmp-cover-meta-%d", time.Now().UnixNano()))
	if err := os.WriteFile(tmpMeta, rawMeta, 0o644); err != nil {
		_ = os.Remove(tmpMeta)
		return err
	}
	return os.Rename(tmpMeta, filepath.Join(partDir, mangaCacheCoverMetaFile))
}

func (h *Handler) downloadChapterAtomic(
	ctx context.Context,
	cacheRoot, partID string,
	mangaID int,
	ch models.PartChapter,
	swCfg suwayomi.Config,
	onProgress func(done, total int),
) (CachedChapterManifest, error) {
	// FetchChapterPages enforces sourceId == "0" (Local Source only).
	res, err := h.suwayomiClient().FetchChapterPages(ctx, swCfg, ch.ChapterID)
	if err != nil {
		return CachedChapterManifest{}, err
	}
	if len(res.Pages) == 0 {
		return CachedChapterManifest{}, errors.New("chapter has 0 pages")
	}

	sanitized := make([]string, 0, len(res.Pages))
	for _, raw := range res.Pages {
		clean, err := sanitizeSuwayomiUpstreamPath(raw)
		if err != nil {
			return CachedChapterManifest{}, fmt.Errorf("invalid upstream page path: %w", err)
		}
		sanitized = append(sanitized, clean)
	}

	partDir := filepath.Join(cacheRoot, partID)
	tmpDir := filepath.Join(partDir, fmt.Sprintf(".tmp-%d-%d", ch.ChapterID, time.Now().UnixNano()))
	if err := os.MkdirAll(tmpDir, 0o755); err != nil {
		return CachedChapterManifest{}, err
	}
	committed := false
	defer func() {
		if !committed {
			_ = os.RemoveAll(tmpDir)
		}
	}()

	totalPages := len(sanitized)
	if onProgress != nil {
		onProgress(0, totalPages)
	}

	pagesMeta := make([]CachedPageManifestEntry, totalPages)
	dlCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	var (
		wg       sync.WaitGroup
		mu       sync.Mutex
		firstErr error
		doneCnt  int
	)

	mgr := h.cacheMgr()
	for idx, pagePath := range sanitized {
		if dlCtx.Err() != nil {
			break
		}
		acquired := false
		select {
		case mgr.pageSem <- struct{}{}:
			acquired = true
		case <-dlCtx.Done():
		}
		if !acquired {
			break
		}

		wg.Add(1)
		go func(i int, p string) {
			defer wg.Done()
			defer func() { <-mgr.pageSem }()

			tmpPagePath := filepath.Join(tmpDir, fmt.Sprintf("%03d.part", i))
			mime, written, err := h.streamSuwayomiImageToFile(dlCtx, swCfg, p, tmpPagePath)
			if err != nil {
				mu.Lock()
				if firstErr == nil {
					firstErr = fmt.Errorf("page %d: %w", i, err)
					cancel()
				}
				mu.Unlock()
				return
			}
			finalFileName := fmt.Sprintf("%03d%s", i, mimeToExt(mime))
			if err := os.Rename(tmpPagePath, filepath.Join(tmpDir, finalFileName)); err != nil {
				mu.Lock()
				if firstErr == nil {
					firstErr = fmt.Errorf("page %d rename: %w", i, err)
					cancel()
				}
				mu.Unlock()
				return
			}

			mu.Lock()
			pagesMeta[i] = CachedPageManifestEntry{
				File: finalFileName,
				MIME: mime,
				Size: written,
			}
			doneCnt++
			curDone := doneCnt
			mu.Unlock()
			if onProgress != nil {
				onProgress(curDone, totalPages)
			}
		}(idx, pagePath)
	}
	wg.Wait()

	if firstErr != nil {
		return CachedChapterManifest{}, firstErr
	}
	if ctx.Err() != nil {
		return CachedChapterManifest{}, ctx.Err()
	}

	var totalBytes int64
	for _, pm := range pagesMeta {
		if pm.File == "" {
			return CachedChapterManifest{}, errors.New("incomplete chapter download")
		}
		totalBytes += pm.Size
	}

	resolvedMangaID := mangaID
	if res.MangaID > 0 {
		resolvedMangaID = res.MangaID
	}
	manifest := CachedChapterManifest{
		PartID:     partID,
		ChapterID:  ch.ChapterID,
		MangaID:    resolvedMangaID,
		ChapterNum: ch.ChapterNum,
		PageCount:  totalPages,
		SizeBytes:  totalBytes,
		CachedAt:   models.NowISO(),
		Pages:      pagesMeta,
	}
	rawManifest, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return CachedChapterManifest{}, err
	}
	if err := os.WriteFile(filepath.Join(tmpDir, mangaCacheManifestFile), rawManifest, 0o644); err != nil {
		return CachedChapterManifest{}, err
	}

	finalDir := chapterCacheDir(cacheRoot, partID, ch.ChapterID)
	_ = os.RemoveAll(finalDir)
	if err := os.Rename(tmpDir, finalDir); err != nil {
		return CachedChapterManifest{}, err
	}
	committed = true
	_ = h.svc.UpdateChapterPageCount(ch.ChapterID, totalPages)
	return manifest, nil
}

// streamSuwayomiImageToFile streams an upstream image straight to disk via io.Copy
// with MIME allow-list and 25 MiB cap — never buffering the image in RAM.
func (h *Handler) streamSuwayomiImageToFile(ctx context.Context, cfg suwayomi.Config, sanitizedPath, destPath string) (string, int64, error) {
	cleanPath, err := sanitizeSuwayomiUpstreamPath(sanitizedPath)
	if err != nil {
		return "", 0, err
	}
	upstreamURL := suwayomi.BaseURL(cfg) + cleanPath
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, upstreamURL, nil)
	if err != nil {
		return "", 0, err
	}
	req.Header.Set("User-Agent", "HiggsWatch/2.0")

	resp, err := h.cacheMgr().client.Do(req)
	if err != nil {
		return "", 0, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 16<<10))
		return "", 0, fmt.Errorf("upstream HTTP %d", resp.StatusCode)
	}
	mime, ok := isAllowedSuwayomiImageMIME(resp.Header.Get("Content-Type"))
	if !ok {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 16<<10))
		return "", 0, fmt.Errorf("disallowed image MIME %q", resp.Header.Get("Content-Type"))
	}

	limit := h.suwayomiProxy.maxPageBytes
	if limit <= 0 {
		limit = defaultMaxSuwayomiPageBytes
	}
	if resp.ContentLength > limit {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 16<<10))
		return "", 0, errors.New("image exceeds 25 MiB limit")
	}

	f, err := os.OpenFile(destPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return "", 0, err
	}
	written, copyErr := io.Copy(f, io.LimitReader(resp.Body, limit+1))
	closeErr := f.Close()
	if copyErr != nil {
		_ = os.Remove(destPath)
		return "", 0, copyErr
	}
	if closeErr != nil {
		_ = os.Remove(destPath)
		return "", 0, closeErr
	}
	if written > limit {
		_ = os.Remove(destPath)
		return "", 0, errors.New("image exceeds 25 MiB limit")
	}
	if written == 0 {
		_ = os.Remove(destPath)
		return "", 0, errors.New("empty image response")
	}
	return mime, written, nil
}
