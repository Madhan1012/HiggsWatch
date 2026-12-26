package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"higgswatch/internal/db"
	"higgswatch/internal/service"
)

func TestMusicLocalPlaylistsAndRangeServe(t *testing.T) {
	musicRoot := t.TempDir()
	sub := filepath.Join(musicRoot, "Chill Mix")
	if err := os.MkdirAll(sub, 0o700); err != nil {
		t.Fatal(err)
	}
	payload := []byte("0123456789ABCDEF")
	if err := os.WriteFile(filepath.Join(sub, "01 - TrackOne.mp3"), payload, 0o600); err != nil {
		t.Fatal(err)
	}

	conn, err := db.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	svc := service.New(conn)
	on := true
	off := false
	if _, err := svc.UpdatePreferences(service.UpdatePreferencesInput{
		MusicEnabled:         &on,
		MusicJellyfinEnabled: &off,
		MusicLocalEnabled:    &on,
		MusicLocalDir:        &musicRoot,
	}); err != nil {
		t.Fatal(err)
	}

	h := New(svc)
	mux := http.NewServeMux()
	h.Register(mux)

	// 1. Playlists endpoint lists local folder as playlist.
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/music/playlists", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("playlists status=%d body=%s", rec.Code, rec.Body.String())
	}
	var plResp struct {
		Playlists []musicPlaylistDTO `json:"playlists"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &plResp); err != nil {
		t.Fatal(err)
	}
	if len(plResp.Playlists) != 1 || plResp.Playlists[0].Source != "local" || plResp.Playlists[0].Name != "Chill Mix" {
		t.Fatalf("unexpected playlists: %+v", plResp.Playlists)
	}

	// 2. Playlist tracks returns stream URL.
	recTr := httptest.NewRecorder()
	mux.ServeHTTP(recTr, httptest.NewRequest(http.MethodGet, "/api/v1/music/playlists/local/"+plResp.Playlists[0].ID, nil))
	if recTr.Code != http.StatusOK {
		t.Fatalf("tracks status=%d", recTr.Code)
	}
	var trResp struct {
		Tracks []musicTrackDTO `json:"tracks"`
	}
	if err := json.Unmarshal(recTr.Body.Bytes(), &trResp); err != nil {
		t.Fatal(err)
	}
	if len(trResp.Tracks) != 1 || trResp.Tracks[0].Title != "TrackOne" {
		t.Fatalf("unexpected tracks: %+v", trResp.Tracks)
	}

	// 3. Stream endpoint supports HTTP Range (206 Partial Content).
	recStream := httptest.NewRecorder()
	reqStream := httptest.NewRequest(http.MethodGet, trResp.Tracks[0].StreamURL, nil)
	reqStream.Header.Set("Range", "bytes=0-3")
	mux.ServeHTTP(recStream, reqStream)
	if recStream.Code != http.StatusPartialContent || recStream.Body.String() != "0123" {
		t.Fatalf("range stream status=%d body=%q", recStream.Code, recStream.Body.String())
	}
}
