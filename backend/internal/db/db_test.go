package db

import (
	"os"
	"path/filepath"
	"testing"
)

func TestOpenFreshDBAndSeeding(t *testing.T) {
	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "nested", "higgswatch.db")

	conn, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer conn.Close()

	// Verify parent dir permissions are 0700.
	info, err := os.Stat(filepath.Dir(dbPath))
	if err != nil {
		t.Fatalf("stat db dir: %v", err)
	}
	if info.Mode().Perm() != 0o700 {
		t.Errorf("expected db dir perm 0700, got %o", info.Mode().Perm())
	}

	// Verify PRAGMAs.
	var journalMode string
	if err := conn.QueryRow("PRAGMA journal_mode;").Scan(&journalMode); err != nil {
		t.Fatalf("journal_mode query: %v", err)
	}
	if journalMode != "delete" {
		t.Errorf("expected journal_mode=delete, got %q", journalMode)
	}

	var fk int
	if err := conn.QueryRow("PRAGMA foreign_keys;").Scan(&fk); err != nil {
		t.Fatalf("foreign_keys query: %v", err)
	}
	if fk != 1 {
		t.Errorf("expected foreign_keys=1, got %d", fk)
	}

	var userVer int
	if err := conn.QueryRow("PRAGMA user_version;").Scan(&userVer); err != nil {
		t.Fatalf("user_version query: %v", err)
	}
	if userVer != 10 {
		t.Errorf("expected user_version=10, got %d", userVer)
	}

	// Verify default sections (7 anime + 7 manga + 4 movie = 18).
	var secCount int
	if err := conn.QueryRow("SELECT COUNT(*) FROM sections").Scan(&secCount); err != nil {
		t.Fatalf("count sections: %v", err)
	}
	if secCount != 18 {
		t.Errorf("expected 18 default sections, got %d", secCount)
	}

	// Verify rewatch columns count (1 per category = 3).
	var rewatchCount int
	if err := conn.QueryRow("SELECT COUNT(*) FROM sections WHERE is_rewatch_column = 1").Scan(&rewatchCount); err != nil {
		t.Fatalf("count rewatch sections: %v", err)
	}
	if rewatchCount != 3 {
		t.Errorf("expected 3 rewatch sections, got %d", rewatchCount)
	}

	// Verify default subcategories (4 anime + 4 manga + 3 movie = 11).
	var subCount int
	if err := conn.QueryRow("SELECT COUNT(*) FROM subcategories").Scan(&subCount); err != nil {
		t.Fatalf("count subcategories: %v", err)
	}
	if subCount != 11 {
		t.Errorf("expected 11 default subcategories, got %d", subCount)
	}

	// Verify NO dummy media entries are seeded.
	var mediaCount int
	if err := conn.QueryRow("SELECT COUNT(*) FROM media").Scan(&mediaCount); err != nil {
		t.Fatalf("count media: %v", err)
	}
	if mediaCount != 0 {
		t.Errorf("expected 0 media entries on fresh db, got %d", mediaCount)
	}

	// Verify default preferences seeded.
	var theme string
	if err := conn.QueryRow("SELECT value FROM preferences WHERE key = 'theme'").Scan(&theme); err != nil {
		t.Fatalf("read theme pref: %v", err)
	}
	if theme != "dark" {
		t.Errorf("expected default theme 'dark', got %q", theme)
	}

	var homeLayout string
	if err := conn.QueryRow("SELECT value FROM preferences WHERE key = 'home_layout_json'").Scan(&homeLayout); err != nil {
		t.Fatalf("read home_layout_json pref: %v", err)
	}
	if homeLayout == "" {
		t.Errorf("expected non-empty default home_layout_json")
	}

	// Verify migration 007 columns exist on media, parts, and youtube_catalog.
	for _, q := range []string{
		"SELECT synopsis, release_year, notes FROM media LIMIT 1",
		"SELECT youtube_source_locked FROM parts LIMIT 1",
		"SELECT ep1_status, verified_at FROM youtube_catalog LIMIT 1",
	} {
		if _, err := conn.Exec(q); err != nil {
			t.Errorf("migration 007 column check failed for %q: %v", q, err)
		}
	}

	// Verify migration 008 music preferences and Jellyfin indexes.
	var musicEnabled string
	if err := conn.QueryRow("SELECT value FROM preferences WHERE key = 'music_enabled'").Scan(&musicEnabled); err != nil {
		t.Fatalf("read music_enabled pref: %v", err)
	}

	// Verify migration 009 Suwayomi tables and preferences.
	for _, q := range []string{
		"SELECT part_id, manga_id, manga_url FROM part_suwayomi_links LIMIT 1",
		"SELECT part_id, chapter_id, chapter_num, title, page_count FROM part_chapters LIMIT 1",
	} {
		if _, err := conn.Exec(q); err != nil {
			t.Errorf("migration 009 table check failed for %q: %v", q, err)
		}
	}
	var suwEnabled string
	if err := conn.QueryRow("SELECT value FROM preferences WHERE key = 'suwayomi_enabled'").Scan(&suwEnabled); err != nil {
		t.Fatalf("read suwayomi_enabled pref: %v", err)
	}
	if suwEnabled != "false" {
		t.Errorf("expected default suwayomi_enabled 'false', got %q", suwEnabled)
	}
	if musicEnabled != "false" {
		t.Errorf("expected music_enabled='false', got %q", musicEnabled)
	}
	var bitrate string
	if err := conn.QueryRow("SELECT value FROM preferences WHERE key = 'music_default_bitrate'").Scan(&bitrate); err != nil {
		t.Fatalf("read music_default_bitrate pref: %v", err)
	}
	if bitrate != "192000" {
		t.Errorf("expected music_default_bitrate='192000', got %q", bitrate)
	}

	// Re-open to verify migrations & seeding are idempotent.
	if err := conn.Close(); err != nil {
		t.Fatalf("close db: %v", err)
	}
	conn2, err := Open(dbPath)
	if err != nil {
		t.Fatalf("second Open failed: %v", err)
	}
	defer conn2.Close()

	var secCount2 int
	if err := conn2.QueryRow("SELECT COUNT(*) FROM sections").Scan(&secCount2); err != nil {
		t.Fatalf("count sections after reopen: %v", err)
	}
	if secCount2 != 18 {
		t.Errorf("expected 18 sections after reopen, got %d", secCount2)
	}
}
