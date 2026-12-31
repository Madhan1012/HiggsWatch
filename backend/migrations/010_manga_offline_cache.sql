-- HiggsWatch additive migration v10: Laptop disk cache metadata for offline Suwayomi manga/manhwa.
-- Additive only; preserves all existing entries, links, chapters, progress, notes, and artwork.

CREATE TABLE IF NOT EXISTS manga_cached_chapters (
  part_id     TEXT NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  chapter_id  INTEGER NOT NULL,
  chapter_num REAL NOT NULL,
  page_count  INTEGER NOT NULL DEFAULT 0,
  size_bytes  INTEGER NOT NULL DEFAULT 0,
  cached_at   TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (part_id, chapter_id)
);

CREATE INDEX IF NOT EXISTS idx_manga_cached_chapters_chapter
  ON manga_cached_chapters(chapter_id);

CREATE INDEX IF NOT EXISTS idx_manga_cached_chapters_part_num
  ON manga_cached_chapters(part_id, chapter_num);

INSERT OR IGNORE INTO preferences (key, value) VALUES
  ('manga_cache_dir', ''),
  ('manga_cache_max_gb', '0');
