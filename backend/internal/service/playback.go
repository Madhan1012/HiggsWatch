package service

import (
	"database/sql"
	"strings"

	"higgswatch/internal/models"
)

// PartContext bundles a part with its parent entry routing info.
type PartContext struct {
	Part      models.MediaPart
	MediaID   string
	Category  models.MainCategory
	SectionID string
	IsRewatch bool
}

// GetPartContext loads one part plus parent category/section.
func (s *Service) GetPartContext(partID string) (PartContext, error) {
	var ctx PartContext
	var p models.MediaPart
	var total sql.NullInt64
	var isRewatch, ytLocked int
	err := s.db.QueryRow(`
		SELECT p.id, p.media_id, p.label, p.current_ep, p.total_eps, p.stream_url, p.sort_order,
		       p.youtube_playlist_id, p.youtube_channel, p.youtube_source_locked, p.jellyfin_season_id,
		       m.category, m.section_id, m.is_rewatch
		FROM parts p JOIN media m ON m.id = p.media_id WHERE p.id = ?`, partID).Scan(
		&p.ID, &ctx.MediaID, &p.Label, &p.Current, &total, &p.StreamURL, &p.Order,
		&p.YouTubePlaylistID, &p.YouTubeChannel, &ytLocked, &p.JellyfinSeasonID,
		&ctx.Category, &ctx.SectionID, &isRewatch)
	if err == sql.ErrNoRows {
		return PartContext{}, notFound("part %q not found", partID)
	}
	if err != nil {
		return PartContext{}, err
	}
	p.YouTubeSourceLocked = ytLocked == 1
	if total.Valid {
		v := int(total.Int64)
		p.Total = &v
	}
	ctx.Part = p
	ctx.IsRewatch = isRewatch == 1
	// Attach episodes.
	eps, err := s.partEpisodes(partID)
	if err != nil {
		return PartContext{}, err
	}
	ctx.Part.Episodes = eps
	return ctx, nil
}

func (s *Service) partEpisodes(partID string) ([]models.PartEpisode, error) {
	rows, err := s.db.Query(`SELECT episode_num, title, youtube_video_id, jellyfin_episode_id, duration_sec FROM part_episodes WHERE part_id = ? ORDER BY episode_num`, partID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []models.PartEpisode
	for rows.Next() {
		var ep models.PartEpisode
		var dur sql.NullInt64
		if err := rows.Scan(&ep.EpisodeNum, &ep.Title, &ep.YouTubeVideoID, &ep.JellyfinEpisodeID, &dur); err != nil {
			return nil, err
		}
		if dur.Valid {
			v := int(dur.Int64)
			ep.DurationSec = &v
		}
		out = append(out, ep)
	}
	return out, rows.Err()
}

// UpsertYouTubeEpisodes saves playlist linkage and episode mappings for a part,
// preserving any existing jellyfin_episode_id on those rows (non-destructive upsert).
func (s *Service) UpsertYouTubeEpisodes(partID, playlistID, channel string, eps []models.PartEpisode) (models.MediaPart, error) {
	return s.UpsertYouTubeEpisodesWithLock(partID, playlistID, channel, eps, false)
}

// UpsertYouTubeEpisodesWithLock saves playlist linkage and episode mappings for a part
// inside a single atomic SQLite transaction, preserving jellyfin_episode_id and current_ep.
// When lockSource is true (manual paste), parts.youtube_source_locked is set to 1 so
// automated Stage 2 rescans do not overwrite the user's chosen playlist.
func (s *Service) UpsertYouTubeEpisodesWithLock(partID, playlistID, channel string, eps []models.PartEpisode, lockSource bool) (models.MediaPart, error) {
	playlistID, err := models.ValidateYouTubePlaylistID(playlistID)
	if err != nil {
		return models.MediaPart{}, badRequest("invalid youtubePlaylistId: %s", err.Error())
	}
	channel = strings.TrimSpace(channel)
	if len(channel) > 80 {
		channel = channel[:80]
	}
	// Validate episodes before touching DB.
	clean := []models.PartEpisode{}
	seen := map[int]bool{}
	for _, ep := range eps {
		if ep.EpisodeNum <= 0 || seen[ep.EpisodeNum] {
			continue
		}
		vid, verr := models.ValidateYouTubeVideoID(ep.YouTubeVideoID)
		if verr != nil || vid == "" {
			continue
		}
		seen[ep.EpisodeNum] = true
		clean = append(clean, models.PartEpisode{EpisodeNum: ep.EpisodeNum, Title: strings.TrimSpace(ep.Title), YouTubeVideoID: vid, DurationSec: ep.DurationSec})
	}
	if len(clean) == 0 {
		return models.MediaPart{}, badRequest("no playable YouTube episodes resolved")
	}

	tx, err := s.db.Begin()
	if err != nil {
		return models.MediaPart{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var mediaID string
	if err := tx.QueryRow(`SELECT media_id FROM parts WHERE id = ?`, partID).Scan(&mediaID); err == sql.ErrNoRows {
		return models.MediaPart{}, notFound("part %q not found", partID)
	} else if err != nil {
		return models.MediaPart{}, err
	}
	if lockSource {
		if _, err := tx.Exec(`UPDATE parts SET youtube_playlist_id = ?, youtube_channel = ?, youtube_source_locked = 1 WHERE id = ?`, playlistID, channel, partID); err != nil {
			return models.MediaPart{}, err
		}
	} else {
		if _, err := tx.Exec(`UPDATE parts SET youtube_playlist_id = ?, youtube_channel = ? WHERE id = ?`, playlistID, channel, partID); err != nil {
			return models.MediaPart{}, err
		}
	}
	// Clear YouTube IDs for episodes no longer in the playlist (keep Jellyfin rows).
	placeholders := make([]string, len(clean))
	args := []any{partID}
	for i, ep := range clean {
		placeholders[i] = "?"
		args = append(args, ep.EpisodeNum)
	}
	if _, err := tx.Exec(`UPDATE part_episodes SET youtube_video_id = '' WHERE part_id = ? AND episode_num NOT IN (`+strings.Join(placeholders, ",")+`)`, args...); err != nil {
		return models.MediaPart{}, err
	}
	now := models.NowISO()
	for _, ep := range clean {
		var dur sql.NullInt64
		if ep.DurationSec != nil {
			dur = sql.NullInt64{Int64: int64(*ep.DurationSec), Valid: true}
		}
		// NOTE: jellyfin_episode_id deliberately omitted from DO UPDATE so it is preserved.
		if _, err := tx.Exec(`
			INSERT INTO part_episodes (part_id, episode_num, title, youtube_video_id, jellyfin_episode_id, duration_sec, updated_at)
			VALUES (?, ?, ?, ?, '', ?, ?)
			ON CONFLICT(part_id, episode_num) DO UPDATE SET
				title = excluded.title,
				youtube_video_id = excluded.youtube_video_id,
				duration_sec = excluded.duration_sec,
				updated_at = excluded.updated_at`,
			partID, ep.EpisodeNum, ep.Title, ep.YouTubeVideoID, dur, now); err != nil {
			return models.MediaPart{}, err
		}
	}
	if _, err := tx.Exec(`DELETE FROM part_episodes WHERE part_id = ? AND youtube_video_id = '' AND jellyfin_episode_id = ''`, partID); err != nil {
		return models.MediaPart{}, err
	}
	if _, err := tx.Exec(`UPDATE media SET updated_at = ? WHERE id = ?`, now, mediaID); err != nil {
		return models.MediaPart{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.MediaPart{}, err
	}
	ctx, err := s.GetPartContext(partID)
	if err != nil {
		return models.MediaPart{}, err
	}
	return ctx.Part, nil
}

// ClearYouTube unlinks a playlist from a part, preserving Jellyfin episode IDs.
func (s *Service) ClearYouTube(partID string) (models.MediaPart, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return models.MediaPart{}, err
	}
	defer func() { _ = tx.Rollback() }()
	var mediaID string
	if err := tx.QueryRow(`SELECT media_id FROM parts WHERE id = ?`, partID).Scan(&mediaID); err == sql.ErrNoRows {
		return models.MediaPart{}, notFound("part %q not found", partID)
	} else if err != nil {
		return models.MediaPart{}, err
	}
	if _, err := tx.Exec(`UPDATE parts SET youtube_playlist_id = '', youtube_channel = '', youtube_source_locked = 0 WHERE id = ?`, partID); err != nil {
		return models.MediaPart{}, err
	}
	if _, err := tx.Exec(`UPDATE part_episodes SET youtube_video_id = '' WHERE part_id = ?`, partID); err != nil {
		return models.MediaPart{}, err
	}
	if _, err := tx.Exec(`DELETE FROM part_episodes WHERE part_id = ? AND youtube_video_id = '' AND jellyfin_episode_id = ''`, partID); err != nil {
		return models.MediaPart{}, err
	}
	now := models.NowISO()
	if _, err := tx.Exec(`UPDATE media SET updated_at = ? WHERE id = ?`, now, mediaID); err != nil {
		return models.MediaPart{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.MediaPart{}, err
	}
	ctx, err := s.GetPartContext(partID)
	if err != nil {
		return models.MediaPart{}, err
	}
	return ctx.Part, nil
}

// PreferenceValue reads one preference key with fallback.
func (s *Service) PreferenceValue(key, fallback string) string {
	var v string
	if err := s.db.QueryRow(`SELECT value FROM preferences WHERE key = ?`, key).Scan(&v); err != nil {
		return fallback
	}
	return v
}

// SetPreferenceValue upserts one preference key.
func (s *Service) SetPreferenceValue(key, value string) error {
	_, err := s.db.Exec(`INSERT INTO preferences (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, value)
	return err
}
