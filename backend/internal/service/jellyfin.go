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

// JellyfinSeasonEpisodes groups mapped episodes by Jellyfin season, specials, or named folder.
type JellyfinSeasonEpisodes struct {
	SeasonNum int
	HasNum    bool // true for numbered Season 1/2/3; false for Specials (0) or named folders
	SeasonID  string
	Label     string
	Episodes  []models.PartEpisode
}

type existingPartRow struct {
	ID               string
	Label            string
	Total            int
	Order            int
	JellyfinSeasonID string
}

func partMatchesSeasonNum(label string, seasonNum int) bool {
	low := strings.ToLower(strings.TrimSpace(label))
	prefix := fmt.Sprintf("season %d", seasonNum)
	if low == prefix {
		return true
	}
	if strings.HasPrefix(low, prefix+" ") || strings.HasPrefix(low, prefix+":") || strings.HasPrefix(low, prefix+"-") {
		return true
	}
	return false
}

// LinkJellyfinItem links a Jellyfin Series/Movie to an entry and upserts episode
// mappings (including Specials, named spin-off/OVA folders, and split-cour parts),
// preserving any existing youtube_video_id, current_ep, total_eps, and artwork.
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

	// Load existing parts once so we can match named folders and split-cour seasons cleanly.
	loadParts := func() ([]existingPartRow, error) {
		rows, err := tx.Query(`SELECT id, label, COALESCE(total_eps, 0), sort_order, COALESCE(jellyfin_season_id, '') FROM parts WHERE media_id = ? ORDER BY sort_order, id`, mediaID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var out []existingPartRow
		for rows.Next() {
			var p existingPartRow
			if err := rows.Scan(&p.ID, &p.Label, &p.Total, &p.Order, &p.JellyfinSeasonID); err != nil {
				return nil, err
			}
			out = append(out, p)
		}
		return out, rows.Err()
	}

	upsertEp := func(partID string, epNum int, ep models.PartEpisode) error {
		if epNum <= 0 || strings.TrimSpace(ep.JellyfinEpisodeID) == "" {
			return nil
		}
		var dur any
		if ep.DurationSec != nil {
			dur = *ep.DurationSec
		}
		// youtube_video_id deliberately omitted from DO UPDATE (preserved).
		_, err := tx.Exec(`
			INSERT INTO part_episodes (part_id, episode_num, title, youtube_video_id, jellyfin_episode_id, duration_sec, updated_at)
			VALUES (?, ?, ?, '', ?, ?, ?)
			ON CONFLICT(part_id, episode_num) DO UPDATE SET
				title = CASE WHEN excluded.title != '' THEN excluded.title ELSE part_episodes.title END,
				jellyfin_episode_id = excluded.jellyfin_episode_id,
				duration_sec = COALESCE(excluded.duration_sec, part_episodes.duration_sec),
				updated_at = excluded.updated_at`,
			partID, epNum, strings.TrimSpace(ep.Title), strings.TrimSpace(ep.JellyfinEpisodeID), dur, now)
		return err
	}

	matchedEpisodes := 0
	for _, season := range seasons {
		if len(season.Episodes) == 0 {
			continue
		}
		seasonID, err := models.ValidateJellyfinID(season.SeasonID)
		if err != nil {
			continue
		}
		isNumbered := season.HasNum || (season.SeasonNum >= 1 && strings.TrimSpace(season.Label) == "")
		label := strings.TrimSpace(season.Label)
		if label == "" {
			if season.SeasonNum >= 1 {
				label = fmt.Sprintf("Season %d", season.SeasonNum)
			} else {
				label = "Specials"
			}
		}

		parts, err := loadParts()
		if err != nil {
			return models.MediaEntry{}, 0, err
		}

		// Split-cour check: e.g. Jellyfin "Season 2" (24 eps) -> HiggsWatch "Season 2 Part 1" (12) + "Season 2 Part 2" (12).
		if isNumbered && season.SeasonNum >= 1 {
			var courParts []existingPartRow
			for _, p := range parts {
				if partMatchesSeasonNum(p.Label, season.SeasonNum) {
					courParts = append(courParts, p)
				}
			}
			if len(courParts) > 1 {
				offset := 0
				for idx, cp := range courParts {
					capEps := cp.Total
					if capEps <= 0 || idx == len(courParts)-1 {
						capEps = len(season.Episodes) - offset
					}
					if capEps <= 0 {
						break
					}
					end := offset + capEps
					if end > len(season.Episodes) {
						end = len(season.Episodes)
					}
					if seasonID != "" {
						_, _ = tx.Exec(`UPDATE parts SET jellyfin_season_id = ? WHERE id = ?`, seasonID, cp.ID)
					}
					for localIdx, ep := range season.Episodes[offset:end] {
						if err := upsertEp(cp.ID, localIdx+1, ep); err != nil {
							return models.MediaEntry{}, 0, err
						}
						matchedEpisodes++
					}
					offset = end
					if offset >= len(season.Episodes) {
						break
					}
				}
				continue
			}
		}

		// Find single target part:
		// 1) exact jellyfin_season_id
		// 2) exact label match (case-insensitive)
		// 3) for numbered seasons, part matching "Season N" or ordinal position N-1
		var partID string
		if seasonID != "" {
			for _, p := range parts {
				if p.JellyfinSeasonID == seasonID {
					partID = p.ID
					break
				}
			}
		}
		if partID == "" {
			for _, p := range parts {
				if strings.EqualFold(strings.TrimSpace(p.Label), label) {
					partID = p.ID
					break
				}
			}
		}
		if partID == "" && isNumbered && season.SeasonNum >= 1 {
			for _, p := range parts {
				if partMatchesSeasonNum(p.Label, season.SeasonNum) {
					partID = p.ID
					break
				}
			}
			if partID == "" && season.SeasonNum-1 < len(parts) {
				partID = parts[season.SeasonNum-1].ID
			}
		}

		if partID == "" && category != string(models.CategoryMovie) {
			partID = models.GenerateID("part")
			maxEp := len(season.Episodes)
			for _, ep := range season.Episodes {
				if ep.EpisodeNum > maxEp {
					maxEp = ep.EpisodeNum
				}
			}
			nextOrder := len(parts)
			if _, err := tx.Exec(`INSERT INTO parts (id, media_id, label, current_ep, total_eps, stream_url, sort_order, jellyfin_season_id) VALUES (?, ?, ?, 0, ?, '', ?, ?)`,
				partID, mediaID, label, maxEp, nextOrder, seasonID); err != nil {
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
			if err := upsertEp(partID, ep.EpisodeNum, ep); err != nil {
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
