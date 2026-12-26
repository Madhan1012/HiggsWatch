package service

import (
	"database/sql"
	"errors"
	"strings"
	"sync"
	"time"

	"higgswatch/internal/models"
)

const (
	maxUndoSnapshots = 10
	undoSnapshotTTL  = 10 * time.Minute
)

type undoEntry struct {
	token     string
	entry     models.MediaEntry
	expiresAt time.Time
}

type undoRing struct {
	mu    sync.Mutex
	items []undoEntry
}

func (r *undoRing) push(entry models.MediaEntry) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now()
	// Prune expired.
	kept := r.items[:0]
	for _, it := range r.items {
		if it.expiresAt.After(now) {
			kept = append(kept, it)
		}
	}
	r.items = kept
	token := models.GenerateID("undo")
	r.items = append(r.items, undoEntry{
		token:     token,
		entry:     entry,
		expiresAt: now.Add(undoSnapshotTTL),
	})
	if len(r.items) > maxUndoSnapshots {
		r.items = r.items[len(r.items)-maxUndoSnapshots:]
	}
	return token
}

func (r *undoRing) pop(token string) (models.MediaEntry, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now()
	for i, it := range r.items {
		if it.token == token {
			r.items = append(r.items[:i], r.items[i+1:]...)
			if it.expiresAt.After(now) {
				return it.entry, true
			}
			return models.MediaEntry{}, false
		}
	}
	return models.MediaEntry{}, false
}

// ReorderMediaInput defines fields accepted by PUT /api/v1/media/reorder.
type ReorderMediaInput struct {
	Category   models.MainCategory `json:"category"`
	SectionID  string              `json:"sectionId"`
	IsRewatch  bool                `json:"isRewatch"`
	OrderedIDs []string            `json:"orderedIds"`
}

// ReorderMedia atomically assigns dense positions (0..N-1) within a column and updates
// section_id / is_rewatch for any moved card (ReWatch cards map to completedSectionId + is_rewatch=1).
func (s *Service) ReorderMedia(in ReorderMediaInput) error {
	if !models.ValidCategories[in.Category] {
		return badRequest("invalid category %q", in.Category)
	}
	targetSectionID := strings.TrimSpace(in.SectionID)
	if targetSectionID == "" {
		return badRequest("sectionId is required")
	}

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	isRewatchCol, err := validateSectionForCategory(tx, in.Category, targetSectionID)
	if err != nil {
		return err
	}
	isRewatch := in.IsRewatch || isRewatchCol
	effectiveSectionID := targetSectionID
	if isRewatch {
		var completedID string
		err := tx.QueryRow(
			`SELECT id FROM sections WHERE category = ? AND (id = ? OR lower(name) = 'completed') LIMIT 1`,
			string(in.Category), string(in.Category)+"-completed",
		).Scan(&completedID)
		if err == nil && completedID != "" {
			effectiveSectionID = completedID
		}
	}

	now := models.NowISO()
	for idx, id := range in.OrderedIDs {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if _, err := tx.Exec(`
			UPDATE media
			SET section_id = ?, is_rewatch = ?, position = ?, updated_at = ?
			WHERE id = ? AND category = ?
		`, effectiveSectionID, boolToInt(isRewatch), idx, now, id, string(in.Category)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// DeleteMediaWithUndo snapshots the entry (including parts, labels, and relations) into
// the bounded in-memory undo ring buffer, deletes the row, and returns the undoToken.
func (s *Service) DeleteMediaWithUndo(id string) (string, error) {
	entry, err := s.GetMedia(id)
	if err != nil {
		return "", err
	}
	if err := s.DeleteMedia(id); err != nil {
		return "", err
	}
	token := s.undo.push(entry)
	return token, nil
}

// UndoDelete restores a previously deleted entry inside a single transaction.
func (s *Service) UndoDelete(token string) (models.MediaEntry, error) {
	entry, ok := s.undo.pop(strings.TrimSpace(token))
	if !ok {
		return models.MediaEntry{}, notFound("undo token expired or not found")
	}

	tx, err := s.db.Begin()
	if err != nil {
		return models.MediaEntry{}, err
	}
	defer func() { _ = tx.Rollback() }()

	subID, _, err := resolveSubcategoryID(tx, entry.Category, entry.Subcategory)
	if err != nil {
		return models.MediaEntry{}, err
	}

	var aniID, tmdbID, nextEp, nextAt, muID sql.NullInt64
	var latestCh sql.NullFloat64
	if entry.AniListID != nil && *entry.AniListID > 0 {
		aniID = sql.NullInt64{Int64: int64(*entry.AniListID), Valid: true}
	}
	if entry.TMDBID != nil && *entry.TMDBID > 0 {
		tmdbID = sql.NullInt64{Int64: int64(*entry.TMDBID), Valid: true}
	}
	if entry.NextAiringEp != nil && *entry.NextAiringEp > 0 {
		nextEp = sql.NullInt64{Int64: int64(*entry.NextAiringEp), Valid: true}
	}
	if entry.NextAiringAt != nil && *entry.NextAiringAt > 0 {
		nextAt = sql.NullInt64{Int64: *entry.NextAiringAt, Valid: true}
	}
	if entry.LatestChapter != nil && *entry.LatestChapter > 0 {
		latestCh = sql.NullFloat64{Float64: *entry.LatestChapter, Valid: true}
	}
	if entry.MangaUpdatesID != nil && *entry.MangaUpdatesID > 0 {
		muID = sql.NullInt64{Int64: int64(*entry.MangaUpdatesID), Valid: true}
	}
	var relYear sql.NullInt64
	if entry.ReleaseYear != nil && *entry.ReleaseYear > 0 {
		relYear = sql.NullInt64{Int64: int64(*entry.ReleaseYear), Valid: true}
	}

	if _, err := tx.Exec(`
		INSERT INTO media (
			id, title, category, subcategory_id, section_id,
			is_home, is_banner, is_rewatch, rating,
			cover_url, banner_url, cover_source, banner_source,
			artwork_flags, last_scanned_at,
			position, anilist_id, mangadex_id, tmdb_id,
			next_airing_ep, next_airing_at,
			latest_chapter, mangaupdates_id, chapter_count_source,
			fallback_cover_url, stream_url, jellyfin_item_id, youtube_video_id, alt_titles_json,
			synopsis, release_year, notes,
			created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		entry.ID, entry.Title, string(entry.Category), subID, entry.SectionID,
		boolToInt(entry.IsHome), boolToInt(entry.IsBanner), boolToInt(entry.IsRewatch), entry.Rating,
		entry.CoverURL, entry.BannerURL, entry.CoverSource, entry.BannerSource,
		encodeFlags(entry.ArtworkFlags), entry.LastScannedAt,
		entry.Position, aniID, entry.MangaDexID, tmdbID,
		nextEp, nextAt,
		latestCh, muID, entry.ChapterCountSource,
		entry.FallbackCoverURL, entry.StreamURL, entry.JellyfinItemID, entry.YouTubeVideoID, encodeAltTitles(entry.AltTitles),
		entry.Synopsis, relYear, entry.Notes,
		entry.CreatedAt, entry.UpdatedAt,
	); err != nil {
		return models.MediaEntry{}, err
	}

	for _, lbl := range entry.Labels {
		_, _ = tx.Exec(`INSERT OR IGNORE INTO media_labels (media_id, label) VALUES (?, ?)`, entry.ID, lbl)
	}
	for _, p := range entry.Parts {
		var tot sql.NullInt64
		if p.Total != nil && *p.Total > 0 {
			tot = sql.NullInt64{Int64: int64(*p.Total), Valid: true}
		}
		if _, err := tx.Exec(`
			INSERT INTO parts (id, media_id, label, current_ep, total_eps, stream_url, sort_order, youtube_playlist_id, youtube_channel, youtube_source_locked, jellyfin_season_id)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`, p.ID, entry.ID, p.Label, p.Current, tot, p.StreamURL, p.Order, p.YouTubePlaylistID, p.YouTubeChannel, boolToInt(p.YouTubeSourceLocked), p.JellyfinSeasonID); err != nil {
			return models.MediaEntry{}, err
		}
		for _, ep := range p.Episodes {
			if ep.EpisodeNum <= 0 {
				continue
			}
			var dur sql.NullInt64
			if ep.DurationSec != nil {
				dur = sql.NullInt64{Int64: int64(*ep.DurationSec), Valid: true}
			}
			if _, err := tx.Exec(`INSERT INTO part_episodes (part_id, episode_num, title, youtube_video_id, jellyfin_episode_id, duration_sec, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, p.ID, ep.EpisodeNum, ep.Title, ep.YouTubeVideoID, ep.JellyfinEpisodeID, dur, models.NowISO()); err != nil {
				return models.MediaEntry{}, err
			}
		}
	}
	for _, rid := range entry.RelatedIDs {
		var exists int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM media WHERE id = ?`, rid).Scan(&exists); err == nil && exists > 0 {
			_, _ = tx.Exec(`INSERT OR IGNORE INTO media_relations (media_id, related_media_id) VALUES (?, ?)`, entry.ID, rid)
			_, _ = tx.Exec(`INSERT OR IGNORE INTO media_relations (media_id, related_media_id) VALUES (?, ?)`, rid, entry.ID)
		}
	}

	restored, err := s.getMediaTx(tx, entry.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return models.MediaEntry{}, notFound("failed to restore entry")
	}
	if err != nil {
		return models.MediaEntry{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.MediaEntry{}, err
	}
	return restored, nil
}
