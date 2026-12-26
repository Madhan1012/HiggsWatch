package lookup

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"higgswatch/internal/artwork"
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

func TestAnimeMultiSeasonChainingAndSplitArtwork(t *testing.T) {
	mediaDB := map[int]map[string]any{
		1: {
			"id":              1,
			"type":            "ANIME",
			"title":           map[string]any{"english": "Overlord", "romaji": "Overlord"},
			"bannerImage":     "https://s4.anilist.co/file/anilistcdn/media/anime/banner/1.jpg",
			"coverImage":      map[string]any{"extraLarge": "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1.png"},
			"genres":          []string{"Action", "Fantasy", "Action", "Adventure"},
			"format":          "TV",
			"episodes":        13,
			"duration":        24,
			"seasonYear":      2015,
			"countryOfOrigin": "JP",
			"relations": map[string]any{
				"edges": []map[string]any{
					{"relationType": "SEQUEL", "node": map[string]any{"id": 2, "type": "ANIME", "format": "TV"}},
				},
			},
		},
		2: {
			"id":              2,
			"type":            "ANIME",
			"title":           map[string]any{"english": "Overlord II", "romaji": "Overlord II"},
			"bannerImage":     "https://s4.anilist.co/file/anilistcdn/media/anime/banner/2.jpg",
			"coverImage":      map[string]any{"extraLarge": "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx2.png"},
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
			"coverImage":      map[string]any{"extraLarge": "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx3.png"},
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
		if idFloat, ok := req.Variables["id"].(float64); ok {
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"Media": mediaDB[int(idFloat)]}})
			return
		}
		if rawIDs, ok := req.Variables["ids"].([]any); ok {
			items := []map[string]any{}
			for _, x := range rawIDs {
				if m, ok := mediaDB[int(x.(float64))]; ok {
					items = append(items, m)
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"Page": map[string]any{"media": items}}})
		}
	}))
	defer srv.Close()

	client := NewClient(Options{AniListURL: srv.URL, SkipValidation: true})
	detail, err := client.GetDetail(context.Background(), models.CategoryAnime, "anilist", "2")
	if err != nil {
		t.Fatalf("GetDetail failed: %v", err)
	}
	if len(detail.Parts) != 3 {
		t.Fatalf("expected 3 seasons, got %d", len(detail.Parts))
	}
	if detail.CoverSource != "anilist" || detail.CoverURL != "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1.png" {
		t.Errorf("expected canonical root portrait coverURL, got url=%s src=%s", detail.CoverURL, detail.CoverSource)
	}
	if detail.BannerSource != "anilist" || detail.BannerURL != "https://s4.anilist.co/file/anilistcdn/media/anime/banner/1.jpg" {
		t.Errorf("expected canonical root bannerURL, got url=%s src=%s", detail.BannerURL, detail.BannerSource)
	}
}

func TestMangaDexPrefersVolume1Cover(t *testing.T) {
	covers := []mangaDexCoverItem{
		{ID: "c15"},
		{ID: "c1"},
		{ID: "c2"},
	}
	covers[0].Attributes.Volume = "15"
	covers[0].Attributes.FileName = "vol15.jpg"
	covers[1].Attributes.Volume = "1"
	covers[1].Attributes.FileName = "vol1.jpg"
	covers[2].Attributes.Volume = "2"
	covers[2].Attributes.FileName = "vol2.jpg"

	if got := PickMangaDexCoverFilename(covers, true); got != "vol1.jpg" {
		t.Errorf("expected vol1.jpg when preferVol1=true, got %s", got)
	}
	if got := PickMangaDexCoverFilename(covers, false); got != "vol15.jpg" {
		t.Errorf("expected first item when preferVol1=false, got %s", got)
	}
}

func TestTMDBImagePickerRejectsWrongOrientation(t *testing.T) {
	posters := []tmdbImageItem{
		{FilePath: "/landscape.jpg", Width: 1280, Height: 720, ISO6391: "en", VoteCount: 100},
		{FilePath: "/tiny.jpg", Width: 200, Height: 300, ISO6391: "en", VoteCount: 50},
		{FilePath: "/good.jpg", Width: 600, Height: 900, ISO6391: "en", VoteCount: 10},
	}
	u, w, h := PickBestTMDBImage(posters, artwork.KindPortraitCover)
	if u != "https://image.tmdb.org/t/p/w780/good.jpg" || w != 600 || h != 900 {
		t.Errorf("expected /good.jpg 600x900, got %s %dx%d", u, w, h)
	}

	backdrops := []tmdbImageItem{
		{FilePath: "/portrait.jpg", Width: 600, Height: 900, ISO6391: "en", VoteCount: 100},
		{FilePath: "/wide.jpg", Width: 1920, Height: 1080, ISO6391: "en", VoteCount: 5},
	}
	bu, bw, bh := PickBestTMDBImage(backdrops, artwork.KindHeroBanner)
	if bu != "https://image.tmdb.org/t/p/w1280/wide.jpg" || bw != 1920 || bh != 1080 {
		t.Errorf("expected /wide.jpg 1920x1080, got %s %dx%d", bu, bw, bh)
	}
}

func TestAnimeChainSkipsUnreleasedAndCancelledSequels(t *testing.T) {
	mediaDB := map[int]map[string]any{
		1: {
			"id": 1, "type": "ANIME", "title": map[string]any{"english": "Test Show"},
			"format": "TV", "status": "FINISHED", "episodes": 12,
			"relations": map[string]any{"edges": []map[string]any{
				{"relationType": "SEQUEL", "node": map[string]any{"id": 2, "type": "ANIME", "format": "TV", "status": "RELEASING"}},
			}},
		},
		2: {
			"id": 2, "type": "ANIME", "title": map[string]any{"english": "Test Show S2"},
			"format": "TV", "status": "RELEASING", "episodes": nil,
			"relations": map[string]any{"edges": []map[string]any{
				{"relationType": "PREQUEL", "node": map[string]any{"id": 1, "type": "ANIME", "format": "TV", "status": "FINISHED"}},
				{"relationType": "SEQUEL", "node": map[string]any{"id": 3, "type": "ANIME", "format": "TV", "status": "NOT_YET_RELEASED"}},
			}},
		},
		3: {
			"id": 3, "type": "ANIME", "title": map[string]any{"english": "Test Show S3 TBA"},
			"format": "TV", "status": "NOT_YET_RELEASED", "episodes": nil,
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
				if m, ok := mediaDB[int(x.(float64))]; ok {
					items = append(items, m)
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"Page": map[string]any{"media": items}}})
		}
	}))
	defer srv.Close()

	client := NewClient(Options{AniListURL: srv.URL, SkipValidation: true})
	detail, err := client.GetDetail(context.Background(), models.CategoryAnime, "anilist", "1")
	if err != nil {
		t.Fatalf("GetDetail failed: %v", err)
	}
	if len(detail.Parts) != 2 {
		t.Fatalf("expected 2 seasons (FINISHED + RELEASING, skipping NOT_YET_RELEASED), got %d: %+v", len(detail.Parts), detail.Parts)
	}
	if detail.Parts[0].Label != "Season 1" || detail.Parts[1].Label != "Season 2" {
		t.Errorf("unexpected labels: %+v", detail.Parts)
	}
}

func TestAniListRateLimitHandling(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "42")
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer srv.Close()

	client := NewClient(Options{AniListURL: srv.URL, SkipValidation: true})
	_, err := client.Search(context.Background(), models.CategoryAnime, "Overlord")
	var rl *RateLimitError
	if !errors.As(err, &rl) {
		t.Fatalf("expected RateLimitError, got %v", err)
	}
	if rl.RetryAfter != 42 {
		t.Errorf("expected retry_after=42, got %d", rl.RetryAfter)
	}
}

func TestCleanSynopsis(t *testing.T) {
	raw := "A young <i>wizard</i> learns magic.<br><br>Check [Wiki](https://example.com) &amp; **enjoy**!<br/>  Second   line."
	got := CleanSynopsis(raw)
	want := "A young wizard learns magic.\n\nCheck Wiki & enjoy!\nSecond line."
	if got != want {
		t.Errorf("CleanSynopsis mismatch:\ngot:  %q\nwant: %q", got, want)
	}
}
