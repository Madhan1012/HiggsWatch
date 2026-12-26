-- HiggsWatch additive migration v7: alpha schema (synopsis, release_year, notes, YT source lock, catalog verify cache, home layout).
-- Additive only; preserves all existing entries and progress.

ALTER TABLE media ADD COLUMN synopsis TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN release_year INTEGER NULL;
ALTER TABLE media ADD COLUMN notes TEXT NOT NULL DEFAULT '';

ALTER TABLE parts ADD COLUMN youtube_source_locked INTEGER NOT NULL DEFAULT 0;

ALTER TABLE youtube_catalog ADD COLUMN ep1_status TEXT NOT NULL DEFAULT '';
ALTER TABLE youtube_catalog ADD COLUMN verified_at TEXT NOT NULL DEFAULT '';

INSERT OR IGNORE INTO preferences (key, value) VALUES
  ('home_layout_json', '{"heroSource":"pinned","autoHideSparseRails":true,"showCardProgress":true,"railItemCap":10,"rails":[{"id":"continue_watching","enabled":true},{"id":"continue_reading","enabled":true},{"id":"ready_to_watch","enabled":true},{"id":"marinate","enabled":true},{"id":"browse_anime","enabled":true},{"id":"browse_manga","enabled":true},{"id":"browse_movies","enabled":true},{"id":"up_next","enabled":false},{"id":"rewatch_reread","enabled":false},{"id":"top_rated","enabled":false},{"id":"recently_updated","enabled":false}]}');
