package scanner

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"higgswatch/internal/db"
	"higgswatch/internal/lookup"
	"higgswatch/internal/models"
	"higgswatch/internal/service"
)

func TestCircuitBreakerZeroRetriesAndPersistedCooldown(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.Header().Set("Retry-After", "120")
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer srv.Close()

	conn, err := db.Open(":memory:")
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer conn.Close()
	svc := service.New(conn)
	lc := lookup.NewClient(lookup.Options{AniListURL: srv.URL, SkipValidation: true, DisableRateLimit: true})
	sc := New(conn, svc, lc, Options{DisablePacing: true})

	id1, id2 := 101, 102
	_, _ = svc.CreateMedia(service.CreateMediaInput{
		Title: "Anime One", Category: models.CategoryAnime, Subcategory: "Default", SectionID: "anime-watching", AniListID: &id1,
	})
	_, _ = svc.CreateMedia(service.CreateMediaInput{
		Title: "Anime Two", Category: models.CategoryAnime, Subcategory: "Default", SectionID: "anime-watching", AniListID: &id2,
	})

	// Run lightweight backfill -> first AniList call returns 429 -> MUST make 0 retries and abort.
	sc.runScan(context.Background(), RunRequest{
		Mode:   "all",
		Scope:  &ScopeConfig{Type: "all"},
		Fields: &FieldConfig{},
	})

	if hits.Load() != 1 {
		t.Fatalf("expected exactly 1 request (0 retries on 429), got %d", hits.Load())
	}
	inCD, until := sc.IsProviderInCooldown("anilist")
	if !inCD {
		t.Fatalf("expected anilist circuit breaker cooldown persisted in preferences")
	}
	if time.Until(until) < 25*time.Minute {
		t.Fatalf("expected >= 30m minimum cooldown, got until=%v", until)
	}
	st, err := sc.Status()
	if err != nil {
		t.Fatalf("Status failed: %v", err)
	}
	if st.ProviderCooldowns["anilist"] == "" {
		t.Errorf("expected Status().ProviderCooldowns['anilist'] to be populated, got %+v", st.ProviderCooldowns)
	}
}

func TestSkipIfPopulatedAndSevenDayCooldown(t *testing.T) {
	conn, err := db.Open(":memory:")
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer conn.Close()
	svc := service.New(conn)
	sc := New(conn, svc, lookup.NewClient(lookup.Options{SkipValidation: true}), Options{DisablePacing: true})

	id1, id2, id3 := 1, 2, 3
	yr := 2023
	recent := time.Now().UTC().Add(-24 * time.Hour).Format(time.RFC3339)
	old := time.Now().UTC().Add(-10 * 24 * time.Hour).Format(time.RFC3339)

	completedPopulated := models.MediaEntry{
		ID: "e1", Title: "Done Show", Category: models.CategoryAnime, SectionID: "anime-completed",
		AniListID: &id1, Synopsis: "Already filled", ReleaseYear: &yr, AltTitles: []string{"Done"},
	}
	activeRecent := models.MediaEntry{
		ID: "e2", Title: "Recent Show", Category: models.CategoryAnime, SectionID: "anime-watching",
		AniListID: &id2, Synopsis: "Filled", ReleaseYear: &yr, AltTitles: []string{"Recent"}, LastScannedAt: recent,
	}
	activeStale := models.MediaEntry{
		ID: "e3", Title: "Stale Show", Category: models.CategoryAnime, SectionID: "anime-watching",
		AniListID: &id3, Synopsis: "Filled", ReleaseYear: &yr, AltTitles: []string{"Stale"}, LastScannedAt: old,
	}

	// Completed populated entry skipped even in scope=all.
	allTargets := sc.selectTargets([]models.MediaEntry{completedPopulated, activeRecent, activeStale}, RunRequest{
		Mode:  "all",
		Scope: &ScopeConfig{Type: "all"},
	})
	if len(allTargets) != 2 || allTargets[0].ID != "e3" || allTargets[1].ID != "e2" {
		t.Fatalf("expected completedPopulated skipped (oldest first: e3, e2), got %+v", allTargets)
	}

	// Smart routine scan also skips activeRecent (scanned < 7 days ago), keeping only activeStale.
	routineTargets := sc.selectTargets([]models.MediaEntry{completedPopulated, activeRecent, activeStale}, RunRequest{
		Mode:            "smart_routine",
		SmartActiveOnly: true,
	})
	if len(routineTargets) != 1 || routineTargets[0].ID != "e3" {
		t.Fatalf("expected only activeStale in smart_routine, got %+v", routineTargets)
	}
}
