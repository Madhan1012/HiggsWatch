package service

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"higgswatch/internal/models"
)

// MangaCacheConfig holds resolved disk cache settings for offline manga/manhwa.
type MangaCacheConfig struct {
	Dir        string  `json:"dir"`
	DefaultDir string  `json:"defaultDir"`
	MaxGB      float64 `json:"maxGb"`
}

// CachedChapterRecord tracks one atomically cached chapter on laptop disk.
type CachedChapterRecord struct {
	PartID     string  `json:"partId"`
	ChapterID  int     `json:"chapterId"`
	ChapterNum float64 `json:"chapterNum"`
	PageCount  int     `json:"pageCount"`
	SizeBytes  int64   `json:"sizeBytes"`
	CachedAt   string  `json:"cachedAt"`
}

// CachedSeriesSummary aggregates cached chapter counts and disk usage per part.
type CachedSeriesSummary struct {
	PartID      string   `json:"partId"`
	MediaID     string   `json:"mediaId"`
	MediaTitle  string   `json:"mediaTitle"`
	PartLabel   string   `json:"partLabel"`
	MangaID     int      `json:"mangaId"`
	CachedCount int      `json:"cachedCount"`
	TotalCount  int      `json:"totalCount"`
	SizeBytes   int64    `json:"sizeBytes"`
	MinChapter  *float64 `json:"minChapter,omitempty"`
	MaxChapter  *float64 `json:"maxChapter,omitempty"`
	CachedAt    string   `json:"cachedAt,omitempty"`
}

// DefaultMangaCacheDir returns $XDG_DATA_HOME/higgswatch/manga-cache or
// ~/.local/share/higgswatch/manga-cache.
func DefaultMangaCacheDir() string {
	if xdg := strings.TrimSpace(os.Getenv("XDG_DATA_HOME")); xdg != "" {
		return filepath.Join(xdg, "higgswatch", "manga-cache")
	}
	home, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(home) == "" {
		return filepath.Join(".", "manga-cache")
	}
	return filepath.Join(home, ".local", "share", "higgswatch", "manga-cache")
}

// ResolveMangaCacheDir expands leading ~/ and cleans the configured path.
func ResolveMangaCacheDir(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return DefaultMangaCacheDir()
	}
	if trimmed == "~" || strings.HasPrefix(trimmed, "~/") {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			if trimmed == "~" {
				trimmed = home
			} else {
				trimmed = filepath.Join(home, trimmed[2:])
			}
		}
	}
	return filepath.Clean(trimmed)
}

// GetMangaCacheConfig returns the resolved disk cache directory and optional GB cap.
func (s *Service) GetMangaCacheConfig() MangaCacheConfig {
	rawDir := s.PreferenceValue("manga_cache_dir", "")
	maxGB := 0.0
	if rawMax := strings.TrimSpace(s.PreferenceValue("manga_cache_max_gb", "0")); rawMax != "" {
		if v, err := strconv.ParseFloat(rawMax, 64); err == nil && v >= 0 {
			maxGB = v
		}
	}
	def := DefaultMangaCacheDir()
	resolved := ResolveMangaCacheDir(rawDir)
	return MangaCacheConfig{
		Dir:        resolved,
		DefaultDir: def,
		MaxGB:      maxGB,
	}
}

// UpdateMangaCacheConfig updates manga_cache_dir and/or manga_cache_max_gb preferences.
func (s *Service) UpdateMangaCacheConfig(dir *string, maxGB *float64) (MangaCacheConfig, error) {
	if dir != nil {
		v := strings.TrimSpace(*dir)
		if strings.ContainsAny(v, "\x00\r\n") {
			return MangaCacheConfig{}, badRequest("invalid cache directory")
		}
		if err := s.SetPreferenceValue("manga_cache_dir", v); err != nil {
			return MangaCacheConfig{}, err
		}
	}
	if maxGB != nil {
		if *maxGB < 0 || *maxGB > 100000 {
			return MangaCacheConfig{}, badRequest("maxGb must be >= 0")
		}
		if err := s.SetPreferenceValue("manga_cache_max_gb", strconv.FormatFloat(*maxGB, 'f', -1, 64)); err != nil {
			return MangaCacheConfig{}, err
		}
	}
	return s.GetMangaCacheConfig(), nil
}

// UpsertCachedChapter records a completed cached chapter in SQLite.
func (s *Service) UpsertCachedChapter(rec CachedChapterRecord) error {
	if strings.TrimSpace(rec.PartID) == "" || rec.ChapterID <= 0 {
		return badRequest("invalid cached chapter record")
	}
	cachedAt := rec.CachedAt
	if cachedAt == "" {
		cachedAt = models.NowISO()
	}
	_, err := s.db.Exec(`
		INSERT INTO manga_cached_chapters (part_id, chapter_id, chapter_num, page_count, size_bytes, cached_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(part_id, chapter_id) DO UPDATE SET
			chapter_num = excluded.chapter_num,
			page_count  = excluded.page_count,
			size_bytes  = excluded.size_bytes,
			cached_at   = excluded.cached_at
	`, rec.PartID, rec.ChapterID, rec.ChapterNum, rec.PageCount, rec.SizeBytes, cachedAt)
	return err
}

// DeleteCachedChapter removes a single cached chapter record from SQLite.
func (s *Service) DeleteCachedChapter(partID string, chapterID int) error {
	_, err := s.db.Exec(`DELETE FROM manga_cached_chapters WHERE part_id = ? AND chapter_id = ?`, partID, chapterID)
	return err
}

// DeleteCachedPart removes all cached chapter records for a part from SQLite.
func (s *Service) DeleteCachedPart(partID string) error {
	_, err := s.db.Exec(`DELETE FROM manga_cached_chapters WHERE part_id = ?`, partID)
	return err
}

// ListCachedChaptersForPart returns all cached chapters for a part ordered by chapter_num.
func (s *Service) ListCachedChaptersForPart(partID string) ([]CachedChapterRecord, error) {
	rows, err := s.db.Query(`
		SELECT part_id, chapter_id, chapter_num, page_count, size_bytes, cached_at
		FROM manga_cached_chapters
		WHERE part_id = ?
		ORDER BY chapter_num ASC, chapter_id ASC
	`, partID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []CachedChapterRecord{}
	for rows.Next() {
		var r CachedChapterRecord
		if err := rows.Scan(&r.PartID, &r.ChapterID, &r.ChapterNum, &r.PageCount, &r.SizeBytes, &r.CachedAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// GetCachedChapterByID returns the cached chapter metadata for chapterID if present.
func (s *Service) GetCachedChapterByID(chapterID int) (CachedChapterRecord, bool, error) {
	var r CachedChapterRecord
	err := s.db.QueryRow(`
		SELECT part_id, chapter_id, chapter_num, page_count, size_bytes, cached_at
		FROM manga_cached_chapters
		WHERE chapter_id = ?
		LIMIT 1
	`, chapterID).Scan(&r.PartID, &r.ChapterID, &r.ChapterNum, &r.PageCount, &r.SizeBytes, &r.CachedAt)
	if err == sql.ErrNoRows {
		return CachedChapterRecord{}, false, nil
	}
	if err != nil {
		return CachedChapterRecord{}, false, err
	}
	return r, true, nil
}

// ListPartIDsByMangaID returns part IDs linked to a Suwayomi manga ID.
func (s *Service) ListPartIDsByMangaID(mangaID int) ([]string, error) {
	rows, err := s.db.Query(`SELECT part_id FROM part_suwayomi_links WHERE manga_id = ?`, mangaID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// TotalCachedMangaBytes returns the sum of size_bytes across all cached chapters.
func (s *Service) TotalCachedMangaBytes() (int64, error) {
	var total int64
	if err := s.db.QueryRow(`SELECT COALESCE(SUM(size_bytes), 0) FROM manga_cached_chapters`).Scan(&total); err != nil {
		return 0, err
	}
	return total, nil
}

// ListCachedSeriesSummary returns per-part disk cache usage joined with media/part titles.
func (s *Service) ListCachedSeriesSummary() ([]CachedSeriesSummary, int64, error) {
	rows, err := s.db.Query(`
		SELECT
			c.part_id,
			p.media_id,
			m.title,
			p.label,
			COALESCE(l.manga_id, 0),
			COUNT(c.chapter_id) AS cached_count,
			(SELECT COUNT(*) FROM part_chapters pc WHERE pc.part_id = c.part_id) AS total_count,
			COALESCE(SUM(c.size_bytes), 0) AS size_bytes,
			MIN(CASE WHEN c.chapter_num >= 0 THEN c.chapter_num ELSE NULL END) AS min_ch,
			MAX(CASE WHEN c.chapter_num >= 0 THEN c.chapter_num ELSE NULL END) AS max_ch,
			MAX(c.cached_at) AS last_cached_at
		FROM manga_cached_chapters c
		JOIN parts p ON p.id = c.part_id
		JOIN media m ON m.id = p.media_id
		LEFT JOIN part_suwayomi_links l ON l.part_id = c.part_id
		GROUP BY c.part_id
		ORDER BY size_bytes DESC, m.title ASC
	`)
	if err != nil {
		return nil, 0, fmt.Errorf("list cached series summary: %w", err)
	}
	defer rows.Close()

	out := []CachedSeriesSummary{}
	var grandTotal int64
	for rows.Next() {
		var item CachedSeriesSummary
		var minCh, maxCh sql.NullFloat64
		if err := rows.Scan(
			&item.PartID,
			&item.MediaID,
			&item.MediaTitle,
			&item.PartLabel,
			&item.MangaID,
			&item.CachedCount,
			&item.TotalCount,
			&item.SizeBytes,
			&minCh,
			&maxCh,
			&item.CachedAt,
		); err != nil {
			return nil, 0, err
		}
		if minCh.Valid {
			v := minCh.Float64
			item.MinChapter = &v
		}
		if maxCh.Valid {
			v := maxCh.Float64
			item.MaxChapter = &v
		}
		grandTotal += item.SizeBytes
		out = append(out, item)
	}
	return out, grandTotal, rows.Err()
}
