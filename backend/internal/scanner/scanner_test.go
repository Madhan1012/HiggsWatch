package scanner

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"higgswatch/internal/db"
	"higgswatch/internal/lookup"
	"higgswatch/internal/models"
	"higgswatch/internal/service"
)

func waitForIdle(t *testing.T, sc *Scanner) {
	t.Helper()
	for i := 0; i < 100; i++ {
		st, _ := sc.Status()
		if !st.Running {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatal("scanner did not finish in time")
}

func TestScannerPinnedIDNonDestructiveSyncAndReviewQueue(t *testing.T) {
	conn, err := db.Open(filepath.Join(t.TempDir(), "scan_v11.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer conn.Close()
	svc := service.New(conn)

	// 1. Pinned anime with existing current_ep = 7 (MUST NOT be overwritten!).
	aniID := 100
	tot12 := 12
	pinned, err := svc.CreateMedia(service.CreateMediaInput{
		Title:       "My Pinned Anime",
		Category:    models.CategoryAnime,
		Subcategory: "Default",
		SectionID:   "anime-watching",
		AniListID:   &aniID,
		Parts:       []models.MediaPart{{ID: "p1", Label: "Season 1", Current: 7, Total: &tot12, Order: 0}},
	})
	if err != nil {
		t.Fatalf("create pinned: %v", err)
	}

	// 2. Low-confidence typo entry -> should route to scanner_review_queue.
	typo, err := svc.CreateMedia(service.CreateMediaInput{
		Title:       "Bruno Stray Dogs",
		Category:    models.CategoryAnime,
		Subcategory: "Default",
		SectionID:   "anime-completed",
	})
	if err != nil {
		t.Fatalf("create typo: %v", err)
	}

	// 3. Manual cover entry -> MUST be protected.
	manual, err := svc.CreateMedia(service.CreateMediaInput{
		Title:       "Manual Show",
		Category:    models.CategoryAnime,
		Subcategory: "Default",
		SectionID:   "anime-to-watch",
		CoverURL:    "https://custom.example.com/my.jpg",
		CoverSource: "manual",
	})
	if err != nil {
		t.Fatalf("create manual: %v", err)
	}

	futureAir := time.Now().Unix() + 86400*2
	aniSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Variables map[string]any `json:"variables"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if rawIDs, ok := req.Variables["ids"].([]any); ok {
			items := []map[string]any{}
			for _, x := range rawIDs {
				if int(x.(float64)) == 101 {
					items = append(items, map[string]any{
						"id": 101, "type": "ANIME", "title": map[string]any{"english": "My Pinned Anime S2"},
						"format": "TV", "episodes": 13, "status": "FINISHED",
					})
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"Page": map[string]any{"media": items}}})
			return
		}
		if id, ok := req.Variables["id"].(float64); ok {
			switch int(id) {
			case 100:
				_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"Media": map[string]any{
					"id": 100, "type": "ANIME", "title": map[string]any{"english": "My Pinned Anime"},
					"coverImage":        map[string]any{"extraLarge": "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx100.png"},
					"bannerImage":       "https://s4.anilist.co/file/anilistcdn/media/anime/banner/100.jpg",
					"format":            "TV", "episodes": 12, "status": "RELEASING",
					"nextAiringEpisode": map[string]any{"episode": 8, "airingAt": futureAir},
					"relations":         map[string]any{"edges": []map[string]any{{"relationType": "SEQUEL", "node": map[string]any{"id": 101, "type": "ANIME", "format": "TV"}}}},
				}}})
				return
			case 101:
				_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"Media": map[string]any{
					"id": 101, "type": "ANIME", "title": map[string]any{"english": "My Pinned Anime S2"},
					"format": "TV", "episodes": 13,
				}}})
				return
			case 200:
				_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"Media": map[string]any{
					"id": 200, "type": "ANIME", "title": map[string]any{"english": "Bungo Stray Dogs"},
					"coverImage": map[string]any{"extraLarge": "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx200.png"},
					"format":     "TV", "episodes": 12, "status": "FINISHED",
				}}})
				return
			}
		}
		if req.Variables["search"] == "Manual Show" {
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"Page": map[string]any{"media": []map[string]any{
				{"id": 300, "title": map[string]any{"english": "Manual Show"}, "coverImage": map[string]any{"extraLarge": "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx300.png"}, "format": "TV"},
			}}}})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"Page": map[string]any{"media": []any{}}}})
	}))
	defer aniSrv.Close()

	lc := lookup.NewClient(lookup.Options{AniListURL: aniSrv.URL, SkipValidation: true})
	sc := New(conn, svc, lc, Options{DisablePacing: true})

	// Run batch of all entries.
	if err := sc.StartWithRequest(RunRequest{Mode: "all", Scope: &ScopeConfig{Type: "all"}}); err != nil {
		t.Fatalf("start: %v", err)
	}
	if err := sc.Start("missing_only", false); err != nil && !errors.Is(err, ErrAlreadyRunning) {
		t.Fatalf("expected ErrAlreadyRunning, got %v", err)
	}
	waitForIdle(t, sc)

	// Verify pinned entry got Season 2 appended WITHOUT touching current_ep=7, and nextAiring saved.
	afterPinned, _ := svc.GetMedia(pinned.ID)
	if len(afterPinned.Parts) != 2 || afterPinned.Parts[0].Current != 7 || afterPinned.Parts[1].Current != 0 {
		t.Errorf("non-destructive season sync failed: %+v", afterPinned.Parts)
	}
	if afterPinned.NextAiringEp == nil || *afterPinned.NextAiringEp != 8 {
		t.Errorf("expected nextAiringEp=8, got %v", afterPinned.NextAiringEp)
	}

	// Verify manual cover protected.
	afterManual, _ := svc.GetMedia(manual.ID)
	if afterManual.CoverSource != "manual" || afterManual.CoverURL != "https://custom.example.com/my.jpg" {
		t.Errorf("manual cover overwritten: %+v", afterManual)
	}

	// Verify typo entry queued for review, then resolve with fixDisplayTitle=true.
	queue, err := sc.ListReviewQueue()
	if err != nil || len(queue) != 1 || queue[0].MediaID != typo.ID {
		t.Fatalf("expected typo in review queue, got %+v err=%v", queue, err)
	}
	resolved, err := sc.ResolveReview(context.Background(), typo.ID, ResolveReviewInput{
		Provider:        "anilist",
		ExternalID:      "200",
		FixDisplayTitle: true,
	})
	if err != nil {
		t.Fatalf("resolve review: %v", err)
	}
	if resolved.Title != "Bungo Stray Dogs" || resolved.AniListID == nil || *resolved.AniListID != 200 {
		t.Errorf("unexpected resolved entry: %+v", resolved)
	}
	queue2, _ := sc.ListReviewQueue()
	if len(queue2) != 0 {
		t.Errorf("expected empty review queue after resolve, got %d", len(queue2))
	}

	// Verify smart active-only routine scan skips Completed typo entry.
	targets := sc.selectTargets([]models.MediaEntry{afterPinned, resolved}, RunRequest{SmartActiveOnly: true})
	if len(targets) != 1 || targets[0].ID != afterPinned.ID {
		t.Errorf("smart active-only filter failed: got %d targets", len(targets))
	}
}

func TestApplyDetailPersistsSynopsisAndYearWithoutOverwritingProtectedFields(t *testing.T) {
	conn, err := db.Open(":memory:")
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer conn.Close()
	svc := service.New(conn)
	sc := New(conn, svc, lookup.NewClient(lookup.Options{SkipValidation: true}), Options{})

	tot := 12
	entry, err := svc.CreateMedia(service.CreateMediaInput{
		Title:       "Custom Title",
		Category:    models.CategoryAnime,
		Subcategory: "Default",
		SectionID:   "anime-watching",
		CoverURL:    "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/custom.jpg",
		CoverSource: "manual",
		Parts:       []models.MediaPart{{Label: "Season 1", Current: 5, Total: &tot, Order: 0}},
	})
	if err != nil {
		t.Fatalf("create media: %v", err)
	}

	detail := lookup.Detail{
		Provider: "anilist",
		ID:       "12345",
		Category: models.CategoryAnime,
		Title:    "Official AniList Title",
		Synopsis: "A clean plain-text synopsis from AniList.",
		Year:     2024,
		CoverURL: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/new.jpg",
	}

	updated, notes, err := sc.applyDetailToEntry(entry, detail, FieldConfig{Cover: true, Banner: true, Parts: true, Subcategory: true, Labels: true, Related: true}, false, false)
	if err != nil {
		t.Fatalf("applyDetailToEntry failed: %v", err)
	}
	if updated.Synopsis != detail.Synopsis {
		t.Errorf("expected synopsis %q, got %q", detail.Synopsis, updated.Synopsis)
	}
	if updated.ReleaseYear == nil || *updated.ReleaseYear != 2024 {
		t.Errorf("expected releaseYear 2024, got %v", updated.ReleaseYear)
	}
	if updated.Title != "Custom Title" {
		t.Errorf("expected title preserved when fixDisplayTitle=false, got %q", updated.Title)
	}
	if updated.CoverURL != entry.CoverURL {
		t.Errorf("expected manual cover preserved, got %q", updated.CoverURL)
	}
	if len(updated.Parts) != 1 || updated.Parts[0].Current != 5 {
		t.Errorf("expected current_ep preserved at 5, got %+v", updated.Parts)
	}
	if len(notes) == 0 {
		t.Errorf("expected change notes to include synopsis/year")
	}
}
