package api

import (
	"net/http"

	"higgswatch/internal/models"
	"higgswatch/internal/youtube"
)

func (h *Handler) registerYouTubeRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v1/parts/{partId}/youtube", h.handleLinkYouTube)
	mux.HandleFunc("POST /api/v1/parts/{partId}/youtube/sync", h.handleSyncYouTube)
	mux.HandleFunc("DELETE /api/v1/parts/{partId}/youtube", h.handleUnlinkYouTube)
	mux.HandleFunc("POST /api/v1/media/{id}/youtube", h.handleLinkYouTubeForMedia)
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
		URL        string `json:"url"`
		PlaylistID string `json:"playlistId"`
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
	if playlistID, err := youtube.ParsePlaylistID(input); err != nil {
		if _, verr := youtube.ParseVideoID(input); verr == nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "parts require a playlist URL; use the entry YouTube video field for a single video"})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	} else {
		h.syncYouTubePlaylist(w, r, partID, playlistID)
	}
}

func (h *Handler) syncYouTubePlaylist(w http.ResponseWriter, r *http.Request, partID, playlistID string) {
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
	// one part) are distributed across the entry's parts; single-season
	// playlists keep the classic per-part behaviour.
	if youtube.IsMegaPlaylist(res.Episodes, infos) {
		groups := youtube.DistributeEpisodes(res.Episodes, infos)
		var clicked []models.PartEpisode
		for _, g := range groups {
			part, err := h.svc.UpsertYouTubeEpisodes(g.PartID, playlistID, res.Channel, toPartEpisodes(g.Episodes))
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
	part, err := h.svc.UpsertYouTubeEpisodes(partID, playlistID, res.Channel, toPartEpisodes(filterByTotal(res.Episodes, ctx.Part.Total)))
	if err != nil {
		writeError(w, err)
		return
	}
	eps := part.Episodes
	if eps == nil {
		eps = []models.PartEpisode{}
	}
	writeJSON(w, http.StatusOK, youTubeLinkResponse{PlaylistID: playlistID, Channel: res.Channel, SyncedCount: len(eps), Episodes: eps})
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

// POST /api/v1/media/{id}/youtube distributes a (possibly multi-season)
// playlist across the entry's parts in one call.
func (h *Handler) handleLinkYouTubeForMedia(w http.ResponseWriter, r *http.Request) {
	mediaID := r.PathValue("id")
	entry, err := h.svc.GetMedia(mediaID)
	if err != nil {
		writeError(w, err)
		return
	}
	var body struct {
		URL        string `json:"url"`
		PlaylistID string `json:"playlistId"`
	}
	_ = decodeJSON(r, &body)
	input := body.URL
	if input == "" {
		input = body.PlaylistID
	}
	playlistID, err := youtube.ParsePlaylistID(input)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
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
	for _, part := range entry.Parts {
		labelByID[part.ID] = part.Label
	}
	var groups []youtube.PlaylistGroup
	if youtube.IsMegaPlaylist(res.Episodes, infos) {
		groups = youtube.DistributeEpisodes(res.Episodes, infos)
	} else if len(entry.Parts) > 0 {
		first := entry.Parts[0]
		groups = []youtube.PlaylistGroup{{PartID: first.ID, Episodes: filterByTotal(res.Episodes, first.Total)}}
	}
	if len(groups) == 0 {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "no episodes could be mapped to this entry's seasons"})
		return
	}
	out := youTubeMediaResponse{PlaylistID: playlistID, Channel: res.Channel, Groups: []youTubeMediaGroup{}}
	for _, g := range groups {
		part, err := h.svc.UpsertYouTubeEpisodes(g.PartID, playlistID, res.Channel, toPartEpisodes(g.Episodes))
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
