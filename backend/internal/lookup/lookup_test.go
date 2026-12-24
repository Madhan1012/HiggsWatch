package lookup

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"higgswatch/internal/models"
)

func intPtr(v int) *int { return &v }

func TestSubcategoryMappings(t *testing.T) {
	if got := MapAnimeSubcategory("OVA", intPtr(24)); got != "OVA" {
		t.Errorf("OVA mismatch: %s", got)
	}
	if got := MapAnimeSubcategory("SPECIAL", intPtr(24)); got != "Specials" {
		t.Errorf("SPECIAL mismatch: %s", got)
	}
	if got := MapAnimeSubcategory("TV_SHORT", intPtr(12)); got != "Sub 10" {
		t.Errorf("TV_SHORT mismatch: %s", got)
	}
	if got := MapAnimeSubcategory("TV", intPtr(5)); got != "Sub 10" {
		t.Errorf("duration<=10 mismatch: %s", got)
	}
	if got := MapAnimeSubcategory("TV", intPtr(24)); got != "Default" {
		t.Errorf("TV 24m mismatch: %s", got)
	}

	if got := MapMangaSubcategory("NOVEL", "JP"); got != "Novel" {
		t.Errorf("NOVEL mismatch: %s", got)
	}
	if got := MapMangaSubcategory("MANGA", "KR"); got != "Manhwa" {
		t.Errorf("KR mismatch: %s", got)
	}
	if got := MapMangaSubcategory("MANGA", "CN"); got != "Manhua" {
		t.Errorf("CN mismatch: %s", got)
	}
	if got := MapMangaSubcategory("MANGA", "TW"); got != "Manhua" {
		t.Errorf("TW mismatch: %s", got)
	}
	if got := MapMangaSubcategory("MANGA", "JP"); got != "Manga" {
		t.Errorf("JP mismatch: %s", got)
	}
}

func TestAnimeMultiSeasonChaining(t *testing.T) {
	mediaDB := map[int]map[string]any{
		1: {
			"id":              1,
			"type":            "ANIME",
			"title":           map[string]any{"english": "Overlord", "romaji": "Overlord", "native": "オーバーロード"},
			"bannerImage":     "https://img.example.com/overlord-banner.jpg",
			"coverImage":      map[string]any{"extraLarge": "https://img.example.com/overlord-xl.jpg"},
			"genres":          []string{"Action", "Fantasy", "Action", "Adventure"},
			"format":          "TV",
			"episodes":        13,
			"duration":        24,
			"seasonYear":      2015,
			"countryOfOrigin": "JP",
			"relations": map[string]any{
				"edges": []map[string]any{
					{"relationType": "SEQUEL", "node": map[string]any{"id": 2, "type": "ANIME", "format": "TV"}},
					{"relationType": "ADAPTATION", "node": map[string]any{"id": 900, "type": "MANGA", "format": "NOVEL"}},
				},
			},
		},
		2: {
			"id":              2,
			"type":            "ANIME",
			"title":           map[string]any{"english": "Overlord II", "romaji": "Overlord II"},
			"bannerImage":     "",
			"coverImage":      map[string]any{"extraLarge": "https://img.example.com/overlord2-xl.jpg"},
			"genres":          []string{"Action", "Fantasy"},
			"format":          "TV",
			"episodes":        13,
			"duration":        24,
			"seasonYear":      2018,
			"countryOfOrigin": "JP",
			"relations": map[string]any{
				"edges": []map[string]any{
					{"relationType": "PREQUEL", "node": map[string]any{"id": 1, "type": "ANIME", "format": "TV"}},
					{"relationType": "SEQUEL", "node": map[string]any{"id": 3, "type": "ANIME", "format": "TV"}},
				},
			},
		},
		3: {
			"id":              3,
			"type":            "ANIME",
			"title":           map[string]any{"english": "Overlord III", "romaji": "Overlord III"},
			"bannerImage":     "",
			"coverImage":      map[string]any{"extraLarge": "https://img.example.com/overlord3-xl.jpg"},
			"genres":          []string{"Action", "Fantasy"},
			"format":          "TV",
			"episodes":        13,
			"duration":        24,
			"seasonYear":      2018,
			"countryOfOrigin": "JP",
			"relations": map[string]any{
				"edges": []map[string]any{
					{"relationType": "PREQUEL", "node": map[string]any{"id": 2, "type": "ANIME", "format": "TV"}},
				},
			},
		},
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Variables map[string]any `json:"variables"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		idFloat, _ := req.Variables["id"].(float64)
		m := mediaDB[int(idFloat)]
		_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"Media": m}})
	}))
	defer srv.Close()

	client := NewClient(Options{AniListURL: srv.URL})
	detail, err := client.GetDetail(context.Background(), models.CategoryAnime, "anilist", "2")
	if err != nil {
		t.Fatalf("GetDetail failed: %v", err)
	}
	if len(detail.Parts) != 3 {
		t.Fatalf("expected 3 seasons, got %d: %+v", len(detail.Parts), detail.Parts)
	}
	if detail.Parts[0].Label != "Season 1" || detail.Parts[2].Label != "Season 3" {
		t.Errorf("unexpected season labels: %+v", detail.Parts)
	}
	if detail.CoverURL != "https://img.example.com/overlord2-xl.jpg" || detail.HasBannerImage {
		t.Errorf("unexpected cover resolution: url=%s banner=%v", detail.CoverURL, detail.HasBannerImage)
	}
}

func TestMovieFallbackMergesAniListAndITunes(t *testing.T) {
	aniSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": map[string]any{
				"Page": map[string]any{
					"media": []map[string]any{
						{
							"id":          101,
							"title":       map[string]any{"english": "Your Name.", "romaji": "Kimi no Na wa."},
							"bannerImage": "https://img.example.com/yourname.jpg",
							"genres":      []string{"Drama", "Romance"},
							"format":      "MOVIE",
							"seasonYear":  2016,
						},
					},
				},
			},
		})
	}))
	defer aniSrv.Close()

	itSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"results": []map[string]any{
				{
					"trackId":          555,
					"trackName":        "Vikram",
					"artworkUrl100":    "https://mzstatic.example.com/100x100bb.jpg",
					"primaryGenreName": "Tamil",
					"releaseDate":      "2022-06-03T07:00:00Z",
				},
			},
		})
	}))
	defer itSrv.Close()

	client := NewClient(Options{AniListURL: aniSrv.URL, ITunesURL: itSrv.URL})
	results, err := client.Search(context.Background(), models.CategoryMovie, "test")
	if err != nil {
		t.Fatalf("Search failed: %v", err)
	}
	if len(results) != 2 {
		t.Fatalf("expected 2 merged movie candidates, got %d", len(results))
	}
	if results[0].Subcategory != "Anime" || results[1].Subcategory != "Tamil" {
		t.Errorf("unexpected movie subcategories: %+v", results)
	}
	if results[1].CoverURL != "https://mzstatic.example.com/1200x1200bb.jpg" {
		t.Errorf("expected upgraded iTunes artwork, got %s", results[1].CoverURL)
	}
}

func TestAniListRateLimitHandling(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "42")
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer srv.Close()

	client := NewClient(Options{AniListURL: srv.URL})
	_, err := client.Search(context.Background(), models.CategoryAnime, "Overlord")
	var rl *RateLimitError
	if !errors.As(err, &rl) {
		t.Fatalf("expected RateLimitError, got %v", err)
	}
	if rl.RetryAfter != 42 {
		t.Errorf("expected retry_after=42, got %d", rl.RetryAfter)
	}
}
