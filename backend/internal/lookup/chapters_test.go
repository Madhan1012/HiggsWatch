package lookup

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestMangaUpdatesExtractionAndUserAgent(t *testing.T) {
	var seenUA string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenUA = r.Header.Get("User-Agent")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"results": []map[string]any{
				{
					"record": map[string]any{
						"series_id":      12345,
						"title":          "Nano Machine",
						"type":           "Manhwa",
						"latest_chapter": 248,
						"completed":      false,
						"status":         "Ongoing",
						"image":          map[string]any{"url": map[string]any{"original": "https://cdn.mangaupdates.com/bad-cover.jpg"}},
					},
				},
			},
		})
	}))
	defer srv.Close()

	c := NewClient(Options{MangaUpdatesURL: srv.URL, SkipValidation: true})
	res, err := c.ResolveMangaLatestChapter(context.Background(), ResolveMangaChapterQuery{
		Title:     "Nano Machine",
		MangaType: "Manhwa",
	})
	if err != nil {
		t.Fatalf("resolve failed: %v", err)
	}
	if seenUA != mangaUpdatesUserAgent {
		t.Errorf("expected User-Agent %q, got %q", mangaUpdatesUserAgent, seenUA)
	}
	if res == nil || res.LatestChapter != 248 || res.MangaUpdatesID != 12345 || res.Source != "mangaupdates" {
		t.Fatalf("unexpected chapter result: %+v", res)
	}
}

func TestParseMangaDexAggregateHighest(t *testing.T) {
	raw := []byte(`{
		"volumes": {
			"1": { "chapters": { "1": {"chapter":"1"}, "none": {"chapter":"none"} } },
			"2": { "chapters": { "145.5": {"chapter":"145.5"}, "9999": {"chapter":"9999"}, "special": {"chapter":"0"} } }
		}
	}`)
	val, ok := ParseMangaDexAggregateHighest(raw)
	if !ok || val != 145.5 {
		t.Fatalf("expected 145.5 (ignoring none and 9999), got val=%v ok=%v", val, ok)
	}
}
