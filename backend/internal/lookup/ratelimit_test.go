package lookup

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestProviderMinIntervalsAndLimiterSpacing(t *testing.T) {
	if ProviderMinInterval("anilist") < 4500*time.Millisecond {
		t.Fatalf("anilist interval must be >= 4.5s, got %v", ProviderMinInterval("anilist"))
	}
	if ProviderMinInterval("mangadex") < 1000*time.Millisecond {
		t.Fatalf("mangadex interval must be >= 1.0s, got %v", ProviderMinInterval("mangadex"))
	}
	if ProviderMinInterval("tmdb") < 500*time.Millisecond {
		t.Fatalf("tmdb interval must be >= 500ms, got %v", ProviderMinInterval("tmdb"))
	}
	if ProviderMinInterval("youtube") < 3500*time.Millisecond {
		t.Fatalf("youtube interval must be >= 3.5s, got %v", ProviderMinInterval("youtube"))
	}

	// Verify single-flight minimum inter-request spacing using a fast 40ms limiter.
	lim := NewProviderLimiter(40 * time.Millisecond)
	ctx := context.Background()
	start := time.Now()
	for i := 0; i < 3; i++ {
		if err := lim.Wait(ctx); err != nil {
			t.Fatalf("Wait #%d failed: %v", i, err)
		}
	}
	elapsed := time.Since(start)
	if elapsed < 75*time.Millisecond {
		t.Fatalf("expected >= 75ms for 3 calls at 40ms spacing, got %v", elapsed)
	}
}

func TestFetchAniListBatchByIDsChunksAt50(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var body struct {
			Variables struct {
				IDs     []int `json:"ids"`
				PerPage int   `json:"perPage"`
			} `json:"variables"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode request: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if len(body.Variables.IDs) > 50 {
			t.Errorf("batch exceeded 50 IDs: got %d", len(body.Variables.IDs))
		}
		media := make([]map[string]any, 0, len(body.Variables.IDs))
		for _, id := range body.Variables.IDs {
			media = append(media, map[string]any{
				"id":          id,
				"title":       map[string]any{"english": "Show", "romaji": "Show"},
				"synonyms":    []string{"Alt"},
				"description": "<b>Clean</b> synopsis",
				"seasonYear":  2024,
				"status":      "FINISHED",
			})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": map[string]any{
				"Page": map[string]any{"media": media},
			},
		})
	}))
	defer srv.Close()

	c := NewClient(Options{AniListURL: srv.URL, SkipValidation: true, DisableRateLimit: true})

	// 95 IDs -> exactly 2 requests (50 + 45).
	ids := make([]int, 95)
	for i := range ids {
		ids[i] = i + 1
	}
	got, err := c.FetchAniListBatchByIDs(context.Background(), ids, "ANIME")
	if err != nil {
		t.Fatalf("FetchAniListBatchByIDs failed: %v", err)
	}
	if calls.Load() != 2 {
		t.Fatalf("expected exactly 2 GraphQL requests for 95 IDs, got %d", calls.Load())
	}
	if len(got) != 95 {
		t.Fatalf("expected 95 results, got %d", len(got))
	}
	if got[1].Synopsis != "Clean synopsis" || got[1].Year != 2024 {
		t.Errorf("unexpected parsed batch meta: %+v", got[1])
	}
}
