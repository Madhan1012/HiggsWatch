package service

import (
	"path/filepath"
	"testing"

	"higgswatch/internal/db"
	"higgswatch/internal/models"
)

func TestReorderAndUndoDeleteRoundTrip(t *testing.T) {
	conn, err := db.Open(filepath.Join(t.TempDir(), "svc.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer conn.Close()
	svc := New(conn)

	tot := 12
	a, err := svc.CreateMedia(CreateMediaInput{
		Title: "A", Category: models.CategoryAnime, Subcategory: "Default", SectionID: "anime-to-watch",
		Labels: []string{"Action"},
		Parts:  []models.MediaPart{{ID: "p1", Label: "Season 1", Current: 5, Total: &tot, Order: 0}},
	})
	if err != nil {
		t.Fatalf("create A: %v", err)
	}
	b, err := svc.CreateMedia(CreateMediaInput{
		Title: "B", Category: models.CategoryAnime, Subcategory: "Default", SectionID: "anime-to-watch",
	})
	if err != nil {
		t.Fatalf("create B: %v", err)
	}
	if err := svc.LinkRelation(a.ID, b.ID, true); err != nil {
		t.Fatalf("link: %v", err)
	}

	// Intra-column reorder B before A inside Rewatch column.
	if err := svc.ReorderMedia(ReorderMediaInput{
		Category:   models.CategoryAnime,
		SectionID:  "anime-rewatch",
		IsRewatch:  true,
		OrderedIDs: []string{b.ID, a.ID},
	}); err != nil {
		t.Fatalf("reorder: %v", err)
	}
	gotA, _ := svc.GetMedia(a.ID)
	gotB, _ := svc.GetMedia(b.ID)
	if !gotA.IsRewatch || gotA.SectionID != "anime-completed" || gotA.Position != 1 {
		t.Errorf("unexpected A after reorder: %+v", gotA)
	}
	if !gotB.IsRewatch || gotB.SectionID != "anime-completed" || gotB.Position != 0 {
		t.Errorf("unexpected B after reorder: %+v", gotB)
	}

	// Delete A with undo token, confirm gone, then restore and confirm parts + relations survive.
	tok, err := svc.DeleteMediaWithUndo(a.ID)
	if err != nil || tok == "" {
		t.Fatalf("delete with undo: tok=%q err=%v", tok, err)
	}
	if _, err := svc.GetMedia(a.ID); err == nil {
		t.Fatalf("expected A to be deleted")
	}
	restored, err := svc.UndoDelete(tok)
	if err != nil {
		t.Fatalf("undo delete: %v", err)
	}
	if len(restored.Parts) != 1 || restored.Parts[0].Current != 5 {
		t.Errorf("expected part preserved, got %+v", restored.Parts)
	}
	if len(restored.RelatedIDs) != 1 || restored.RelatedIDs[0] != b.ID {
		t.Errorf("expected relation preserved, got %+v", restored.RelatedIDs)
	}
}

func TestReorderSectionsPersistsAcrossBootstrap(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "sec.db")
	conn, err := db.Open(dbPath)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	svc := New(conn)

	wantOrder := map[models.MainCategory][]string{
		models.CategoryAnime: {"anime-completed", "anime-watching", "anime-on-hold", "anime-to-watch", "anime-rewatch", "anime-dropped", "anime-bitter"},
		models.CategoryManga: {"manga-reading", "manga-completed", "manga-marinate", "manga-to-read", "manga-hiatus", "manga-reread", "manga-dropped"},
		models.CategoryMovie: {"movie-completed", "movie-rewatch", "movie-to-watch", "movie-dropped"},
	}

	for cat, ids := range wantOrder {
		if _, err := svc.ReorderSections(cat, ids); err != nil {
			t.Fatalf("ReorderSections(%s): %v", cat, err)
		}
	}
	_ = conn.Close()

	// Re-open DB (simulates full server/browser reload) and verify Bootstrap order.
	conn2, err := db.Open(dbPath)
	if err != nil {
		t.Fatalf("reopen db: %v", err)
	}
	defer conn2.Close()
	boot, err := New(conn2).Bootstrap()
	if err != nil {
		t.Fatalf("Bootstrap: %v", err)
	}
	byCat := map[models.MainCategory][]string{}
	for _, s := range boot.Sections {
		byCat[s.Category] = append(byCat[s.Category], s.ID)
	}
	for cat, want := range wantOrder {
		got := byCat[cat]
		if len(got) != len(want) {
			t.Fatalf("%s sections len=%d want=%d", cat, len(got), len(want))
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("%s idx %d: got %q want %q (full=%v)", cat, i, got[i], want[i], got)
			}
		}
	}
}
