package service

import (
	"path/filepath"
	"testing"

	"higgswatch/internal/db"
	"higgswatch/internal/models"
)

func TestLinkJellyfinPreservesYouTubeAndMasksKey(t *testing.T) {
	conn, err := db.Open(filepath.Join(t.TempDir(), "jf.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	defer conn.Close()
	svc := New(conn)
	tot := 12
	e, err := svc.CreateMedia(CreateMediaInput{
		Title: "Show", Category: models.CategoryAnime, Subcategory: "Default", SectionID: "anime-watching",
		Parts: []models.MediaPart{{ID: "part1", Label: "Season 1", Current: 0, Total: &tot, Order: 0}},
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	// Seed YouTube mapping first.
	if _, err := svc.UpsertYouTubeEpisodes("part1", "PL1234567890abc", "Muse Asia", []models.PartEpisode{{EpisodeNum: 1, YouTubeVideoID: "aaaaaaaaaaa"}}); err != nil {
		t.Fatalf("yt upsert: %v", err)
	}
	entry, matched, err := svc.LinkJellyfinItem(e.ID, "jfseries1", []JellyfinSeasonEpisodes{{
		SeasonNum: 1, SeasonID: "jfseason1",
		Episodes: []models.PartEpisode{{EpisodeNum: 1, JellyfinEpisodeID: "jfep1"}, {EpisodeNum: 2, JellyfinEpisodeID: "jfep2"}},
	}})
	if err != nil {
		t.Fatalf("link: %v", err)
	}
	if matched != 2 || entry.JellyfinItemID != "jfseries1" || len(entry.Parts) != 1 {
		t.Fatalf("entry=%+v matched=%d", entry, matched)
	}
	ep0 := entry.Parts[0].Episodes[0]
	if ep0.YouTubeVideoID != "aaaaaaaaaaa" || ep0.JellyfinEpisodeID != "jfep1" {
		t.Fatalf("ep0=%+v youtube must be preserved", ep0)
	}
	if entry.Parts[0].JellyfinSeasonID != "jfseason1" {
		t.Errorf("season id=%q", entry.Parts[0].JellyfinSeasonID)
	}
	// Config masking: raw key never in public config.
	if _, err := svc.UpdateJellyfinConfig(JellyfinConfigPatch{APIKey: strPtr("secret-key-7f8a")}); err != nil {
		t.Fatalf("config: %v", err)
	}
	pub := svc.GetJellyfinConfig()
	if !pub.HasAPIKey || pub.APIKeyHint != "••••7f8a" {
		t.Errorf("masked config=%+v", pub)
	}
	// Unlink preserves YouTube.
	entry, err = svc.UnlinkJellyfinItem(e.ID)
	if err != nil {
		t.Fatalf("unlink: %v", err)
	}
	if entry.JellyfinItemID != "" || len(entry.Parts[0].Episodes) != 1 || entry.Parts[0].Episodes[0].YouTubeVideoID != "aaaaaaaaaaa" {
		t.Errorf("after unlink=%+v eps=%+v", entry, entry.Parts[0].Episodes)
	}
}

func TestLinkJellyfinDoesNotMutateProgressOrArtwork(t *testing.T) {
	conn, err := db.Open(filepath.Join(t.TempDir(), "jf2.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	defer conn.Close()
	svc := New(conn)
	tot := 24
	anime, err := svc.CreateMedia(CreateMediaInput{
		Title:       "Frieren",
		Category:    models.CategoryAnime,
		Subcategory: "Default",
		SectionID:   "anime-watching",
		CoverURL:    "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/frieren.jpg",
		BannerURL:   "https://s4.anilist.co/file/anilistcdn/media/anime/banner/frieren.jpg",
		Parts:       []models.MediaPart{{ID: "p1", Label: "Season 1", Current: 9, Total: &tot, Order: 0}},
	})
	if err != nil {
		t.Fatalf("create anime: %v", err)
	}
	linked, matched, err := svc.LinkJellyfinItem(anime.ID, "jf-frieren", []JellyfinSeasonEpisodes{{
		SeasonNum: 1,
		SeasonID:  "jf-s1",
		Episodes:  []models.PartEpisode{{EpisodeNum: 1, Title: "Ep 1", JellyfinEpisodeID: "jf-e1"}},
	}})
	if err != nil || matched != 1 {
		t.Fatalf("link anime: %v matched=%d", err, matched)
	}
	if linked.Title != "Frieren" || linked.CoverURL != anime.CoverURL || linked.BannerURL != anime.BannerURL {
		t.Fatalf("anime metadata mutated: %+v", linked)
	}
	if linked.Parts[0].Current != 9 || linked.Parts[0].Total == nil || *linked.Parts[0].Total != 24 {
		t.Fatalf("anime progress mutated: %+v", linked.Parts[0])
	}

	movie, err := svc.CreateMedia(CreateMediaInput{
		Title:       "Your Name",
		Category:    models.CategoryMovie,
		Subcategory: "Anime",
		SectionID:   "movie-to-watch",
		CoverURL:    "https://image.tmdb.org/t/p/w500/yourname.jpg",
		BannerURL:   "https://image.tmdb.org/t/p/original/yourname-bg.jpg",
	})
	if err != nil {
		t.Fatalf("create movie: %v", err)
	}
	linkedMovie, matchedMovie, err := svc.LinkJellyfinItem(movie.ID, "jf-movie-1", nil)
	if err != nil || matchedMovie != 0 {
		t.Fatalf("link movie: %v matched=%d", err, matchedMovie)
	}
	if linkedMovie.JellyfinItemID != "jf-movie-1" || linkedMovie.CoverURL != movie.CoverURL || linkedMovie.BannerURL != movie.BannerURL {
		t.Fatalf("movie metadata mutated: %+v", linkedMovie)
	}
}

func strPtr(s string) *string { return &s }
