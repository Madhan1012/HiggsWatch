-- HiggsWatch additive migration v8: beta Jellyfin playback indexes and Music preferences.
-- Additive only; preserves all existing entries, progress, and artwork.

CREATE INDEX IF NOT EXISTS idx_media_jellyfin_item
  ON media(jellyfin_item_id) WHERE jellyfin_item_id != '';

CREATE INDEX IF NOT EXISTS idx_part_episodes_jellyfin
  ON part_episodes(jellyfin_episode_id) WHERE jellyfin_episode_id != '';

INSERT OR IGNORE INTO preferences (key, value) VALUES
  ('jellyfin_user_id', ''),
  ('music_enabled', 'false'),
  ('music_jellyfin_enabled', 'true'),
  ('music_local_enabled', 'false'),
  ('music_local_dir', ''),
  ('music_default_bitrate', '192000');
