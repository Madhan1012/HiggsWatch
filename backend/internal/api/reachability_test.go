package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"higgswatch/internal/db"
	"higgswatch/internal/models"
	"higgswatch/internal/service"
)

func TestUpstreamReachabilityCacheOfflineFallbackAndRecovery(t *testing.T) {
	var jfUp atomic.Bool
	var jfProbes atomic.Int32
	jfUp.Store(false)

	jfSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/System/Info/Public" {
			jfProbes.Add(1)
			if !jfUp.Load() {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			_, _ = w.Write([]byte(`{"ServerName":"PC"}`))
			return
		}
		if !jfUp.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		switch r.URL.Path {
		case "/Users":
			_, _ = w.Write([]byte(`[{"Id":"u1","Name":"User"}]`))
		case "/Users/u1/Items":
			_, _ = w.Write([]byte(`{"Items":[{"Id":"jf-1","Name":"Remote Track","Type":"Audio","MediaType":"Audio","Artists":["Artist"],"Album":"Alb","RunTimeTicks":1200000000,"ImageTags":{"Primary":"p1"}}],"TotalRecordCount":1}`))
		default:
			w.WriteHeader(http.StatusOK)
		}
	}))
	defer jfSrv.Close()

	var swUp atomic.Bool
	var swProbes atomic.Int32
	swUp.Store(false)

	swSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			swProbes.Add(1)
		}
		if !swUp.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer swSrv.Close()

	musicRoot := t.TempDir()
	sub := filepath.Join(musicRoot, "LocalMix")
	if err := os.MkdirAll(sub, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sub, "01 - LocalSong.mp3"), []byte("FAKE_MP3"), 0o600); err != nil {
		t.Fatal(err)
	}

	conn, err := db.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	svc := service.New(conn)

	on := true
	jfURL := jfSrv.URL
	jfKey := "secret"
	if _, err := svc.UpdateJellyfinConfig(service.JellyfinConfigPatch{
		Enabled:     &on,
		InternalURL: &jfURL,
		APIKey:      &jfKey,
	}); err != nil {
		t.Fatal(err)
	}
	swURL := swSrv.URL
	if _, err := svc.UpdateSuwayomiConfig(service.SuwayomiConfigPatch{
		Enabled: &on,
		URL:     &swURL,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpdatePreferences(service.UpdatePreferencesInput{
		MusicEnabled:         &on,
		MusicJellyfinEnabled: &on,
		MusicLocalEnabled:    &on,
		MusicLocalDir:        &musicRoot,
	}); err != nil {
		t.Fatal(err)
	}

	// Create a manga entry with a Suwayomi link, cached chapters, and reading progress.
	totalChaps := 10
	mangaEntry, err := svc.CreateMedia(service.CreateMediaInput{
		Title:    "Test Manga",
		Category: models.CategoryManga,
		CoverURL: "https://example.com/stored-cover.jpg",
		Parts: []models.MediaPart{
			{Label: "Main", Current: 5, Total: &totalChaps},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	partID := mangaEntry.Parts[0].ID
	if _, _, err := svc.LinkPartSuwayomi(partID, 42, "/manga/42", []models.PartChapter{
		{ChapterID: 101, ChapterNum: 1, Title: "Ch 1", PageCount: 20},
		{ChapterID: 102, ChapterNum: 2, Title: "Ch 2", PageCount: 18},
	}); err != nil {
		t.Fatal(err)
	}

	now := time.Date(2026, 12, 31, 18, 0, 0, 0, time.UTC)
	h := New(svc)
	h.reachability().nowFunc = func() time.Time { return now }

	mux := http.NewServeMux()
	h.Register(mux)

	// 1. Offline status is detected and cached for 30s.
	rec1 := httptest.NewRecorder()
	mux.ServeHTTP(rec1, httptest.NewRequest(http.MethodGet, "/api/v1/upstream/status", nil))
	if rec1.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec1.Code, rec1.Body.String())
	}
	var st1 UpstreamStatusResponse
	if err := json.Unmarshal(rec1.Body.Bytes(), &st1); err != nil {
		t.Fatal(err)
	}
	if !st1.Jellyfin.Configured || st1.Jellyfin.Reachable {
		t.Fatalf("expected Jellyfin configured+unreachable, got %+v", st1.Jellyfin)
	}
	if !st1.Suwayomi.Configured || st1.Suwayomi.Reachable {
		t.Fatalf("expected Suwayomi configured+unreachable, got %+v", st1.Suwayomi)
	}
	if jfProbes.Load() != 1 || swProbes.Load() != 1 {
		t.Fatalf("expected 1 probe each, got jf=%d sw=%d", jfProbes.Load(), swProbes.Load())
	}

	// Second call 10s later must use cached reachability (no new probes).
	now = now.Add(10 * time.Second)
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "/api/v1/upstream/status", nil))
	if jfProbes.Load() != 1 || swProbes.Load() != 1 {
		t.Fatalf("expected cached result within 30s TTL, got jf=%d sw=%d", jfProbes.Load(), swProbes.Load())
	}

	// 2. Music tracks & playlists immediately fall back to local music with pcOffline=true.
	recTr := httptest.NewRecorder()
	mux.ServeHTTP(recTr, httptest.NewRequest(http.MethodGet, "/api/v1/music/tracks?source=all", nil))
	var trResp struct {
		Tracks    []musicTrackDTO `json:"tracks"`
		PCOffline bool            `json:"pcOffline"`
	}
	if err := json.Unmarshal(recTr.Body.Bytes(), &trResp); err != nil {
		t.Fatal(err)
	}
	if !trResp.PCOffline || len(trResp.Tracks) != 1 || trResp.Tracks[0].Source != "local" {
		t.Fatalf("expected immediate local fallback with pcOffline=true, got %+v", trResp)
	}

	recPL := httptest.NewRecorder()
	mux.ServeHTTP(recPL, httptest.NewRequest(http.MethodGet, "/api/v1/music/playlists?source=all", nil))
	var plResp struct {
		Playlists []musicPlaylistDTO `json:"playlists"`
		PCOffline bool               `json:"pcOffline"`
	}
	if err := json.Unmarshal(recPL.Body.Bytes(), &plResp); err != nil {
		t.Fatal(err)
	}
	if !plResp.PCOffline || len(plResp.Playlists) != 1 || plResp.Playlists[0].Source != "local" {
		t.Fatalf("expected local playlist fallback with pcOffline=true, got %+v", plResp)
	}

	// 3. Suwayomi cover & chapter pages fail fast with 503 + Cache-Control: no-store.
	recCov := httptest.NewRecorder()
	mux.ServeHTTP(recCov, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/manga/42/cover", nil))
	if recCov.Code != http.StatusServiceUnavailable || recCov.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("cover offline status=%d cc=%q", recCov.Code, recCov.Header().Get("Cache-Control"))
	}
	recPages := httptest.NewRecorder()
	mux.ServeHTTP(recPages, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/chapters/101/pages", nil))
	if recPages.Code != http.StatusServiceUnavailable {
		t.Fatalf("chapter pages offline status=%d", recPages.Code)
	}

	// 4. Links, chapters, and reading progress must NEVER be deleted while offline.
	reloaded, err := svc.GetMedia(mangaEntry.ID)
	if err != nil {
		t.Fatal(err)
	}
	if reloaded.Parts[0].SuwayomiLink == nil || reloaded.Parts[0].SuwayomiLink.MangaID != 42 {
		t.Fatalf("suwayomi link lost while offline: %+v", reloaded.Parts[0])
	}
	if reloaded.Parts[0].Current != 5 {
		t.Fatalf("reading progress lost while offline: got %v, want 5", reloaded.Parts[0].Current)
	}
	chaps, err := svc.ListPartChapters(partID)
	if err != nil || len(chaps) != 2 {
		t.Fatalf("chapters lost while offline: len=%d err=%v", len(chaps), err)
	}

	// 5. Recovery without restart after 30s TTL expires.
	jfUp.Store(true)
	swUp.Store(true)
	now = now.Add(25 * time.Second) // total 35s > 30s TTL

	rec3 := httptest.NewRecorder()
	mux.ServeHTTP(rec3, httptest.NewRequest(http.MethodGet, "/api/v1/upstream/status", nil))
	var st3 UpstreamStatusResponse
	if err := json.Unmarshal(rec3.Body.Bytes(), &st3); err != nil {
		t.Fatal(err)
	}
	if !st3.Jellyfin.Reachable || !st3.Suwayomi.Reachable {
		t.Fatalf("expected recovery after 30s TTL, got %+v", st3)
	}

	// Music tracks now include both remote Jellyfin and local tracks again.
	recTr2 := httptest.NewRecorder()
	mux.ServeHTTP(recTr2, httptest.NewRequest(http.MethodGet, "/api/v1/music/tracks?source=all", nil))
	var trResp2 struct {
		Tracks    []musicTrackDTO `json:"tracks"`
		PCOffline bool            `json:"pcOffline"`
	}
	if err := json.Unmarshal(recTr2.Body.Bytes(), &trResp2); err != nil {
		t.Fatal(err)
	}
	if trResp2.PCOffline || len(trResp2.Tracks) != 2 {
		t.Fatalf("expected recovered 2 tracks with pcOffline=false, got %+v", trResp2)
	}
}
