package db

import (
	"database/sql"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	higgswatch "higgswatch"
	"higgswatch/internal/models"

	_ "modernc.org/sqlite"
)

// Open initializes the SQLite database at dbPath, enforces low-RAM PRAGMAs,
// runs embedded migrations via PRAGMA user_version, and seeds default taxonomy
// and preferences when tables are empty (never seeding dummy media entries).
func Open(dbPath string) (*sql.DB, error) {
	if dbPath != ":memory:" {
		dir := filepath.Dir(dbPath)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, fmt.Errorf("create db directory %q: %w", dir, err)
		}
	}

	dsn := dbPath
	if dbPath == ":memory:" {
		dsn = "file::memory:?cache=shared"
	}

	conn, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}

	// Single connection minimizes RAM and avoids SQLite write contention.
	conn.SetMaxOpenConns(1)
	conn.SetMaxIdleConns(1)

	if err := applyPragmas(conn); err != nil {
		_ = conn.Close()
		return nil, err
	}

	if err := runMigrations(conn); err != nil {
		_ = conn.Close()
		return nil, err
	}

	if err := seedDefaults(conn); err != nil {
		_ = conn.Close()
		return nil, err
	}

	return conn, nil
}

func applyPragmas(conn *sql.DB) error {
	pragmas := []string{
		"PRAGMA journal_mode = DELETE;",
		"PRAGMA foreign_keys = ON;",
		"PRAGMA busy_timeout = 5000;",
		"PRAGMA cache_size = -2000;",
	}
	for _, p := range pragmas {
		if _, err := conn.Exec(p); err != nil {
			return fmt.Errorf("apply %s: %w", p, err)
		}
	}
	return nil
}

type migration struct {
	version int
	name    string
	sql     string
}

func loadMigrations() ([]migration, error) {
	entries, err := fs.ReadDir(higgswatch.MigrationsFS, "migrations")
	if err != nil {
		return nil, fmt.Errorf("read embedded migrations: %w", err)
	}
	var list []migration
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".sql") {
			continue
		}
		prefix := strings.SplitN(e.Name(), "_", 2)[0]
		ver, err := strconv.Atoi(prefix)
		if err != nil {
			return nil, fmt.Errorf("invalid migration filename %q: %w", e.Name(), err)
		}
		data, err := fs.ReadFile(higgswatch.MigrationsFS, filepath.Join("migrations", e.Name()))
		if err != nil {
			return nil, fmt.Errorf("read migration %q: %w", e.Name(), err)
		}
		list = append(list, migration{
			version: ver,
			name:    e.Name(),
			sql:     string(data),
		})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].version < list[j].version })
	return list, nil
}

func runMigrations(conn *sql.DB) error {
	var currentVersion int
	if err := conn.QueryRow("PRAGMA user_version;").Scan(&currentVersion); err != nil {
		return fmt.Errorf("read user_version: %w", err)
	}

	migrations, err := loadMigrations()
	if err != nil {
		return err
	}

	for _, m := range migrations {
		if m.version <= currentVersion {
			continue
		}
		tx, err := conn.Begin()
		if err != nil {
			return fmt.Errorf("begin migration %s: %w", m.name, err)
		}
		if _, err := tx.Exec(m.sql); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("exec migration %s: %w", m.name, err)
		}
		if _, err := tx.Exec(fmt.Sprintf("PRAGMA user_version = %d;", m.version)); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("update user_version to %d: %w", m.version, err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit migration %s: %w", m.name, err)
		}
	}
	return nil
}

// DefaultSections returns the canonical default sections matching frontend storage.ts.
func DefaultSections() []models.CategorySection {
	return []models.CategorySection{
		// Anime
		{ID: "anime-to-watch", Category: models.CategoryAnime, Name: "To Watch", Icon: "bookmark", Color: "gray", Order: 0, QuickSlot: "to_watch"},
		{ID: "anime-watching", Category: models.CategoryAnime, Name: "Watching", Icon: "play", Color: "blue", Order: 1, QuickSlot: "watching"},
		{ID: "anime-on-hold", Category: models.CategoryAnime, Name: "On Hold", Icon: "pause", Color: "orange", Order: 2},
		{ID: "anime-rewatch", Category: models.CategoryAnime, Name: "Rewatch", Icon: "repeat", Color: "purple", Order: 3, IsRewatchColumn: true, QuickSlot: "rewatch"},
		{ID: "anime-completed", Category: models.CategoryAnime, Name: "Completed", Icon: "check", Color: "green", Order: 4},
		{ID: "anime-dropped", Category: models.CategoryAnime, Name: "Dropped", Icon: "xcircle", Color: "red", Order: 5},
		{ID: "anime-bitter", Category: models.CategoryAnime, Name: "Bitter & Completed", Icon: "flame", Color: "pink", Order: 6},

		// Manga
		{ID: "manga-to-read", Category: models.CategoryManga, Name: "To Read", Icon: "bookmark", Color: "gray", Order: 0, QuickSlot: "to_watch"},
		{ID: "manga-reading", Category: models.CategoryManga, Name: "Reading", Icon: "book", Color: "blue", Order: 1, QuickSlot: "watching"},
		{ID: "manga-marinate", Category: models.CategoryManga, Name: "Marinate", Icon: "clock", Color: "teal", Order: 2},
		{ID: "manga-hiatus", Category: models.CategoryManga, Name: "Hiatus/Axed", Icon: "pause", Color: "orange", Order: 3},
		{ID: "manga-reread", Category: models.CategoryManga, Name: "ReRead", Icon: "repeat", Color: "purple", Order: 4, IsRewatchColumn: true, QuickSlot: "rewatch"},
		{ID: "manga-completed", Category: models.CategoryManga, Name: "Completed", Icon: "check", Color: "green", Order: 5},
		{ID: "manga-dropped", Category: models.CategoryManga, Name: "Dropped", Icon: "xcircle", Color: "red", Order: 6},

		// Movies
		{ID: "movie-to-watch", Category: models.CategoryMovie, Name: "To Watch", Icon: "bookmark", Color: "gray", Order: 0, QuickSlot: "to_watch"},
		{ID: "movie-completed", Category: models.CategoryMovie, Name: "Completed", Icon: "check", Color: "green", Order: 1, QuickSlot: "watching"},
		{ID: "movie-rewatch", Category: models.CategoryMovie, Name: "ReWatch", Icon: "repeat", Color: "purple", Order: 2, IsRewatchColumn: true, QuickSlot: "rewatch"},
		{ID: "movie-dropped", Category: models.CategoryMovie, Name: "Dropped", Icon: "xcircle", Color: "red", Order: 3},
	}
}

// DefaultSubcategories returns the canonical default subcategories per category.
func DefaultSubcategories() map[models.MainCategory][]string {
	return map[models.MainCategory][]string{
		models.CategoryAnime: {"Default", "Specials", "OVA", "Sub 10"},
		models.CategoryManga: {"Manga", "Manhua", "Manhwa", "Novel"},
		models.CategoryMovie: {"Anime", "English", "Tamil"},
	}
}

// DefaultHomeLayoutJSON is the canonical default Homepage layout seeded in preferences.
const DefaultHomeLayoutJSON = `{"heroSource":"pinned","autoHideSparseRails":true,"showCardProgress":true,"railItemCap":10,"rails":[{"id":"continue_watching","enabled":true},{"id":"continue_reading","enabled":true},{"id":"ready_to_watch","enabled":true},{"id":"marinate","enabled":true},{"id":"browse_anime","enabled":true},{"id":"browse_manga","enabled":true},{"id":"browse_movies","enabled":true},{"id":"up_next","enabled":false},{"id":"rewatch_reread","enabled":false},{"id":"top_rated","enabled":false},{"id":"recently_updated","enabled":false}]}`

// DefaultPreferencesMap returns initial key/value preference rows.
func DefaultPreferencesMap() map[string]string {
	return map[string]string{
		"theme":                         "dark",
		"defaultHomeQuickSlot":          "watching",
		"defaultCategoryFilterRailOpen": "false",
		"sidebarCollapsed":              "false",
		"lastExportedAt":                "",
		"home_layout_json":              DefaultHomeLayoutJSON,
		"music_enabled":                 "false",
		"music_jellyfin_enabled":        "true",
		"music_local_enabled":           "false",
		"music_local_dir":               "",
		"music_default_bitrate":         "192000",
		"manga_cache_dir":               "",
		"manga_cache_max_gb":            "0",
	}
}

// SubcategoryID builds a deterministic id for a default subcategory.
func SubcategoryID(cat models.MainCategory, name string) string {
	slug := strings.ToLower(strings.TrimSpace(name))
	slug = strings.ReplaceAll(slug, " ", "-")
	return fmt.Sprintf("%s-sub-%s", cat, slug)
}

func seedDefaults(conn *sql.DB) error {
	tx, err := conn.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if err := SeedDefaultsTx(tx); err != nil {
		return err
	}

	return tx.Commit()
}

// SeedDefaultsTx seeds default sections, subcategories, and preferences
// inside an existing transaction when those tables are empty.
func SeedDefaultsTx(tx *sql.Tx) error {
	var secCount int
	if err := tx.QueryRow("SELECT COUNT(*) FROM sections").Scan(&secCount); err != nil {
		return err
	}
	if secCount == 0 {
		for _, s := range DefaultSections() {
			var rewatch int
			if s.IsRewatchColumn {
				rewatch = 1
			}
			var quickSlot sql.NullString
			if s.QuickSlot != "" {
				quickSlot = sql.NullString{String: s.QuickSlot, Valid: true}
			}
			if _, err := tx.Exec(
				`INSERT INTO sections (id, category, name, icon, color, sort_order, is_rewatch_column, quick_slot)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				s.ID, string(s.Category), s.Name, s.Icon, s.Color, s.Order, rewatch, quickSlot,
			); err != nil {
				return fmt.Errorf("seed section %s: %w", s.ID, err)
			}
		}
	}

	var subCount int
	if err := tx.QueryRow("SELECT COUNT(*) FROM subcategories").Scan(&subCount); err != nil {
		return err
	}
	if subCount == 0 {
		defaults := DefaultSubcategories()
		for _, cat := range models.AllCategories {
			for idx, name := range defaults[cat] {
				if _, err := tx.Exec(
					`INSERT INTO subcategories (id, category, name, sort_order) VALUES (?, ?, ?, ?)`,
					SubcategoryID(cat, name), string(cat), name, idx,
				); err != nil {
					return fmt.Errorf("seed subcategory %s/%s: %w", cat, name, err)
				}
			}
		}
	}

	for k, v := range DefaultPreferencesMap() {
		if _, err := tx.Exec(
			`INSERT OR IGNORE INTO preferences (key, value) VALUES (?, ?)`,
			k, v,
		); err != nil {
			return fmt.Errorf("seed preference %s: %w", k, err)
		}
	}

	return nil
}
