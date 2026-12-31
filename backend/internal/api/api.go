package api

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"higgswatch/internal/backup"
	"higgswatch/internal/jellyfin"
	"higgswatch/internal/lookup"
	"higgswatch/internal/models"
	"higgswatch/internal/scanner"
	"higgswatch/internal/service"
	"higgswatch/internal/suwayomi"
	"higgswatch/internal/youtube"
)

const maxJSONBodyBytes = 10 << 20 // 10 MiB limit for import backups

// Handler wraps the REST API routes using Go 1.22+ http.ServeMux routing.
type Handler struct {
	svc           *service.Service
	lookup        *lookup.Client
	scanner       *scanner.Scanner
	backups       *backup.Manager
	yt            *youtube.Client
	jelly         *jellyfin.Client
	suwayomi      *suwayomi.Client
	suwayomiProxy *suwayomiProxyState
	upstream      *upstreamReachability
	mangaCache    *mangaCacheManager
}

// New constructs a Handler backed by svc.
func New(svc *service.Service, opts ...Option) *Handler {
	h := &Handler{
		svc:           svc,
		lookup:        lookup.NewClient(lookup.Options{}),
		suwayomiProxy: newSuwayomiProxyState(),
		upstream:      newUpstreamReachability(),
		mangaCache:    newMangaCacheManager(),
	}
	for _, opt := range opts {
		opt(h)
	}
	return h
}

// Option customizes a Handler.
type Option func(*Handler)

// WithLookupClient injects a custom metadata lookup client.
func WithLookupClient(c *lookup.Client) Option {
	return func(h *Handler) {
		if c != nil {
			h.lookup = c
		}
	}
}

// WithYouTubeClient injects the keyless YouTube resolver.
func WithYouTubeClient(c *youtube.Client) Option {
	return func(h *Handler) {
		if c != nil {
			h.yt = c
		}
	}
}

// WithJellyfinClient injects the read-only Jellyfin client.
func WithJellyfinClient(c *jellyfin.Client) Option {
	return func(h *Handler) {
		if c != nil {
			h.jelly = c
		}
	}
}

// WithSuwayomiClient injects the read-only Suwayomi Local Source client.
func WithSuwayomiClient(c *suwayomi.Client) Option {
	return func(h *Handler) {
		if c != nil {
			h.suwayomi = c
		}
	}
}

// WithScanner injects the routine metadata scanner service.
func WithScanner(s *scanner.Scanner) Option {
	return func(h *Handler) {
		h.scanner = s
	}
}

// WithBackupManager injects the rotating SQLite backup manager.
func WithBackupManager(b *backup.Manager) Option {
	return func(h *Handler) {
		h.backups = b
	}
}

// Register mounts all API routes and /healthz onto mux.
func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /healthz", h.handleHealthz)
	mux.HandleFunc("GET /api/v1/upstream/status", h.handleUpstreamStatus)
	h.registerYouTubeRoutes(mux)
	h.registerJellyfinRoutes(mux)
	h.registerSuwayomiRoutes(mux)
	h.registerMusicRoutes(mux)

	mux.HandleFunc("GET /api/v1/bootstrap", h.handleBootstrap)

	mux.HandleFunc("POST /api/v1/media", h.handleCreateMedia)
	mux.HandleFunc("PUT /api/v1/media/reorder", h.handleReorderMedia)
	mux.HandleFunc("POST /api/v1/media/undo-delete", h.handleUndoDelete)
	mux.HandleFunc("GET /api/v1/media/{id}", h.handleGetMedia)
	mux.HandleFunc("PATCH /api/v1/media/{id}", h.handleUpdateMedia)
	mux.HandleFunc("DELETE /api/v1/media/{id}", h.handleDeleteMedia)

	mux.HandleFunc("POST /api/v1/media/{id}/parts", h.handleAddPart)
	mux.HandleFunc("PATCH /api/v1/parts/{id}", h.handleUpdatePart)
	mux.HandleFunc("DELETE /api/v1/parts/{id}", h.handleDeletePart)

	mux.HandleFunc("POST /api/v1/media/{id}/relations/{targetId}", h.handleLinkRelation)
	mux.HandleFunc("DELETE /api/v1/media/{id}/relations/{targetId}", h.handleUnlinkRelation)

	mux.HandleFunc("POST /api/v1/sections", h.handleCreateSection)
	mux.HandleFunc("PUT /api/v1/sections/reorder", h.handleReorderSections)
	mux.HandleFunc("PATCH /api/v1/sections/{id}", h.handleUpdateSection)
	mux.HandleFunc("DELETE /api/v1/sections/{id}", h.handleDeleteSection)

	mux.HandleFunc("POST /api/v1/subcategories", h.handleCreateSubcategory)
	mux.HandleFunc("PATCH /api/v1/subcategories/{id}", h.handleUpdateSubcategory)
	mux.HandleFunc("DELETE /api/v1/subcategories/{id}", h.handleDeleteSubcategory)

	mux.HandleFunc("GET /api/v1/preferences", h.handleGetPreferences)
	mux.HandleFunc("PATCH /api/v1/preferences", h.handleUpdatePreferences)

	mux.HandleFunc("GET /api/v1/export", h.handleExport)
	mux.HandleFunc("POST /api/v1/import", h.handleImport)
	mux.HandleFunc("POST /api/v1/reset", h.handleReset)

	mux.HandleFunc("GET /api/v1/lookup", h.handleLookup)
	mux.HandleFunc("GET /api/v1/lookup/detail", h.handleLookupDetail)

	mux.HandleFunc("GET /api/v1/scanner/status", h.handleScannerStatus)
	mux.HandleFunc("POST /api/v1/scanner/run", h.handleScannerRun)
	mux.HandleFunc("POST /api/v1/scanner/stop", h.handleScannerStop)
	mux.HandleFunc("PATCH /api/v1/scanner/config", h.handleScannerConfig)
	mux.HandleFunc("GET /api/v1/scanner/review", h.handleScannerReviewList)
	mux.HandleFunc("POST /api/v1/scanner/review/{mediaId}/search", h.handleScannerReviewSearch)
	mux.HandleFunc("POST /api/v1/scanner/review/{mediaId}/resolve", h.handleScannerReviewResolve)
	mux.HandleFunc("DELETE /api/v1/scanner/review/{mediaId}", h.handleScannerReviewDismiss)

	mux.HandleFunc("GET /api/v1/backups", h.handleBackupsStatus)
	mux.HandleFunc("POST /api/v1/backups/run", h.handleBackupsRun)
	mux.HandleFunc("PATCH /api/v1/backups/config", h.handleBackupsConfig)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	switch {
	case errors.Is(err, service.ErrBadRequest):
		status = http.StatusBadRequest
	case errors.Is(err, service.ErrNotFound):
		status = http.StatusNotFound
	case errors.Is(err, service.ErrConflict):
		status = http.StatusConflict
	}
	writeJSON(w, status, map[string]string{"error": err.Error()})
}

func decodeJSON(r *http.Request, dst any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(io.LimitReader(r.Body, maxJSONBodyBytes))
	if err := dec.Decode(dst); err != nil {
		return err
	}
	return nil
}

func parseBidirectional(r *http.Request) bool {
	val := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("bidirectional")))
	if val == "false" || val == "0" {
		return false
	}
	return true
}

func (h *Handler) handleHealthz(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *Handler) handleBootstrap(w http.ResponseWriter, _ *http.Request) {
	payload, err := h.svc.Bootstrap()
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, payload)
}

func (h *Handler) handleCreateMedia(w http.ResponseWriter, r *http.Request) {
	var in service.CreateMediaInput
	if err := decodeJSON(r, &in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	entry, err := h.svc.CreateMedia(in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, entry)
}

func (h *Handler) handleGetMedia(w http.ResponseWriter, r *http.Request) {
	entry, err := h.svc.GetMedia(r.PathValue("id"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, entry)
}

func (h *Handler) handleUpdateMedia(w http.ResponseWriter, r *http.Request) {
	var in service.UpdateMediaInput
	if err := decodeJSON(r, &in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	entry, err := h.svc.UpdateMedia(r.PathValue("id"), in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, entry)
}

func (h *Handler) handleDeleteMedia(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	token, err := h.svc.DeleteMediaWithUndo(id)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"deletedId": id,
		"undoToken": token,
	})
}

func (h *Handler) handleReorderMedia(w http.ResponseWriter, r *http.Request) {
	var in service.ReorderMediaInput
	if err := decodeJSON(r, &in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	if err := h.svc.ReorderMedia(in); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) handleUndoDelete(w http.ResponseWriter, r *http.Request) {
	var body struct {
		UndoToken string `json:"undoToken"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	entry, err := h.svc.UndoDelete(body.UndoToken)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, entry)
}

func (h *Handler) handleBackupsStatus(w http.ResponseWriter, _ *http.Request) {
	if h.backups == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "backups not initialized"})
		return
	}
	st, err := h.backups.Status()
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (h *Handler) handleBackupsRun(w http.ResponseWriter, _ *http.Request) {
	if h.backups == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "backups not initialized"})
		return
	}
	st, err := h.backups.RunNow()
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (h *Handler) handleBackupsConfig(w http.ResponseWriter, r *http.Request) {
	if h.backups == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "backups not initialized"})
		return
	}
	var patch backup.ConfigPatch
	if err := decodeJSON(r, &patch); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	cfg, err := h.backups.UpdateConfig(patch)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, cfg)
}

func (h *Handler) handleAddPart(w http.ResponseWriter, r *http.Request) {
	var in service.CreatePartInput
	if err := decodeJSON(r, &in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	part, err := h.svc.AddPart(r.PathValue("id"), in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, part)
}

func (h *Handler) handleUpdatePart(w http.ResponseWriter, r *http.Request) {
	var in service.UpdatePartInput
	if err := decodeJSON(r, &in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	part, err := h.svc.UpdatePart(r.PathValue("id"), in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, part)
}

func (h *Handler) handleDeletePart(w http.ResponseWriter, r *http.Request) {
	if err := h.svc.DeletePart(r.PathValue("id")); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) handleLinkRelation(w http.ResponseWriter, r *http.Request) {
	if err := h.svc.LinkRelation(r.PathValue("id"), r.PathValue("targetId"), parseBidirectional(r)); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) handleUnlinkRelation(w http.ResponseWriter, r *http.Request) {
	if err := h.svc.UnlinkRelation(r.PathValue("id"), r.PathValue("targetId"), parseBidirectional(r)); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) handleCreateSection(w http.ResponseWriter, r *http.Request) {
	var in service.CreateSectionInput
	if err := decodeJSON(r, &in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	sec, err := h.svc.CreateSection(in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, sec)
}

func (h *Handler) handleUpdateSection(w http.ResponseWriter, r *http.Request) {
	var in service.UpdateSectionInput
	if err := decodeJSON(r, &in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	sec, err := h.svc.UpdateSection(r.PathValue("id"), in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, sec)
}

func (h *Handler) handleReorderSections(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Category   models.MainCategory `json:"category"`
		OrderedIDs []string            `json:"orderedIds"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	secs, err := h.svc.ReorderSections(body.Category, body.OrderedIDs)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sections": secs})
}

func (h *Handler) handleDeleteSection(w http.ResponseWriter, r *http.Request) {
	reassignToID := strings.TrimSpace(r.URL.Query().Get("reassignToId"))
	if reassignToID == "" && r.Body != nil {
		var body struct {
			ReassignToID string `json:"reassignToId"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&body); err == nil {
			reassignToID = body.ReassignToID
		}
	}
	if err := h.svc.DeleteSection(r.PathValue("id"), reassignToID); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) handleCreateSubcategory(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Category models.MainCategory `json:"category"`
		Name     string              `json:"name"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	rec, err := h.svc.CreateSubcategory(body.Category, body.Name)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, rec)
}

func (h *Handler) handleUpdateSubcategory(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Category models.MainCategory `json:"category"`
		Name     string              `json:"name"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	cat := body.Category
	if cat == "" {
		cat = models.MainCategory(strings.TrimSpace(r.URL.Query().Get("category")))
	}
	rec, err := h.svc.UpdateSubcategory(r.PathValue("id"), cat, body.Name)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

func (h *Handler) handleDeleteSubcategory(w http.ResponseWriter, r *http.Request) {
	cat := models.MainCategory(strings.TrimSpace(r.URL.Query().Get("category")))
	reassignTo := strings.TrimSpace(r.URL.Query().Get("reassignToId"))
	if reassignTo == "" {
		reassignTo = strings.TrimSpace(r.URL.Query().Get("reassignTo"))
	}
	if r.Body != nil {
		var body struct {
			Category     models.MainCategory `json:"category"`
			ReassignToID string              `json:"reassignToId"`
			ReassignTo   string              `json:"reassignTo"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&body); err == nil {
			if cat == "" {
				cat = body.Category
			}
			if reassignTo == "" {
				if body.ReassignToID != "" {
					reassignTo = body.ReassignToID
				} else {
					reassignTo = body.ReassignTo
				}
			}
		}
	}
	if err := h.svc.DeleteSubcategory(r.PathValue("id"), cat, reassignTo); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) handleGetPreferences(w http.ResponseWriter, _ *http.Request) {
	prefs, err := h.svc.GetPreferences()
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, prefs)
}

func (h *Handler) handleUpdatePreferences(w http.ResponseWriter, r *http.Request) {
	var in service.UpdatePreferencesInput
	if err := decodeJSON(r, &in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	prefs, err := h.svc.UpdatePreferences(in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, prefs)
}

func (h *Handler) handleExport(w http.ResponseWriter, _ *http.Request) {
	payload, err := h.svc.ExportJSON()
	if err != nil {
		writeError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="higgswatch-backup.json"`)
	w.WriteHeader(http.StatusOK)
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(payload)
}

func (h *Handler) handleImport(w http.ResponseWriter, r *http.Request) {
	var payload models.ExportPayload
	if err := decodeJSON(r, &payload); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON backup payload"})
		return
	}
	boot, err := h.svc.ImportJSON(payload)
	if err != nil {
		writeError(w, err)
		return
	}
	if h.scanner != nil {
		h.scanner.StartYouTubeHydration()
	}
	writeJSON(w, http.StatusOK, boot)
}

func (h *Handler) handleReset(w http.ResponseWriter, _ *http.Request) {
	boot, err := h.svc.Reset()
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, boot)
}

func writeLookupError(w http.ResponseWriter, err error) {
	var rl *lookup.RateLimitError
	if errors.As(err, &rl) {
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"error": map[string]any{
				"code":        "rate_limited",
				"retry_after": rl.RetryAfter,
				"message":     rl.Error(),
			},
		})
		return
	}
	var br *lookup.BadRequestError
	if errors.As(err, &br) {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error": map[string]any{
				"code":    "bad_request",
				"message": br.Error(),
			},
		})
		return
	}
	var nf *lookup.NotFoundError
	if errors.As(err, &nf) {
		writeJSON(w, http.StatusNotFound, map[string]any{
			"error": map[string]any{
				"code":    "not_found",
				"message": nf.Error(),
			},
		})
		return
	}
	writeJSON(w, http.StatusBadGateway, map[string]any{
		"error": map[string]any{
			"code":    "upstream_error",
			"message": err.Error(),
		},
	})
}

func (h *Handler) handleLookup(w http.ResponseWriter, r *http.Request) {
	cat := models.MainCategory(strings.ToLower(strings.TrimSpace(r.URL.Query().Get("category"))))
	q := r.URL.Query().Get("q")
	fuzzy := r.URL.Query().Get("fuzzy") == "1" || strings.EqualFold(r.URL.Query().Get("fuzzy"), "true")
	var (
		results []lookup.Candidate
		err     error
	)
	if fuzzy {
		results, err = h.lookup.SearchFuzzy(r.Context(), cat, q)
	} else {
		results, err = h.lookup.Search(r.Context(), cat, q)
	}
	if err != nil {
		writeLookupError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

func (h *Handler) handleLookupDetail(w http.ResponseWriter, r *http.Request) {
	cat := models.MainCategory(strings.ToLower(strings.TrimSpace(r.URL.Query().Get("category"))))
	provider := r.URL.Query().Get("provider")
	id := r.URL.Query().Get("id")
	preferVol1 := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("preferVol1"))) != "false"
	detail, err := h.lookup.GetDetailWithOptions(r.Context(), cat, provider, id, lookup.QueryOptions{
		PreferVol1: preferVol1,
	})
	if err != nil {
		writeLookupError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (h *Handler) handleScannerStatus(w http.ResponseWriter, _ *http.Request) {
	if h.scanner == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "scanner not initialized"})
		return
	}
	st, err := h.scanner.Status()
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (h *Handler) handleScannerRun(w http.ResponseWriter, r *http.Request) {
	if h.scanner == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "scanner not initialized"})
		return
	}
	var req scanner.RunRequest
	_ = decodeJSON(r, &req)
	if err := h.scanner.StartWithRequest(req); err != nil {
		if errors.Is(err, scanner.ErrAlreadyRunning) {
			writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
			return
		}
		writeError(w, err)
		return
	}
	st, _ := h.scanner.Status()
	writeJSON(w, http.StatusAccepted, st)
}

func (h *Handler) handleScannerReviewList(w http.ResponseWriter, _ *http.Request) {
	if h.scanner == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "scanner not initialized"})
		return
	}
	items, err := h.scanner.ListReviewQueue()
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) handleScannerReviewSearch(w http.ResponseWriter, r *http.Request) {
	if h.scanner == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "scanner not initialized"})
		return
	}
	var body struct {
		Query string `json:"query"`
	}
	_ = decodeJSON(r, &body)
	results, err := h.scanner.SearchReviewCandidates(r.Context(), r.PathValue("mediaId"), body.Query)
	if err != nil {
		writeLookupError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

func (h *Handler) handleScannerReviewResolve(w http.ResponseWriter, r *http.Request) {
	if h.scanner == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "scanner not initialized"})
		return
	}
	var in scanner.ResolveReviewInput
	if err := decodeJSON(r, &in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	entry, err := h.scanner.ResolveReview(r.Context(), r.PathValue("mediaId"), in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, entry)
}

func (h *Handler) handleScannerReviewDismiss(w http.ResponseWriter, r *http.Request) {
	if h.scanner == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "scanner not initialized"})
		return
	}
	if err := h.scanner.DismissReview(r.PathValue("mediaId")); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) handleScannerStop(w http.ResponseWriter, _ *http.Request) {
	if h.scanner == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "scanner not initialized"})
		return
	}
	h.scanner.Stop()
	st, _ := h.scanner.Status()
	writeJSON(w, http.StatusOK, st)
}

func (h *Handler) handleScannerConfig(w http.ResponseWriter, r *http.Request) {
	if h.scanner == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "scanner not initialized"})
		return
	}
	var patch scanner.ConfigPatch
	if err := decodeJSON(r, &patch); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	cfg, err := h.scanner.UpdateConfig(patch)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, cfg)
}
