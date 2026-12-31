package service

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"higgswatch/internal/models"
	"higgswatch/internal/suwayomi"
)

// SuwayomiConfig is the public/stored Suwayomi configuration.
type SuwayomiConfig struct {
	Enabled bool   `json:"enabled"`
	URL     string `json:"url"`
}

// SuwayomiConfigPatch is a partial Suwayomi config update.
type SuwayomiConfigPatch struct {
	Enabled *bool   `json:"enabled"`
	URL     *string `json:"url"`
}

// PartSuwayomiLinkRecord joins part_suwayomi_links with part/media metadata.
type PartSuwayomiLinkRecord struct {
	PartID     string `json:"partId"`
	MediaID    string `json:"mediaId"`
	MediaTitle string `json:"mediaTitle"`
	PartLabel  string `json:"partLabel"`
	MangaID    int    `json:"mangaId"`
	MangaURL   string `json:"mangaUrl"`
}

// GetSuwayomiConfig returns the current Suwayomi preferences.
func (s *Service) GetSuwayomiConfig() SuwayomiConfig {
	return SuwayomiConfig{
		Enabled: s.PreferenceValue("suwayomi_enabled", "false") == "true",
		URL:     s.PreferenceValue("suwayomi_url", suwayomi.DefaultBaseURL),
	}
}

// UpdateSuwayomiConfig validates and persists Suwayomi preferences.
func (s *Service) UpdateSuwayomiConfig(patch SuwayomiConfigPatch) (SuwayomiConfig, error) {
	if patch.Enabled != nil {
		if err := s.SetPreferenceValue("suwayomi_enabled", fmt.Sprintf("%t", *patch.Enabled)); err != nil {
			return SuwayomiConfig{}, err
		}
	}
	if patch.URL != nil {
		v, err := validateOptionalBaseURL(*patch.URL, "url")
		if err != nil {
			return SuwayomiConfig{}, err
		}
		if v == "" {
			v = suwayomi.DefaultBaseURL
		}
		if err := s.SetPreferenceValue("suwayomi_url", v); err != nil {
			return SuwayomiConfig{}, err
		}
	}
	return s.GetSuwayomiConfig(), nil
}

func attachPartSuwayomiLinks(q queryer, entries []models.MediaEntry) error {
	byPart := map[string]*models.MediaPart{}
	for i := range entries {
		for j := range entries[i].Parts {
			byPart[entries[i].Parts[j].ID] = &entries[i].Parts[j]
		}
	}
	if len(byPart) == 0 {
		return nil
	}
	rows, err := q.Query(`SELECT part_id, manga_id, manga_url FROM part_suwayomi_links`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var partID string
		var link models.PartSuwayomiLink
		if err := rows.Scan(&partID, &link.MangaID, &link.MangaURL); err != nil {
			return err
		}
		if part, ok := byPart[partID]; ok {
			cp := link
			part.SuwayomiLink = &cp
		}
	}
	return rows.Err()
}

// GetPartSuwayomiLink returns the stored Suwayomi link for partID, or ErrNotFound.
func (s *Service) GetPartSuwayomiLink(partID string) (PartSuwayomiLinkRecord, error) {
	var rec PartSuwayomiLinkRecord
	err := s.db.QueryRow(`
		SELECT l.part_id, p.media_id, m.title, p.label, l.manga_id, l.manga_url
		FROM part_suwayomi_links l
		JOIN parts p ON p.id = l.part_id
		JOIN media m ON m.id = p.media_id
		WHERE l.part_id = ?
	`, partID).Scan(&rec.PartID, &rec.MediaID, &rec.MediaTitle, &rec.PartLabel, &rec.MangaID, &rec.MangaURL)
	if errors.Is(err, sql.ErrNoRows) {
		return PartSuwayomiLinkRecord{}, notFound("suwayomi link for part %q not found", partID)
	}
	if err != nil {
		return PartSuwayomiLinkRecord{}, err
	}
	return rec, nil
}

// ListAllSuwayomiLinks returns every part_suwayomi_links row joined with media info.
func (s *Service) ListAllSuwayomiLinks() ([]PartSuwayomiLinkRecord, error) {
	rows, err := s.db.Query(`
		SELECT l.part_id, p.media_id, m.title, p.label, l.manga_id, l.manga_url
		FROM part_suwayomi_links l
		JOIN parts p ON p.id = l.part_id
		JOIN media m ON m.id = p.media_id
		ORDER BY m.title, p.sort_order, p.id
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PartSuwayomiLinkRecord{}
	for rows.Next() {
		var rec PartSuwayomiLinkRecord
		if err := rows.Scan(&rec.PartID, &rec.MediaID, &rec.MediaTitle, &rec.PartLabel, &rec.MangaID, &rec.MangaURL); err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// LinkPartSuwayomi links a manga part to a Suwayomi Local Source manga and atomically
// stores its chapters. Never mutates title, artwork, notes, current_ep, total_eps, or latest_chapter.
func (s *Service) LinkPartSuwayomi(partID string, mangaID int, mangaURL string, chapters []models.PartChapter) (models.MediaEntry, []models.PartChapter, error) {
	if mangaID <= 0 {
		return models.MediaEntry{}, nil, badRequest("mangaId must be a positive integer")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return models.MediaEntry{}, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var mediaID, category string
	err = tx.QueryRow(`
		SELECT p.media_id, m.category
		FROM parts p
		JOIN media m ON m.id = p.media_id
		WHERE p.id = ?
	`, partID).Scan(&mediaID, &category)
	if errors.Is(err, sql.ErrNoRows) {
		return models.MediaEntry{}, nil, notFound("part %q not found", partID)
	}
	if err != nil {
		return models.MediaEntry{}, nil, err
	}
	if models.MainCategory(category) != models.CategoryManga {
		return models.MediaEntry{}, nil, badRequest("suwayomi links are only supported on manga entries")
	}

	now := models.NowISO()
	if _, err := tx.Exec(`
		INSERT INTO part_suwayomi_links (part_id, manga_id, manga_url, updated_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(part_id) DO UPDATE SET
			manga_id = excluded.manga_id,
			manga_url = excluded.manga_url,
			updated_at = excluded.updated_at
	`, partID, mangaID, strings.TrimSpace(mangaURL), now); err != nil {
		return models.MediaEntry{}, nil, err
	}

	if err := replacePartChaptersTx(tx, partID, chapters, now); err != nil {
		return models.MediaEntry{}, nil, err
	}

	entry, err := s.getMediaTx(tx, mediaID)
	if err != nil {
		return models.MediaEntry{}, nil, err
	}
	savedChapters, err := listPartChaptersTx(tx, partID)
	if err != nil {
		return models.MediaEntry{}, nil, err
	}
	if err := tx.Commit(); err != nil {
		return models.MediaEntry{}, nil, err
	}
	return entry, savedChapters, nil
}

// SyncPartSuwayomiChapters atomically refreshes chapters for an already-linked part,
// updating manga_id/manga_url if re-matched by folder key. Never mutates user fields.
func (s *Service) SyncPartSuwayomiChapters(partID string, mangaID int, mangaURL string, chapters []models.PartChapter) ([]models.PartChapter, error) {
	if mangaID <= 0 {
		return nil, badRequest("mangaId must be a positive integer")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var exists int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM part_suwayomi_links WHERE part_id = ?`, partID).Scan(&exists); err != nil {
		return nil, err
	}
	if exists == 0 {
		return nil, notFound("suwayomi link for part %q not found", partID)
	}

	now := models.NowISO()
	if _, err := tx.Exec(`
		UPDATE part_suwayomi_links
		SET manga_id = ?, manga_url = CASE WHEN ? != '' THEN ? ELSE manga_url END, updated_at = ?
		WHERE part_id = ?
	`, mangaID, strings.TrimSpace(mangaURL), strings.TrimSpace(mangaURL), now, partID); err != nil {
		return nil, err
	}

	if err := replacePartChaptersTx(tx, partID, chapters, now); err != nil {
		return nil, err
	}
	saved, err := listPartChaptersTx(tx, partID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return saved, nil
}

// UpdateChapterPageCount updates cached page_count for a chapter once fetched.
func (s *Service) UpdateChapterPageCount(chapterID, pageCount int) error {
	if chapterID <= 0 || pageCount < 0 {
		return nil
	}
	_, err := s.db.Exec(`UPDATE part_chapters SET page_count = ?, updated_at = ? WHERE chapter_id = ?`, pageCount, models.NowISO(), chapterID)
	return err
}

// UnlinkPartSuwayomi removes a part's Suwayomi link and cached chapters,
// preserving progress, notes, and artwork.
func (s *Service) UnlinkPartSuwayomi(partID string) (models.MediaEntry, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return models.MediaEntry{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var mediaID string
	err = tx.QueryRow(`SELECT media_id FROM parts WHERE id = ?`, partID).Scan(&mediaID)
	if errors.Is(err, sql.ErrNoRows) {
		return models.MediaEntry{}, notFound("part %q not found", partID)
	}
	if err != nil {
		return models.MediaEntry{}, err
	}

	if _, err := tx.Exec(`DELETE FROM part_suwayomi_links WHERE part_id = ?`, partID); err != nil {
		return models.MediaEntry{}, err
	}
	if _, err := tx.Exec(`DELETE FROM part_chapters WHERE part_id = ?`, partID); err != nil {
		return models.MediaEntry{}, err
	}

	entry, err := s.getMediaTx(tx, mediaID)
	if err != nil {
		return models.MediaEntry{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.MediaEntry{}, err
	}
	return entry, nil
}

// ListPartChapters returns cached Suwayomi chapters for partID sorted numerically
// (0 first, decimals in numeric order, unnumbered -1 extras last sorted by name).
func (s *Service) ListPartChapters(partID string) ([]models.PartChapter, error) {
	var exists int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM parts WHERE id = ?`, partID).Scan(&exists); err != nil {
		return nil, err
	}
	if exists == 0 {
		return nil, notFound("part %q not found", partID)
	}
	return listPartChaptersTx(s.db, partID)
}

func replacePartChaptersTx(tx *sql.Tx, partID string, chapters []models.PartChapter, now string) error {
	if _, err := tx.Exec(`DELETE FROM part_chapters WHERE part_id = ?`, partID); err != nil {
		return err
	}
	seen := map[int]bool{}
	for _, ch := range chapters {
		if ch.ChapterID <= 0 || seen[ch.ChapterID] {
			continue
		}
		seen[ch.ChapterID] = true
		if _, err := tx.Exec(`
			INSERT INTO part_chapters (part_id, chapter_id, chapter_num, title, page_count, chapter_url, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)
		`, partID, ch.ChapterID, ch.ChapterNum, strings.TrimSpace(ch.Title), ch.PageCount, strings.TrimSpace(ch.ChapterURL), now); err != nil {
			return err
		}
	}
	return nil
}

func listPartChaptersTx(q queryer, partID string) ([]models.PartChapter, error) {
	rows, err := q.Query(`
		SELECT chapter_id, chapter_num, title, page_count, chapter_url
		FROM part_chapters
		WHERE part_id = ?
		ORDER BY
			CASE WHEN chapter_num < 0 THEN 1 ELSE 0 END ASC,
			CASE WHEN chapter_num < 0 THEN 0 ELSE chapter_num END ASC,
			lower(title) ASC,
			chapter_id ASC
	`, partID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []models.PartChapter{}
	for rows.Next() {
		var ch models.PartChapter
		if err := rows.Scan(&ch.ChapterID, &ch.ChapterNum, &ch.Title, &ch.PageCount, &ch.ChapterURL); err != nil {
			return nil, err
		}
		out = append(out, ch)
	}
	return out, rows.Err()
}
