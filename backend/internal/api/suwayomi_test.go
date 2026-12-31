package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"higgswatch/internal/db"
	"higgswatch/internal/models"
	"higgswatch/internal/service"
)

func TestSanitizeSuwayomiUpstreamPath(t *testing.T) {
	goodCases := []struct {
		in   string
		want string
	}{
		{"/api/v1/manga/10/chapter/1/page/0", "/api/v1/manga/10/chapter/1/page/0"},
		{"/api/v1/manga/10/chapter/1/page/0?updateProgress=true&foo=bar", "/api/v1/manga/10/chapter/1/page/0?foo=bar"},
		{"/api/v1/manga/10/chapter/1/page/0?UPDATEPROGRESS=1", "/api/v1/manga/10/chapter/1/page/0"},
		{"/api/v1/manga/10/thumbnail", "/api/v1/manga/10/thumbnail"},
	}
	for _, tc := range goodCases {
		got, err := sanitizeSuwayomiUpstreamPath(tc.in)
		if err != nil {
			t.Fatalf("sanitize(%q) unexpected err: %v", tc.in, err)
		}
		if got != tc.want {
			t.Fatalf("sanitize(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	badCases := []string{
		"",
		"http://evil.example/api/v1/manga/1/thumbnail",
		"https://127.0.0.1:4567/api/v1/manga/1/thumbnail",
		"//evil.example/api/v1/manga/1/thumbnail",
		"/api/v1/manga/../../etc/passwd",
		"/api/v1/manga/%2e%2e/%2e%2e/secret",
		"/api/v1/manga\\1\\page",
		"/api/v1/manga/1\x00/page",
		"/api/graphql",
		"/other/path",
	}
	for _, in := range badCases {
		if got, err := sanitizeSuwayomiUpstreamPath(in); err == nil {
			t.Fatalf("sanitize(%q) succeeded with %q, expected error", in, got)
		}
	}
}

func setupSuwayomiTestHandler(t *testing.T, upstreamURL string) (*Handler, *http.ServeMux, *service.Service) {
	t.Helper()
	conn, err := db.Open(":memory:")
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	svc := service.New(conn)
	en := true
	if _, err := svc.UpdateSuwayomiConfig(service.SuwayomiConfigPatch{
		Enabled: &en,
		URL:     &upstreamURL,
	}); err != nil {
		t.Fatalf("UpdateSuwayomiConfig: %v", err)
	}
	h := New(svc)
	mux := http.NewServeMux()
	h.Register(mux)
	return h, mux, svc
}

func TestSuwayomiProxyGuardsAndCache(t *testing.T) {
	var gqlFetchPagesCalls atomic.Int32
	var lastPageQuery atomic.Value

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/graphql" {
			var req struct {
				Query     string         `json:"query"`
				Variables map[string]any `json:"variables"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			w.Header().Set("Content-Type", "application/json")

			switch {
			case strings.Contains(req.Query, "fetchChapterPages"):
				gqlFetchPagesCalls.Add(1)
				cid := int(req.Variables["cid"].(float64))
				switch cid {
				case 701:
					_, _ = w.Write([]byte(`{"data":{"fetchChapterPages":{"chapter":{"id":701,"name":"Ch 1","chapterNumber":1,"pageCount":3,"manga":{"id":10,"sourceId":"0"}},"pages":["/api/v1/manga/10/chapter/1/page/0?updateProgress=true","/api/v1/manga/10/chapter/1/page/badmime","/api/v1/manga/10/chapter/1/page/oversize_cl"]}}}`))
				case 702:
					_, _ = w.Write([]byte(`{"data":{"fetchChapterPages":{"chapter":{"id":702,"name":"Ch 2","chapterNumber":2,"pageCount":1,"manga":{"id":10,"sourceId":"0"}},"pages":["/api/v1/manga/10/chapter/2/page/oversize_chunked"]}}}`))
				case 703:
					_, _ = w.Write([]byte(`{"data":{"fetchChapterPages":{"chapter":{"id":703,"name":"Ch 3","chapterNumber":3,"pageCount":1,"manga":{"id":10,"sourceId":"0"}},"pages":["/api/v1/../../etc/passwd"]}}}`))
				default:
					_, _ = w.Write([]byte(`{"data":{"fetchChapterPages":{"chapter":{"id":` + jsonNum(cid) + `,"name":"Ch","chapterNumber":1,"pageCount":1,"manga":{"id":10,"sourceId":"0"}},"pages":["/api/v1/manga/10/chapter/1/page/0"]}}}`))
				}
				return

			case strings.Contains(req.Query, "chapter(id:"):
				cid := int(req.Variables["id"].(float64))
				if cid == 999 {
					_, _ = w.Write([]byte(`{"data":{"chapter":{"id":999,"manga":{"id":99,"sourceId":"123456"}}}}`))
					return
				}
				_, _ = w.Write([]byte(`{"data":{"chapter":{"id":` + jsonNum(cid) + `,"manga":{"id":10,"sourceId":"0"}}}}`))
				return

			case strings.Contains(req.Query, "manga(id:"):
				mid := int(req.Variables["id"].(float64))
				if mid == 99 {
					_, _ = w.Write([]byte(`{"data":{"manga":{"id":99,"title":"Online","url":"online","sourceId":"123456","thumbnailUrl":"/api/v1/manga/99/thumbnail"}}}`))
					return
				}
				_, _ = w.Write([]byte(`{"data":{"manga":{"id":10,"title":"Local One","url":"Local One","sourceId":"0","thumbnailUrl":"/api/v1/manga/10/thumbnail"}}}`))
				return
			}
		}

		switch r.URL.Path {
		case "/api/v1/manga/10/chapter/1/page/0":
			lastPageQuery.Store(r.URL.RawQuery)
			w.Header().Set("Content-Type", "image/webp")
			_, _ = w.Write([]byte("WEBPBYTES"))
		case "/api/v1/manga/10/chapter/1/page/badmime":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html>not an image</html>"))
		case "/api/v1/manga/10/chapter/1/page/oversize_cl":
			w.Header().Set("Content-Type", "image/jpeg")
			w.Header().Set("Content-Length", "99999999")
			w.WriteHeader(http.StatusOK)
		case "/api/v1/manga/10/chapter/2/page/oversize_chunked":
			w.Header().Set("Content-Type", "image/jpeg")
			// Flush headers without Content-Length so resp.ContentLength == -1.
			fl, _ := w.(http.Flusher)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(bytes.Repeat([]byte("A"), 2048))
			if fl != nil {
				fl.Flush()
			}
		case "/api/v1/manga/10/thumbnail":
			w.Header().Set("Content-Type", "image/avif")
			_, _ = w.Write([]byte("AVIFCOVER"))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	h, mux, _ := setupSuwayomiTestHandler(t, upstream.URL)
	// Use a small 1 KiB limit for fast oversize tests (verify default was 25 MiB first).
	if h.suwayomiProxy.maxPageBytes != 25<<20 {
		t.Fatalf("expected default maxPageBytes=25MiB, got %d", h.suwayomiProxy.maxPageBytes)
	}
	h.suwayomiProxy.maxPageBytes = 1024

	// 1. Non-local sourceId returns 403 on pages, page image, and cover.
	for _, u := range []string{
		"/api/v1/suwayomi/chapters/999/pages",
		"/api/v1/suwayomi/chapters/999/pages/0",
		"/api/v1/suwayomi/manga/99/cover",
	} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, u, nil))
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s expected 403 for non-local sourceId, got %d (%s)", u, rec.Code, rec.Body.String())
		}
	}

	// 2. Valid local page streams image with nosniff and strips updateProgress.
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/chapters/701/pages/0", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "WEBPBYTES" {
		t.Fatalf("page 0 status=%d body=%q", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("expected nosniff header, got %q", rec.Header().Get("X-Content-Type-Options"))
	}
	if q, _ := lastPageQuery.Load().(string); strings.Contains(strings.ToLower(q), "updateprogress") {
		t.Fatalf("updateProgress was not stripped: %q", q)
	}

	// 3. Cache hit serves page again without calling GraphQL fetchChapterPages again.
	beforeCalls := gqlFetchPagesCalls.Load()
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/chapters/701/pages/0", nil))
	if rec2.Code != http.StatusOK || gqlFetchPagesCalls.Load() != beforeCalls {
		t.Fatalf("expected cache hit without extra GraphQL call; before=%d after=%d", beforeCalls, gqlFetchPagesCalls.Load())
	}

	// 4. Wrong MIME type rejected.
	recMime := httptest.NewRecorder()
	mux.ServeHTTP(recMime, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/chapters/701/pages/1", nil))
	if recMime.Code != http.StatusBadGateway {
		t.Fatalf("expected 502 for wrong MIME, got %d", recMime.Code)
	}

	// 5. Oversize with Content-Length rejected BEFORE writing image headers.
	recCL := httptest.NewRecorder()
	mux.ServeHTTP(recCL, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/chapters/701/pages/2", nil))
	if recCL.Code != http.StatusBadGateway || strings.HasPrefix(recCL.Header().Get("Content-Type"), "image/") {
		t.Fatalf("expected 502 JSON error before image headers, got %d ct=%q", recCL.Code, recCL.Header().Get("Content-Type"))
	}

	// 6. Traversal in upstream page path rejected.
	recTrav := httptest.NewRecorder()
	mux.ServeHTTP(recTrav, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/chapters/703/pages", nil))
	if recTrav.Code != http.StatusBadGateway {
		t.Fatalf("expected 502 on traversal upstream path, got %d", recTrav.Code)
	}

	// 7. Oversize chunked (Content-Length == -1) panics with http.ErrAbortHandler,
	// and real HTTP client observes aborted transfer rather than clean completion.
	var panicked any
	func() {
		defer func() { panicked = recover() }()
		recChunk := httptest.NewRecorder()
		mux.ServeHTTP(recChunk, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/chapters/702/pages/0", nil))
	}()
	if panicked != http.ErrAbortHandler {
		t.Fatalf("expected panic(http.ErrAbortHandler) on chunked oversize, got %v", panicked)
	}

	// Verify real net/http server aborts connection cleanly on ErrAbortHandler.
	front := httptest.NewServer(mux)
	defer front.Close()
	resp, err := http.Get(front.URL + "/api/v1/suwayomi/chapters/702/pages/0")
	if err == nil {
		defer resp.Body.Close()
		_, readErr := io.ReadAll(resp.Body)
		if readErr == nil {
			t.Fatal("expected aborted/truncated read error from real HTTP server on chunked oversize")
		}
	}

	// 8. Cover proxy works for local manga with AVIF + nosniff.
	recCov := httptest.NewRecorder()
	mux.ServeHTTP(recCov, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/manga/10/cover", nil))
	if recCov.Code != http.StatusOK || recCov.Body.String() != "AVIFCOVER" || recCov.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("cover status=%d body=%q nosniff=%q", recCov.Code, recCov.Body.String(), recCov.Header().Get("X-Content-Type-Options"))
	}

	// 9. Cache holds at most 8 chapters (LRU eviction) and clears on URL change.
	h.suwayomiProxy.clearCache()
	for cid := 801; cid <= 810; cid++ {
		recLoop := httptest.NewRecorder()
		mux.ServeHTTP(recLoop, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/chapters/"+jsonNum(cid)+"/pages", nil))
		if recLoop.Code != http.StatusOK {
			t.Fatalf("cid %d status=%d", cid, recLoop.Code)
		}
	}
	h.suwayomiProxy.mu.Lock()
	cacheLen := len(h.suwayomiProxy.entries)
	_, has801 := h.suwayomiProxy.entries[801]
	_, has810 := h.suwayomiProxy.entries[810]
	h.suwayomiProxy.mu.Unlock()
	if cacheLen != 8 || has801 || !has810 {
		t.Fatalf("expected LRU cache len=8 without 801 and with 810; got len=%d has801=%v has810=%v", cacheLen, has801, has810)
	}

	// Changing URL clears cache.
	patchBody := strings.NewReader(`{"url":"http://127.0.0.1:4568"}`)
	recPatch := httptest.NewRecorder()
	mux.ServeHTTP(recPatch, httptest.NewRequest(http.MethodPatch, "/api/v1/suwayomi/config", patchBody))
	if recPatch.Code != http.StatusOK {
		t.Fatalf("patch config status=%d", recPatch.Code)
	}
	h.suwayomiProxy.mu.Lock()
	afterClearLen := len(h.suwayomiProxy.entries)
	h.suwayomiProxy.mu.Unlock()
	if afterClearLen != 0 {
		t.Fatalf("expected cache cleared after URL change, got %d", afterClearLen)
	}
}

func TestSuwayomiProxySemaphoreCancellation(t *testing.T) {
	gate := make(chan struct{})
	var inFlight atomic.Int32
	allBusy := make(chan struct{})
	var once sync.Once

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/graphql" {
			w.Header().Set("Content-Type", "application/json")
			if strings.Contains(readBody(r), "fetchChapterPages") {
				_, _ = w.Write([]byte(`{"data":{"fetchChapterPages":{"chapter":{"id":100,"name":"Ch 1","chapterNumber":1,"pageCount":1,"manga":{"id":10,"sourceId":"0"}},"pages":["/api/v1/manga/10/chapter/1/page/0"]}}}`))
				return
			}
			_, _ = w.Write([]byte(`{"data":{"chapter":{"id":100,"manga":{"id":10,"sourceId":"0"}}}}`))
			return
		}
		if inFlight.Add(1) == maxSuwayomiConcurrentPages {
			once.Do(func() { close(allBusy) })
		}
		defer inFlight.Add(-1)
		<-gate
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write([]byte("PNG"))
	}))
	defer upstream.Close()

	_, mux, _ := setupSuwayomiTestHandler(t, upstream.URL)

	// Warm the chapter pages cache first.
	recWarm := httptest.NewRecorder()
	mux.ServeHTTP(recWarm, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/chapters/100/pages", nil))
	if recWarm.Code != http.StatusOK {
		t.Fatalf("warm pages status=%d", recWarm.Code)
	}

	// Fill all 6 semaphore slots.
	var wg sync.WaitGroup
	for i := 0; i < maxSuwayomiConcurrentPages; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/chapters/100/pages/0", nil))
		}()
	}
	select {
	case <-allBusy:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for 6 proxy slots to fill")
	}

	// 7th request cancels while waiting for a slot -> must exit promptly.
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/chapters/100/pages/0", nil).WithContext(ctx)
		mux.ServeHTTP(rec, req)
	}()
	time.Sleep(40 * time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("cancelled waiting request did not exit promptly")
	}

	close(gate)
	wg.Wait()
}

func TestSuwayomiLibraryMatchingAndFailedSyncPreservesData(t *testing.T) {
	failUpstream := atomic.Bool{}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if failUpstream.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		body := readBody(r)
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.Contains(body, "fetchSourceManga"):
			_, _ = w.Write([]byte(`{"data":{"fetchSourceManga":{"hasNextPage":false,"mangas":[
				{"id":10,"title":"Absolute Regression","url":"Absolute Regression","sourceId":"0","thumbnailUrl":"/api/v1/manga/10/thumbnail"},
				{"id":11,"title":"Solo Unmatched Series","url":"Solo Unmatched Series","sourceId":"0","thumbnailUrl":"/api/v1/manga/11/thumbnail"}
			]}}}`))
		case strings.Contains(body, "fetchMangaAndChapters"):
			_, _ = w.Write([]byte(`{"data":{"fetchMangaAndChapters":{"manga":{"id":10,"title":"Absolute Regression","url":"Absolute Regression","sourceId":"0","thumbnailUrl":"/api/v1/manga/10/thumbnail"},"chapters":[
				{"id":1001,"name":"Chapter 001","chapterNumber":1,"pageCount":-1,"sourceOrder":1,"url":"Absolute Regression/Chapter 001.cbz"}
			]}}}`))
		case strings.Contains(body, "manga(id:"):
			_, _ = w.Write([]byte(`{"data":{"manga":{"id":10,"title":"Absolute Regression","url":"Absolute Regression","sourceId":"0","thumbnailUrl":"/api/v1/manga/10/thumbnail"}}}`))
		}
	}))
	defer upstream.Close()

	_, mux, svc := setupSuwayomiTestHandler(t, upstream.URL)
	entry, err := svc.CreateMedia(service.CreateMediaInput{
		Title:       "Jeoldae Hoegwi",
		AltTitles:   []string{"Absolute Regression"},
		Category:    models.CategoryManga,
		Subcategory: "Manhwa",
		SectionID:   "manga-to-read",
		Parts:       []models.MediaPart{{Label: "Part 1", Current: 0}},
	})
	if err != nil {
		t.Fatalf("CreateMedia: %v", err)
	}
	partID := entry.Parts[0].ID

	// 1. Library suggests match via AltTitles without auto-linking.
	recLib := httptest.NewRecorder()
	mux.ServeHTTP(recLib, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/library", nil))
	if recLib.Code != http.StatusOK {
		t.Fatalf("library status=%d body=%s", recLib.Code, recLib.Body.String())
	}
	var libResp struct {
		Items []suwayomiLibraryItem `json:"items"`
	}
	if err := json.Unmarshal(recLib.Body.Bytes(), &libResp); err != nil {
		t.Fatalf("decode library: %v", err)
	}
	if len(libResp.Items) != 2 || libResp.Items[0].Status != "suggested" || libResp.Items[0].Suggested == nil || libResp.Items[0].Suggested.MediaID != entry.ID {
		t.Fatalf("expected suggested match via altTitles, got %+v", libResp.Items)
	}
	if libResp.Items[1].Status != "unmatched" {
		t.Fatalf("expected unmatched for second series, got %+v", libResp.Items[1])
	}

	// 2. Link part.
	recLink := httptest.NewRecorder()
	mux.ServeHTTP(recLink, httptest.NewRequest(http.MethodPost, "/api/v1/parts/"+partID+"/suwayomi", strings.NewReader(`{"mangaId":10}`)))
	if recLink.Code != http.StatusOK {
		t.Fatalf("link status=%d body=%s", recLink.Code, recLink.Body.String())
	}

	// 3. Stop/fail Suwayomi -> sync fails with 502, stored link and chapters remain intact!
	failUpstream.Store(true)
	recSync := httptest.NewRecorder()
	mux.ServeHTTP(recSync, httptest.NewRequest(http.MethodPost, "/api/v1/parts/"+partID+"/suwayomi/sync", nil))
	if recSync.Code != http.StatusBadGateway {
		t.Fatalf("expected 502 when Suwayomi fails, got %d", recSync.Code)
	}
	recCh := httptest.NewRecorder()
	mux.ServeHTTP(recCh, httptest.NewRequest(http.MethodGet, "/api/v1/parts/"+partID+"/chapters", nil))
	if recCh.Code != http.StatusOK || !strings.Contains(recCh.Body.String(), "Chapter 001") {
		t.Fatalf("stored chapters were lost after failed sync: status=%d body=%s", recCh.Code, recCh.Body.String())
	}
}

func TestSuwayomiUpdateLocalAutoLinksExactAndQueuesApprovals(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := readBody(r)
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.Contains(body, "fetchSourceManga"):
			_, _ = w.Write([]byte(`{"data":{"fetchSourceManga":{"hasNextPage":false,"mangas":[
				{"id":101,"title":"Nano Machine!","url":"Nano Machine!","sourceId":"0","thumbnailUrl":"/api/v1/manga/101/thumbnail"},
				{"id":102,"title":"Already Linked Title","url":"Already Linked Title","sourceId":"0","thumbnailUrl":"/api/v1/manga/102/thumbnail"},
				{"id":103,"title":"Duplicate Exact","url":"Duplicate Exact","sourceId":"0","thumbnailUrl":"/api/v1/manga/103/thumbnail"},
				{"id":104,"title":"Absolute Sword Senses","url":"Absolute Sword Senses","sourceId":"0","thumbnailUrl":"/api/v1/manga/104/thumbnail"},
				{"id":105,"title":"Brand New Unmatched","url":"Brand New Unmatched","sourceId":"0","thumbnailUrl":"/api/v1/manga/105/thumbnail"}
			]}}}`))
		case strings.Contains(body, "fetchMangaAndChapters"):
			_, _ = w.Write([]byte(`{"data":{"fetchMangaAndChapters":{"manga":{"id":101,"title":"Nano Machine!","url":"Nano Machine!","sourceId":"0","thumbnailUrl":"/api/v1/manga/101/thumbnail"},"chapters":[
				{"id":5001,"name":"Chapter 001","chapterNumber":1,"pageCount":-1,"sourceOrder":1,"url":"Nano Machine!/Chapter 001.cbz"}
			]}}}`))
		case strings.Contains(body, "manga(id:"):
			_, _ = w.Write([]byte(`{"data":{"manga":{"id":101,"title":"Nano Machine!","url":"Nano Machine!","sourceId":"0","thumbnailUrl":"/api/v1/manga/101/thumbnail"}}}`))
		}
	}))
	defer upstream.Close()

	_, mux, svc := setupSuwayomiTestHandler(t, upstream.URL)

	// 1) Single exact normalized match with NO local source -> should auto-link and preserve user fields.
	exactEntry, err := svc.CreateMedia(service.CreateMediaInput{
		Title:       "Nano Machine",
		Category:    models.CategoryManga,
		Subcategory: "Manhwa",
		SectionID:   "manga-reading",
		CoverURL:    "https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx101.jpg",
		CoverSource: "anilist",
		Notes:       "My sacred notes",
		Parts:       []models.MediaPart{{Label: "Part 1", Current: 42}},
	})
	if err != nil {
		t.Fatalf("create exactEntry: %v", err)
	}

	// 2) Exact match that ALREADY has a different local source -> must NOT auto-replace, must queue replace_link.
	existingLinked, err := svc.CreateMedia(service.CreateMediaInput{
		Title:       "Already Linked Title",
		Category:    models.CategoryManga,
		Subcategory: "Manhwa",
		SectionID:   "manga-reading",
		Parts:       []models.MediaPart{{Label: "Part 1", Current: 10}},
	})
	if err != nil {
		t.Fatalf("create existingLinked: %v", err)
	}
	if _, _, err := svc.LinkPartSuwayomi(existingLinked.Parts[0].ID, 999, "Old Folder", nil); err != nil {
		t.Fatalf("seed existing link: %v", err)
	}

	// 3) Multiple exact normalized matches -> must NOT auto-link, must queue multiple_matches.
	for _, title := range []string{"Duplicate Exact", "duplicate-exact"} {
		if _, err := svc.CreateMedia(service.CreateMediaInput{
			Title:       title,
			Category:    models.CategoryManga,
			Subcategory: "Manga",
			SectionID:   "manga-to-read",
			Parts:       []models.MediaPart{{Label: "Part 1", Current: 0}},
		}); err != nil {
			t.Fatalf("create dup %q: %v", title, err)
		}
	}

	// 4) Fuzzy match -> must NOT auto-link, must queue fuzzy_match.
	if _, err := svc.CreateMedia(service.CreateMediaInput{
		Title:       "Absolute Sword Sense",
		Category:    models.CategoryManga,
		Subcategory: "Manhwa",
		SectionID:   "manga-to-read",
		Parts:       []models.MediaPart{{Label: "Part 1", Current: 0}},
	}); err != nil {
		t.Fatalf("create fuzzy: %v", err)
	}

	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/suwayomi/update-local", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("update-local status=%d body=%s", rec.Code, rec.Body.String())
	}

	var resp struct {
		AutoLinked       []suwayomiAutoLinkedItem  `json:"autoLinked"`
		Synced           []suwayomiAutoLinkedItem  `json:"synced"`
		PendingApprovals []suwayomiPendingApproval `json:"pendingApprovals"`
		Errors           []string                  `json:"errors"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode update-local: %v", err)
	}

	// Exactly 1 auto-linked (Nano Machine).
	if len(resp.AutoLinked) != 1 || resp.AutoLinked[0].MediaID != exactEntry.ID || resp.AutoLinked[0].Chapters != 1 {
		t.Fatalf("unexpected autoLinked: %+v", resp.AutoLinked)
	}
	// Verify user fields untouched on auto-linked entry.
	reloaded, err := svc.GetMedia(exactEntry.ID)
	if err != nil {
		t.Fatalf("GetMedia: %v", err)
	}
	if reloaded.Title != "Nano Machine" ||
		reloaded.Notes != "My sacred notes" ||
		reloaded.CoverURL != "https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx101.jpg" ||
		reloaded.Parts[0].Current != 42 ||
		reloaded.Parts[0].SuwayomiLink == nil || reloaded.Parts[0].SuwayomiLink.MangaID != 101 {
		t.Fatalf("auto-link mutated user fields or failed link: %+v", reloaded)
	}

	// Verify pending approvals cover all 4 remaining categories with before/after.
	byManga := map[int]suwayomiPendingApproval{}
	for _, p := range resp.PendingApprovals {
		byManga[p.MangaID] = p
		if p.Before == "" || p.After == "" {
			t.Fatalf("pending approval missing before/after: %+v", p)
		}
	}
	if byManga[102].Kind != "replace_link" {
		t.Fatalf("expected 102 replace_link, got %+v", byManga[102])
	}
	if byManga[103].Kind != "multiple_matches" || len(byManga[103].Candidates) != 2 {
		t.Fatalf("expected 103 multiple_matches(2), got %+v", byManga[103])
	}
	if byManga[104].Kind != "fuzzy_match" {
		t.Fatalf("expected 104 fuzzy_match, got %+v", byManga[104])
	}
	if byManga[105].Kind != "create_entry" {
		t.Fatalf("expected 105 create_entry, got %+v", byManga[105])
	}

	// Verify existing link on 102 was NOT replaced automatically.
	reloadedExisting, _ := svc.GetMedia(existingLinked.ID)
	if reloadedExisting.Parts[0].SuwayomiLink == nil || reloadedExisting.Parts[0].SuwayomiLink.MangaID != 999 {
		t.Fatalf("existing link should not have been replaced without approval: %+v", reloadedExisting.Parts[0].SuwayomiLink)
	}
}

func readBody(r *http.Request) string {
	b, _ := io.ReadAll(r.Body)
	return string(b)
}

func jsonNum(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}
