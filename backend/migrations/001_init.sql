-- HiggsWatch initial SQLite schema (version 1)

CREATE TABLE IF NOT EXISTS sections (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL CHECK (category IN ('anime', 'manga', 'movie')),
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT 'layers',
    color TEXT NOT NULL DEFAULT 'blue',
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_rewatch_column INTEGER NOT NULL DEFAULT 0 CHECK (is_rewatch_column IN (0, 1)),
    quick_slot TEXT CHECK (quick_slot IS NULL OR quick_slot IN ('to_watch', 'watching', 'rewatch'))
);

CREATE INDEX IF NOT EXISTS idx_sections_category_order
    ON sections (category, sort_order);

CREATE TABLE IF NOT EXISTS subcategories (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL CHECK (category IN ('anime', 'manga', 'movie')),
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    UNIQUE (category, name)
);

CREATE INDEX IF NOT EXISTS idx_subcategories_category_order
    ON subcategories (category, sort_order);

CREATE TABLE IF NOT EXISTS media (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('anime', 'manga', 'movie')),
    subcategory_id TEXT NOT NULL REFERENCES subcategories(id) ON DELETE RESTRICT,
    section_id TEXT NOT NULL REFERENCES sections(id) ON DELETE RESTRICT,
    is_home INTEGER NOT NULL DEFAULT 0 CHECK (is_home IN (0, 1)),
    is_banner INTEGER NOT NULL DEFAULT 0 CHECK (is_banner IN (0, 1)),
    is_rewatch INTEGER NOT NULL DEFAULT 0 CHECK (is_rewatch IN (0, 1)),
    rating TEXT NOT NULL DEFAULT 'Unrated' CHECK (rating IN ('Unrated', 'Slop', 'Good Slop', 'Decent', 'Good', 'Nice', 'Best', 'Goated', 'Cinema')),
    cover_url TEXT NOT NULL DEFAULT '',
    fallback_cover_url TEXT NOT NULL DEFAULT '',
    stream_url TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_category_section
    ON media (category, section_id);

CREATE INDEX IF NOT EXISTS idx_media_updated_at
    ON media (updated_at DESC);

CREATE TABLE IF NOT EXISTS parts (
    id TEXT PRIMARY KEY,
    media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    current_ep REAL NOT NULL DEFAULT 0,
    total_eps INTEGER,
    stream_url TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_parts_media_order
    ON parts (media_id, sort_order);

CREATE TABLE IF NOT EXISTS media_labels (
    media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    PRIMARY KEY (media_id, label)
);

CREATE TABLE IF NOT EXISTS media_relations (
    media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    related_media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    PRIMARY KEY (media_id, related_media_id),
    CHECK (media_id != related_media_id)
);

CREATE TABLE IF NOT EXISTS preferences (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
