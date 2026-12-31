package api

import (
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"higgswatch/internal/jellyfin"
	"higgswatch/internal/music"
)

// Unified Music API types tagged with source ("jellyfin" | "local").
type musicPlaylistDTO struct {
	ID          string `json:"id"`
	Source      string `json:"source"`
	Name        string `json:"name"`
	TrackCount  int    `json:"trackCount"`
	DurationSec int    `json:"durationSec,omitempty"`
	ArtworkURL  string `json:"artworkUrl,omitempty"`
	Overview    string `json:"overview,omitempty"`
}

type musicAlbumDTO struct {
	ID          string `json:"id"`
	Source      string `json:"source"`
	Name        string `json:"name"`
	Artist      string `json:"artist,omitempty"`
	Year        *int   `json:"year,omitempty"`
	TrackCount  int    `json:"trackCount"`
	DurationSec int    `json:"durationSec,omitempty"`
	ArtworkURL  string `json:"artworkUrl,omitempty"`
}

type musicArtistDTO struct {
	ID         string `json:"id"`
	Source     string `json:"source"`
	Name       string `json:"name"`
	AlbumCount int    `json:"albumCount,omitempty"`
	TrackCount int    `json:"trackCount,omitempty"`
	ArtworkURL string `json:"artworkUrl,omitempty"`
}

type musicTrackDTO struct {
	ID          string `json:"id"`
	Source      string `json:"source"`
	Title       string `json:"title"`
	Artist      string `json:"artist,omitempty"`
	Album       string `json:"album,omitempty"`
	AlbumID     string `json:"albumId,omitempty"`
	TrackNumber int    `json:"trackNumber,omitempty"`
	DurationSec int    `json:"durationSec,omitempty"`
	StreamURL   string `json:"streamUrl"`
	ArtworkURL  string `json:"artworkUrl,omitempty"`
}

func (h *Handler) registerMusicRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/music/playlists", h.handleMusicPlaylists)
	mux.HandleFunc("GET /api/v1/music/playlists/{source}/{id}", h.handleMusicPlaylistTracks)
	mux.HandleFunc("GET /api/v1/music/albums", h.handleMusicAlbums)
	mux.HandleFunc("GET /api/v1/music/albums/{source}/{id}", h.handleMusicAlbumTracks)
	mux.HandleFunc("GET /api/v1/music/artists", h.handleMusicArtists)
	mux.HandleFunc("GET /api/v1/music/artists/{source}/{id}", h.handleMusicArtistTracks)
	mux.HandleFunc("GET /api/v1/music/tracks", h.handleMusicTracks)
	mux.HandleFunc("GET /api/v1/music/local/stream/{id}", h.handleMusicLocalStream)
}

func (h *Handler) musicSourcesState() (jfActive bool, localDir string) {
	prefs, err := h.svc.GetPreferences()
	if err != nil {
		return false, ""
	}
	jfCfg := h.jellyCfg()
	jfActive = prefs.MusicJellyfinEnabled && strings.TrimSpace(jfCfg.APIKey) != ""
	if prefs.MusicLocalEnabled && strings.TrimSpace(prefs.MusicLocalDir) != "" {
		localDir = strings.TrimSpace(prefs.MusicLocalDir)
	}
	return jfActive, localDir
}

func jellyfinMusicArtURL(itemID string, hasArt bool) string {
	if !hasArt || strings.TrimSpace(itemID) == "" {
		return ""
	}
	return "/api/v1/jellyfin/music/image/" + url.PathEscape(itemID)
}

func jellyfinTrackArtURL(t jellyfin.MusicTrack, fallbackAlbumID string) string {
	if t.HasOwnArtwork && strings.TrimSpace(t.ID) != "" {
		return jellyfinMusicArtURL(t.ID, true)
	}
	albumID := strings.TrimSpace(t.AlbumID)
	if albumID == "" {
		albumID = strings.TrimSpace(fallbackAlbumID)
	}
	if albumID != "" && (t.HasArtwork || fallbackAlbumID != "") {
		return jellyfinMusicArtURL(albumID, true)
	}
	return jellyfinMusicArtURL(t.ID, t.HasArtwork)
}

func jellyfinAudioURL(itemID string) string {
	return "/api/v1/jellyfin/audio/" + url.PathEscape(itemID) + "/stream"
}

func localAudioURL(trackID string) string {
	return "/api/v1/music/local/stream/" + url.PathEscape(trackID)
}

func (h *Handler) handleMusicPlaylists(w http.ResponseWriter, r *http.Request) {
	sourceFilter := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("source")))
	jfActive, localDir := h.musicSourcesState()
	out := []musicPlaylistDTO{}
	var warnings []string
	pcOffline := false

	if jfActive && (sourceFilter == "" || sourceFilter == "all" || sourceFilter == "jellyfin") {
		if h.isJellyfinKnownOffline() {
			pcOffline = true
			warnings = append(warnings, "PC offline — showing local music")
		} else {
			pls, err := h.jellyClient().ListMusicPlaylists(r.Context(), h.jellyCfg())
			if err != nil {
				h.reachability().markJellyfin(jellyfinBaseURL(h.jellyCfg()), false, err)
				pcOffline = true
				warnings = append(warnings, "PC offline — showing local music")
			} else {
				for _, p := range pls {
					out = append(out, musicPlaylistDTO{
						ID:          p.ID,
						Source:      "jellyfin",
						Name:        p.Name,
						TrackCount:  p.TrackCount,
						DurationSec: p.DurationSec,
						ArtworkURL:  jellyfinMusicArtURL(p.ID, p.HasArtwork),
						Overview:    p.Overview,
					})
				}
			}
		}
	}

	if localDir != "" && (sourceFilter == "" || sourceFilter == "all" || sourceFilter == "local") {
		pls, _, err := music.ScanLocalFolder(localDir)
		if err != nil {
			warnings = append(warnings, "Local music folder unavailable: "+err.Error())
		} else {
			for _, p := range pls {
				out = append(out, musicPlaylistDTO{
					ID:         p.ID,
					Source:     "local",
					Name:       p.Name,
					TrackCount: p.TrackCount,
				})
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"playlists": out,
		"warnings":  warnings,
		"pcOffline": pcOffline,
	})
}

func (h *Handler) handleMusicPlaylistTracks(w http.ResponseWriter, r *http.Request) {
	source := strings.ToLower(strings.TrimSpace(r.PathValue("source")))
	id := strings.TrimSpace(r.PathValue("id"))
	jfActive, localDir := h.musicSourcesState()

	switch source {
	case "jellyfin":
		if !jfActive {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Jellyfin music is disabled or unconfigured"})
			return
		}
		tracks, err := h.jellyClient().GetPlaylistTracks(r.Context(), h.jellyCfg(), id)
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		out := make([]musicTrackDTO, 0, len(tracks))
		for _, t := range tracks {
			out = append(out, musicTrackDTO{
				ID:          t.ID,
				Source:      "jellyfin",
				Title:       t.Title,
				Artist:      t.Artist,
				Album:       t.Album,
				AlbumID:     t.AlbumID,
				TrackNumber: t.TrackNumber,
				DurationSec: t.DurationSec,
				StreamURL:   jellyfinAudioURL(t.ID),
				ArtworkURL:  jellyfinTrackArtURL(t, ""),
			})
		}
		if localDir != "" {
			if _, localRaw, err := music.ScanLocalFolder(localDir); err == nil {
				localDTOs := localTracksToDTOs(localRaw)
				out = preferLocalInJellyfinPlaylist(out, localDTOs)
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"tracks": out})

	case "local":
		if localDir == "" {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Local music folder is disabled"})
			return
		}
		tracks, err := music.ListLocalPlaylistTracks(localDir, id)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		out := localTracksToDTOs(tracks)
		if jfActive && !h.isJellyfinKnownOffline() {
			if jfRaw, err := h.jellyClient().ListAllMusicTracks(r.Context(), h.jellyCfg(), "", 5000); err == nil {
				out = enrichLocalTracksWithJellyfinArt(out, jellyfinTracksToDTOs(jfRaw))
			} else {
				h.reachability().markJellyfin(jellyfinBaseURL(h.jellyCfg()), false, err)
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"tracks": out})

	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid music source"})
	}
}

func (h *Handler) handleMusicAlbums(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	sourceFilter := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("source")))
	jfActive, _ := h.musicSourcesState()
	out := []musicAlbumDTO{}
	pcOffline := false

	if jfActive && (sourceFilter == "" || sourceFilter == "all" || sourceFilter == "jellyfin") {
		if h.isJellyfinKnownOffline() {
			pcOffline = true
		} else {
			albums, _, err := h.jellyClient().ListMusicAlbums(r.Context(), h.jellyCfg(), q, 80, 0)
			if err != nil {
				h.reachability().markJellyfin(jellyfinBaseURL(h.jellyCfg()), false, err)
				pcOffline = true
			} else {
				for _, a := range albums {
					out = append(out, musicAlbumDTO{
						ID:          a.ID,
						Source:      "jellyfin",
						Name:        a.Name,
						Artist:      a.Artist,
						Year:        a.Year,
						TrackCount:  a.TrackCount,
						DurationSec: a.DurationSec,
						ArtworkURL:  jellyfinMusicArtURL(a.ID, a.HasArtwork),
					})
				}
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"albums": out, "pcOffline": pcOffline})
}

func (h *Handler) handleMusicAlbumTracks(w http.ResponseWriter, r *http.Request) {
	source := strings.ToLower(strings.TrimSpace(r.PathValue("source")))
	id := strings.TrimSpace(r.PathValue("id"))
	jfActive, _ := h.musicSourcesState()
	if source != "jellyfin" || !jfActive {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "album source unavailable"})
		return
	}
	tracks, err := h.jellyClient().GetAlbumTracks(r.Context(), h.jellyCfg(), id)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	out := make([]musicTrackDTO, 0, len(tracks))
	for _, t := range tracks {
		out = append(out, musicTrackDTO{
			ID:          t.ID,
			Source:      "jellyfin",
			Title:       t.Title,
			Artist:      t.Artist,
			Album:       t.Album,
			AlbumID:     id,
			TrackNumber: t.TrackNumber,
			DurationSec: t.DurationSec,
			StreamURL:   jellyfinAudioURL(t.ID),
			ArtworkURL:  jellyfinTrackArtURL(t, id),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"tracks": out})
}

func (h *Handler) handleMusicArtists(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	sourceFilter := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("source")))
	jfActive, _ := h.musicSourcesState()
	out := []musicArtistDTO{}
	pcOffline := false

	if jfActive && (sourceFilter == "" || sourceFilter == "all" || sourceFilter == "jellyfin") {
		if h.isJellyfinKnownOffline() {
			pcOffline = true
		} else {
			artists, _, err := h.jellyClient().ListMusicArtists(r.Context(), h.jellyCfg(), q, 80, 0)
			if err != nil {
				h.reachability().markJellyfin(jellyfinBaseURL(h.jellyCfg()), false, err)
				pcOffline = true
			} else {
				for _, a := range artists {
					out = append(out, musicArtistDTO{
						ID:         a.ID,
						Source:     "jellyfin",
						Name:       a.Name,
						AlbumCount: a.AlbumCount,
						TrackCount: a.TrackCount,
						ArtworkURL: jellyfinMusicArtURL(a.ID, a.HasArtwork),
					})
				}
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"artists": out, "pcOffline": pcOffline})
}

func (h *Handler) handleMusicArtistTracks(w http.ResponseWriter, r *http.Request) {
	source := strings.ToLower(strings.TrimSpace(r.PathValue("source")))
	id := strings.TrimSpace(r.PathValue("id"))
	jfActive, _ := h.musicSourcesState()
	if source != "jellyfin" || !jfActive {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "artist source unavailable"})
		return
	}
	tracks, err := h.jellyClient().GetArtistTracks(r.Context(), h.jellyCfg(), id)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	out := make([]musicTrackDTO, 0, len(tracks))
	for _, t := range tracks {
		out = append(out, musicTrackDTO{
			ID:          t.ID,
			Source:      "jellyfin",
			Title:       t.Title,
			Artist:      t.Artist,
			Album:       t.Album,
			AlbumID:     t.AlbumID,
			TrackNumber: t.TrackNumber,
			DurationSec: t.DurationSec,
			StreamURL:   jellyfinAudioURL(t.ID),
			ArtworkURL:  jellyfinTrackArtURL(t, ""),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"tracks": out})
}

func (h *Handler) handleMusicTracks(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	qLower := strings.ToLower(q)
	sourceFilter := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("source")))
	limit := 100
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			if n > 200 {
				n = 200
			}
			limit = n
		}
	}
	offset := 0
	if raw := strings.TrimSpace(r.URL.Query().Get("offset")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			offset = n
		}
	}

	jfActive, localDir := h.musicSourcesState()
	wantJF := jfActive && (sourceFilter == "" || sourceFilter == "all" || sourceFilter == "jellyfin")
	wantLocal := localDir != "" && (sourceFilter == "" || sourceFilter == "all" || sourceFilter == "local")
	pcOffline := false

	if wantJF && h.isJellyfinKnownOffline() {
		wantJF = false
		pcOffline = true
	}

	if wantJF && wantLocal {
		var jfDTOs []musicTrackDTO
		if tracks, err := h.jellyClient().ListAllMusicTracks(r.Context(), h.jellyCfg(), q, 5000); err == nil {
			jfDTOs = jellyfinTracksToDTOs(tracks)
		} else {
			h.reachability().markJellyfin(jellyfinBaseURL(h.jellyCfg()), false, err)
			pcOffline = true
		}
		var localDTOs []musicTrackDTO
		if _, tracks, err := music.ScanLocalFolder(localDir); err == nil {
			localDTOs = filterLocalTracksDTOs(tracks, qLower)
		}
		merged := mergeAndDedupeMusicTracks(jfDTOs, localDTOs)
		total := len(merged)
		if offset >= total {
			merged = []musicTrackDTO{}
		} else {
			end := offset + limit
			if end > total {
				end = total
			}
			merged = merged[offset:end]
		}
		writeJSON(w, http.StatusOK, map[string]any{"tracks": merged, "total": total, "pcOffline": pcOffline})
		return
	}

	out := []musicTrackDTO{}
	total := 0

	if wantJF {
		tracks, jfTotal, err := h.jellyClient().ListMusicTracks(r.Context(), h.jellyCfg(), q, limit, offset)
		if err == nil {
			total += jfTotal
			out = append(out, jellyfinTracksToDTOs(tracks)...)
		} else {
			h.reachability().markJellyfin(jellyfinBaseURL(h.jellyCfg()), false, err)
			pcOffline = true
		}
	}

	if wantLocal {
		_, tracks, err := music.ScanLocalFolder(localDir)
		if err == nil {
			filtered := filterLocalTracksDTOs(tracks, qLower)
			total += len(filtered)
			if offset < len(filtered) {
				end := offset + limit
				if end > len(filtered) {
					end = len(filtered)
				}
				out = append(out, filtered[offset:end]...)
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{"tracks": out, "total": total, "pcOffline": pcOffline})
}

func jellyfinTracksToDTOs(tracks []jellyfin.MusicTrack) []musicTrackDTO {
	out := make([]musicTrackDTO, 0, len(tracks))
	for _, t := range tracks {
		out = append(out, musicTrackDTO{
			ID:          t.ID,
			Source:      "jellyfin",
			Title:       t.Title,
			Artist:      t.Artist,
			Album:       t.Album,
			AlbumID:     t.AlbumID,
			TrackNumber: t.TrackNumber,
			DurationSec: t.DurationSec,
			StreamURL:   jellyfinAudioURL(t.ID),
			ArtworkURL:  jellyfinTrackArtURL(t, ""),
		})
	}
	return out
}

func localTracksToDTOs(tracks []music.LocalTrack) []musicTrackDTO {
	out := make([]musicTrackDTO, 0, len(tracks))
	for _, t := range tracks {
		out = append(out, musicTrackDTO{
			ID:          t.ID,
			Source:      "local",
			Title:       t.Title,
			Artist:      t.Artist,
			Album:       t.Album,
			TrackNumber: t.TrackNumber,
			DurationSec: t.DurationSec,
			StreamURL:   localAudioURL(t.ID),
		})
	}
	return out
}

func filterLocalTracksDTOs(tracks []music.LocalTrack, qLower string) []musicTrackDTO {
	out := make([]musicTrackDTO, 0, len(tracks))
	for _, t := range tracks {
		if qLower != "" &&
			!strings.Contains(strings.ToLower(t.Title), qLower) &&
			!strings.Contains(strings.ToLower(t.Artist), qLower) &&
			!strings.Contains(strings.ToLower(t.Album), qLower) {
			continue
		}
		out = append(out, musicTrackDTO{
			ID:          t.ID,
			Source:      "local",
			Title:       t.Title,
			Artist:      t.Artist,
			Album:       t.Album,
			TrackNumber: t.TrackNumber,
			DurationSec: t.DurationSec,
			StreamURL:   localAudioURL(t.ID),
		})
	}
	return out
}

func localAudioContentType(filename string) string {
	switch strings.ToLower(filepath.Ext(filename)) {
	case ".mp3":
		return "audio/mpeg"
	case ".m4a":
		return "audio/mp4"
	case ".flac":
		return "audio/flac"
	case ".ogg", ".opus":
		return "audio/ogg"
	case ".wav":
		return "audio/wav"
	default:
		return ""
	}
}

func (h *Handler) handleMusicLocalStream(w http.ResponseWriter, r *http.Request) {
	_, localDir := h.musicSourcesState()
	if localDir == "" {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	filePath, err := music.ResolveLocalFile(localDir, r.PathValue("id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	f, err := os.Open(filePath)
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	// Clear server WriteTimeout so long-lived mobile Safari <audio> streams
	// (which throttle TCP reads mid-track) are never aborted after 30s.
	clearWriteDeadline(w)
	if ct := localAudioContentType(stat.Name()); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	w.Header().Set("Cache-Control", "private, no-transform")
	http.ServeContent(w, r, stat.Name(), stat.ModTime(), f)
}
