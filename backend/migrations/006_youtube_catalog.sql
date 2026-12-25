-- HiggsWatch additive migration v6: AniList alt_titles persistence + YouTube catalog & candidates queue.
-- Additive only; preserves all existing entries and progress.

ALTER TABLE media ADD COLUMN alt_titles_json TEXT NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS youtube_catalog (
  playlist_id    TEXT PRIMARY KEY,
  channel_id     TEXT NOT NULL,
  channel_name   TEXT NOT NULL,
  channel_tier   INTEGER NOT NULL, -- 1=Muse Asia, 2=Ani-One Asia, 3=Muse India, 4=Ani-One India
  raw_title      TEXT NOT NULL,
  clean_title    TEXT NOT NULL,
  alt_title      TEXT NOT NULL DEFAULT '',
  season_hint    INTEGER NULL,
  is_mega        INTEGER NOT NULL DEFAULT 0,
  first_video_id TEXT NOT NULL DEFAULT '',
  video_count    INTEGER NOT NULL DEFAULT 0,
  has_en_tag     INTEGER NOT NULL DEFAULT 0,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_yt_catalog_channel ON youtube_catalog(channel_id);
CREATE INDEX IF NOT EXISTS idx_yt_catalog_clean ON youtube_catalog(clean_title);

CREATE TABLE IF NOT EXISTS youtube_candidates (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  media_id       TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  part_id        TEXT NULL REFERENCES parts(id) ON DELETE CASCADE,
  playlist_id    TEXT NOT NULL,
  channel_name   TEXT NOT NULL,
  raw_title      TEXT NOT NULL,
  first_video_id TEXT NOT NULL DEFAULT '',
  video_count    INTEGER NOT NULL DEFAULT 0,
  score          REAL NOT NULL,
  reason         TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'pending', -- pending | approved | dismissed
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  UNIQUE(media_id, playlist_id)
);
CREATE INDEX IF NOT EXISTS idx_yt_candidates_media_status ON youtube_candidates(media_id, status);

INSERT OR IGNORE INTO preferences (key, value) VALUES
  ('yt_discovery_enabled', 'true'),
  ('yt_include_india_channels', 'false'),
  ('yt_catalog_last_sync_at', '');
