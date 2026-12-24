package scanner

import (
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

func TestScannerProtectsManualAndFlagsMissing(t *testing.T) {
	conn, err := db.Open(filepath.Join(t.TempDir(), "scan.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer conn.Close()
	svc := service.New(conn)

	// Create 1 manual entry + 1 entry missing cover/banner.
	manualEntry, err := svc.CreateMedia(service.CreateMediaInput{
		Title:       "Manual Show",
		Category:    models.CategoryAnime,
		Subcategory: "Default",
		SectionID:   "anime-watching",
		CoverURL:    "https://custom.example.com/my-cover.jpg",
		CoverSource: "manual",
	})
	if err != nil {
		t.Fatalf("create manual entry: %v", err)
	}
	missingEntry, err := svc.CreateMedia(service.CreateMediaInput{
		Title:       "Unmatched Show",
		Category:    models.CategoryAnime,
		Subcategory: "Default",
		SectionID:   "anime-to-watch",
	})
	if err != nil {
		t.Fatalf("create missing entry: %v", err)
	}

	// Mock AniList returning empty for Unmatched and a different cover for Manual Show.
	aniSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Query     string         `json:"query"`
			Variables map[string]any `json:"variables"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.Variables["search"] == "Manual Show" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{
					"Page": map[string]any{
						"media": []map[string]any{
							{
								"id":         10,
								"title":      map[string]any{"english": "Manual Show"},
								"coverImage": map[string]any{"extraLarge": "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx10.png"},
								"format":     "TV",
							},
						},
					},
				},
			})
			return
		}
		if id, ok := req.Variables["id"].(float64); ok && int(id) == 10 {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{
					"Media": map[string]any{
						"id":          10,
						"title":       map[string]any{"english": "Manual Show"},
						"coverImage":  map[string]any{"extraLarge": "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx10.png"},
						"bannerImage": "https://s4.anilist.co/file/anilistcdn/media/anime/banner/10.jpg",
						"format":      "TV",
					},
				},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"Page": map[string]any{"media": []any{}}}})
	}))
	defer aniSrv.Close()

	lc := lookup.NewClient(lookup.Options{AniListURL: aniSrv.URL, SkipValidation: true})
	sc := New(conn, svc, lc, Options{DisablePacing: true})

	if err := sc.Start("all", false); err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	// Starting a second scan while running should return ErrAlreadyRunning (409).
	if err := sc.Start("missing_only", false); err != nil && !errors.Is(err, ErrAlreadyRunning) {
		t.Fatalf("expected ErrAlreadyRunning or already completed, got %v", err)
	}

	// Wait for completion.
	for i := 0; i < 50; i++ {
		st, _ := sc.Status()
		if !st.Running {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}

	// Manual cover MUST NOT be overwritten.
	afterManual, err := svc.GetMedia(manualEntry.ID)
	if err != nil {
		t.Fatalf("get manual entry: %v", err)
	}
	if afterManual.CoverURL != "https://custom.example.com/my-cover.jpg" || afterManual.CoverSource != "manual" {
		t.Errorf("manual cover was overwritten! got url=%s src=%s", afterManual.CoverURL, afterManual.CoverSource)
	}

	// Unmatched entry MUST remain flagged missing_official_cover.
	afterMissing, err := svc.GetMedia(missingEntry.ID)
	if err != nil {
		t.Fatalf("get missing entry: %v", err)
	}
	if len(afterMissing.ArtworkFlags) == 0 {
		t.Errorf("expected missing artwork flags on unmatched entry")
	}
}
