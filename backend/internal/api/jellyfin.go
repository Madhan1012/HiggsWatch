package api

import (
	"net/http"
	"sort"
	"strings"

	"higgswatch/internal/jellyfin"
	"higgswatch/internal/models"
	"higgswatch/internal/service"
)

func (h *Handler) registerJellyfinRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/jellyfin/config", h.handleJellyfinConfigGet)
	mux.HandleFunc("PATCH /api/v1/jellyfin/config", h.handleJellyfinConfigPatch)
	mux.HandleFunc("POST /api/v1/jellyfin/test", h.handleJellyfinTest)
	mux.HandleFunc("GET /api/v1/jellyfin/search", h.handleJellyfinSearch)
	mux.HandleFunc("POST /api/v1/jellyfin/sync", h.handleJellyfinSync)
	mux.HandleFunc("POST /api/v1/media/{id}/jellyfin", h.handleJellyfinLink)
	mux.HandleFunc("DELETE /api/v1/media/{id}/jellyfin", h.handleJellyfinUnlink)
	mux.HandleFunc("POST /api/v1/media/{id}/jellyfin/link", h.handleJellyfinLink)
	mux.HandleFunc("DELETE /api/v1/media/{id}/jellyfin/link", h.handleJellyfinUnlink)

	// Zero-buffering server-side Jellyfin streaming proxy routes.
	mux.HandleFunc("GET /api/v1/jellyfin/video/{itemId}/info", h.handleJellyfinVideoInfo)
	mux.HandleFunc("GET /api/v1/jellyfin/video/{itemId}/master.m3u8", h.handleJellyfinHLSMaster)
	mux.HandleFunc("GET /api/v1/jellyfin/video/{itemId}/hls/{subpath...}", h.handleJellyfinHLSSubpath)
	mux.HandleFunc("GET /api/v1/jellyfin/audio/{itemId}/stream", h.handleJellyfinAudioStream)
	mux.HandleFunc("GET /api/v1/jellyfin/music/image/{itemId}", h.handleJellyfinMusicImage)
}

func (h *Handler) jellyClient() *jellyfin.Client {
	if h.jelly != nil {
		return h.jelly
	}
	return jellyfin.NewClient()
}

func (h *Handler) jellyCfg() jellyfin.Config {
	raw := h.svc.GetJellyfinRawConfig()
	return jellyfin.Config{
		Enabled:     raw.Enabled,
		InternalURL: raw.InternalURL,
		PublicURL:   raw.PublicURL,
		APIKey:      raw.APIKey,
		ServerID:    raw.ServerID,
		UserID:      raw.UserID,
	}
}

func (h *Handler) handleJellyfinConfigGet(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, h.svc.GetJellyfinConfig())
}

func (h *Handler) handleJellyfinConfigPatch(w http.ResponseWriter, r *http.Request) {
	var patch service.JellyfinConfigPatch
	if err := decodeJSON(r, &patch); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	cfg, err := h.svc.UpdateJellyfinConfig(patch)
	if err != nil {
		writeError(w, err)
		return
	}
	h.reachability().invalidateJellyfin()
	writeJSON(w, http.StatusOK, cfg)
}

func (h *Handler) handleJellyfinTest(w http.ResponseWriter, r *http.Request) {
	// Allow body overrides for unsaved settings (internalUrl/publicUrl/apiKey).
	var body struct {
		InternalURL string `json:"internalUrl"`
		PublicURL   string `json:"publicUrl"`
		APIKey      string `json:"apiKey"`
	}
	_ = decodeJSON(r, &body)
	cfg := h.jellyCfg()
	if strings.TrimSpace(body.InternalURL) != "" {
		cfg.InternalURL = body.InternalURL
	}
	if strings.TrimSpace(body.PublicURL) != "" {
		cfg.PublicURL = body.PublicURL
	}
	if strings.TrimSpace(body.APIKey) != "" {
		cfg.APIKey = strings.TrimSpace(body.APIKey)
	}
	res := h.jellyClient().TestConnection(r.Context(), cfg)
	if res.OK {
		h.reachability().markJellyfin(jellyfinBaseURL(cfg), true, nil)
	}
	if res.OK && res.ServerID != "" {
		_ = h.svc.SetPreferenceValue("jellyfin_server_id", res.ServerID)
	}
	if res.OK && res.UserID != "" && cfg.UserID == "" {
		_ = h.svc.SetPreferenceValue("jellyfin_user_id", res.UserID)
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) handleJellyfinSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "q is required"})
		return
	}
	cat := r.URL.Query().Get("category")
	if cat == "" {
		cat = r.URL.Query().Get("type")
	}
	cands, err := h.jellyClient().Search(r.Context(), h.jellyCfg(), q, cat)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	if cands == nil {
		cands = []jellyfin.Candidate{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": cands})
}

func groupEpisodes(eps []jellyfin.Episode) []service.JellyfinSeasonEpisodes {
	bySeason := map[int]*service.JellyfinSeasonEpisodes{}
	order := []int{}
	for _, e := range eps {
		g, ok := bySeason[e.SeasonNum]
		if !ok {
			g = &service.JellyfinSeasonEpisodes{SeasonNum: e.SeasonNum, SeasonID: e.SeasonID}
			bySeason[e.SeasonNum] = g
			order = append(order, e.SeasonNum)
		}
		if g.SeasonID == "" {
			g.SeasonID = e.SeasonID
		}
		g.Episodes = append(g.Episodes, models.PartEpisode{
			EpisodeNum: e.EpisodeNum, Title: e.Title, JellyfinEpisodeID: e.ItemID, DurationSec: e.DurationSec,
		})
	}
	sort.Ints(order)
	out := make([]service.JellyfinSeasonEpisodes, 0, len(order))
	for _, n := range order {
		out = append(out, *bySeason[n])
	}
	return out
}

func mapSeasonGroups(groups []jellyfin.SeasonGroup) []service.JellyfinSeasonEpisodes {
	out := make([]service.JellyfinSeasonEpisodes, 0, len(groups))
	for _, g := range groups {
		sn := 0
		hasNum := false
		if g.SeasonNum != nil && *g.SeasonNum >= 1 {
			sn = *g.SeasonNum
			hasNum = true
		}
		eps := make([]models.PartEpisode, 0, len(g.Episodes))
		for _, e := range g.Episodes {
			eps = append(eps, models.PartEpisode{
				EpisodeNum:        e.EpisodeNum,
				Title:             e.Title,
				JellyfinEpisodeID: e.ItemID,
				DurationSec:       e.DurationSec,
			})
		}
		out = append(out, service.JellyfinSeasonEpisodes{
			SeasonNum: sn,
			HasNum:    hasNum,
			SeasonID:  g.SeasonID,
			Label:     g.Name,
			Episodes:  eps,
		})
	}
	return out
}

func (h *Handler) linkJellyfinItemObj(r *http.Request, mediaID string, item jellyfin.Item) (models.MediaEntry, int, error) {
	cfg := h.jellyCfg()
	var seasons []service.JellyfinSeasonEpisodes
	if strings.EqualFold(item.Type, "Series") {
		groups, err := h.jellyClient().GetSeriesSeasons(r.Context(), cfg, item.ID)
		if err != nil {
			return models.MediaEntry{}, 0, err
		}
		seasons = mapSeasonGroups(groups)
	}
	return h.svc.LinkJellyfinItem(mediaID, item.ID, seasons)
}

func (h *Handler) linkJellyfinForEntry(r *http.Request, mediaID, itemID string) (models.MediaEntry, int, error) {
	cfg := h.jellyCfg()
	item, err := h.jellyClient().GetItem(r.Context(), cfg, itemID)
	if err != nil {
		return models.MediaEntry{}, 0, err
	}
	return h.linkJellyfinItemObj(r, mediaID, item)
}

func (h *Handler) handleJellyfinLink(w http.ResponseWriter, r *http.Request) {
	mediaID := r.PathValue("id")
	var body struct {
		JellyfinItemID string `json:"jellyfinItemId"`
		ItemID         string `json:"itemId"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	itemID := body.JellyfinItemID
	if itemID == "" {
		itemID = body.ItemID
	}
	if strings.TrimSpace(itemID) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "jellyfinItemId is required"})
		return
	}
	entry, eps, err := h.linkJellyfinForEntry(r, mediaID, itemID)
	if err != nil {
		// Distinguish bad ID / not found from upstream failures.
		msg := err.Error()
		if strings.Contains(msg, "jellyfin GET") || strings.Contains(msg, "jellyfin API key") {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": msg})
			return
		}
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entry": entry, "matchedEpisodes": eps})
}

func (h *Handler) handleJellyfinUnlink(w http.ResponseWriter, r *http.Request) {
	entry, err := h.svc.UnlinkJellyfinItem(r.PathValue("id"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, entry)
}

func (h *Handler) handleJellyfinSync(w http.ResponseWriter, r *http.Request) {
	cfg := h.jellyCfg()
	if strings.TrimSpace(cfg.APIKey) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Jellyfin API key not configured"})
		return
	}
	boot, err := h.svc.Bootstrap()
	if err != nil {
		writeError(w, err)
		return
	}
	candidates := []jellyfin.EntryCandidate{}
	for _, e := range boot.Entries {
		if e.Category == models.CategoryManga {
			continue
		}
		candidates = append(candidates, jellyfin.EntryCandidate{
			ID:        e.ID,
			Title:     e.Title,
			AltTitles: e.AltTitles,
			TMDBID:    e.TMDBID,
			AniListID: e.AniListID,
		})
	}
	items, err := h.jellyClient().ListLibraryItems(r.Context(), cfg)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	matchedEntries := 0
	matchedEpisodes := 0
	unmatched := 0
	unmatchedItems := []jellyfin.Candidate{}
	for _, item := range items {
		mediaID, ok := jellyfin.MatchItem(item, candidates)
		if !ok {
			unmatched++
			unmatchedItems = append(unmatchedItems, jellyfin.Candidate{
				ID:        item.ID,
				Name:      item.Name,
				Year:      item.ProductionYear,
				Type:      item.Type,
				TMDBID:    item.ProviderIDs["Tmdb"],
				AniListID: item.ProviderIDs["AniList"],
			})
			continue
		}
		_, eps, err := h.linkJellyfinItemObj(r, mediaID, item)
		if err != nil {
			unmatched++
			continue
		}
		matchedEntries++
		matchedEpisodes += eps
	}
	_ = h.svc.SetPreferenceValue("jellyfin_last_sync_at", models.NowISO())
	writeJSON(w, http.StatusOK, map[string]any{
		"matchedEntries":      matchedEntries,
		"matchedEpisodes":     matchedEpisodes,
		"unmatchedLocalItems": unmatched,
		"unmatchedItems":      unmatchedItems,
		"lastSyncAt":          h.svc.GetJellyfinConfig().LastSyncAt,
	})
}
