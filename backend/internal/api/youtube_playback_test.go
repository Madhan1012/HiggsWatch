package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"higgswatch/internal/db"
	"higgswatch/internal/models"
	"higgswatch/internal/service"
	"higgswatch/internal/youtube"
)

const ytAPIFixturePage = `<html><script>var ytInitialData = {"contents":{"itemSectionRenderer":{"contents":[
{"lockupViewModel":{"contentId":"aaaaaaaaaaa","contentType":"LOCKUP_CONTENT_TYPE_VIDEO","metadata":{"lockupMetadataViewModel":{"title":{"content":"Show Episode 01"}}}}},
{"lockupViewModel":{"contentId":"bbbbbbbbbbb","contentType":"LOCKUP_CONTENT_TYPE_VIDEO","metadata":{"lockupMetadataViewModel":{"title":{"content":"Show Episode 02"}}}}}
]}}};</script></html>`

func setupYouTubeTestServer(t *testing.T) (*http.ServeMux, *service.Service) {
	t.Helper()
	ytSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(ytAPIFixturePage))
	}))
	t.Cleanup(ytSrv.Close)

	conn, err := db.Open(filepath.Join(t.TempDir(), "ytapi.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	svc := service.New(conn)
	mux := http.NewServeMux()
	New(svc, WithYouTubeClient(youtube.NewClient(youtube.Options{BaseURL: ytSrv.URL}))).Register(mux)
	return mux, svc
}

func decodeEntry(t *testing.T, rr *httptest.ResponseRecorder) models.MediaEntry {
	t.Helper()
	if rr.Code != http.StatusOK && rr.Code != http.StatusCreated {
		t.Fatalf("status=%d body=%s", rr.Code, rr.Body.String())
	}
	var e models.MediaEntry
	if err := json.Unmarshal(rr.Body.Bytes(), &e); err != nil {
		t.Fatalf("decode entry: %v body=%s", err, rr.Body.String())
	}
	return e
}

func TestYouTubeLinkSyncUnlinkAPIOnTempDB(t *testing.T) {
	mux, svc := setupYouTubeTestServer(t)

	// Create anime entry with a part at current=3 (progress must not move).
	rr := doJSON(t, mux, "POST", "/api/v1/media", map[string]any{
		"id": "ytshow", "title": "YT Show", "category": "anime",
		"subcategory": "Default", "sectionId": "anime-watching",
		"parts": []map[string]any{{"id": "ytpart1", "label": "Season 1", "current": 3, "total": 12, "order": 0}},
	})
	entry := decodeEntry(t, rr)
	if len(entry.Parts) != 1 || entry.Parts[0].Current != 3 {
		t.Fatalf("created entry=%+v", entry)
	}
	// Seed a Jellyfin episode mapping that YouTube sync must preserve.
	ctx, err := svc.GetPartContext("ytpart1")
	if err != nil {
		t.Fatalf("part ctx: %v", err)
	}
	_ = ctx
	if _, _, err := svc.LinkJellyfinItem(entry.ID, "jfseries1", []service.JellyfinSeasonEpisodes{{
		SeasonNum: 1, SeasonID: "jfseason1",
		Episodes: []models.PartEpisode{{EpisodeNum: 1, JellyfinEpisodeID: "jfep1"}},
	}}); err != nil {
		t.Fatalf("seed jellyfin: %v", err)
	}

	// Link via the short iOS share URL form.
	rr = doJSON(t, mux, "POST", "/api/v1/parts/ytpart1/youtube", map[string]any{
		"url": "https://youtube.com/playlist?list=PLTvwl-EW8KqM&si=vmLDsU3-PfXwUCyM",
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("link status=%d body=%s", rr.Code, rr.Body.String())
	}
	var link youTubeLinkResponse
	if err := json.Unmarshal(rr.Body.Bytes(), &link); err != nil {
		t.Fatalf("decode link: %v", err)
	}
	if link.PlaylistID != "PLTvwl-EW8KqM" || link.SyncedCount != 2 {
		t.Fatalf("link=%+v", link)
	}
	got := decodeEntry(t, doJSON(t, mux, "GET", "/api/v1/media/ytshow", nil))
	if got.Parts[0].Current != 3 {
		t.Errorf("current_ep moved: %v want 3", got.Parts[0].Current)
	}
	if got.Parts[0].YouTubePlaylistID != "PLTvwl-EW8KqM" {
		t.Errorf("playlist id=%q", got.Parts[0].YouTubePlaylistID)
	}
	found := false
	for _, ep := range got.Parts[0].Episodes {
		if ep.EpisodeNum == 1 {
			found = true
			if ep.YouTubeVideoID != "aaaaaaaaaaa" || ep.JellyfinEpisodeID != "jfep1" {
				t.Errorf("ep1=%+v jellyfin_episode_id must be preserved", ep)
			}
		}
	}
	if !found {
		t.Fatalf("ep1 missing in %+v", got.Parts[0].Episodes)
	}

	// Sync again: idempotent, still preserves Jellyfin + progress.
	rr = doJSON(t, mux, "POST", "/api/v1/parts/ytpart1/youtube/sync", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("sync status=%d body=%s", rr.Code, rr.Body.String())
	}
	got = decodeEntry(t, doJSON(t, mux, "GET", "/api/v1/media/ytshow", nil))
	if got.Parts[0].Current != 3 || got.Parts[0].Episodes[0].JellyfinEpisodeID != "jfep1" {
		t.Errorf("after sync=%+v", got.Parts[0])
	}

	// Unlink: YouTube fields cleared, Jellyfin row survives.
	rr = doJSON(t, mux, "DELETE", "/api/v1/parts/ytpart1/youtube", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("unlink status=%d body=%s", rr.Code, rr.Body.String())
	}
	got = decodeEntry(t, doJSON(t, mux, "GET", "/api/v1/media/ytshow", nil))
	if got.Parts[0].YouTubePlaylistID != "" {
		t.Errorf("playlist not cleared: %+v", got.Parts[0])
	}
	if len(got.Parts[0].Episodes) != 1 || got.Parts[0].Episodes[0].JellyfinEpisodeID != "jfep1" || got.Parts[0].Episodes[0].YouTubeVideoID != "" {
		t.Errorf("after unlink eps=%+v want only jellyfin ep1", got.Parts[0].Episodes)
	}
}

func TestMovieYouTubeVideoIDAndArtworkThumbnailRejection(t *testing.T) {
	mux, _ := setupYouTubeTestServer(t)

	// YouTube thumbnail hosts are rejected as artwork even via manual create.
	for _, tc := range []map[string]any{
		{"title": "BadCover", "category": "movie", "coverUrl": "https://i.ytimg.com/vi/abcdefghijk/maxresdefault.jpg"},
		{"title": "BadBanner", "category": "movie", "bannerUrl": "https://yt3.ggpht.com/ytc/example=s68"},
	} {
		rr := doJSON(t, mux, "POST", "/api/v1/media", tc)
		if rr.Code != http.StatusBadRequest {
			t.Errorf("thumbnail artwork %v: status=%d want 400 body=%s", tc, rr.Code, rr.Body.String())
		}
	}

	// Movie + standalone YouTube video ID save/clear via PATCH.
	rr := doJSON(t, mux, "POST", "/api/v1/media", map[string]any{
		"id": "ytmovie", "title": "YT Movie", "category": "movie",
		"subcategory": "Anime", "sectionId": "movie-to-watch",
	})
	movie := decodeEntry(t, rr)
	if movie.ID != "ytmovie" {
		t.Fatalf("movie=%+v", movie)
	}
	rr = doJSON(t, mux, "PATCH", "/api/v1/media/ytmovie", map[string]any{"youtubeVideoId": "abcdefghijk"})
	if rr.Code != http.StatusOK {
		t.Fatalf("patch youtubeVideoId status=%d body=%s", rr.Code, rr.Body.String())
	}
	got := decodeEntry(t, rr)
	if got.YouTubeVideoID != "abcdefghijk" {
		t.Errorf("youtubeVideoId=%q", got.YouTubeVideoID)
	}
	rr = doJSON(t, mux, "PATCH", "/api/v1/media/ytmovie", map[string]any{"youtubeVideoId": "not-valid!"})
	if rr.Code != http.StatusBadRequest {
		t.Errorf("invalid youtubeVideoId status=%d want 400", rr.Code)
	}
	rr = doJSON(t, mux, "PATCH", "/api/v1/media/ytmovie", map[string]any{"youtubeVideoId": ""})
	got = decodeEntry(t, rr)
	if got.YouTubeVideoID != "" {
		t.Errorf("clear youtubeVideoId=%q", got.YouTubeVideoID)
	}
}
