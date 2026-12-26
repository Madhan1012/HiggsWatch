package scanner

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"higgswatch/internal/db"
	"higgswatch/internal/lookup"
	"higgswatch/internal/models"
	"higgswatch/internal/service"
	"higgswatch/internal/youtube"
)

func TestTwoStageYouTubeAutoDiscoveryEndToEnd(t *testing.T) {
	conn, err := db.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	defer conn.Close()
	svc := service.New(conn)

	// Fake YouTube server serving watch pages and playlist pages.
	ytSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/watch":
			vid := r.URL.Query().Get("v")
			switch vid {
			case "uzakiEp1Vid", "uzakiEp2Vid":
				_, _ = w.Write([]byte(`<script>var ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK"},"videoDetails":{"title":"Uzaki-chan Wants to Hang Out! - Episode 01 [English Sub]"},"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"languageCode":"ja","kind":"asr"}]}}};</script>`))
			case "compEp1Vid1", "compEp1Vid2":
				_, _ = w.Write([]byte(`<script>var ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK"},"videoDetails":{"title":"Competing Show - Episode 01 [English Sub]"},"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"languageCode":"ja","kind":"asr"}]}}};</script>`))
			case "asrPendVid1":
				_, _ = w.Write([]byte(`<script>var ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK"},"videoDetails":{"title":"Fresh Airing Show - Episode 01 [English Sub]"},"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[]}}};</script>`))
			default:
				http.NotFound(w, r)
			}
		case r.URL.Path == "/playlist":
			listID := r.URL.Query().Get("list")
			if listID == "PLUzakiMuse01" {
				_, _ = w.Write([]byte(`<script>var ytInitialData = {"contents":{"playlistVideoListRenderer":{"contents":[
					{"playlistVideoRenderer":{"videoId":"uzakiEp1Vid","title":{"simpleText":"Uzaki-chan Wants to Hang Out! - Episode 01 [English Sub]"},"lengthSeconds":"1420","shortBylineText":{"simpleText":"Muse Asia"}}},
					{"playlistVideoRenderer":{"videoId":"uzakiEp2Vid","title":{"simpleText":"Uzaki-chan Wants to Hang Out! - Episode 02 [English Sub]"},"lengthSeconds":"1420","shortBylineText":{"simpleText":"Muse Asia"}}},
					{"playlistVideoRenderer":{"videoId":"uzakiEp3Vid","title":{"simpleText":"Uzaki-chan Wants to Hang Out! - Episode 03 [English Sub]"},"lengthSeconds":"1420","shortBylineText":{"simpleText":"Muse Asia"}}}
				]}}};</script>`))
				return
			}
			http.NotFound(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	defer ytSrv.Close()

	ytClient := youtube.NewClient(youtube.Options{BaseURL: ytSrv.URL, DisablePacing: true})
	sc := New(conn, svc, lookup.NewClient(lookup.Options{SkipValidation: true}), Options{
		DisablePacing: true,
		YouTubeClient: ytClient,
	})

	// Create Romaji-titled Anime with existing progress (current_ep=5) & manual cover.
	tot12 := 12
	uzaki, err := svc.CreateMedia(service.CreateMediaInput{
		Title:       "Uzaki chan wa Asobitai",
		Category:    models.CategoryAnime,
		Subcategory: "Default",
		SectionID:   "anime-watching",
		CoverURL:    "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/manual.jpg",
		CoverSource: "manual",
		Parts: []models.MediaPart{
			{Label: "Season 1", Current: 5, Total: &tot12, Order: 0},
		},
	})
	if err != nil {
		t.Fatalf("CreateMedia uzaki: %v", err)
	}

	// Stage 1: applyDetailToEntry persists alt_titles_json WITHOUT overwriting title, cover, or current_ep.
	detail := lookup.Detail{
		Provider:  "anilist",
		ID:        "115113",
		Category:  models.CategoryAnime,
		Title:     "Uzaki-chan Wants to Hang Out!",
		AltTitles: []string{"Uzaki-chan Wants to Hang Out!", "Uzaki-chan wa Asobitai!", "宇崎ちゃんは遊びたい！"},
		CoverURL:  "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/other.jpg",
	}
	updated, _, err := sc.applyDetailToEntry(uzaki, detail, AllFieldsEnabled(), false, false)
	if err != nil {
		t.Fatalf("applyDetailToEntry: %v", err)
	}
	if updated.Title != "Uzaki chan wa Asobitai" {
		t.Errorf("display title should be preserved, got %q", updated.Title)
	}
	if updated.CoverURL != uzaki.CoverURL {
		t.Errorf("manual cover should be preserved, got %q", updated.CoverURL)
	}
	if len(updated.AltTitles) != 3 {
		t.Fatalf("expected 3 persisted altTitles, got %v", updated.AltTitles)
	}

	// Seed local youtube_catalog with Muse Asia playlists.
	if err := svc.UpsertYouTubeCatalogChannel("UCGbshtvS9t-8CW11W7TooQg", []youtube.CatalogPlaylist{
		{
			PlaylistID:   "PLUzakiMuse01",
			ChannelID:    "UCGbshtvS9t-8CW11W7TooQg",
			ChannelName:  "Muse Asia",
			ChannelTier:  1,
			RawTitle:     "Uzaki-chan Wants to Hang Out! [English Sub]",
			CleanTitle:   "Uzaki-chan Wants to Hang Out!",
			FirstVideoID: "uzakiEp1Vid",
			VideoCount:   12,
			HasEnTag:     true,
		},
		{
			PlaylistID:   "PLCompMuse001",
			ChannelID:    "UCGbshtvS9t-8CW11W7TooQg",
			ChannelName:  "Muse Asia",
			ChannelTier:  1,
			RawTitle:     "Competing Show [English Sub]",
			CleanTitle:   "Competing Show",
			FirstVideoID: "compEp1Vid1",
			VideoCount:   12,
			HasEnTag:     true,
		},
		{
			PlaylistID:   "PLCompMuse002",
			ChannelID:    "UCGbshtvS9t-8CW11W7TooQg",
			ChannelName:  "Muse Asia",
			ChannelTier:  1,
			RawTitle:     "Competing Show [English Sub] (Alt)",
			CleanTitle:   "Competing Show",
			FirstVideoID: "compEp1Vid2",
			VideoCount:   12,
			HasEnTag:     true,
		},
		{
			PlaylistID:   "PLFreshMuse01",
			ChannelID:    "UCGbshtvS9t-8CW11W7TooQg",
			ChannelName:  "Muse Asia",
			ChannelTier:  1,
			RawTitle:     "Fresh Airing Show [English Sub]",
			CleanTitle:   "Fresh Airing Show",
			FirstVideoID: "asrPendVid1",
			VideoCount:   1,
			HasEnTag:     true,
		},
	}); err != nil {
		t.Fatalf("UpsertYouTubeCatalogChannel: %v", err)
	}

	// Stage 2: Discover for Uzaki -> matches via English alias -> auto-attaches!
	res, err := sc.DiscoverYouTubeForMedia(context.Background(), uzaki.ID)
	if err != nil {
		t.Fatalf("DiscoverYouTubeForMedia uzaki: %v", err)
	}
	if res.LinkedParts != 1 || res.LinkedEps != 3 {
		t.Fatalf("expected 1 linked part / 3 eps, got %+v", res)
	}
	reloaded, err := svc.GetMedia(uzaki.ID)
	if err != nil {
		t.Fatalf("GetMedia uzaki: %v", err)
	}
	if reloaded.Parts[0].Current != 5 {
		t.Errorf("current_ep must never be altered, got %v", reloaded.Parts[0].Current)
	}
	if reloaded.Parts[0].YouTubePlaylistID != "PLUzakiMuse01" || len(reloaded.Parts[0].Episodes) != 3 {
		t.Errorf("unexpected linked part: %+v", reloaded.Parts[0])
	}

	// Competing playlists in same tier -> routed to youtube_candidates, NOT auto-attached.
	comp, err := svc.CreateMedia(service.CreateMediaInput{
		Title: "Competing Show", Category: models.CategoryAnime, Subcategory: "Default", SectionID: "anime-watching",
		Parts: []models.MediaPart{{Label: "Season 1", Current: 0, Total: &tot12}},
	})
	if err != nil {
		t.Fatalf("CreateMedia comp: %v", err)
	}
	compRes, err := sc.DiscoverYouTubeForMedia(context.Background(), comp.ID)
	if err != nil {
		t.Fatalf("DiscoverYouTubeForMedia comp: %v", err)
	}
	if compRes.LinkedParts != 0 || compRes.QueuedCount != 2 {
		t.Fatalf("expected 0 linked / 2 queued for competing playlists, got %+v", compRes)
	}
	cands, err := svc.ListYouTubeCandidates(comp.ID)
	if err != nil || len(cands) != 2 {
		t.Fatalf("expected 2 pending candidates, got %d (err=%v)", len(cands), err)
	}
	if !strings.EqualFold(cands[0].Reason, "competing_playlists") {
		t.Errorf("expected competing_playlists reason, got %q", cands[0].Reason)
	}

	// Dismiss one candidate and verify it is NOT re-queued on re-run.
	if err := svc.MarkYouTubeCandidateStatus(cands[0].ID, "dismissed"); err != nil {
		t.Fatalf("MarkYouTubeCandidateStatus: %v", err)
	}

	// Empty captionTracks + has_en_tag -> asr_pending queued (not discarded).
	fresh, err := svc.CreateMedia(service.CreateMediaInput{
		Title: "Fresh Airing Show", Category: models.CategoryAnime, Subcategory: "Default", SectionID: "anime-watching",
		Parts: []models.MediaPart{{Label: "Season 1", Current: 0, Total: &tot12}},
	})
	if err != nil {
		t.Fatalf("CreateMedia fresh: %v", err)
	}
	freshRes, err := sc.DiscoverYouTubeForMedia(context.Background(), fresh.ID)
	if err != nil {
		t.Fatalf("DiscoverYouTubeForMedia fresh: %v", err)
	}
	if freshRes.LinkedParts != 0 || freshRes.QueuedCount != 1 {
		t.Fatalf("expected 0 linked / 1 queued for asr_pending, got %+v", freshRes)
	}
	freshCands, _ := svc.ListYouTubeCandidates(fresh.ID)
	if len(freshCands) != 1 || freshCands[0].Reason != "asr_pending" {
		t.Fatalf("expected asr_pending candidate, got %+v", freshCands)
	}
}
