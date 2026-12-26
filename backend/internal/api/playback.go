package api

import (
	"net/http"
	"strconv"
	"strings"

	"higgswatch/internal/models"
	"higgswatch/internal/service"
	"higgswatch/internal/youtube"
)

func (h *Handler) registerYouTubeRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v1/parts/{partId}/youtube", h.handleLinkYouTube)
	mux.HandleFunc("POST /api/v1/parts/{partId}/youtube/sync", h.handleSyncYouTube)
	mux.HandleFunc("DELETE /api/v1/parts/{partId}/youtube", h.handleUnlinkYouTube)
	mux.HandleFunc("POST /api/v1/media/{id}/youtube", h.handleLinkYouTubeForMedia)
	mux.HandleFunc("POST /api/v1/media/{id}/youtube/preview", h.handlePreviewYouTubeForMedia)
	mux.HandleFunc("POST /api/v1/media/{id}/youtube/discover", h.handleDiscoverYouTubeForMedia)
	mux.HandleFunc("GET /api/v1/youtube/catalog/status", h.handleYouTubeCatalogStatus)
	mux.HandleFunc("POST /api/v1/youtube/catalog/sync", h.handleYouTubeCatalogSync)
	mux.HandleFunc("POST /api/v1/youtube/catalog/preview", h.handleYouTubeCatalogPreview)
	mux.HandleFunc("PATCH /api/v1/youtube/config", h.handleYouTubeConfigUpdate)
	mux.HandleFunc("GET /api/v1/youtube/candidates", h.handleListYouTubeCandidates)
	mux.HandleFunc("POST /api/v1/youtube/candidates/{id}/approve", h.handleApproveYouTubeCandidate)
	mux.HandleFunc("DELETE /api/v1/youtube/candidates/{id}", h.handleDismissYouTubeCandidate)
}

func partInfos(entry models.MediaEntry) []youtube.PartInfo {
	infos := make([]youtube.PartInfo, 0, len(entry.Parts))
	for _, part := range entry.Parts {
		infos = append(infos, youtube.PartInfo{ID: part.ID, Label: part.Label, Order: part.Order, Total: part.Total})
	}
	return infos
}

func filterByTotal(eps []youtube.Episode, total *int) []youtube.Episode {
	if total == nil {
		return eps
	}
	out := eps[:0]
	for _, e := range eps {
		if e.EpisodeNum <= *total {
			out = append(out, e)
		}
	}
	return out
}

func (h *Handler) ytClient() *youtube.Client {
	if h.yt != nil {
		return h.yt
	}
	return youtube.NewClient(youtube.Options{})
}

type youTubeLinkResponse struct {
	PlaylistID  string               `json:"playlistId"`
	Channel     string               `json:"channel"`
	SyncedCount int                  `json:"syncedCount"`
	Episodes    []models.PartEpisode `json:"episodes"`
}

func toPartEpisodes(eps []youtube.Episode) []models.PartEpisode {
	out := make([]models.PartEpisode, 0, len(eps))
	for _, e := range eps {
		out = append(out, models.PartEpisode{EpisodeNum: e.EpisodeNum, Title: e.Title, YouTubeVideoID: e.VideoID, DurationSec: e.DurationSec})
	}
	return out
}

func (h *Handler) handleLinkYouTube(w http.ResponseWriter, r *http.Request) {
	partID := r.PathValue("partId")
	var body struct {
		URL         string `json:"url"`
		PlaylistID  string `json:"playlistId"`
		PinToSeason bool   `json:"pinToSeason"`
		LockSource  *bool  `json:"lockSource"`
	}
	_ = decodeJSON(r, &body)
	input := body.URL
	if input == "" {
		input = body.PlaylistID
	}
	if input == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "url is required"})
		return
	}
	lockSource := true
	if body.LockSource != nil {
		lockSource = *body.LockSource
	}
	if playlistID, err := youtube.ParsePlaylistID(input); err != nil {
		if _, verr := youtube.ParseVideoID(input); verr == nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "parts require a playlist URL; use the entry YouTube video field for a single video"})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	} else {
		h.syncYouTubePlaylistWithOpts(w, r, partID, playlistID, body.PinToSeason, lockSource)
	}
}

func (h *Handler) syncYouTubePlaylist(w http.ResponseWriter, r *http.Request, partID, playlistID string) {
	h.syncYouTubePlaylistWithOpts(w, r, partID, playlistID, false, false)
}

func (h *Handler) syncYouTubePlaylistWithOpts(w http.ResponseWriter, r *http.Request, partID, playlistID string, pinToSeason, lockSource bool) {
	ctx, err := h.svc.GetPartContext(partID)
	if err != nil {
		writeError(w, err)
		return
	}
	entry, err := h.svc.GetMedia(ctx.MediaID)
	if err != nil {
		writeError(w, err)
		return
	}
	res, err := h.ytClient().ResolvePlaylist(r.Context(), playlistID)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	if len(res.Episodes) == 0 {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "no playable episodes found in playlist"})
		return
	}
	infos := partInfos(entry)
	// Multi-season mega-playlists (explicit S#E# tags or overall numbers beyond
	// one part) are distributed across the entry's parts unless pinToSeason is set.
	if !pinToSeason && youtube.IsMegaPlaylist(res.Episodes, infos) {
		groups := youtube.DistributeEpisodes(res.Episodes, infos)
		var clicked []models.PartEpisode
		for _, g := range groups {
			part, err := h.svc.UpsertYouTubeEpisodesWithLock(g.PartID, playlistID, res.Channel, toPartEpisodes(g.Episodes), lockSource)
			if err != nil {
				writeError(w, err)
				return
			}
			if g.PartID == partID {
				clicked = part.Episodes
			}
		}
		if clicked == nil {
			clicked = []models.PartEpisode{}
		}
		writeJSON(w, http.StatusOK, youTubeLinkResponse{PlaylistID: playlistID, Channel: res.Channel, SyncedCount: len(clicked), Episodes: clicked})
		return
	}
	eps := filterByTotal(res.Episodes, ctx.Part.Total)
	if len(eps) == 0 {
		eps = res.Episodes
	}
	part, err := h.svc.UpsertYouTubeEpisodesWithLock(partID, playlistID, res.Channel, toPartEpisodes(eps), lockSource)
	if err != nil {
		writeError(w, err)
		return
	}
	outEps := part.Episodes
	if outEps == nil {
		outEps = []models.PartEpisode{}
	}
	writeJSON(w, http.StatusOK, youTubeLinkResponse{PlaylistID: playlistID, Channel: res.Channel, SyncedCount: len(outEps), Episodes: outEps})
}

type youTubeMediaGroup struct {
	PartID      string               `json:"partId"`
	Label       string               `json:"label"`
	SyncedCount int                  `json:"syncedCount"`
	Episodes    []models.PartEpisode `json:"episodes"`
}

type youTubeMediaResponse struct {
	PlaylistID  string              `json:"playlistId"`
	Channel     string              `json:"channel"`
	SyncedCount int                 `json:"syncedCount"`
	Groups      []youTubeMediaGroup `json:"groups"`
}

type youTubePreviewGroup struct {
	PartID      string `json:"partId"`
	Label       string `json:"label"`
	MappedCount int    `json:"mappedCount"`
	Total       *int   `json:"total,omitempty"`
}

type youTubePreviewResponse struct {
	Mode          string                `json:"mode"` // "playlist" | "video"
	PlaylistID    string                `json:"playlistId,omitempty"`
	VideoID       string                `json:"videoId,omitempty"`
	Channel       string                `json:"channel,omitempty"`
	TotalResolved int                   `json:"totalResolved"`
	IsMultiSeason bool                  `json:"isMultiSeason"`
	Groups        []youTubePreviewGroup `json:"groups"`
	Warnings      []string              `json:"warnings,omitempty"`
}

// POST /api/v1/media/{id}/youtube/preview performs a dry-run resolution of any
// pasted YouTube URL (PL..., 13-char iOS share link, watch?v=...&list=..., raw ID,
// or single-video youtu.be/...) and returns season mapping + advisory warnings.
func (h *Handler) handlePreviewYouTubeForMedia(w http.ResponseWriter, r *http.Request) {
	mediaID := r.PathValue("id")
	entry, err := h.svc.GetMedia(mediaID)
	if err != nil {
		writeError(w, err)
		return
	}
	var body struct {
		URL         string `json:"url"`
		PlaylistID  string `json:"playlistId"`
		PartID      string `json:"partId"`
		PinToSeason bool   `json:"pinToSeason"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	input := strings.TrimSpace(body.URL)
	if input == "" {
		input = strings.TrimSpace(body.PlaylistID)
	}
	if input == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "url is required"})
		return
	}

	playlistID, plErr := youtube.ParsePlaylistID(input)
	if plErr != nil {
		if videoID, vErr := youtube.ParseVideoID(input); vErr == nil {
			writeJSON(w, http.StatusOK, youTubePreviewResponse{
				Mode:          "video",
				VideoID:       videoID,
				TotalResolved: 1,
				Groups:        []youTubePreviewGroup{},
			})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": plErr.Error()})
		return
	}

	res, err := h.ytClient().ResolvePlaylist(r.Context(), playlistID)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	if len(res.Episodes) == 0 {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "no playable episodes found in playlist"})
		return
	}

	infos := partInfos(entry)
	partByID := map[string]models.MediaPart{}
	for _, p := range entry.Parts {
		partByID[p.ID] = p
	}
	isMega := youtube.IsMegaPlaylist(res.Episodes, infos)
	var groups []youtube.PlaylistGroup
	if !body.PinToSeason && isMega && len(entry.Parts) > 1 {
		groups = youtube.DistributeEpisodes(res.Episodes, infos)
	} else if len(entry.Parts) > 0 {
		target := entry.Parts[0]
		if p, ok := partByID[strings.TrimSpace(body.PartID)]; ok {
			target = p
		}
		eps := filterByTotal(res.Episodes, target.Total)
		if len(eps) == 0 {
			eps = res.Episodes
		}
		groups = []youtube.PlaylistGroup{{PartID: target.ID, Episodes: eps}}
	}

	warnings := []string{}
	chLower := strings.ToLower(strings.TrimSpace(res.Channel))
	if chLower != "" && !strings.Contains(chLower, "muse") && !strings.Contains(chLower, "ani-one") {
		warnings = append(warnings, "Unofficial or unrecognized channel ("+res.Channel+")")
	}

	outGroups := make([]youTubePreviewGroup, 0, len(groups))
	for _, g := range groups {
		p := partByID[g.PartID]
		outGroups = append(outGroups, youTubePreviewGroup{
			PartID:      g.PartID,
			Label:       p.Label,
			MappedCount: len(g.Episodes),
			Total:       p.Total,
		})
		if okFloor, _ := youtube.CheckCoverageFloor(len(g.Episodes), p.Total); !okFloor {
			warnings = append(warnings, p.Label+" has sparse coverage ("+strconv.Itoa(len(g.Episodes))+" eps)")
		}
	}

	writeJSON(w, http.StatusOK, youTubePreviewResponse{
		Mode:          "playlist",
		PlaylistID:    playlistID,
		Channel:       res.Channel,
		TotalResolved: len(res.Episodes),
		IsMultiSeason: len(outGroups) > 1 || isMega,
		Groups:        outGroups,
		Warnings:      warnings,
	})
}

// POST /api/v1/media/{id}/youtube distributes a (possibly multi-season)
// playlist across the entry's parts in one call, or pins it to a single part.
func (h *Handler) handleLinkYouTubeForMedia(w http.ResponseWriter, r *http.Request) {
	mediaID := r.PathValue("id")
	entry, err := h.svc.GetMedia(mediaID)
	if err != nil {
		writeError(w, err)
		return
	}
	var body struct {
		URL         string `json:"url"`
		PlaylistID  string `json:"playlistId"`
		PartID      string `json:"partId"`
		PinToSeason bool   `json:"pinToSeason"`
		LockSource  *bool  `json:"lockSource"`
	}
	_ = decodeJSON(r, &body)
	input := strings.TrimSpace(body.URL)
	if input == "" {
		input = strings.TrimSpace(body.PlaylistID)
	}
	lockSource := true
	if body.LockSource != nil {
		lockSource = *body.LockSource
	}

	playlistID, plErr := youtube.ParsePlaylistID(input)
	if plErr != nil {
		if videoID, vErr := youtube.ParseVideoID(input); vErr == nil {
			updated, uerr := h.svc.UpdateMedia(mediaID, service.UpdateMediaInput{YouTubeVideoID: &videoID})
			if uerr != nil {
				writeError(w, uerr)
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"videoId":     updated.YouTubeVideoID,
				"syncedCount": 1,
				"groups":      []youTubeMediaGroup{},
			})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": plErr.Error()})
		return
	}
	res, err := h.ytClient().ResolvePlaylist(r.Context(), playlistID)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	if len(res.Episodes) == 0 {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "no playable episodes found in playlist"})
		return
	}
	infos := partInfos(entry)
	labelByID := map[string]string{}
	partByID := map[string]models.MediaPart{}
	for _, part := range entry.Parts {
		labelByID[part.ID] = part.Label
		partByID[part.ID] = part
	}
	var groups []youtube.PlaylistGroup
	if !body.PinToSeason && youtube.IsMegaPlaylist(res.Episodes, infos) {
		groups = youtube.DistributeEpisodes(res.Episodes, infos)
	} else if len(entry.Parts) > 0 {
		target := entry.Parts[0]
		if p, ok := partByID[strings.TrimSpace(body.PartID)]; ok {
			target = p
		}
		eps := filterByTotal(res.Episodes, target.Total)
		if len(eps) == 0 {
			eps = res.Episodes
		}
		groups = []youtube.PlaylistGroup{{PartID: target.ID, Episodes: eps}}
	}
	if len(groups) == 0 {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "no episodes could be mapped to this entry's seasons"})
		return
	}
	out := youTubeMediaResponse{PlaylistID: playlistID, Channel: res.Channel, Groups: []youTubeMediaGroup{}}
	for _, g := range groups {
		part, err := h.svc.UpsertYouTubeEpisodesWithLock(g.PartID, playlistID, res.Channel, toPartEpisodes(g.Episodes), lockSource)
		if err != nil {
			writeError(w, err)
			return
		}
		eps := part.Episodes
		if eps == nil {
			eps = []models.PartEpisode{}
		}
		out.Groups = append(out.Groups, youTubeMediaGroup{PartID: g.PartID, Label: labelByID[g.PartID], SyncedCount: len(eps), Episodes: eps})
		out.SyncedCount += len(eps)
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *Handler) handleSyncYouTube(w http.ResponseWriter, r *http.Request) {
	partID := r.PathValue("partId")
	ctx, err := h.svc.GetPartContext(partID)
	if err != nil {
		writeError(w, err)
		return
	}
	if ctx.Part.YouTubePlaylistID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "part has no linked YouTube playlist"})
		return
	}
	h.syncYouTubePlaylist(w, r, partID, ctx.Part.YouTubePlaylistID)
}

func (h *Handler) handleUnlinkYouTube(w http.ResponseWriter, r *http.Request) {
	part, err := h.svc.ClearYouTube(r.PathValue("partId"))
	if err != nil {
		writeError(w, err)
		return
	}
	eps := part.Episodes
	if eps == nil {
		eps = []models.PartEpisode{}
	}
	writeJSON(w, http.StatusOK, youTubeLinkResponse{PlaylistID: "", Channel: "", SyncedCount: 0, Episodes: eps})
}

func (h *Handler) handleYouTubeCatalogStatus(w http.ResponseWriter, _ *http.Request) {
	if h.scanner == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "scanner unavailable"})
		return
	}
	status, err := h.scanner.YouTubeCatalogStatus()
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (h *Handler) handleYouTubeCatalogSync(w http.ResponseWriter, r *http.Request) {
	if h.scanner == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "scanner unavailable"})
		return
	}
	full := r.URL.Query().Get("full") == "1" || strings.EqualFold(r.URL.Query().Get("full"), "true")
	started, err := h.scanner.StartYouTubeCatalogSyncWithMode(full)
	if err != nil {
		writeError(w, err)
		return
	}
	status, err := h.scanner.YouTubeCatalogStatus()
	if err != nil {
		writeError(w, err)
		return
	}
	code := http.StatusAccepted
	if !started {
		code = http.StatusOK
	}
	writeJSON(w, code, status)
}

func (h *Handler) handleYouTubeCatalogPreview(w http.ResponseWriter, r *http.Request) {
	if h.scanner == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "scanner unavailable"})
		return
	}
	var body struct {
		Title      string   `json:"title"`
		AltTitles  []string `json:"altTitles"`
		PartsCount int      `json:"partsCount"`
		Parts      []any    `json:"parts"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	partsCount := body.PartsCount
	if partsCount <= 0 && len(body.Parts) > 0 {
		partsCount = len(body.Parts)
	}
	res, err := h.scanner.PreviewYouTubeCatalog(body.Title, body.AltTitles, partsCount)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) handleYouTubeConfigUpdate(w http.ResponseWriter, r *http.Request) {
	if h.scanner == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "scanner unavailable"})
		return
	}
	var body struct {
		Enabled              *bool `json:"enabled"`
		IncludeIndiaChannels *bool `json:"includeIndiaChannels"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	status, err := h.scanner.UpdateYouTubeConfig(body.Enabled, body.IncludeIndiaChannels)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (h *Handler) handleListYouTubeCandidates(w http.ResponseWriter, r *http.Request) {
	mediaID := r.URL.Query().Get("mediaId")
	list, err := h.svc.ListYouTubeCandidates(mediaID)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"candidates": list})
}

func (h *Handler) handleApproveYouTubeCandidate(w http.ResponseWriter, r *http.Request) {
	candID, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || candID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid candidate id"})
		return
	}
	cand, err := h.svc.GetYouTubeCandidate(candID)
	if err != nil {
		writeError(w, err)
		return
	}
	entry, err := h.svc.GetMedia(cand.MediaID)
	if err != nil {
		writeError(w, err)
		return
	}
	res, err := h.ytClient().ResolvePlaylist(r.Context(), cand.PlaylistID)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	if len(res.Episodes) == 0 {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "no playable episodes found in playlist"})
		return
	}
	channel := res.Channel
	if channel == "" {
		channel = cand.ChannelName
	}

	infos := partInfos(entry)
	syncedCount := 0
	if youtube.IsMegaPlaylist(res.Episodes, infos) {
		groups := youtube.DistributeEpisodes(res.Episodes, infos)
		for _, g := range groups {
			if _, err := h.svc.UpsertYouTubeEpisodes(g.PartID, cand.PlaylistID, channel, toPartEpisodes(g.Episodes)); err != nil {
				writeError(w, err)
				return
			}
			syncedCount += len(g.Episodes)
		}
	} else {
		targetPartID := cand.PartID
		var targetTotal *int
		for _, p := range entry.Parts {
			if p.ID == targetPartID {
				targetTotal = p.Total
				break
			}
		}
		if targetPartID == "" && len(entry.Parts) > 0 {
			targetPartID = entry.Parts[0].ID
			targetTotal = entry.Parts[0].Total
		}
		if targetPartID == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "entry has no parts to link"})
			return
		}
		eps := filterByTotal(res.Episodes, targetTotal)
		if len(eps) == 0 {
			eps = res.Episodes // user explicitly approved; fall back to full episode list
		}
		if _, err := h.svc.UpsertYouTubeEpisodes(targetPartID, cand.PlaylistID, channel, toPartEpisodes(eps)); err != nil {
			writeError(w, err)
			return
		}
		syncedCount = len(eps)
	}

	if err := h.svc.MarkYouTubeCandidateStatus(candID, "approved"); err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"approved":    true,
		"playlistId":  cand.PlaylistID,
		"channel":     channel,
		"syncedCount": syncedCount,
	})
}

func (h *Handler) handleDismissYouTubeCandidate(w http.ResponseWriter, r *http.Request) {
	candID, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || candID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid candidate id"})
		return
	}
	if err := h.svc.MarkYouTubeCandidateStatus(candID, "dismissed"); err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"dismissed": true})
}

func (h *Handler) handleDiscoverYouTubeForMedia(w http.ResponseWriter, r *http.Request) {
	if h.scanner == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "scanner unavailable"})
		return
	}
	mediaID := r.PathValue("id")
	debugMode := r.URL.Query().Get("debug") == "1" || strings.EqualFold(r.URL.Query().Get("debug"), "true")
	res, err := h.scanner.DiscoverYouTubeForMediaWithDebug(r.Context(), mediaID, debugMode)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}
