package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"higgswatch/internal/db"
	"higgswatch/internal/models"
	"higgswatch/internal/service"
)

func setupTestServer(t *testing.T) *http.ServeMux {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "test.db")
	conn, err := db.Open(dbPath)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close() })

	svc := service.New(conn)
	mux := http.NewServeMux()
	New(svc).Register(mux)
	return mux
}

func doJSON(t *testing.T, mux *http.ServeMux, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("marshal body: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rr := httptest.NewRecorder()
	mux.ServeHTTP(rr, req)
	return rr
}

func TestEndToEndAPIWorkflow(t *testing.T) {
	mux := setupTestServer(t)

	// 1. Health check & empty bootstrap.
	rr := doJSON(t, mux, "GET", "/healthz", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("healthz status=%d body=%s", rr.Code, rr.Body.String())
	}

	rr = doJSON(t, mux, "GET", "/api/v1/bootstrap", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("bootstrap status=%d body=%s", rr.Code, rr.Body.String())
	}
	var boot models.BootstrapPayload
	if err := json.Unmarshal(rr.Body.Bytes(), &boot); err != nil {
		t.Fatalf("unmarshal bootstrap: %v", err)
	}
	if len(boot.Entries) != 0 || len(boot.Sections) != 18 {
		t.Fatalf("unexpected fresh bootstrap: entries=%d sections=%d", len(boot.Entries), len(boot.Sections))
	}

	// 2. Reject javascript: coverUrl.
	rr = doJSON(t, mux, "POST", "/api/v1/media", map[string]any{
		"title":    "Bad URL",
		"category": "anime",
		"coverUrl": "javascript:alert(1)",
	})
	if rr.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for javascript: url, got %d", rr.Code)
	}

	// 3. Create anime + manga entries.
	total12 := 12
	rr = doJSON(t, mux, "POST", "/api/v1/media", map[string]any{
		"title":       "Frieren",
		"category":    "anime",
		"subcategory": "Default",
		"sectionId":   "anime-watching",
		"isHome":      true,
		"rating":      "Cinema",
		"labels":      []string{"Fantasy", "Top"},
		"coverUrl":    "https://example.com/frieren.jpg",
		"parts": []map[string]any{
			{"label": "Season 1", "current": 1, "total": total12, "order": 0},
		},
	})
	if rr.Code != http.StatusCreated {
		t.Fatalf("create anime status=%d body=%s", rr.Code, rr.Body.String())
	}
	var anime models.MediaEntry
	_ = json.Unmarshal(rr.Body.Bytes(), &anime)
	if len(anime.Parts) != 1 {
		t.Fatalf("expected 1 part, got %d", len(anime.Parts))
	}

	rr = doJSON(t, mux, "POST", "/api/v1/media", map[string]any{
		"title":       "Frieren Manga",
		"category":    "manga",
		"subcategory": "Manga",
		"sectionId":   "manga-reading",
		"rating":      "Goated",
	})
	if rr.Code != http.StatusCreated {
		t.Fatalf("create manga status=%d body=%s", rr.Code, rr.Body.String())
	}
	var manga models.MediaEntry
	_ = json.Unmarshal(rr.Body.Bytes(), &manga)

	// 4. Binge episode updates MUST NOT auto-change section_id!
	rr = doJSON(t, mux, "PATCH", "/api/v1/parts/"+anime.Parts[0].ID, map[string]any{
		"current": 12,
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("update part status=%d body=%s", rr.Code, rr.Body.String())
	}
	rr = doJSON(t, mux, "GET", "/api/v1/media/"+anime.ID, nil)
	var afterBinge models.MediaEntry
	_ = json.Unmarshal(rr.Body.Bytes(), &afterBinge)
	if afterBinge.SectionID != "anime-watching" {
		t.Fatalf("manual-only status violated: expected anime-watching, got %s", afterBinge.SectionID)
	}
	if afterBinge.Parts[0].Current != 12 {
		t.Fatalf("expected current=12, got %v", afterBinge.Parts[0].Current)
	}

	// 5. ReWatch toggle preserves non-rewatch sectionId; moving to rewatch column sets flag.
	rr = doJSON(t, mux, "PATCH", "/api/v1/media/"+anime.ID, map[string]any{
		"sectionId": "anime-rewatch",
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("move to rewatch status=%d body=%s", rr.Code, rr.Body.String())
	}
	var rewatched models.MediaEntry
	_ = json.Unmarshal(rr.Body.Bytes(), &rewatched)
	if !rewatched.IsRewatch || rewatched.SectionID != "anime-watching" {
		t.Fatalf("expected isRewatch=true and preserved sectionId=anime-watching, got isRewatch=%v sectionId=%s", rewatched.IsRewatch, rewatched.SectionID)
	}

	// Toggle off restores cleanly.
	rr = doJSON(t, mux, "PATCH", "/api/v1/media/"+anime.ID, map[string]any{
		"isRewatch": false,
	})
	var restored models.MediaEntry
	_ = json.Unmarshal(rr.Body.Bytes(), &restored)
	if restored.IsRewatch || restored.SectionID != "anime-watching" {
		t.Fatalf("expected isRewatch=false and sectionId=anime-watching, got %+v", restored)
	}

	// 6. Bidirectional related links.
	rr = doJSON(t, mux, "POST", "/api/v1/media/"+anime.ID+"/relations/"+manga.ID, nil)
	if rr.Code != http.StatusNoContent {
		t.Fatalf("link relation status=%d body=%s", rr.Code, rr.Body.String())
	}
	rr = doJSON(t, mux, "GET", "/api/v1/media/"+manga.ID, nil)
	var mangaLinked models.MediaEntry
	_ = json.Unmarshal(rr.Body.Bytes(), &mangaLinked)
	if len(mangaLinked.RelatedIDs) != 1 || mangaLinked.RelatedIDs[0] != anime.ID {
		t.Fatalf("expected bidirectional link on manga, got %v", mangaLinked.RelatedIDs)
	}

	// 7. Section delete with reassignment.
	rr = doJSON(t, mux, "DELETE", "/api/v1/sections/anime-watching", nil)
	if rr.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when deleting non-empty section without reassignToId, got %d", rr.Code)
	}
	rr = doJSON(t, mux, "DELETE", "/api/v1/sections/anime-watching?reassignToId=anime-completed", nil)
	if rr.Code != http.StatusNoContent {
		t.Fatalf("delete section with reassign status=%d body=%s", rr.Code, rr.Body.String())
	}
	rr = doJSON(t, mux, "GET", "/api/v1/media/"+anime.ID, nil)
	var reassigned models.MediaEntry
	_ = json.Unmarshal(rr.Body.Bytes(), &reassigned)
	if reassigned.SectionID != "anime-completed" {
		t.Fatalf("expected reassigned sectionId=anime-completed, got %s", reassigned.SectionID)
	}

	// 8. Preferences sync.
	rr = doJSON(t, mux, "PATCH", "/api/v1/preferences", map[string]any{
		"theme":                         "light",
		"defaultHomeQuickSlot":          "rewatch",
		"defaultCategoryFilterRailOpen": true,
		"sidebarCollapsed":              true,
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("patch preferences status=%d body=%s", rr.Code, rr.Body.String())
	}
	var prefs models.Preferences
	_ = json.Unmarshal(rr.Body.Bytes(), &prefs)
	if prefs.Theme != "light" || prefs.DefaultHomeQuickSlot != "rewatch" || !prefs.SidebarCollapsed {
		t.Fatalf("unexpected prefs: %+v", prefs)
	}

	// 9. Export -> Reset -> Import round-trip.
	rr = doJSON(t, mux, "GET", "/api/v1/export", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("export status=%d body=%s", rr.Code, rr.Body.String())
	}
	var exportData models.ExportPayload
	if err := json.Unmarshal(rr.Body.Bytes(), &exportData); err != nil {
		t.Fatalf("unmarshal export: %v", err)
	}
	if len(exportData.Entries) != 2 {
		t.Fatalf("expected 2 exported entries, got %d", len(exportData.Entries))
	}

	rr = doJSON(t, mux, "POST", "/api/v1/reset", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("reset status=%d body=%s", rr.Code, rr.Body.String())
	}
	var resetBoot models.BootstrapPayload
	_ = json.Unmarshal(rr.Body.Bytes(), &resetBoot)
	if len(resetBoot.Entries) != 0 || len(resetBoot.Sections) != 18 {
		t.Fatalf("expected empty reset state with 18 sections, got entries=%d sections=%d", len(resetBoot.Entries), len(resetBoot.Sections))
	}

	rr = doJSON(t, mux, "POST", "/api/v1/import", exportData)
	if rr.Code != http.StatusOK {
		t.Fatalf("import status=%d body=%s", rr.Code, rr.Body.String())
	}
	var imported models.BootstrapPayload
	_ = json.Unmarshal(rr.Body.Bytes(), &imported)
	if len(imported.Entries) != 2 {
		t.Fatalf("expected 2 entries after import, got %d", len(imported.Entries))
	}
}
