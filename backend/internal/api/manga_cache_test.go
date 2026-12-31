package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"higgswatch/internal/db"
	"higgswatch/internal/models"
	"higgswatch/internal/service"
)

func TestSelectChaptersForCacheWithDecimals(t *testing.T) {
	chapters := []models.PartChapter{
		{ChapterID: 1, ChapterNum: -1, Title: "Extra"},
		{ChapterID: 2, ChapterNum: 19, Title: "Ch 19"},
		{ChapterID: 3, ChapterNum: 20, Title: "Ch 20"},
		{ChapterID: 4, ChapterNum: 24.5, Title: "Ch 24.5"},
		{ChapterID: 5, ChapterNum: 30, Title: "Ch 30"},
		{ChapterID: 6, ChapterNum: 31, Title: "Ch 31"},
	}

	from := 20.0
	to := 30.0
	got, err := selectChaptersForCache(chapters, "range", &from, &to)
	if err != nil {
		t.Fatalf("selectChaptersForCache: %v", err)
	}
	if len(got) != 3 {
		t.Fatalf("got %d chapters, want 3: %+v", len(got), got)
	}
	if got[0].ChapterNum != 20 || got[1].ChapterNum != 24.5 || got[2].ChapterNum != 30 {
		t.Fatalf("unexpected range selection: %+v", got)
	}

	all, err := selectChaptersForCache(chapters, "all", nil, nil)
	if err != nil || len(all) != 6 {
		t.Fatalf("all scope: len=%d err=%v", len(all), err)
	}
}

func TestMangaDiskCacheDownloadServeOfflineAndAtomicRecovery(t *testing.T) {
	var swOnline atomic.Bool
	swOnline.Store(true)
	var failPage1 atomic.Bool
	var nonLocalSource atomic.Bool
	var pageFetches atomic.Int32

	swSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !swOnline.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		switch {
		case r.URL.Path == "/":
			w.WriteHeader(http.StatusOK)
		case r.URL.Path == "/api/graphql":
			var body struct {
				Query     string         `json:"query"`
				Variables map[string]any `json:"variables"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			srcID := "0"
			if nonLocalSource.Load() {
				srcID = "99999"
			}
			if strings.Contains(body.Query, "chapter(id:") {
				chapID := 0
				if v, ok := body.Variables["id"].(float64); ok {
					chapID = int(v)
				}
				resp := map[string]any{
					"data": map[string]any{
						"chapter": map[string]any{
							"id":    chapID,
							"manga": map[string]any{"id": 42, "sourceId": srcID},
						},
					},
				}
				_ = json.NewEncoder(w).Encode(resp)
				return
			}
			if strings.Contains(body.Query, "fetchChapterPages") {
				var chapID int
				if inp, ok := body.Variables["input"].(map[string]any); ok {
					if v, ok := inp["chapterId"].(float64); ok {
						chapID = int(v)
					}
				}
				resp := map[string]any{
					"data": map[string]any{
						"fetchChapterPages": map[string]any{
							"pages": []string{
								"/api/v1/manga/42/chapter/" + itoa(chapID) + "/page/0",
								"/api/v1/manga/42/chapter/" + itoa(chapID) + "/page/1",
							},
							"chapter": map[string]any{
								"id":      chapID,
								"mangaId": 42,
								"manga":   map[string]any{"id": 42, "sourceId": srcID},
							},
						},
					},
				}
				_ = json.NewEncoder(w).Encode(resp)
				return
			}
			// GetManga query (for cover caching)
			resp := map[string]any{
				"data": map[string]any{
					"manga": map[string]any{
						"id":           42,
						"title":        "Solo Test",
						"sourceId":     srcID,
						"thumbnailUrl": "/api/v1/manga/42/thumbnail",
					},
				},
			}
			_ = json.NewEncoder(w).Encode(resp)

		case r.URL.Path == "/api/v1/manga/42/thumbnail":
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write([]byte("COVER_JPEG_BYTES"))

		case strings.HasPrefix(r.URL.Path, "/api/v1/manga/42/chapter/"):
			pageFetches.Add(1)
			if failPage1.Load() && strings.HasSuffix(r.URL.Path, "/page/1") {
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", "image/webp")
			_, _ = w.Write([]byte("WEBP_DATA_" + r.URL.Path))

		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer swSrv.Close()

	conn, err := db.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	svc := service.New(conn)

	on := true
	swURL := swSrv.URL
	if _, err := svc.UpdateSuwayomiConfig(service.SuwayomiConfigPatch{Enabled: &on, URL: &swURL}); err != nil {
		t.Fatal(err)
	}
	cacheDir := t.TempDir()
	if _, err := svc.UpdateMangaCacheConfig(&cacheDir, nil); err != nil {
		t.Fatal(err)
	}

	totalChaps := 5
	entry, err := svc.CreateMedia(service.CreateMediaInput{
		Title:    "Solo Test",
		Category: models.CategoryManga,
		Parts:    []models.MediaPart{{Label: "Main", Current: 2, Total: &totalChaps}},
	})
	if err != nil {
		t.Fatal(err)
	}
	partID := entry.Parts[0].ID
	if _, _, err := svc.LinkPartSuwayomi(partID, 42, "/manga/42", []models.PartChapter{
		{ChapterID: 201, ChapterNum: 1, Title: "Ch 1", PageCount: 2},
		{ChapterID: 202, ChapterNum: 1.5, Title: "Ch 1.5", PageCount: 2},
		{ChapterID: 203, ChapterNum: 2, Title: "Ch 2", PageCount: 2},
		{ChapterID: 204, ChapterNum: 3, Title: "Ch 3", PageCount: 2},
	}); err != nil {
		t.Fatal(err)
	}

	h := New(svc)
	mux := http.NewServeMux()
	h.Register(mux)

	waitJobDone := func() map[string]any {
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/parts/"+partID+"/suwayomi/cache/status", nil))
			var st map[string]any
			_ = json.Unmarshal(rec.Body.Bytes(), &st)
			if job, ok := st["job"].(map[string]any); ok {
				if active, _ := job["active"].(bool); !active {
					return st
				}
			}
			time.Sleep(15 * time.Millisecond)
		}
		t.Fatal("timed out waiting for cache job to finish")
		return nil
	}

	// 1. Atomic failure test: fail page 1 on chapter 201 -> zero corrupt chapter dir or .tmp leftover.
	failPage1.Store(true)
	reqFail := httptest.NewRequest(http.MethodPost, "/api/v1/parts/"+partID+"/suwayomi/cache", bytes.NewBufferString(`{"scope":"range","from":1,"to":1}`))
	recFail := httptest.NewRecorder()
	mux.ServeHTTP(recFail, reqFail)
	if recFail.Code != http.StatusAccepted {
		t.Fatalf("start fail job status=%d body=%s", recFail.Code, recFail.Body.String())
	}
	stFail := waitJobDone()
	if job := stFail["job"].(map[string]any); job["error"] == nil || job["error"] == "" {
		t.Fatalf("expected error on failed page download, got %+v", job)
	}
	if cnt := int(stFail["cachedCount"].(float64)); cnt != 0 {
		t.Fatalf("expected 0 cached chapters after failure, got %d", cnt)
	}
	// Verify no .tmp-* or 201 dir left behind.
	entries, _ := os.ReadDir(filepath.Join(cacheDir, partID))
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".tmp-") || e.Name() == "201" {
			t.Fatalf("corrupt/tmp entry left behind on disk: %s", e.Name())
		}
	}

	// 2. Non-Local Source (sourceId != "0") must be rejected.
	failPage1.Store(false)
	nonLocalSource.Store(true)
	recNonLocal := httptest.NewRecorder()
	mux.ServeHTTP(recNonLocal, httptest.NewRequest(http.MethodPost, "/api/v1/parts/"+partID+"/suwayomi/cache", bytes.NewBufferString(`{"scope":"range","from":1,"to":1}`)))
	stNonLocal := waitJobDone()
	if job := stNonLocal["job"].(map[string]any); !strings.Contains(strings.ToLower(job["error"].(string)), "local source") {
		t.Fatalf("expected local source rejection error, got %+v", job)
	}

	// 3. Cache range 1..2 (includes decimal 1.5!) cleanly.
	nonLocalSource.Store(false)
	recOK := httptest.NewRecorder()
	mux.ServeHTTP(recOK, httptest.NewRequest(http.MethodPost, "/api/v1/parts/"+partID+"/suwayomi/cache", bytes.NewBufferString(`{"scope":"range","from":1,"to":2}`)))
	if recOK.Code != http.StatusAccepted {
		t.Fatalf("start ok job status=%d body=%s", recOK.Code, recOK.Body.String())
	}
	stOK := waitJobDone()
	if cnt := int(stOK["cachedCount"].(float64)); cnt != 3 {
		t.Fatalf("expected 3 cached chapters (1, 1.5, 2), got %d: %+v", cnt, stOK)
	}
	fetchesAfterFirst := pageFetches.Load()

	// Re-running same range must skip all 3 already-cached chapters (0 new page fetches).
	recSkip := httptest.NewRecorder()
	mux.ServeHTTP(recSkip, httptest.NewRequest(http.MethodPost, "/api/v1/parts/"+partID+"/suwayomi/cache", bytes.NewBufferString(`{"scope":"range","from":1,"to":2}`)))
	stSkip := waitJobDone()
	if pageFetches.Load() != fetchesAfterFirst {
		t.Fatalf("expected 0 new page fetches on re-run, got %d -> %d", fetchesAfterFirst, pageFetches.Load())
	}
	if skipped := int(stSkip["job"].(map[string]any)["skippedChapters"].(float64)); skipped != 3 {
		t.Fatalf("expected 3 skipped chapters, got %d", skipped)
	}

	// 4. Take Suwayomi completely offline -> cached chapters & cover still serve from disk!
	swOnline.Store(false)
	h.reachability().markSuwayomi(swURL, false, nil)

	recPages := httptest.NewRecorder()
	mux.ServeHTTP(recPages, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/chapters/202/pages", nil))
	if recPages.Code != http.StatusOK || !strings.Contains(recPages.Body.String(), `"cached":true`) {
		t.Fatalf("cached chapter pages offline: status=%d body=%s", recPages.Code, recPages.Body.String())
	}

	recImg := httptest.NewRecorder()
	mux.ServeHTTP(recImg, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/chapters/202/pages/1", nil))
	if recImg.Code != http.StatusOK ||
		recImg.Header().Get("X-Content-Type-Options") != "nosniff" ||
		recImg.Header().Get("X-HiggsWatch-Cache") != "disk" ||
		recImg.Header().Get("Content-Type") != "image/webp" ||
		!strings.Contains(recImg.Body.String(), "WEBP_DATA_") {
		t.Fatalf("cached page offline: status=%d headers=%+v body=%q", recImg.Code, recImg.Header(), recImg.Body.String())
	}

	recCov := httptest.NewRecorder()
	mux.ServeHTTP(recCov, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/manga/42/cover", nil))
	if recCov.Code != http.StatusOK || recCov.Body.String() != "COVER_JPEG_BYTES" || recCov.Header().Get("X-HiggsWatch-Cache") != "disk" {
		t.Fatalf("cached cover offline: status=%d body=%q", recCov.Code, recCov.Body.String())
	}

	// Uncached chapter 204 returns 503 PC offline.
	recUncached := httptest.NewRecorder()
	mux.ServeHTTP(recUncached, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/chapters/204/pages", nil))
	if recUncached.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 for uncached chapter while offline, got %d", recUncached.Code)
	}

	// 5. Summary endpoint reports per-series stats.
	recSum := httptest.NewRecorder()
	mux.ServeHTTP(recSum, httptest.NewRequest(http.MethodGet, "/api/v1/suwayomi/cache/summary", nil))
	if recSum.Code != http.StatusOK || !strings.Contains(recSum.Body.String(), `"cachedCount":3`) {
		t.Fatalf("summary status=%d body=%s", recSum.Code, recSum.Body.String())
	}

	// 6. Delete range 1.5..2 removes 2 chapters, leaving chapter 1, and preserves progress/links/chapters.
	recDel := httptest.NewRecorder()
	mux.ServeHTTP(recDel, httptest.NewRequest(http.MethodDelete, "/api/v1/parts/"+partID+"/suwayomi/cache?from=1.5&to=2", nil))
	if recDel.Code != http.StatusOK || !strings.Contains(recDel.Body.String(), `"removed":2`) {
		t.Fatalf("delete range status=%d body=%s", recDel.Code, recDel.Body.String())
	}

	reloaded, err := svc.GetMedia(entry.ID)
	if err != nil || reloaded.Parts[0].Current != 2 || reloaded.Parts[0].SuwayomiLink == nil {
		t.Fatalf("links or progress altered by cache delete: %+v err=%v", reloaded, err)
	}
	chaps, err := svc.ListPartChapters(partID)
	if err != nil || len(chaps) != 4 {
		t.Fatalf("part_chapters altered by cache delete: len=%d err=%v", len(chaps), err)
	}
}

func itoa(n int) string {
	return string(bytes.TrimSpace([]byte(strings.TrimSpace(jsonNumber(n)))))
}

func jsonNumber(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}
