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

func TestMusicDedupeTracksAndPlaylists(t *testing.T) {
	// Helper to build a minimal valid ID3v2.3 + Xing MP3.
	makeMP3 := func(title, artist, album string, sec int) []byte {
		var frames []byte
		add := func(id, val string) {
			if val == "" {
				return
			}
			p := append([]byte{3}, []byte(val)...)
			sz := len(p)
			frames = append(frames, id...)
			frames = append(frames, byte(sz>>24), byte(sz>>16), byte(sz>>8), byte(sz), 0, 0)
			frames = append(frames, p...)
		}
		add("TIT2", title)
		add("TPE1", artist)
		add("TALB", album)
		sz := len(frames)
		out := []byte{'I', 'D', '3', 3, 0, 0, byte((sz >> 21) & 0x7F), byte((sz >> 14) & 0x7F), byte((sz >> 7) & 0x7F), byte(sz & 0x7F)}
		out = append(out, frames...)
		f1 := make([]byte, 417)
		f1[0], f1[1], f1[2], f1[3] = 0xFF, 0xFB, 0x90, 0x00
		copy(f1[36:40], "Xing")
		f1[43] = 1
		fc := uint32(float64(sec)*44100.0/1152.0 + 0.5)
		f1[44], f1[45], f1[46], f1[47] = byte(fc>>24), byte(fc>>16), byte(fc>>8), byte(fc)
		f2 := make([]byte, 417)
		copy(f2[0:4], f1[0:4])
		out = append(out, f1...)
		out = append(out, f2...)
		return out
	}

	musicRoot := t.TempDir()
	sub := filepath.Join(musicRoot, "Ado")
	if err := os.MkdirAll(sub, 0o700); err != nil {
		t.Fatal(err)
	}
	// 1. Exact duplicate (normalized punctuation/case, 1s duration diff <= 2s).
	if err := os.WriteFile(filepath.Join(sub, "controversy.mp3"), makeMP3("I’m a Controversy", "Ado", "Zanmu", 205), 0o600); err != nil {
		t.Fatal(err)
	}
	// 2. Duration differs by 10s (> 2s) -> unsure, must show BOTH.
	if err := os.WriteFile(filepath.Join(sub, "live.mp3"), makeMP3("Show", "Ado", "Zanmu", 210), 0o600); err != nil {
		t.Fatal(err)
	}
	// 3. Unsure local track (no ID3 tags / no duration) -> must show BOTH.
	if err := os.WriteFile(filepath.Join(sub, "Untagged.mp3"), []byte("FAKE_BYTES"), 0o600); err != nil {
		t.Fatal(err)
	}
	// 4. Local-only track.
	if err := os.WriteFile(filepath.Join(sub, "localonly.mp3"), makeMP3("Local Exclusive", "Indie", "Mix", 150), 0o600); err != nil {
		t.Fatal(err)
	}

	// RunTimeTicks = seconds * 10,000,000
	itemsJSON := `{"Items":[
		{"Id":"jf-dup","Name":"I'm a Controversy!","Type":"Audio","MediaType":"Audio","Artists":["ado"],"Album":"Zanmu","AlbumId":"alb-1","IndexNumber":1,"RunTimeTicks":2060000000,"ImageTags":{"Primary":"img-dup"}},
		{"Id":"jf-diffdur","Name":"Show","Type":"Audio","MediaType":"Audio","Artists":["Ado"],"Album":"Zanmu","AlbumId":"alb-1","IndexNumber":2,"RunTimeTicks":2000000000,"ImageTags":{"Primary":"img-show"}},
		{"Id":"jf-untagged","Name":"Untagged","Type":"Audio","MediaType":"Audio","Artists":["Ado"],"Album":"Zanmu","AlbumId":"alb-1","IndexNumber":3,"RunTimeTicks":1800000000,"ImageTags":{"Primary":"img-u"}},
		{"Id":"jf-only","Name":"Jellyfin Exclusive","Type":"Audio","MediaType":"Audio","Artists":["Ado"],"Album":"Zanmu","AlbumId":"alb-1","IndexNumber":4,"RunTimeTicks":1900000000,"ImageTags":{"Primary":"img-only"}}
	],"TotalRecordCount":4}`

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
		MusicLocalEnabled:    &on,
		MusicLocalDir:        &musicRoot,
	}); err != nil {
		t.Fatal(err)
	}

	h := New(svc)
	mux := http.NewServeMux()
	h.Register(mux)

	// 1. All Tracks: 4 JF + 4 local - 1 deduped = 7 tracks.
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/music/tracks?source=all", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("tracks status=%d body=%s", rec.Code, rec.Body.String())
	}
	var trResp struct {
		Total  int             `json:"total"`
		Tracks []musicTrackDTO `json:"tracks"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &trResp); err != nil {
		t.Fatal(err)
	}
	if trResp.Total != 7 || len(trResp.Tracks) != 7 {
		t.Fatalf("got total=%d len=%d, want 7; tracks=%+v", trResp.Total, len(trResp.Tracks), trResp.Tracks)
	}

	var controversy []musicTrackDTO
	var shows []musicTrackDTO
	for _, tr := range trResp.Tracks {
		if strings.Contains(strings.ToLower(tr.Title), "controversy") {
			controversy = append(controversy, tr)
		}
		if tr.Title == "Show" {
			shows = append(shows, tr)
		}
	}
	if len(controversy) != 1 {
		t.Fatalf("expected 1 deduped Controversy track, got %d: %+v", len(controversy), controversy)
	}
	if controversy[0].Source != "local" || !strings.HasPrefix(controversy[0].StreamURL, "/api/v1/music/local/stream/") {
		t.Fatalf("deduped track must play local copy: %+v", controversy[0])
	}
	if controversy[0].ArtworkURL != "/api/v1/jellyfin/music/image/jf-dup" {
		t.Fatalf("deduped track must keep Jellyfin artwork, got %q", controversy[0].ArtworkURL)
	}
	if len(shows) != 2 {
		t.Fatalf("expected 2 Show tracks (duration diff > 2s), got %d: %+v", len(shows), shows)
	}

	// 2. Jellyfin playlist resolves duplicate to local copy + keeps Jellyfin artwork.
	recPL := httptest.NewRecorder()
	mux.ServeHTTP(recPL, httptest.NewRequest(http.MethodGet, "/api/v1/music/playlists/jellyfin/pl-1", nil))
	if recPL.Code != http.StatusOK {
		t.Fatalf("playlist status=%d body=%s", recPL.Code, recPL.Body.String())
	}
	var plResp struct {
		Tracks []musicTrackDTO `json:"tracks"`
	}
	if err := json.Unmarshal(recPL.Body.Bytes(), &plResp); err != nil {
		t.Fatal(err)
	}
	if len(plResp.Tracks) != 4 {
		t.Fatalf("playlist tracks len=%d, want 4", len(plResp.Tracks))
	}
	if plResp.Tracks[0].Source != "local" || plResp.Tracks[0].ArtworkURL != "/api/v1/jellyfin/music/image/jf-dup" {
		t.Fatalf("playlist track[0] should resolve to local with JF artwork: %+v", plResp.Tracks[0])
	}
	if plResp.Tracks[1].Source != "jellyfin" {
		t.Fatalf("playlist track[1] (duration diff >2s) should remain jellyfin: %+v", plResp.Tracks[1])
	}

	// 3. Local playlist enriches matched local track with Jellyfin artwork.
	recList := httptest.NewRecorder()
	mux.ServeHTTP(recList, httptest.NewRequest(http.MethodGet, "/api/v1/music/playlists?source=local", nil))
	var listResp struct {
		Playlists []musicPlaylistDTO `json:"playlists"`
	}
	if err := json.Unmarshal(recList.Body.Bytes(), &listResp); err != nil {
		t.Fatal(err)
	}
	if len(listResp.Playlists) != 1 {
		t.Fatalf("expected 1 local playlist, got %+v", listResp.Playlists)
	}
	recLocalPL := httptest.NewRecorder()
	mux.ServeHTTP(recLocalPL, httptest.NewRequest(http.MethodGet, "/api/v1/music/playlists/local/"+listResp.Playlists[0].ID, nil))
	var localPLResp struct {
		Tracks []musicTrackDTO `json:"tracks"`
	}
	if err := json.Unmarshal(recLocalPL.Body.Bytes(), &localPLResp); err != nil {
		t.Fatal(err)
	}
	foundEnriched := false
	for _, tr := range localPLResp.Tracks {
		if strings.Contains(strings.ToLower(tr.Title), "controversy") {
			if tr.Source == "local" && tr.ArtworkURL == "/api/v1/jellyfin/music/image/jf-dup" {
				foundEnriched = true
			}
		}
	}
	if !foundEnriched {
		t.Fatalf("expected local playlist track to be enriched with Jellyfin artwork: %+v", localPLResp.Tracks)
	}
}

func TestMusicLocalStreamRangeHeadersAndMimeTypes(t *testing.T) {
	musicRoot := t.TempDir()
	sub := filepath.Join(musicRoot, "Formats")
	if err := os.MkdirAll(sub, 0o700); err != nil {
		t.Fatal(err)
	}

	payload := make([]byte, 2048)
	for i := range payload {
		payload[i] = byte(i % 251)
	}

	cases := []struct {
		filename string
		wantCT   string
	}{
		{"01 - Sample.mp3", "audio/mpeg"},
		{"02 - Sample.m4a", "audio/mp4"},
		{"03 - Sample.flac", "audio/flac"},
		{"04 - Sample.ogg", "audio/ogg"},
		{"05 - Sample.opus", "audio/ogg"},
		{"06 - Sample.wav", "audio/wav"},
	}
	for _, tc := range cases {
		if err := os.WriteFile(filepath.Join(sub, tc.filename), payload, 0o600); err != nil {
			t.Fatal(err)
		}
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

	recTr := httptest.NewRecorder()
	mux.ServeHTTP(recTr, httptest.NewRequest(http.MethodGet, "/api/v1/music/tracks?source=local&limit=20", nil))
	if recTr.Code != http.StatusOK {
		t.Fatalf("tracks status=%d", recTr.Code)
	}
	var trResp struct {
		Tracks []musicTrackDTO `json:"tracks"`
	}
	if err := json.Unmarshal(recTr.Body.Bytes(), &trResp); err != nil {
		t.Fatal(err)
	}
	if len(trResp.Tracks) != len(cases) {
		t.Fatalf("got %d tracks, want %d", len(trResp.Tracks), len(cases))
	}

	for i, tc := range cases {
		t.Run(tc.filename, func(t *testing.T) {
			streamURL := trResp.Tracks[i].StreamURL

			// iOS Safari 2-byte initial probe: Range: bytes=0-1
			recProbe := httptest.NewRecorder()
			reqProbe := httptest.NewRequest(http.MethodGet, streamURL, nil)
			reqProbe.Header.Set("Range", "bytes=0-1")
			mux.ServeHTTP(recProbe, reqProbe)
			if recProbe.Code != http.StatusPartialContent {
				t.Fatalf("probe status=%d, want 206", recProbe.Code)
			}
			if got := recProbe.Header().Get("Accept-Ranges"); got != "bytes" {
				t.Fatalf("Accept-Ranges=%q, want bytes", got)
			}
			if got := recProbe.Header().Get("Content-Range"); got != "bytes 0-1/2048" {
				t.Fatalf("Content-Range=%q, want bytes 0-1/2048", got)
			}
			if got := recProbe.Header().Get("Content-Length"); got != "2" {
				t.Fatalf("Content-Length=%q, want 2", got)
			}
			if got := recProbe.Header().Get("Content-Type"); got != tc.wantCT {
				t.Fatalf("Content-Type=%q, want %q", got, tc.wantCT)
			}
			if got := recProbe.Header().Get("Cache-Control"); !strings.Contains(got, "no-transform") {
				t.Fatalf("Cache-Control=%q, want no-transform", got)
			}

			// Standard 1 KiB range: Range: bytes=0-1023
			recRange := httptest.NewRecorder()
			reqRange := httptest.NewRequest(http.MethodGet, streamURL, nil)
			reqRange.Header.Set("Range", "bytes=0-1023")
			mux.ServeHTTP(recRange, reqRange)
			if recRange.Code != http.StatusPartialContent || recRange.Body.Len() != 1024 {
				t.Fatalf("1KiB range status=%d len=%d", recRange.Code, recRange.Body.Len())
			}
			if got := recRange.Header().Get("Content-Range"); got != "bytes 0-1023/2048" {
				t.Fatalf("Content-Range=%q, want bytes 0-1023/2048", got)
			}
		})
	}
}
