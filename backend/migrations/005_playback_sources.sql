-- HiggsWatch additive migration v5: unified playback sources (YouTube playlists + local Jellyfin).
-- Additive only; preserves all existing entries and progress.

ALTER TABLE media ADD COLUMN jellyfin_item_id TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN youtube_video_id TEXT NOT NULL DEFAULT '';

ALTER TABLE parts ADD COLUMN youtube_playlist_id TEXT NOT NULL DEFAULT '';
ALTER TABLE parts ADD COLUMN youtube_channel TEXT NOT NULL DEFAULT '';
ALTER TABLE parts ADD COLUMN jellyfin_season_id TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS part_episodes (
  part_id             TEXT NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  episode_num         INTEGER NOT NULL,
  title               TEXT NOT NULL DEFAULT '',
  youtube_video_id    TEXT NOT NULL DEFAULT '',
  jellyfin_episode_id TEXT NOT NULL DEFAULT '',
  duration_sec        INTEGER NULL,
  updated_at          TEXT NOT NULL,
  PRIMARY KEY (part_id, episode_num)
);
CREATE INDEX IF NOT EXISTS idx_part_episodes_part ON part_episodes(part_id);

INSERT OR IGNORE INTO preferences (key, value) VALUES
  ('jellyfin_enabled', 'false'),
  ('jellyfin_internal_url', 'http://127.0.0.1:8096'),
  ('jellyfin_public_url', ''),
  ('jellyfin_api_key', ''),
  ('jellyfin_server_id', ''),
  ('jellyfin_last_sync_at', '');
