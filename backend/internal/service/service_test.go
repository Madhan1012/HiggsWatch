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
