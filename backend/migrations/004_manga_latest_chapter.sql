-- HiggsWatch additive migration v4: ongoing Manga latest released chapter tracking.

ALTER TABLE media ADD COLUMN latest_chapter REAL NULL;
ALTER TABLE media ADD COLUMN mangaupdates_id INTEGER NULL;
ALTER TABLE media ADD COLUMN chapter_count_source TEXT NOT NULL DEFAULT '';

-- Backfill latest_chapter & chapter_count_source for already-finished Manga entries with known total_eps.
UPDATE media
SET latest_chapter = (
      SELECT p.total_eps FROM parts p
      WHERE p.media_id = media.id AND p.total_eps IS NOT NULL AND p.total_eps > 0
      ORDER BY p.sort_order ASC LIMIT 1
    ),
    chapter_count_source = CASE
      WHEN anilist_id IS NOT NULL THEN 'anilist'
      WHEN mangadex_id != '' THEN 'mangadex'
      ELSE ''
    END
WHERE category = 'manga'
  AND EXISTS (
    SELECT 1 FROM parts p
    WHERE p.media_id = media.id AND p.total_eps IS NOT NULL AND p.total_eps > 0
  );
