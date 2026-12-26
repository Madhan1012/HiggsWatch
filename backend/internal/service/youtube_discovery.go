package service

import (
	"database/sql"
	"strings"

	"higgswatch/internal/models"
	"higgswatch/internal/youtube"
)

// ChannelCatalogCount summarizes cached playlists for one official channel.
type ChannelCatalogCount struct {
	ChannelID   string `json:"channelId"`
	ChannelName string `json:"channelName"`
	ChannelTier int    `json:"channelTier"`
	Count       int    `json:"count"`
}

// YouTubeCandidate is one pending/approved/dismissed playlist match in youtube_candidates.
type YouTubeCandidate struct {
	ID           int64   `json:"id"`
	MediaID      string  `json:"mediaId"`
	MediaTitle   string  `json:"mediaTitle,omitempty"`
	PartID       string  `json:"partId,omitempty"`
	PartLabel    string  `json:"partLabel,omitempty"`
	PlaylistID   string  `json:"playlistId"`
	ChannelName  string  `json:"channelName"`
	RawTitle     string  `json:"rawTitle"`
	FirstVideoID string  `json:"firstVideoId,omitempty"`
	VideoCount   int     `json:"videoCount"`
	Score        float64 `json:"score"`
	Reason       string  `json:"reason"`
	Status       string  `json:"status"`
	CreatedAt    string  `json:"createdAt"`
	UpdatedAt    string  `json:"updatedAt"`
}

// UpsertYouTubeCatalogChannel upserts all playlists for one official channel.
// Stale entries for channelID are pruned ONLY when len(items) > 0 (clean full sync).
func (s *Service) UpsertYouTubeCatalogChannel(channelID string, items []youtube.CatalogPlaylist) error {
	return s.UpsertYouTubeCatalogChannelWithMode(channelID, items, true)
}

// UpsertYouTubeCatalogChannelWithMode upserts playlists for one official channel.
// When pruneMissing is false (incremental sync), existing cached rows not in items are preserved.
func (s *Service) UpsertYouTubeCatalogChannelWithMode(channelID string, items []youtube.CatalogPlaylist, pruneMissing bool) error {
	if len(items) == 0 {
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	now := models.NowISO()
	placeholders := make([]string, 0, len(items))
	args := make([]any, 0, len(items)+1)
	args = append(args, channelID)

	for _, it := range items {
		var season sql.NullInt64
		if it.SeasonHint != nil && *it.SeasonHint > 0 {
			season = sql.NullInt64{Int64: int64(*it.SeasonHint), Valid: true}
		}
		if _, err := tx.Exec(`
			INSERT INTO youtube_catalog (
				playlist_id, channel_id, channel_name, channel_tier,
				raw_title, clean_title, alt_title, season_hint,
				is_mega, first_video_id, video_count, has_en_tag, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(playlist_id) DO UPDATE SET
				channel_id = excluded.channel_id,
				channel_name = excluded.channel_name,
				channel_tier = excluded.channel_tier,
				raw_title = excluded.raw_title,
				clean_title = excluded.clean_title,
				alt_title = excluded.alt_title,
				season_hint = excluded.season_hint,
				is_mega = excluded.is_mega,
				first_video_id = excluded.first_video_id,
				video_count = excluded.video_count,
				has_en_tag = excluded.has_en_tag,
				updated_at = excluded.updated_at`,
			it.PlaylistID, it.ChannelID, it.ChannelName, it.ChannelTier,
			it.RawTitle, it.CleanTitle, it.AltTitle, season,
			boolToInt(it.IsMega), it.FirstVideoID, it.VideoCount, boolToInt(it.HasEnTag), now,
		); err != nil {
			return err
		}
		placeholders = append(placeholders, "?")
		args = append(args, it.PlaylistID)
	}

	if pruneMissing {
		if _, err := tx.Exec(
			`DELETE FROM youtube_catalog WHERE channel_id = ? AND playlist_id NOT IN (`+strings.Join(placeholders, ",")+`)`,
			args...,
		); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// ExistingYouTubeCatalogIDs returns the set of cached playlist IDs for one channel.
func (s *Service) ExistingYouTubeCatalogIDs(channelID string) (map[string]bool, error) {
	rows, err := s.db.Query(`SELECT playlist_id FROM youtube_catalog WHERE channel_id = ?`, channelID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var pid string
		if err := rows.Scan(&pid); err != nil {
			return nil, err
		}
		out[pid] = true
	}
	return out, rows.Err()
}

// UpdateYouTubeCatalogVerifyStatus caches the Ep 1/2 verification status on a catalog row.
func (s *Service) UpdateYouTubeCatalogVerifyStatus(playlistID, ep1Status string) error {
	if strings.TrimSpace(playlistID) == "" || strings.TrimSpace(ep1Status) == "" {
		return nil
	}
	_, err := s.db.Exec(
		`UPDATE youtube_catalog SET ep1_status = ?, verified_at = ? WHERE playlist_id = ?`,
		strings.TrimSpace(ep1Status), models.NowISO(), strings.TrimSpace(playlistID),
	)
	return err
}

// ListYouTubeCatalog loads cached playlists for enabled channels ordered by priority tier.
func (s *Service) ListYouTubeCatalog(includeIndia bool) ([]youtube.CatalogPlaylist, error) {
	maxTier := 2
	if includeIndia {
		maxTier = 4
	}
	rows, err := s.db.Query(`
		SELECT playlist_id, channel_id, channel_name, channel_tier,
		       raw_title, clean_title, alt_title, season_hint,
		       is_mega, first_video_id, video_count, has_en_tag,
		       ep1_status, verified_at
		FROM youtube_catalog
		WHERE channel_tier <= ?
		ORDER BY channel_tier ASC, video_count DESC, playlist_id ASC
	`, maxTier)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []youtube.CatalogPlaylist
	for rows.Next() {
		var p youtube.CatalogPlaylist
		var season sql.NullInt64
		var isMega, hasEn int
		if err := rows.Scan(
			&p.PlaylistID, &p.ChannelID, &p.ChannelName, &p.ChannelTier,
			&p.RawTitle, &p.CleanTitle, &p.AltTitle, &season,
			&isMega, &p.FirstVideoID, &p.VideoCount, &hasEn,
			&p.Ep1Status, &p.VerifiedAt,
		); err != nil {
			return nil, err
		}
		if season.Valid {
			v := int(season.Int64)
			p.SeasonHint = &v
		}
		p.IsMega = isMega == 1
		p.HasEnTag = hasEn == 1
		out = append(out, p)
	}
	return out, rows.Err()
}

// YouTubeCatalogCounts returns per-channel cached playlist counts.
func (s *Service) YouTubeCatalogCounts() ([]ChannelCatalogCount, error) {
	counts := map[string]int{}
	rows, err := s.db.Query(`SELECT channel_id, COUNT(*) FROM youtube_catalog GROUP BY channel_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid string
		var cnt int
		if err := rows.Scan(&cid, &cnt); err != nil {
			return nil, err
		}
		counts[cid] = cnt
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]ChannelCatalogCount, 0, len(youtube.VerifiedOfficialChannels))
	for _, ch := range youtube.VerifiedOfficialChannels {
		out = append(out, ChannelCatalogCount{
			ChannelID:   ch.ID,
			ChannelName: ch.Name,
			ChannelTier: ch.Tier,
			Count:       counts[ch.ID],
		})
	}
	return out, nil
}

// DismissedYouTubePlaylistIDs returns playlist IDs previously dismissed for mediaID.
func (s *Service) DismissedYouTubePlaylistIDs(mediaID string) (map[string]bool, error) {
	rows, err := s.db.Query(`SELECT playlist_id FROM youtube_candidates WHERE media_id = ? AND status = 'dismissed'`, mediaID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var pid string
		if err := rows.Scan(&pid); err != nil {
			return nil, err
		}
		out[pid] = true
	}
	return out, rows.Err()
}

// UpsertYouTubeCandidate inserts or updates a pending review candidate.
func (s *Service) UpsertYouTubeCandidate(c YouTubeCandidate) error {
	now := models.NowISO()
	var partID sql.NullString
	if strings.TrimSpace(c.PartID) != "" {
		partID = sql.NullString{String: strings.TrimSpace(c.PartID), Valid: true}
	}
	_, err := s.db.Exec(`
		INSERT INTO youtube_candidates (
			media_id, part_id, playlist_id, channel_name, raw_title,
			first_video_id, video_count, score, reason, status, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
		ON CONFLICT(media_id, playlist_id) DO UPDATE SET
			part_id = excluded.part_id,
			channel_name = excluded.channel_name,
			raw_title = excluded.raw_title,
			first_video_id = excluded.first_video_id,
			video_count = excluded.video_count,
			score = excluded.score,
			reason = excluded.reason,
			updated_at = excluded.updated_at
		WHERE youtube_candidates.status = 'pending'`,
		c.MediaID, partID, c.PlaylistID, c.ChannelName, c.RawTitle,
		c.FirstVideoID, c.VideoCount, c.Score, c.Reason, now, now,
	)
	return err
}

// ListYouTubeCandidates returns pending YouTube match candidates (optionally filtered by mediaID).
func (s *Service) ListYouTubeCandidates(mediaID string) ([]YouTubeCandidate, error) {
	query := `
		SELECT c.id, c.media_id, m.title, COALESCE(c.part_id, ''), COALESCE(p.label, ''),
		       c.playlist_id, c.channel_name, c.raw_title, c.first_video_id, c.video_count,
		       c.score, c.reason, c.status, c.created_at, c.updated_at
		FROM youtube_candidates c
		JOIN media m ON m.id = c.media_id
		LEFT JOIN parts p ON p.id = c.part_id
		WHERE c.status = 'pending'
	`
	args := []any{}
	if strings.TrimSpace(mediaID) != "" {
		query += ` AND c.media_id = ?`
		args = append(args, strings.TrimSpace(mediaID))
	}
	query += ` ORDER BY CASE c.channel_name
		WHEN 'Muse Asia' THEN 1
		WHEN 'Ani-One Asia' THEN 2
		WHEN 'Muse India' THEN 3
		WHEN 'Ani-One India' THEN 4
		ELSE 5 END ASC, c.score DESC, c.created_at DESC`

	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []YouTubeCandidate{}
	for rows.Next() {
		var c YouTubeCandidate
		if err := rows.Scan(
			&c.ID, &c.MediaID, &c.MediaTitle, &c.PartID, &c.PartLabel,
			&c.PlaylistID, &c.ChannelName, &c.RawTitle, &c.FirstVideoID, &c.VideoCount,
			&c.Score, &c.Reason, &c.Status, &c.CreatedAt, &c.UpdatedAt,
		); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// GetYouTubeCandidate loads a single candidate by ID.
func (s *Service) GetYouTubeCandidate(id int64) (YouTubeCandidate, error) {
	var c YouTubeCandidate
	err := s.db.QueryRow(`
		SELECT c.id, c.media_id, m.title, COALESCE(c.part_id, ''), COALESCE(p.label, ''),
		       c.playlist_id, c.channel_name, c.raw_title, c.first_video_id, c.video_count,
		       c.score, c.reason, c.status, c.created_at, c.updated_at
		FROM youtube_candidates c
		JOIN media m ON m.id = c.media_id
		LEFT JOIN parts p ON p.id = c.part_id
		WHERE c.id = ?
	`, id).Scan(
		&c.ID, &c.MediaID, &c.MediaTitle, &c.PartID, &c.PartLabel,
		&c.PlaylistID, &c.ChannelName, &c.RawTitle, &c.FirstVideoID, &c.VideoCount,
		&c.Score, &c.Reason, &c.Status, &c.CreatedAt, &c.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		return YouTubeCandidate{}, notFound("youtube candidate %d not found", id)
	}
	return c, err
}

// MarkYouTubeCandidateStatus updates a candidate's status to approved or dismissed.
func (s *Service) MarkYouTubeCandidateStatus(id int64, status string) error {
	res, err := s.db.Exec(`UPDATE youtube_candidates SET status = ?, updated_at = ? WHERE id = ?`, status, models.NowISO(), id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return notFound("youtube candidate %d not found", id)
	}
	return nil
}

// ApproveYouTubeCandidateByPlaylist marks any pending candidate for (mediaID, playlistID) approved.
func (s *Service) ApproveYouTubeCandidateByPlaylist(mediaID, playlistID string) {
	_, _ = s.db.Exec(`UPDATE youtube_candidates SET status = 'approved', updated_at = ? WHERE media_id = ? AND playlist_id = ? AND status = 'pending'`, models.NowISO(), mediaID, playlistID)
}

// DismissPendingLowerTierCandidates dismisses redundant pending non-Muse-Asia
// candidates for a part (or whole entry) once Muse Asia is attached.
func (s *Service) DismissPendingLowerTierCandidates(mediaID, partID string) {
	now := models.NowISO()
	if strings.TrimSpace(partID) != "" {
		_, _ = s.db.Exec(`
			UPDATE youtube_candidates
			SET status = 'dismissed', updated_at = ?
			WHERE media_id = ? AND (part_id = ? OR part_id IS NULL) AND channel_name != 'Muse Asia' AND status = 'pending'`,
			now, mediaID, partID,
		)
		return
	}
	_, _ = s.db.Exec(`
		UPDATE youtube_candidates
		SET status = 'dismissed', updated_at = ?
		WHERE media_id = ? AND channel_name != 'Muse Asia' AND status = 'pending'`,
		now, mediaID,
	)
}
