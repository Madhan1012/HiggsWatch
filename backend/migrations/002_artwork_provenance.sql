-- HiggsWatch additive migration v2: artwork provenance & routine scanner preferences

ALTER TABLE media ADD COLUMN banner_url TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN cover_source TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN banner_source TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN artwork_flags TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN last_scanned_at TEXT NOT NULL DEFAULT '';

-- Backfill existing AniList /banner/ URLs from cover_url -> banner_url
-- and clear cover_url so the scanner fetches true portrait covers without losing banners.
UPDATE media
SET banner_url = cover_url,
    banner_source = 'anilist',
    cover_url = '',
    cover_source = ''
WHERE cover_url != ''
  AND cover_url LIKE '%s4.anilist.co%'
  AND cover_url LIKE '%/banner/%';

-- Tag remaining AniList portrait covers.
UPDATE media
SET cover_source = 'anilist'
WHERE cover_url != ''
  AND cover_source = ''
  AND cover_url LIKE '%s4.anilist.co%';

-- Tag MangaDex covers.
UPDATE media
SET cover_source = 'mangadex'
WHERE cover_url != ''
  AND cover_source = ''
  AND cover_url LIKE '%uploads.mangadex.org%';

-- Tag TMDb covers.
UPDATE media
SET cover_source = 'tmdb'
WHERE cover_url != ''
  AND cover_source = ''
  AND cover_url LIKE '%image.tmdb.org%';

-- Tag Fanart.tv covers.
UPDATE media
SET cover_source = 'fanart'
WHERE cover_url != ''
  AND cover_source = ''
  AND cover_url LIKE '%assets.fanart.tv%';

-- Protect any other non-empty user-provided artwork as manual.
UPDATE media
SET cover_source = 'manual'
WHERE cover_url != ''
  AND cover_source = '';

-- Compute initial missing_official_cover / missing_official_banner flags.
UPDATE media
SET artwork_flags = CASE
    WHEN cover_url = '' AND banner_url = '' THEN '["missing_official_cover","missing_official_banner"]'
    WHEN cover_url = '' THEN '["missing_official_cover"]'
    WHEN banner_url = '' THEN '["missing_official_banner"]'
    ELSE '[]'
END;

-- Seed default routine scanner preferences (INSERT OR IGNORE keeps any existing values).
INSERT OR IGNORE INTO preferences (key, value) VALUES
    ('scanner_enabled', 'false'),
    ('scanner_interval', 'off'),
    ('cover_source_priority_anime', 'anilist,tmdb'),
    ('cover_source_priority_manga', 'anilist,mangadex'),
    ('cover_source_priority_movie', 'tmdb,fanart'),
    ('mangadex_prefer_vol1', 'true'),
    ('force_overwrite_manual', 'false'),
    ('last_scan_summary', '');
