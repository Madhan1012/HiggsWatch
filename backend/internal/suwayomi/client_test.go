package suwayomi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEnsureLocalSource(t *testing.T) {
	if err := EnsureLocalSource("0"); err != nil {
		t.Fatalf("expected nil for sourceId 0, got %v", err)
	}
	for _, bad := range []string{"", "1", "1234567890", "-1"} {
		if err := EnsureLocalSource(bad); !errors.Is(err, ErrNotLocalSource) {
			t.Fatalf("expected ErrNotLocalSource for %q, got %v", bad, err)
		}
	}
}

func TestFetchLocalMangasPaging(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Query     string         `json:"query"`
			Variables map[string]any `json:"variables"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		page := int(req.Variables["page"].(float64))
		w.Header().Set("Content-Type", "application/json")
		if page == 1 {
			_, _ = w.Write([]byte(`{"data":{"fetchSourceManga":{"hasNextPage":true,"mangas":[{"id":10,"title":"Series A","url":"Series A","sourceId":"0","thumbnailUrl":"/api/v1/manga/10/thumbnail"}]}}}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":{"fetchSourceManga":{"hasNextPage":false,"mangas":[{"id":11,"title":"Series B","url":"Series B","sourceId":"0","thumbnailUrl":"/api/v1/manga/11/thumbnail"}]}}}`))
	}))
	defer srv.Close()

	c := NewClient()
	got, err := c.FetchLocalMangas(context.Background(), Config{Enabled: true, URL: srv.URL})
	if err != nil {
		t.Fatalf("FetchLocalMangas: %v", err)
	}
	if len(got) != 2 || got[0].ID != 10 || got[1].ID != 11 {
		t.Fatalf("unexpected mangas: %+v", got)
	}
}

func TestFetchMangaChaptersRejectsNonLocalBeforeMutation(t *testing.T) {
	mutationCalled := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Query string `json:"query"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(req.Query, "fetchMangaAndChapters") {
			mutationCalled = true
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_, _ = w.Write([]byte(`{"data":{"manga":{"id":99,"title":"Online","url":"/m/99","sourceId":"2499283573021220255","thumbnailUrl":"/api/v1/manga/99/thumbnail"}}}`))
	}))
	defer srv.Close()

	c := NewClient()
	_, _, err := c.FetchMangaChapters(context.Background(), Config{Enabled: true, URL: srv.URL}, 99)
	if !errors.Is(err, ErrNotLocalSource) {
		t.Fatalf("expected ErrNotLocalSource, got %v", err)
	}
	if mutationCalled {
		t.Fatal("fetchMangaAndChapters mutation must not be invoked for non-local sourceId")
	}
}

func TestFetchChapterPagesRejectsNonLocalBeforeMutation(t *testing.T) {
	mutationCalled := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Query string `json:"query"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(req.Query, "fetchChapterPages") {
			mutationCalled = true
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_, _ = w.Write([]byte(`{"data":{"chapter":{"id":500,"manga":{"id":99,"sourceId":"12345"}}}}`))
	}))
	defer srv.Close()

	c := NewClient()
	_, err := c.FetchChapterPages(context.Background(), Config{Enabled: true, URL: srv.URL}, 500)
	if !errors.Is(err, ErrNotLocalSource) {
		t.Fatalf("expected ErrNotLocalSource, got %v", err)
	}
	if mutationCalled {
		t.Fatal("fetchChapterPages mutation must not be invoked for non-local sourceId")
	}
}

func TestFetchChapterPagesLocalSuccess(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Query string `json:"query"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(req.Query, "fetchChapterPages") {
			_, _ = w.Write([]byte(`{"data":{"fetchChapterPages":{"chapter":{"id":501,"name":"Chapter 012.5 - Side","chapterNumber":12.5,"pageCount":2,"manga":{"id":10,"sourceId":"0"}},"pages":["/api/v1/manga/10/chapter/1/page/0","/api/v1/manga/10/chapter/1/page/1"]}}}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":{"chapter":{"id":501,"manga":{"id":10,"sourceId":"0"}}}}`))
	}))
	defer srv.Close()

	c := NewClient()
	res, err := c.FetchChapterPages(context.Background(), Config{Enabled: true, URL: srv.URL}, 501)
	if err != nil {
		t.Fatalf("FetchChapterPages: %v", err)
	}
	if res.ChapterNumber != 12.5 || res.PageCount != 2 || len(res.Pages) != 2 {
		t.Fatalf("unexpected pages result: %+v", res)
	}
}
