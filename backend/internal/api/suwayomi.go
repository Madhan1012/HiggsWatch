package api

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"higgswatch/internal/jellyfin"
	"higgswatch/internal/models"
	"higgswatch/internal/service"
	"higgswatch/internal/suwayomi"
)

const (
	defaultMaxSuwayomiPageBytes int64 = 25 << 20 // 25 MiB per page
	maxSuwayomiConcurrentPages        = 6
	maxSuwayomiCachedChapters         = 8
)

var allowedSuwayomiImageMIMEs = map[string]bool{
	"image/jpeg": true,
	"image/png":  true,
	"image/webp": true,
	"image/avif": true,
	"image/gif":  true,
}

type cachedChapterPages struct {
	chapterID int
	mangaID   int
	pages     []string
}

type suwayomiProxyState struct {
	mu           sync.Mutex
	order        []int
	entries      map[int]cachedChapterPages
	sem          chan struct{}
	maxPageBytes int64
	httpClient   *http.Client
}

func newSuwayomiProxyState() *suwayomiProxyState {
	return &suwayomiProxyState{
		entries:      make(map[int]cachedChapterPages, maxSuwayomiCachedChapters),
		sem:          make(chan struct{}, maxSuwayomiConcurrentPages),
		maxPageBytes: defaultMaxSuwayomiPageBytes,
		httpClient: &http.Client{
			Transport: &http.Transport{
				ResponseHeaderTimeout: 20 * time.Second,
				IdleConnTimeout:       60 * time.Second,
				MaxIdleConnsPerHost:   8,
			},
			// Never follow redirects to arbitrary external hosts or schemes.
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

func (p *suwayomiProxyState) getCached(chapterID int) (cachedChapterPages, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	entry, ok := p.entries[chapterID]
	if !ok {
		return cachedChapterPages{}, false
	}
	// Move chapterID to MRU (end of slice).
	for i, id := range p.order {
		if id == chapterID {
			p.order = append(p.order[:i], p.order[i+1:]...)
			p.order = append(p.order, chapterID)
			break
		}
	}
	pagesCopy := make([]string, len(entry.pages))
	copy(pagesCopy, entry.pages)
	entry.pages = pagesCopy
	return entry, true
}

func (p *suwayomiProxyState) putCached(entry cachedChapterPages) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if _, exists := p.entries[entry.chapterID]; exists {
		for i, id := range p.order {
			if id == entry.chapterID {
				p.order = append(p.order[:i], p.order[i+1:]...)
				break
			}
		}
	} else if len(p.order) >= maxSuwayomiCachedChapters {
		evict := p.order[0]
		p.order = p.order[1:]
		delete(p.entries, evict)
	}
	pagesCopy := make([]string, len(entry.pages))
	copy(pagesCopy, entry.pages)
	entry.pages = pagesCopy
	p.entries[entry.chapterID] = entry
	p.order = append(p.order, entry.chapterID)
}

func (p *suwayomiProxyState) clearCache() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.order = nil
	p.entries = make(map[int]cachedChapterPages, maxSuwayomiCachedChapters)
}

func (h *Handler) registerSuwayomiRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/suwayomi/config", h.handleSuwayomiConfigGet)
	mux.HandleFunc("PATCH /api/v1/suwayomi/config", h.handleSuwayomiConfigPatch)
	mux.HandleFunc("POST /api/v1/suwayomi/test", h.handleSuwayomiTest)
	mux.HandleFunc("GET /api/v1/suwayomi/library", h.handleSuwayomiLibrary)
	mux.HandleFunc("POST /api/v1/parts/{id}/suwayomi", h.handleSuwayomiLinkPart)
	mux.HandleFunc("DELETE /api/v1/parts/{id}/suwayomi", h.handleSuwayomiUnlinkPart)
	mux.HandleFunc("POST /api/v1/parts/{id}/suwayomi/sync", h.handleSuwayomiSyncPart)
	mux.HandleFunc("GET /api/v1/parts/{id}/chapters", h.handlePartChaptersList)
	mux.HandleFunc("GET /api/v1/suwayomi/chapters/{id}/pages", h.handleSuwayomiChapterPages)
	mux.HandleFunc("GET /api/v1/suwayomi/chapters/{id}/pages/{index}", h.handleSuwayomiChapterPageImage)
	mux.HandleFunc("GET /api/v1/suwayomi/manga/{id}/cover", h.handleSuwayomiMangaCover)
}

func (h *Handler) suwayomiClient() *suwayomi.Client {
	if h.suwayomi != nil {
		return h.suwayomi
	}
	return suwayomi.NewClient()
}

func (h *Handler) suwayomiCfg() suwayomi.Config {
	raw := h.svc.GetSuwayomiConfig()
	return suwayomi.Config{
		Enabled: raw.Enabled,
		URL:     raw.URL,
	}
}

func parsePositiveIntParam(raw string) (int, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return 0, false
		}
	}
	n, err := strconv.Atoi(s)
	if err != nil || n <= 0 {
		return 0, false
	}
	return n, true
}

func parseNonNegativeIntParam(raw string) (int, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return 0, false
		}
	}
	n, err := strconv.Atoi(s)
	if err != nil || n < 0 {
		return 0, false
	}
	return n, true
}

// sanitizeSuwayomiUpstreamPath enforces that upstream paths are strictly relative
// paths under /api/v1/ with no host, scheme, backslashes, NUL bytes, or traversal,
// and strips any updateProgress query flag.
func sanitizeSuwayomiUpstreamPath(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", errors.New("empty upstream path")
	}
	if strings.ContainsAny(s, "\\\x00\r\n") {
		return "", errors.New("invalid characters in upstream path")
	}
	if strings.HasPrefix(s, "//") {
		return "", errors.New("scheme-relative upstream path rejected")
	}
	u, err := url.Parse(s)
	if err != nil {
		return "", fmt.Errorf("malformed upstream path: %w", err)
	}
	if u.Scheme != "" || u.Host != "" || u.Opaque != "" || u.User != nil {
		return "", errors.New("upstream path must not include scheme or host")
	}
	rawPath := u.EscapedPath()
	decodedPath, err := url.PathUnescape(rawPath)
	if err != nil {
		return "", errors.New("invalid escape in upstream path")
	}
	if strings.ContainsAny(decodedPath, "\\\x00\r\n") {
		return "", errors.New("invalid decoded characters in upstream path")
	}
	for _, seg := range strings.Split(decodedPath, "/") {
		if seg == ".." {
			return "", errors.New("path traversal rejected")
		}
	}
	cleaned := path.Clean(decodedPath)
	if !strings.HasPrefix(cleaned, "/api/v1/") {
		return "", fmt.Errorf("upstream path %q must be under /api/v1/", cleaned)
	}

	q := url.Values{}
	for k, vals := range u.Query() {
		if strings.EqualFold(k, "updateProgress") {
			continue
		}
		for _, v := range vals {
			q.Add(k, v)
		}
	}
	if enc := q.Encode(); enc != "" {
		return cleaned + "?" + enc, nil
	}
	return cleaned, nil
}

func isAllowedSuwayomiImageMIME(contentType string) (string, bool) {
	mime := strings.ToLower(strings.TrimSpace(strings.SplitN(contentType, ";", 2)[0]))
	return mime, allowedSuwayomiImageMIMEs[mime]
}

func mapSuwayomiChapters(chapters []suwayomi.Chapter) []models.PartChapter {
	out := make([]models.PartChapter, 0, len(chapters))
	for _, ch := range chapters {
		out = append(out, models.PartChapter{
			ChapterID:  ch.ID,
			ChapterNum: ch.ChapterNumber,
			Title:      ch.Name,
			PageCount:  ch.PageCount,
			ChapterURL: ch.URL,
		})
	}
	return out
}

func (h *Handler) handleSuwayomiConfigGet(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, h.svc.GetSuwayomiConfig())
}

func (h *Handler) handleSuwayomiConfigPatch(w http.ResponseWriter, r *http.Request) {
	prev := h.svc.GetSuwayomiConfig()
	var patch service.SuwayomiConfigPatch
	if err := decodeJSON(r, &patch); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	cfg, err := h.svc.UpdateSuwayomiConfig(patch)
	if err != nil {
		writeError(w, err)
		return
	}
	if cfg.URL != prev.URL || !cfg.Enabled {
		h.suwayomiProxy.clearCache()
	}
	writeJSON(w, http.StatusOK, cfg)
}

func (h *Handler) handleSuwayomiTest(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL string `json:"url"`
	}
	_ = decodeJSON(r, &body)
	cfg := h.suwayomiCfg()
	if strings.TrimSpace(body.URL) != "" {
		cfg.URL = strings.TrimSpace(body.URL)
	}
	res := h.suwayomiClient().TestConnection(r.Context(), cfg)
	writeJSON(w, http.StatusOK, res)
}

type suwayomiLibraryLinkedInfo struct {
	PartID     string `json:"partId"`
	MediaID    string `json:"mediaId"`
	MediaTitle string `json:"mediaTitle"`
	PartLabel  string `json:"partLabel"`
}

type suwayomiLibrarySuggestion struct {
	MediaID    string  `json:"mediaId"`
	PartID     string  `json:"partId"`
	MediaTitle string  `json:"mediaTitle"`
	PartLabel  string  `json:"partLabel"`
	Score      float64 `json:"score"`
}

type suwayomiLibraryItem struct {
	MangaID       int                        `json:"mangaId"`
	Title         string                     `json:"title"`
	URL           string                     `json:"url"`
	CoverProxyURL string                     `json:"coverProxyUrl"`
	Status        string                     `json:"status"` // "linked" | "suggested" | "unmatched"
	Linked        *suwayomiLibraryLinkedInfo `json:"linked,omitempty"`
	Suggested     *suwayomiLibrarySuggestion `json:"suggested,omitempty"`
}

func (h *Handler) handleSuwayomiLibrary(w http.ResponseWriter, r *http.Request) {
	cfg := h.suwayomiCfg()
	mangas, err := h.suwayomiClient().FetchLocalMangas(r.Context(), cfg)
	if err != nil {
		if errors.Is(err, suwayomi.ErrNotLocalSource) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	links, err := h.svc.ListAllSuwayomiLinks()
	if err != nil {
		writeError(w, err)
		return
	}
	boot, err := h.svc.Bootstrap()
	if err != nil {
		writeError(w, err)
		return
	}

	linkByMangaID := map[int]service.PartSuwayomiLinkRecord{}
	linkByURL := map[string]service.PartSuwayomiLinkRecord{}
	linkedMediaIDs := map[string]bool{}
	for _, l := range links {
		linkByMangaID[l.MangaID] = l
		if u := strings.TrimSpace(l.MangaURL); u != "" {
			linkByURL[strings.ToLower(u)] = l
		}
		linkedMediaIDs[l.MediaID] = true
	}

	var mangaEntries []models.MediaEntry
	for _, e := range boot.Entries {
		if e.Category == models.CategoryManga && len(e.Parts) > 0 {
			mangaEntries = append(mangaEntries, e)
		}
	}

	items := make([]suwayomiLibraryItem, 0, len(mangas))
	for _, m := range mangas {
		item := suwayomiLibraryItem{
			MangaID:       m.ID,
			Title:         m.Title,
			URL:           m.URL,
			CoverProxyURL: fmt.Sprintf("/api/v1/suwayomi/manga/%d/cover", m.ID),
			Status:        "unmatched",
		}
		if rec, ok := linkByMangaID[m.ID]; ok {
			item.Status = "linked"
			item.Linked = &suwayomiLibraryLinkedInfo{
				PartID:     rec.PartID,
				MediaID:    rec.MediaID,
				MediaTitle: rec.MediaTitle,
				PartLabel:  rec.PartLabel,
			}
			items = append(items, item)
			continue
		}
		if rec, ok := linkByURL[strings.ToLower(strings.TrimSpace(m.URL))]; ok {
			item.Status = "linked"
			item.Linked = &suwayomiLibraryLinkedInfo{
				PartID:     rec.PartID,
				MediaID:    rec.MediaID,
				MediaTitle: rec.MediaTitle,
				PartLabel:  rec.PartLabel,
			}
			items = append(items, item)
			continue
		}

		// Suggest best match from title + altTitles (never auto-linked).
		bestScore := 0.0
		var bestEntry *models.MediaEntry
		for i := range mangaEntries {
			e := &mangaEntries[i]
			if linkedMediaIDs[e.ID] {
				continue
			}
			score := jellyfin.TitleSimilarity(e.Title, m.Title)
			for _, alt := range e.AltTitles {
				if s := jellyfin.TitleSimilarity(alt, m.Title); s > score {
					score = s
				}
			}
			if score > bestScore {
				bestScore = score
				bestEntry = e
			}
		}
		if bestEntry != nil && bestScore >= 0.72 {
			targetPart := bestEntry.Parts[0]
			item.Status = "suggested"
			item.Suggested = &suwayomiLibrarySuggestion{
				MediaID:    bestEntry.ID,
				PartID:     targetPart.ID,
				MediaTitle: bestEntry.Title,
				PartLabel:  targetPart.Label,
				Score:      bestScore,
			}
		}
		items = append(items, item)
	}

	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) handleSuwayomiLinkPart(w http.ResponseWriter, r *http.Request) {
	partID := r.PathValue("id")
	var body struct {
		MangaID  int    `json:"mangaId"`
		MangaURL string `json:"mangaUrl"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	if body.MangaID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "mangaId must be a positive integer"})
		return
	}

	cfg := h.suwayomiCfg()
	manga, chaps, err := h.suwayomiClient().FetchMangaChapters(r.Context(), cfg, body.MangaID)
	if err != nil {
		if errors.Is(err, suwayomi.ErrNotLocalSource) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	mangaURL := strings.TrimSpace(manga.URL)
	if mangaURL == "" {
		mangaURL = strings.TrimSpace(body.MangaURL)
	}

	entry, savedChapters, err := h.svc.LinkPartSuwayomi(partID, manga.ID, mangaURL, mapSuwayomiChapters(chaps))
	if err != nil {
		writeError(w, err)
		return
	}
	h.suwayomiProxy.clearCache()
	writeJSON(w, http.StatusOK, map[string]any{
		"entry":    entry,
		"chapters": savedChapters,
	})
}

func (h *Handler) handleSuwayomiUnlinkPart(w http.ResponseWriter, r *http.Request) {
	partID := r.PathValue("id")
	entry, err := h.svc.UnlinkPartSuwayomi(partID)
	if err != nil {
		writeError(w, err)
		return
	}
	h.suwayomiProxy.clearCache()
	writeJSON(w, http.StatusOK, entry)
}

func (h *Handler) handleSuwayomiSyncPart(w http.ResponseWriter, r *http.Request) {
	partID := r.PathValue("id")
	link, err := h.svc.GetPartSuwayomiLink(partID)
	if err != nil {
		writeError(w, err)
		return
	}

	cfg := h.suwayomiCfg()
	client := h.suwayomiClient()
	manga, chaps, err := client.FetchMangaChapters(r.Context(), cfg, link.MangaID)
	if err != nil {
		if errors.Is(err, suwayomi.ErrNotLocalSource) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
			return
		}
		// Attempt folder-key (manga_url) re-match if ID changed in Suwayomi.
		rematched := false
		if strings.TrimSpace(link.MangaURL) != "" {
			if localMangas, listErr := client.FetchLocalMangas(r.Context(), cfg); listErr == nil {
				for _, lm := range localMangas {
					if strings.EqualFold(strings.TrimSpace(lm.URL), strings.TrimSpace(link.MangaURL)) {
						if m2, c2, err2 := client.FetchMangaChapters(r.Context(), cfg, lm.ID); err2 == nil {
							manga, chaps = m2, c2
							rematched = true
							break
						}
					}
				}
			}
		}
		if !rematched {
			// Rule 5: failed or unreachable Suwayomi never deletes stored links or chapters.
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
	}

	saved, err := h.svc.SyncPartSuwayomiChapters(partID, manga.ID, manga.URL, mapSuwayomiChapters(chaps))
	if err != nil {
		writeError(w, err)
		return
	}
	h.suwayomiProxy.clearCache()
	writeJSON(w, http.StatusOK, map[string]any{
		"partId":   partID,
		"mangaId":  manga.ID,
		"mangaUrl": manga.URL,
		"chapters": saved,
	})
}

func (h *Handler) handlePartChaptersList(w http.ResponseWriter, r *http.Request) {
	partID := r.PathValue("id")
	chapters, err := h.svc.ListPartChapters(partID)
	if err != nil {
		writeError(w, err)
		return
	}
	var link *models.PartSuwayomiLink
	if rec, err := h.svc.GetPartSuwayomiLink(partID); err == nil {
		link = &models.PartSuwayomiLink{
			MangaID:  rec.MangaID,
			MangaURL: rec.MangaURL,
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"partId":       partID,
		"suwayomiLink": link,
		"chapters":     chapters,
	})
}

func (h *Handler) getOrFetchChapterPages(ctx context.Context, chapterID int) (cachedChapterPages, error) {
	if cached, ok := h.suwayomiProxy.getCached(chapterID); ok {
		return cached, nil
	}
	cfg := h.suwayomiCfg()
	res, err := h.suwayomiClient().FetchChapterPages(ctx, cfg, chapterID)
	if err != nil {
		return cachedChapterPages{}, err
	}
	sanitized := make([]string, 0, len(res.Pages))
	for _, rawPath := range res.Pages {
		clean, err := sanitizeSuwayomiUpstreamPath(rawPath)
		if err != nil {
			return cachedChapterPages{}, fmt.Errorf("invalid upstream page path: %w", err)
		}
		sanitized = append(sanitized, clean)
	}
	entry := cachedChapterPages{
		chapterID: chapterID,
		mangaID:   res.MangaID,
		pages:     sanitized,
	}
	h.suwayomiProxy.putCached(entry)
	_ = h.svc.UpdateChapterPageCount(chapterID, len(sanitized))
	return entry, nil
}

func (h *Handler) handleSuwayomiChapterPages(w http.ResponseWriter, r *http.Request) {
	chapterID, ok := parsePositiveIntParam(r.PathValue("id"))
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid chapter id"})
		return
	}
	entry, err := h.getOrFetchChapterPages(r.Context(), chapterID)
	if err != nil {
		if errors.Is(err, suwayomi.ErrNotLocalSource) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"chapterId": entry.chapterID,
		"mangaId":   entry.mangaID,
		"pageCount": len(entry.pages),
	})
}

func (h *Handler) handleSuwayomiChapterPageImage(w http.ResponseWriter, r *http.Request) {
	chapterID, ok := parsePositiveIntParam(r.PathValue("id"))
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid chapter id"})
		return
	}
	pageIndex, ok := parseNonNegativeIntParam(r.PathValue("index"))
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid page index"})
		return
	}
	entry, err := h.getOrFetchChapterPages(r.Context(), chapterID)
	if err != nil {
		if errors.Is(err, suwayomi.ErrNotLocalSource) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	if pageIndex >= len(entry.pages) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "page index out of range"})
		return
	}
	h.proxySuwayomiImage(w, r, entry.pages[pageIndex], "private, max-age=3600")
}

func (h *Handler) handleSuwayomiMangaCover(w http.ResponseWriter, r *http.Request) {
	mangaID, ok := parsePositiveIntParam(r.PathValue("id"))
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid manga id"})
		return
	}
	cfg := h.suwayomiCfg()
	manga, err := h.suwayomiClient().GetManga(r.Context(), cfg, mangaID)
	if err != nil {
		if errors.Is(err, suwayomi.ErrNotLocalSource) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	rawThumb := strings.TrimSpace(manga.ThumbnailURL)
	if rawThumb == "" {
		rawThumb = fmt.Sprintf("/api/v1/manga/%d/thumbnail", manga.ID)
	}
	cleanPath, err := sanitizeSuwayomiUpstreamPath(rawThumb)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	h.proxySuwayomiImage(w, r, cleanPath, "public, max-age=3600")
}

func (h *Handler) proxySuwayomiImage(w http.ResponseWriter, r *http.Request, sanitizedPath, cacheControl string) {
	// Re-sanitize defensively so callers can never bypass path/query guards.
	cleanPath, err := sanitizeSuwayomiUpstreamPath(sanitizedPath)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}

	// Acquire one of 6 concurrent proxy slots; exit cleanly if client disconnects.
	select {
	case h.suwayomiProxy.sem <- struct{}{}:
		defer func() { <-h.suwayomiProxy.sem }()
	case <-r.Context().Done():
		return
	}

	cfg := h.suwayomiCfg()
	upstreamURL := suwayomi.BaseURL(cfg) + cleanPath
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, upstreamURL, nil)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	req.Header.Set("User-Agent", "HiggsWatch/2.0")

	resp, err := h.suwayomiProxy.httpClient.Do(req)
	if err != nil {
		if r.Context().Err() != nil {
			return
		}
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "suwayomi image unreachable"})
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 16<<10))
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": fmt.Sprintf("suwayomi image HTTP %d", resp.StatusCode)})
		return
	}

	mime, ok := isAllowedSuwayomiImageMIME(resp.Header.Get("Content-Type"))
	if !ok {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 16<<10))
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": fmt.Sprintf("disallowed image MIME type %q", resp.Header.Get("Content-Type"))})
		return
	}

	limit := h.suwayomiProxy.maxPageBytes
	if limit <= 0 {
		limit = defaultMaxSuwayomiPageBytes
	}
	if resp.ContentLength > limit {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 16<<10))
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "image exceeds 25 MiB limit"})
		return
	}

	w.Header().Set("Content-Type", mime)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", cacheControl)
	if resp.ContentLength >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(resp.ContentLength, 10))
	}
	w.WriteHeader(http.StatusOK)

	// Stream directly without buffering a whole page; enforce limit even when ContentLength == -1.
	written, copyErr := io.Copy(w, io.LimitReader(resp.Body, limit))
	if copyErr != nil {
		return
	}
	if written == limit {
		var extra [1]byte
		n, _ := resp.Body.Read(extra[:])
		if n > 0 {
			panic(http.ErrAbortHandler)
		}
	}
}
