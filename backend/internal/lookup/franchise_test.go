package lookup

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"higgswatch/internal/models"
)

func TestSlimeSplitCourFranchiseResolution(t *testing.T) {
	mediaDB := map[int]map[string]any{
		1: {
			"id": 1, "type": "ANIME", "format": "TV", "status": "FINISHED", "episodes": 24,
			"title":      map[string]any{"english": "That Time I Got Reincarnated as a Slime"},
			"startDate":  map[string]any{"year": 2018, "month": 10, "day": 2},
			"coverImage": map[string]any{"extraLarge": "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1.png"},
			"relations": map[string]any{"edges": []map[string]any{
				{"relationType": "SEQUEL", "node": map[string]any{"id": 2, "type": "ANIME", "format": "TV", "status": "FINISHED"}},
				{"relationType": "SIDE_STORY", "node": map[string]any{"id": 99, "type": "ANIME", "format": "TV", "status": "FINISHED"}},
			}},
		},
		2: {
			"id": 2, "type": "ANIME", "format": "TV", "status": "FINISHED", "episodes": 12,
			"title":     map[string]any{"english": "That Time I Got Reincarnated as a Slime Season 2"},
			"startDate": map[string]any{"year": 2021, "month": 1, "day": 12},
			"relations": map[string]any{"edges": []map[string]any{
				{"relationType": "PREQUEL", "node": map[string]any{"id": 1, "type": "ANIME", "format": "TV", "status": "FINISHED"}},
				{"relationType": "SEQUEL", "node": map[string]any{"id": 3, "type": "ANIME", "format": "TV", "status": "FINISHED"}},
			}},
		},
		3: {
			"id": 3, "type": "ANIME", "format": "TV", "status": "FINISHED", "episodes": 12,
			"title":       map[string]any{"english": "That Time I Got Reincarnated as a Slime Season 2 Part 2"},
			"startDate":   map[string]any{"year": 2021, "month": 7, "day": 6},
			"bannerImage": "https://s4.anilist.co/file/anilistcdn/media/anime/banner/3.jpg",
			"relations": map[string]any{"edges": []map[string]any{
				{"relationType": "PREQUEL", "node": map[string]any{"id": 2, "type": "ANIME", "format": "TV", "status": "FINISHED"}},
				{"relationType": "SEQUEL", "node": map[string]any{"id": 4, "type": "ANIME", "format": "MOVIE", "status": "FINISHED"}},
			}},
		},
		4: { // Movie bridge (Scarlet Bond) — MUST be stepped through, NOT added as a part!
			"id": 4, "type": "ANIME", "format": "MOVIE", "status": "FINISHED", "episodes": 1,
			"title":     map[string]any{"english": "Slime Movie: Scarlet Bond"},
			"startDate": map[string]any{"year": 2022, "month": 11, "day": 25},
			"relations": map[string]any{"edges": []map[string]any{
				{"relationType": "PREQUEL", "node": map[string]any{"id": 3, "type": "ANIME", "format": "TV", "status": "FINISHED"}},
				{"relationType": "SEQUEL", "node": map[string]any{"id": 5, "type": "ANIME", "format": "TV", "status": "RELEASING"}},
			}},
		},
		5: {
			"id": 5, "type": "ANIME", "format": "TV", "status": "RELEASING", "episodes": 24,
			"title":             map[string]any{"english": "That Time I Got Reincarnated as a Slime Season 3"},
			"startDate":         map[string]any{"year": 2024, "month": 4, "day": 5},
			"nextAiringEpisode": map[string]any{"episode": 19, "airingAt": 1900000000},
			"relations": map[string]any{"edges": []map[string]any{
				{"relationType": "PREQUEL", "node": map[string]any{"id": 4, "type": "ANIME", "format": "MOVIE", "status": "FINISHED"}},
				{"relationType": "SEQUEL", "node": map[string]any{"id": 6, "type": "ANIME", "format": "TV", "status": "NOT_YET_RELEASED"}},
			}},
		},
		6: {
			"id": 6, "type": "ANIME", "format": "TV", "status": "NOT_YET_RELEASED", "episodes": nil,
		},
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Variables map[string]any `json:"variables"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if idFloat, ok := req.Variables["id"].(float64); ok {
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"Media": mediaDB[int(idFloat)]}})
			return
		}
		if rawIDs, ok := req.Variables["ids"].([]any); ok {
			items := []map[string]any{}
			for _, x := range rawIDs {
				if m, exists := mediaDB[int(x.(float64))]; exists {
					items = append(items, m)
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"Page": map[string]any{"media": items}}})
		}
	}))
	defer srv.Close()

	client := NewClient(Options{AniListURL: srv.URL, SkipValidation: true})
	// Start from Season 2 Part 2 to verify bidirectional BFS finds root S1 AND S3 across movie bridge!
	detail, err := client.GetDetail(context.Background(), models.CategoryAnime, "anilist", "3")
	if err != nil {
		t.Fatalf("GetDetail failed: %v", err)
	}
	wantLabels := []string{"Season 1", "Season 2 Part 1", "Season 2 Part 2", "Season 3"}
	if len(detail.Parts) != len(wantLabels) {
		t.Fatalf("expected %d parts, got %d: %+v", len(wantLabels), len(detail.Parts), detail.Parts)
	}
	for i, w := range wantLabels {
		if detail.Parts[i].Label != w {
			t.Errorf("part %d: want %q got %q", i, w, detail.Parts[i].Label)
		}
	}
	if detail.ID != "1" {
		t.Errorf("expected canonical root id=1, got %s", detail.ID)
	}
	if detail.NextAiringEp == nil || *detail.NextAiringEp != 19 {
		t.Errorf("expected nextAiringEp=19 from latest RELEASING season, got %v", detail.NextAiringEp)
	}
	if detail.BannerURL != "https://s4.anilist.co/file/anilistcdn/media/anime/banner/3.jpg" {
		t.Errorf("expected fallback banner from season 3, got %q", detail.BannerURL)
	}
}

func TestCollapseAnimeSearchExcludesMoviesAndDedupsSeasons(t *testing.T) {
	raw := []aniListMedia{
		{
			ID: 10, Format: "TV", Status: "FINISHED",
			Title:     aniListTitle{English: "Slime Season 1"},
			StartDate: aniListDate{Year: intPtr(2018)},
			Relations: &struct {
				Edges []struct {
					RelationType string `json:"relationType"`
					Node         struct {
						ID     int    `json:"id"`
						Type   string `json:"type"`
						Format string `json:"format"`
						Status string `json:"status"`
					} `json:"node"`
				} `json:"edges"`
			}{
				Edges: []struct {
					RelationType string `json:"relationType"`
					Node         struct {
						ID     int    `json:"id"`
						Type   string `json:"type"`
						Format string `json:"format"`
						Status string `json:"status"`
					} `json:"node"`
				}{
					{RelationType: "SEQUEL", Node: struct {
						ID     int    `json:"id"`
						Type   string `json:"type"`
						Format string `json:"format"`
						Status string `json:"status"`
					}{ID: 11, Type: "ANIME", Format: "TV", Status: "FINISHED"}},
				},
			},
		},
		{
			ID: 11, Format: "TV", Status: "FINISHED",
			Title:     aniListTitle{English: "Slime Season 2"},
			StartDate: aniListDate{Year: intPtr(2021)},
		},
		{
			ID: 12, Format: "MOVIE", Status: "FINISHED",
			Title: aniListTitle{English: "Slime Movie: Scarlet Bond"},
		},
	}

	cands := collapseAnimeSearchResults(raw, "Slime")
	if len(cands) != 1 {
		t.Fatalf("expected 1 collapsed franchise row (movie excluded, S1+S2 merged), got %d: %+v", len(cands), cands)
	}
	if cands[0].ID != "10" || cands[0].Title != "Slime" {
		t.Errorf("expected root id=10 stripped title 'Slime', got id=%s title=%q", cands[0].ID, cands[0].Title)
	}
}

func TestCollapseAnimeSearchFormatsTVShortSubtitle(t *testing.T) {
	raw := []aniListMedia{
		{
			ID:        42,
			Format:    "TV_SHORT",
			Status:    "RELEASING",
			Episodes:  intPtr(12),
			Title:     aniListTitle{English: "Koupen-chan"},
			StartDate: aniListDate{Year: intPtr(2025)},
		},
	}

	cands := collapseAnimeSearchResults(raw, "Koupen-chan")
	if len(cands) != 1 {
		t.Fatalf("expected 1 candidate, got %d", len(cands))
	}
	wantSubtitle := "TV Short · 2025 · 12 ep"
	if cands[0].Subtitle != wantSubtitle {
		t.Errorf("subtitle: want %q got %q", wantSubtitle, cands[0].Subtitle)
	}
}

func TestLabelChronologicalSeasonsFormatAware(t *testing.T) {
	chain := []*aniListMedia{
		{ID: 1, Format: "TV", Title: aniListTitle{English: "Saga of Tanya the Evil"}, Episodes: intPtr(12)},
		{ID: 2, Format: "MOVIE", Title: aniListTitle{English: "Saga of Tanya the Evil: The Movie"}, Episodes: intPtr(1)},
		{ID: 3, Format: "OVA", Title: aniListTitle{English: "Saga of Tanya the Evil: Operation Desert Pasta"}, Episodes: intPtr(1)},
	}
	parts := LabelChronologicalSeasons(chain)
	want := []string{"Season 1", "Movie", "OVA"}
	if len(parts) != len(want) {
		t.Fatalf("expected %d parts, got %d: %+v", len(want), len(parts), parts)
	}
	for i, w := range want {
		if parts[i].Label != w {
			t.Errorf("part %d: want %q, got %q", i, w, parts[i].Label)
		}
	}

	multi := []*aniListMedia{
		{ID: 1, Format: "TV", Title: aniListTitle{English: "Show"}, Episodes: intPtr(12)},
		{ID: 2, Format: "MOVIE", Title: aniListTitle{English: "Show Movie 1"}, Episodes: intPtr(1)},
		{ID: 3, Format: "TV", Title: aniListTitle{English: "Show Season 2"}, Episodes: intPtr(12)},
		{ID: 4, Format: "MOVIE", Title: aniListTitle{English: "Show Movie 2"}, Episodes: intPtr(1)},
		{ID: 5, Format: "SPECIAL", Title: aniListTitle{English: "Show Special"}, Episodes: intPtr(2)},
		{ID: 6, Format: "TV", Title: aniListTitle{English: "Show Season 2 Part 2"}, Episodes: intPtr(12)},
	}
	mp := LabelChronologicalSeasons(multi)
	wantMulti := []string{"Season 1", "Movie 1", "Season 2 Part 1", "Movie 2", "Special", "Season 2 Part 2"}
	for i, w := range wantMulti {
		if mp[i].Label != w {
			t.Errorf("multi part %d: want %q, got %q", i, w, mp[i].Label)
		}
	}
}
