-- HiggsWatch additive migration v9: Suwayomi Local Source (sourceId == "0") linkage & chapters.
-- Additive only; preserves all existing entries, progress, notes, and artwork.

CREATE TABLE IF NOT EXISTS part_suwayomi_links (
  part_id    TEXT PRIMARY KEY REFERENCES parts(id) ON DELETE CASCADE,
  manga_id   INTEGER NOT NULL,
  manga_url  TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_part_suwayomi_links_manga
  ON part_suwayomi_links(manga_id);

CREATE TABLE IF NOT EXISTS part_chapters (
  part_id     TEXT NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  chapter_id  INTEGER NOT NULL,
  chapter_num REAL NOT NULL,
  title       TEXT NOT NULL DEFAULT '',
  page_count  INTEGER NOT NULL DEFAULT -1,
  chapter_url TEXT NOT NULL DEFAULT '',
  updated_at  TEXT NOT NULL DEFAULT '',
  UNIQUE(part_id, chapter_id)
);

CREATE INDEX IF NOT EXISTS idx_part_chapters_part_num
  ON part_chapters(part_id, chapter_num, title);

INSERT OR IGNORE INTO preferences (key, value) VALUES
  ('suwayomi_enabled', 'false'),
  ('suwayomi_url', 'http://127.0.0.1:4567');
