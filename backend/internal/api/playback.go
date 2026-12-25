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
	res, err := h.ytClient().ResolvePlaylist(r.Context(), playlistID)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	if len(res.Episodes) == 0 {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "no playable episodes found in playlist"})
		return
	}
	part, err := h.svc.UpsertYouTubeEpisodes(partID, playlistID, res.Channel, toPartEpisodes(res.Episodes))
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
