package service

import (
	"testing"

	"higgswatch/internal/db"
	"higgswatch/internal/models"
)

func TestSuwayomiLinkSyncDecimalOrderAndExportImport(t *testing.T) {
	conn, err := db.Open(":memory:")
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	defer conn.Close()
	svc := New(conn)

	total := 100
	latest := 150.0
	entry, err := svc.CreateMedia(CreateMediaInput{
		Title:         "Test Manhwa",
		Category:      models.CategoryManga,
		Subcategory:   "Manhwa",
		SectionID:     "manga-reading",
		CoverURL:      "https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx1.jpg",
		CoverSource:   "anilist",
		Notes:         "Keep my notes",
		LatestChapter: &latest,
		Parts: []models.MediaPart{
			{Label: "Part 1", Current: 12, Total: &total},
		},
	})
	if err != nil {
		t.Fatalf("CreateMedia: %v", err)
	}
	partID := entry.Parts[0].ID

	// Link with unsorted chapters including 0, decimals, integers, and unnumbered (-1) extras.
	chapters := []models.PartChapter{
		{ChapterID: 10, ChapterNum: 12.5, Title: "Chapter 012.5 - Side", PageCount: 15, ChapterURL: "Test Manhwa/Chapter 012.5 - Side.cbz"},
		{ChapterID: 11, ChapterNum: -1, Title: "Special", PageCount: 10, ChapterURL: "Test Manhwa/Special.cbz"},
		{ChapterID: 12, ChapterNum: 2, Title: "Chapter 002", PageCount: 20, ChapterURL: "Test Manhwa/Chapter 002.cbz"},
		{ChapterID: 13, ChapterNum: 10, Title: "Chapter 010", PageCount: 22, ChapterURL: "Test Manhwa/Chapter 010.cbz"},
		{ChapterID: 14, ChapterNum: 0, Title: "Chapter 000", PageCount: 5, ChapterURL: "Test Manhwa/Chapter 000.cbz"},
		{ChapterID: 15, ChapterNum: -1, Title: "Bonus", PageCount: 8, ChapterURL: "Test Manhwa/Bonus.cbz"},
		{ChapterID: 16, ChapterNum: 3.1, Title: "Chapter 003.1", PageCount: 12, ChapterURL: "Test Manhwa/Chapter 003.1.cbz"},
		{ChapterID: 17, ChapterNum: 3.2, Title: "Chapter 003.2", PageCount: 12, ChapterURL: "Test Manhwa/Chapter 003.2.cbz"},
	}

	linkedEntry, saved, err := svc.LinkPartSuwayomi(partID, 3500, "Test Manhwa", chapters)
	if err != nil {
		t.Fatalf("LinkPartSuwayomi: %v", err)
	}
	if linkedEntry.Parts[0].SuwayomiLink == nil || linkedEntry.Parts[0].SuwayomiLink.MangaID != 3500 || linkedEntry.Parts[0].SuwayomiLink.MangaURL != "Test Manhwa" {
		t.Fatalf("expected suwayomiLink on part, got %+v", linkedEntry.Parts[0].SuwayomiLink)
	}

	// Verify non-mutation invariants.
	if linkedEntry.Title != "Test Manhwa" ||
		linkedEntry.CoverURL != "https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx1.jpg" ||
		linkedEntry.Notes != "Keep my notes" ||
		linkedEntry.Parts[0].Current != 12 ||
		linkedEntry.Parts[0].Total == nil || *linkedEntry.Parts[0].Total != 100 ||
		linkedEntry.LatestChapter == nil || *linkedEntry.LatestChapter != 150.0 {
		t.Fatalf("user fields mutated during LinkPartSuwayomi: %+v", linkedEntry)
	}

	// Verify numeric ordering: 0, 2, 3.1, 3.2, 10, 12.5, then unnumbered (-1) sorted by title: Bonus, Special.
	wantNums := []float64{0, 2, 3.1, 3.2, 10, 12.5, -1, -1}
	wantTitles := []string{"Chapter 000", "Chapter 002", "Chapter 003.1", "Chapter 003.2", "Chapter 010", "Chapter 012.5 - Side", "Bonus", "Special"}
	if len(saved) != len(wantNums) {
		t.Fatalf("chapter count=%d want=%d", len(saved), len(wantNums))
	}
	for i := range wantNums {
		if saved[i].ChapterNum != wantNums[i] || saved[i].Title != wantTitles[i] {
			t.Fatalf("idx %d: got (%v, %q), want (%v, %q)", i, saved[i].ChapterNum, saved[i].Title, wantNums[i], wantTitles[i])
		}
	}

	// Export -> Import preserves Suwayomi links (chapters rebuilt on sync).
	exported, err := svc.ExportJSON()
	if err != nil {
		t.Fatalf("ExportJSON: %v", err)
	}
	conn2, err := db.Open(":memory:")
	if err != nil {
		t.Fatalf("db.Open2: %v", err)
	}
	defer conn2.Close()
	svc2 := New(conn2)
	boot, err := svc2.ImportJSON(exported)
	if err != nil {
		t.Fatalf("ImportJSON: %v", err)
	}
	if len(boot.Entries) != 1 || boot.Entries[0].Parts[0].SuwayomiLink == nil ||
		boot.Entries[0].Parts[0].SuwayomiLink.MangaID != 3500 ||
		boot.Entries[0].Parts[0].SuwayomiLink.MangaURL != "Test Manhwa" {
		t.Fatalf("suwayomiLink lost across export/import: %+v", boot.Entries)
	}
	rebuiltChaps, err := svc2.ListPartChapters(partID)
	if err != nil {
		t.Fatalf("ListPartChapters after import: %v", err)
	}
	if len(rebuiltChaps) != 0 {
		t.Fatalf("expected chapters empty after import until sync, got %d", len(rebuiltChaps))
	}

	// Unlink clears link & chapters while keeping progress and artwork.
	unlinked, err := svc.UnlinkPartSuwayomi(partID)
	if err != nil {
		t.Fatalf("UnlinkPartSuwayomi: %v", err)
	}
	if unlinked.Parts[0].SuwayomiLink != nil {
		t.Fatalf("expected nil suwayomiLink after unlink")
	}
	if unlinked.Parts[0].Current != 12 || unlinked.CoverURL == "" {
		t.Fatalf("unlink mutated progress or cover: %+v", unlinked)
	}
	afterChaps, err := svc.ListPartChapters(partID)
	if err != nil || len(afterChaps) != 0 {
		t.Fatalf("expected 0 chapters after unlink, got %d err=%v", len(afterChaps), err)
	}
}
