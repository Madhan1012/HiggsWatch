-- HiggsWatch additive migration v3: intra-column ordering, pinned external IDs,
-- next airing episode tracking, review queue, and rotating backup preferences.

ALTER TABLE media ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media ADD COLUMN anilist_id INTEGER NULL;
ALTER TABLE media ADD COLUMN mangadex_id TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN tmdb_id INTEGER NULL;
ALTER TABLE media ADD COLUMN next_airing_ep INTEGER NULL;
ALTER TABLE media ADD COLUMN next_airing_at INTEGER NULL;

-- Backfill dense sequential positions (0, 1, 2, ...) grouped by (category, is_rewatch, section_id)
-- ordered by updated_at DESC, id ASC so every existing column starts with deterministic manual ordering.
WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY category, is_rewatch, section_id
      ORDER BY updated_at DESC, id ASC
    ) - 1 AS pos
  FROM media
)
UPDATE media
SET position = (SELECT pos FROM ranked WHERE ranked.id = media.id);

CREATE INDEX IF NOT EXISTS idx_media_column_position
  ON media (category, is_rewatch, section_id, position);

CREATE INDEX IF NOT EXISTS idx_media_anilist_id
  ON media (anilist_id) WHERE anilist_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS scanner_review_queue (
  media_id        TEXT PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
  query_used      TEXT NOT NULL DEFAULT '',
  candidates_json TEXT NOT NULL DEFAULT '[]',
  updated_at      TEXT NOT NULL
);

-- Seed default v1.1 preferences (INSERT OR IGNORE keeps existing values).
INSERT OR IGNORE INTO preferences (key, value) VALUES
  ('backup_enabled', 'false'),
  ('backup_interval', 'daily'),
  ('backup_keep_count', '7'),
  ('last_backup_at', ''),
  ('scanner_fields', '{"cover":true,"banner":true,"parts":true,"subcategory":true,"labels":true,"related":true}'),
  ('scanner_smart_active_only', 'true');
