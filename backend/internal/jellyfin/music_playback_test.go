package jellyfin

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPlaybackInfoAndMusicPlaylists(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/Users":
			w.Write([]byte(`[{"Id":"user-1","Name":"Madhan"}]`))
		case r.URL.Path == "/Items/ep99/PlaybackInfo":
			w.Write([]byte(`{
				"MediaSources": [{
					"Id": "ms-99",
					"Container": "mkv",
					"RunTimeTicks": 14400000000,
					"MediaStreams": [
						{"Index": 0, "Type": "Video", "Codec": "hevc"},
						{"Index": 1, "Type": "Audio", "Language": "jpn", "DisplayTitle": "Japanese Stereo", "Codec": "aac", "Channels": 2, "IsDefault": true},
						{"Index": 2, "Type": "Subtitle", "Language": "eng", "DisplayTitle": "English ASS", "Codec": "ass", "IsDefault": true}
					]
				}]
			}`))
		case r.URL.Path == "/Users/user-1/Items" && strings.Contains(r.URL.RawQuery, "IncludeItemTypes=Playlist"):
			w.Write([]byte(`{"Items":[
				{"Id":"pl-music","Name":"Anime OSTs","Type":"Playlist","MediaType":"Audio","ChildCount":12,"RunTimeTicks":24000000000,"ImageTags":{"Primary":"tag1"}},
				{"Id":"pl-video","Name":"Movies Night","Type":"Playlist","MediaType":"Video","ChildCount":3}
			]}`))
		case r.URL.Path == "/Playlists/pl-music/Items":
			w.Write([]byte(`{"Items":[
				{"Id":"tr-1","Name":"Idol","Type":"Audio","MediaType":"Audio","Artists":["YOASOBI"],"Album":"THE BOOK","AlbumId":"alb-1","IndexNumber":1,"RunTimeTicks":2130000000,"ImageTags":{"Primary":"t1"}},
				{"Id":"tr-2","Name":"AlbumArtOnly","Type":"Audio","MediaType":"Audio","Artists":["YOASOBI"],"Album":"THE BOOK","AlbumId":"alb-1","IndexNumber":2,"RunTimeTicks":1800000000,"AlbumPrimaryImageTag":"alb-tag"}
			]}`))
		case r.URL.Path == "/Items/Counts":
			w.Write([]byte(`{"MovieCount":12,"SeriesCount":18,"AlbumCount":20,"SongCount":250}`))
		case r.URL.Path == "/System/Info/Public":
			w.Write([]byte(`{"Id":"srv-1","ServerName":"LocalJF"}`))
		case r.URL.Path == "/Library/VirtualFolders":
			w.Write([]byte(`[{"Name":"Anime"},{"Name":"Movies"},{"Name":"Music"}]`))
		default:
			w.Write([]byte(`{"Items":[]}`))
		}
	}))
	defer srv.Close()

	c := NewClient()
	cfg := Config{InternalURL: srv.URL, APIKey: "secret-key"}

	res := c.TestConnection(context.Background(), cfg)
	if !res.OK || res.SeriesCount != 18 || res.MoviesCount != 12 || res.MusicPlaylistsCount != 1 || res.UserID != "user-1" {
		t.Fatalf("TestConnection = %+v", res)
	}

	info, err := c.GetPlaybackInfo(context.Background(), cfg, "ep99")
	if err != nil {
		t.Fatalf("GetPlaybackInfo: %v", err)
	}
	if info.MediaSourceID != "ms-99" || info.DurationSec != 1440 || len(info.AudioTracks) != 1 || len(info.SubtitleTracks) != 1 {
		t.Fatalf("unexpected playback info: %+v", info)
	}

	pls, err := c.ListMusicPlaylists(context.Background(), cfg)
	if err != nil || len(pls) != 1 || pls[0].ID != "pl-music" || pls[0].TrackCount != 12 || !pls[0].HasArtwork {
		t.Fatalf("ListMusicPlaylists = %+v, err=%v", pls, err)
	}

	tracks, err := c.GetPlaylistTracks(context.Background(), cfg, "pl-music")
	if err != nil || len(tracks) != 2 || tracks[0].Title != "Idol" || tracks[0].Artist != "YOASOBI" || tracks[0].DurationSec != 213 {
		t.Fatalf("GetPlaylistTracks = %+v, err=%v", tracks, err)
	}
	if !tracks[0].HasOwnArtwork || !tracks[0].HasArtwork {
		t.Fatalf("expected tr-1 to have own and primary artwork, got %+v", tracks[0])
	}
	if tracks[1].HasOwnArtwork || !tracks[1].HasArtwork {
		t.Fatalf("expected tr-2 to fall back to album artwork only, got %+v", tracks[1])
	}
}

func TestMatchItemWithAltTitles(t *testing.T) {
	entries := []EntryCandidate{
		{ID: "e1", Title: "Sousou no Frieren", AltTitles: []string{"Frieren: Beyond Journey's End"}},
	}
	got, ok := MatchItem(Item{Name: "Frieren Beyond Journey's End"}, entries)
	if !ok || got != "e1" {
		t.Fatalf("alt title match = %q, %v; want e1, true", got, ok)
	}
}

func TestListAllMusicTracksPaginates(t *testing.T) {
	pagesRequested := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/Users":
			_, _ = w.Write([]byte(`[{"Id":"user-1","Name":"Test"}]`))
		case "/Users/user-1/Items":
			pagesRequested++
			start := r.URL.Query().Get("StartIndex")
			var items []string
			if start == "0" {
				for i := 0; i < 200; i++ {
					items = append(items, `{"Id":"tr-p1","Name":"P1","Type":"Audio","MediaType":"Audio","ImageTags":{"Primary":"img1"}}`)
				}
			} else {
				for i := 0; i < 6; i++ {
					items = append(items, `{"Id":"tr-p2","Name":"P2","Type":"Audio","MediaType":"Audio","ImageTags":{"Primary":"img2"}}`)
				}
			}
			_, _ = w.Write([]byte(`{"Items":[` + strings.Join(items, ",") + `],"TotalRecordCount":206}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	c := NewClient()
	tracks, err := c.ListAllMusicTracks(context.Background(), Config{InternalURL: srv.URL, APIKey: "k"}, "", 5000)
	if err != nil {
		t.Fatalf("ListAllMusicTracks: %v", err)
	}
	if len(tracks) != 206 {
		t.Fatalf("got %d tracks, want 206", len(tracks))
	}
	if pagesRequested != 2 {
		t.Fatalf("pagesRequested = %d, want 2", pagesRequested)
	}
}
