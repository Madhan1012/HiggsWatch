package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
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

func TestMusicJellyfinTracksPreferOwnArtwork(t *testing.T) {
	itemsJSON := `{"Items":[
		{"Id":"tr-own","Name":"Song With Own Cover","Type":"Audio","MediaType":"Audio","Artists":["A"],"Album":"Shared Folder","AlbumId":"alb-shared","IndexNumber":1,"RunTimeTicks":1000000000,"ImageTags":{"Primary":"img-own"},"AlbumPrimaryImageTag":"img-album"},
		{"Id":"tr-album","Name":"Song Without Own Cover","Type":"Audio","MediaType":"Audio","Artists":["B"],"Album":"Shared Folder","AlbumId":"alb-shared","IndexNumber":2,"RunTimeTicks":1000000000,"AlbumPrimaryImageTag":"img-album"},
		{"Id":"tr-none","Name":"Song Without Any Cover","Type":"Audio","MediaType":"Audio","Artists":["C"],"Album":"No Cover","AlbumId":"alb-none","IndexNumber":3,"RunTimeTicks":1000000000}
	],"TotalRecordCount":3}`

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/Users":
			w.Write([]byte(`[{"Id":"user-1","Name":"Test"}]`))
		case r.URL.Path == "/Playlists/pl-1/Items":
			w.Write([]byte(itemsJSON))
		case r.URL.Path == "/Users/user-1/Items" && strings.Contains(r.URL.RawQuery, "IncludeItemTypes=Audio"):
			w.Write([]byte(itemsJSON))
		default:
			w.Write([]byte(`{"Items":[]}`))
		}
	}))
	defer upstream.Close()

	conn, err := db.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	svc := service.New(conn)

	on := true
	off := false
	urlStr := upstream.URL
	apiKey := "test-key"
	if _, err := svc.UpdateJellyfinConfig(service.JellyfinConfigPatch{
		Enabled:     &on,
		InternalURL: &urlStr,
		APIKey:      &apiKey,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpdatePreferences(service.UpdatePreferencesInput{
		MusicEnabled:         &on,
		MusicJellyfinEnabled: &on,
		MusicLocalEnabled:    &off,
	}); err != nil {
		t.Fatal(err)
	}

	h := New(svc)
	mux := http.NewServeMux()
	h.Register(mux)

	cases := []struct {
		name     string
		path     string
		wantNone string
	}{
		{name: "playlist tracks", path: "/api/v1/music/playlists/jellyfin/pl-1", wantNone: ""},
		{name: "album tracks", path: "/api/v1/music/albums/jellyfin/alb-shared", wantNone: "/api/v1/jellyfin/music/image/alb-none"},
		{name: "artist tracks", path: "/api/v1/music/artists/jellyfin/art-1", wantNone: ""},
		{name: "all tracks", path: "/api/v1/music/tracks?source=jellyfin", wantNone: ""},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, tc.path, nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("%s status=%d body=%s", tc.path, rec.Code, rec.Body.String())
			}
			var resp struct {
				Tracks []musicTrackDTO `json:"tracks"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				t.Fatal(err)
			}
			if len(resp.Tracks) != 3 {
				t.Fatalf("got %d tracks, want 3", len(resp.Tracks))
			}
			if got := resp.Tracks[0].ArtworkURL; got != "/api/v1/jellyfin/music/image/tr-own" {
				t.Fatalf("tr-own artworkUrl = %q, want /api/v1/jellyfin/music/image/tr-own", got)
			}
			if got := resp.Tracks[1].ArtworkURL; got != "/api/v1/jellyfin/music/image/alb-shared" {
				t.Fatalf("tr-album artworkUrl = %q, want /api/v1/jellyfin/music/image/alb-shared", got)
			}
			if got := resp.Tracks[2].ArtworkURL; got != tc.wantNone {
				t.Fatalf("tr-none artworkUrl = %q, want %q", got, tc.wantNone)
			}
		})
	}
}
