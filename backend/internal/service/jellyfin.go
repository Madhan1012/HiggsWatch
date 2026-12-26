package service

import (
	"fmt"
	"net/url"
	"strings"

	"higgswatch/internal/models"
)

// JellyfinConfig is the masked public view (never includes the raw API key).
type JellyfinConfig struct {
	Enabled     bool   `json:"enabled"`
	InternalURL string `json:"internalUrl"`
	PublicURL   string `json:"publicUrl"`
	HasAPIKey   bool   `json:"hasApiKey"`
	APIKeyHint  string `json:"apiKeyHint,omitempty"`
	ServerID    string `json:"serverId,omitempty"`
	UserID      string `json:"userId,omitempty"`
	LastSyncAt  string `json:"lastSyncAt,omitempty"`
}

// JellyfinRawConfig includes the API key for server-side client calls only.
type JellyfinRawConfig struct {
	Enabled     bool
	InternalURL string
	PublicURL   string
	APIKey      string
	ServerID    string
	UserID      string
	LastSyncAt  string
}

// GetJellyfinRawConfig reads Jellyfin preferences (server-side use only).
func (s *Service) GetJellyfinRawConfig() JellyfinRawConfig {
	return JellyfinRawConfig{
		Enabled:     s.PreferenceValue("jellyfin_enabled", "false") == "true",
		InternalURL: s.PreferenceValue("jellyfin_internal_url", "http://127.0.0.1:8096"),
		PublicURL:   s.PreferenceValue("jellyfin_public_url", ""),
		APIKey:      s.PreferenceValue("jellyfin_api_key", ""),
		ServerID:    s.PreferenceValue("jellyfin_server_id", ""),
		UserID:      s.PreferenceValue("jellyfin_user_id", ""),
		LastSyncAt:  s.PreferenceValue("jellyfin_last_sync_at", ""),
	}
}

// GetJellyfinConfig returns the masked config safe for browsers/backups.
func (s *Service) GetJellyfinConfig() JellyfinConfig {
	raw := s.GetJellyfinRawConfig()
	hint := ""
	if len(raw.APIKey) >= 4 {
		hint = "••••" + raw.APIKey[len(raw.APIKey)-4:]
	} else if raw.APIKey != "" {
		hint = "••••"
	}
	return JellyfinConfig{
		Enabled: raw.Enabled, InternalURL: raw.InternalURL, PublicURL: raw.PublicURL,
		HasAPIKey: raw.APIKey != "", APIKeyHint: hint, ServerID: raw.ServerID, UserID: raw.UserID, LastSyncAt: raw.LastSyncAt,
	}
}

// JellyfinConfigPatch is a partial Jellyfin config update.
type JellyfinConfigPatch struct {
	Enabled     *bool   `json:"enabled"`
	InternalURL *string `json:"internalUrl"`
	PublicURL   *string `json:"publicUrl"`
	APIKey      *string `json:"apiKey"`
	UserID      *string `json:"userId"`
	ClearAPIKey bool    `json:"clearApiKey"`
}

func validateOptionalBaseURL(raw, field string) (string, error) {
	v := strings.TrimRight(strings.TrimSpace(raw), "/")
	if v == "" {
		return "", nil
	}
	u, err := url.Parse(v)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", badRequest("invalid %s %q", field, raw)
	}
	return v, nil
}

// UpdateJellyfinConfig persists config; API key only overwritten when non-empty supplied.
func (s *Service) UpdateJellyfinConfig(patch JellyfinConfigPatch) (JellyfinConfig, error) {
	if patch.Enabled != nil {
		if err := s.SetPreferenceValue("jellyfin_enabled", fmt.Sprintf("%t", *patch.Enabled)); err != nil {
			return JellyfinConfig{}, err
		}
	}
	if patch.InternalURL != nil {
		v, err := validateOptionalBaseURL(*patch.InternalURL, "internalUrl")
		if err != nil {
			return JellyfinConfig{}, err
		}
		if v == "" {
			v = "http://127.0.0.1:8096"
		}
		if err := s.SetPreferenceValue("jellyfin_internal_url", v); err != nil {
			return JellyfinConfig{}, err
		}
	}
	if patch.PublicURL != nil {
		v, err := validateOptionalBaseURL(*patch.PublicURL, "publicUrl")
		if err != nil {
			return JellyfinConfig{}, err
		}
		if err := s.SetPreferenceValue("jellyfin_public_url", v); err != nil {
			return JellyfinConfig{}, err
		}
	}
	if patch.ClearAPIKey {
		if err := s.SetPreferenceValue("jellyfin_api_key", ""); err != nil {
			return JellyfinConfig{}, err
		}
	} else if patch.APIKey != nil && strings.TrimSpace(*patch.APIKey) != "" {
		if err := s.SetPreferenceValue("jellyfin_api_key", strings.TrimSpace(*patch.APIKey)); err != nil {
			return JellyfinConfig{}, err
		}
	}
	if patch.UserID != nil {
		uid, err := models.ValidateJellyfinID(*patch.UserID)
		if err != nil {
			return JellyfinConfig{}, badRequest("invalid userId")
		}
		if err := s.SetPreferenceValue("jellyfin_user_id", uid); err != nil {
			return JellyfinConfig{}, err
		}
	}
	return s.GetJellyfinConfig(), nil
}

// JellyfinSeasonEpisodes groups mapped episodes by Jellyfin season.
type JellyfinSeasonEpisodes struct {
	SeasonNum int
	SeasonID  string
	Episodes  []models.PartEpisode
}

// LinkJellyfinItem links a Jellyfin Series/Movie to an entry and upserts episode
// mappings, preserving any existing youtube_video_id on those rows.
func (s *Service) LinkJellyfinItem(mediaID, itemID string, seasons []JellyfinSeasonEpisodes) (models.MediaEntry, int, error) {
	itemID, err := models.ValidateJellyfinID(itemID)
	if err != nil || itemID == "" {
		return models.MediaEntry{}, 0, badRequest("invalid jellyfinItemId")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return models.MediaEntry{}, 0, err
	}
	defer func() { _ = tx.Rollback() }()

	var category string
	if err := tx.QueryRow(`SELECT category FROM media WHERE id = ?`, mediaID).Scan(&category); err != nil {
		return models.MediaEntry{}, 0, notFound("media %q not found", mediaID)
	}
	now := models.NowISO()
	if _, err := tx.Exec(`UPDATE media SET jellyfin_item_id = ?, updated_at = ? WHERE id = ?`, itemID, now, mediaID); err != nil {
		return models.MediaEntry{}, 0, err
	}
	matchedEpisodes := 0
	for _, season := range seasons {
		if season.SeasonNum < 1 {
			continue
		}
		seasonID, err := models.ValidateJellyfinID(season.SeasonID)
		if err != nil {
			continue
		}
		// Find part: by jellyfin_season_id, else by ordinal position (season N -> part order N-1).
		var partID string
		if seasonID != "" {
			_ = tx.QueryRow(`SELECT id FROM parts WHERE media_id = ? AND jellyfin_season_id = ? ORDER BY sort_order LIMIT 1`, mediaID, seasonID).Scan(&partID)
		}
		if partID == "" {
			_ = tx.QueryRow(`SELECT id FROM parts WHERE media_id = ? ORDER BY sort_order, id LIMIT 1 OFFSET ?`, mediaID, season.SeasonNum-1).Scan(&partID)
		}
		if partID == "" && category != string(models.CategoryMovie) {
			partID = models.GenerateID("part")
			maxEp := 0
			for _, ep := range season.Episodes {
				if ep.EpisodeNum > maxEp {
					maxEp = ep.EpisodeNum
				}
			}
			var total any
			if maxEp > 0 {
				total = maxEp
			}
			if _, err := tx.Exec(`INSERT INTO parts (id, media_id, label, current_ep, total_eps, stream_url, sort_order, jellyfin_season_id) VALUES (?, ?, ?, 0, ?, '', ?, ?)`,
				partID, mediaID, fmt.Sprintf("Season %d", season.SeasonNum), total, season.SeasonNum-1, seasonID); err != nil {
				return models.MediaEntry{}, 0, err
			}
		}
		if partID == "" {
			continue
		}
		if seasonID != "" {
			if _, err := tx.Exec(`UPDATE parts SET jellyfin_season_id = ? WHERE id = ?`, seasonID, partID); err != nil {
				return models.MediaEntry{}, 0, err
			}
		}
		for _, ep := range season.Episodes {
			if ep.EpisodeNum <= 0 || strings.TrimSpace(ep.JellyfinEpisodeID) == "" {
				continue
			}
			var dur any
			if ep.DurationSec != nil {
				dur = *ep.DurationSec
			}
			// youtube_video_id deliberately omitted from DO UPDATE (preserved).
			if _, err := tx.Exec(`
				INSERT INTO part_episodes (part_id, episode_num, title, youtube_video_id, jellyfin_episode_id, duration_sec, updated_at)
				VALUES (?, ?, ?, '', ?, ?, ?)
				ON CONFLICT(part_id, episode_num) DO UPDATE SET
					title = CASE WHEN excluded.title != '' THEN excluded.title ELSE part_episodes.title END,
					jellyfin_episode_id = excluded.jellyfin_episode_id,
					duration_sec = COALESCE(excluded.duration_sec, part_episodes.duration_sec),
					updated_at = excluded.updated_at`,
				partID, ep.EpisodeNum, strings.TrimSpace(ep.Title), strings.TrimSpace(ep.JellyfinEpisodeID), dur, now); err != nil {
				return models.MediaEntry{}, 0, err
			}
			matchedEpisodes++
		}
	}
	if _, err := tx.Exec(`DELETE FROM part_episodes WHERE part_id IN (SELECT id FROM parts WHERE media_id = ?) AND youtube_video_id = '' AND jellyfin_episode_id = ''`, mediaID); err != nil {
		return models.MediaEntry{}, 0, err
	}
	if err := tx.Commit(); err != nil {
		return models.MediaEntry{}, 0, err
	}
	entry, err := s.GetMedia(mediaID)
	return entry, matchedEpisodes, err
}

// UnlinkJellyfinItem clears Jellyfin linkage, preserving YouTube IDs.
func (s *Service) UnlinkJellyfinItem(mediaID string) (models.MediaEntry, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return models.MediaEntry{}, err
	}
	defer func() { _ = tx.Rollback() }()
	var exists int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM media WHERE id = ?`, mediaID).Scan(&exists); err != nil || exists == 0 {
		return models.MediaEntry{}, notFound("media %q not found", mediaID)
	}
	now := models.NowISO()
	if _, err := tx.Exec(`UPDATE media SET jellyfin_item_id = '', updated_at = ? WHERE id = ?`, now, mediaID); err != nil {
		return models.MediaEntry{}, err
	}
	if _, err := tx.Exec(`UPDATE parts SET jellyfin_season_id = '' WHERE media_id = ?`, mediaID); err != nil {
		return models.MediaEntry{}, err
	}
	if _, err := tx.Exec(`UPDATE part_episodes SET jellyfin_episode_id = '' WHERE part_id IN (SELECT id FROM parts WHERE media_id = ?)`, mediaID); err != nil {
		return models.MediaEntry{}, err
	}
	if _, err := tx.Exec(`DELETE FROM part_episodes WHERE part_id IN (SELECT id FROM parts WHERE media_id = ?) AND youtube_video_id = '' AND jellyfin_episode_id = ''`, mediaID); err != nil {
		return models.MediaEntry{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.MediaEntry{}, err
	}
	return s.GetMedia(mediaID)
}
