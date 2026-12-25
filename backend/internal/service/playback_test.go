package service

import (
	"path/filepath"
	"testing"

	"higgswatch/internal/db"
	"higgswatch/internal/models"
)

func TestUpsertYouTubePreservesJellyfinEpisode(t *testing.T) {
	conn, err := db.Open(filepath.Join(t.TempDir(), "pb.db"))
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
	if _, err := conn.Exec(`INSERT INTO part_episodes (part_id, episode_num, title, youtube_video_id, jellyfin_episode_id, updated_at) VALUES ('part1', 1, '', '', 'jfep1', '2026-01-01T00:00:00Z')`); err != nil {
		t.Fatalf("seed jellyfin ep: %v", err)
	}
	part, err := svc.UpsertYouTubeEpisodes("part1", "PL1234567890abc", "Muse Asia", []models.PartEpisode{
		{EpisodeNum: 1, Title: "Ep 1", YouTubeVideoID: "aaaaaaaaaaa"},
		{EpisodeNum: 2, Title: "Ep 2", YouTubeVideoID: "bbbbbbbbbbb"},
	})
	if err != nil {
		t.Fatalf("upsert: %v", err)
	}
	if part.YouTubePlaylistID != "PL1234567890abc" || part.YouTubeChannel != "Muse Asia" {
		t.Errorf("part linkage=%+v", part)
	}
	if len(part.Episodes) != 2 || part.Episodes[0].JellyfinEpisodeID != "jfep1" || part.Episodes[0].YouTubeVideoID != "aaaaaaaaaaa" {
		t.Fatalf("episodes after upsert=%+v (jellyfin_episode_id must be preserved)", part.Episodes)
	}
	// Clear YouTube: jellyfin row survives, youtube-only row pruned.
	part, err = svc.ClearYouTube("part1")
	if err != nil {
		t.Fatalf("clear: %v", err)
	}
	if part.YouTubePlaylistID != "" || len(part.Episodes) != 1 || part.Episodes[0].JellyfinEpisodeID != "jfep1" {
		t.Errorf("after clear=%+v eps=%+v", part, part.Episodes)
	}
	got, err := svc.GetMedia(e.ID)
	if err != nil || len(got.Parts) != 1 || len(got.Parts[0].Episodes) != 1 {
		t.Errorf("bootstrap attach eps: %+v err=%v", got.Parts, err)
	}
}
