import {
  getEffectiveSectionId,
  hasEntryProgress,
  isEntryFullyWatched,
  matchesQuickStatus,
  sortEntries,
} from '../services/storage';
import {
  RATING_RANK,
  type HiggsWatchState,
  type MainCategory,
  type MediaEntry,
} from '../types/media';

export type HomeRailId =
  | 'continue_watching'
  | 'continue_reading'
  | 'ready_to_watch'
  | 'marinate'
  | 'up_next'
  | 'rewatch_reread'
  | 'top_rated'
  | 'recently_updated'
  | 'browse_anime'
  | 'browse_manga'
  | 'browse_movies';

export type HeroSourceMode =
  | 'pinned'
  | 'continue_watching'
  | 'youtube_linked'
  | 'random'
  | 'hidden';

export type RailItemCap = 6 | 10 | 15;

export interface HomeRailConfig {
  id: HomeRailId;
  enabled: boolean;
}

export interface HomeLayoutConfig {
  heroSource: HeroSourceMode;
  autoHideSparseRails: boolean;
  showCardProgress: boolean;
  railItemCap: RailItemCap;
  rails: HomeRailConfig[];
}

export interface HomeRailMeta {
  id: HomeRailId;
  title: string;
  description: string;
  categoryLink?: MainCategory;
  showCategoryBadge: boolean;
}

export const HOME_RAIL_META: Record<HomeRailId, HomeRailMeta> = {
  continue_watching: {
    id: 'continue_watching',
    title: 'Continue Watching',
    description: 'Anime currently in progress',
    categoryLink: 'anime',
    showCategoryBadge: false,
  },
  continue_reading: {
    id: 'continue_reading',
    title: 'Continue Reading',
    description: 'Manga currently in progress',
    categoryLink: 'manga',
    showCategoryBadge: false,
  },
  ready_to_watch: {
    id: 'ready_to_watch',
    title: 'Ready to Watch (YouTube)',
    description: 'Linked Muse Asia & Ani-One series ready for 1-click playback',
    categoryLink: 'anime',
    showCategoryBadge: false,
  },
  marinate: {
    id: 'marinate',
    title: 'Marinate',
    description: 'Manga currently marinating',
    categoryLink: 'manga',
    showCategoryBadge: false,
  },
  up_next: {
    id: 'up_next',
    title: 'Up Next',
    description: 'Top entries from To Watch & To Read',
    showCategoryBadge: true,
  },
  rewatch_reread: {
    id: 'rewatch_reread',
    title: 'Rewatch & Reread',
    description: 'Favorites queued for another run',
    showCategoryBadge: true,
  },
  top_rated: {
    id: 'top_rated',
    title: 'Top Rated (9–10★)',
    description: 'Your Goated & Cinema favorites',
    showCategoryBadge: true,
  },
  recently_updated: {
    id: 'recently_updated',
    title: 'Recently Updated',
    description: 'Latest activity across your ledger',
    showCategoryBadge: true,
  },
  browse_anime: {
    id: 'browse_anime',
    title: 'Browse Anime',
    description: 'Home-pinned & active Anime',
    categoryLink: 'anime',
    showCategoryBadge: false,
  },
  browse_manga: {
    id: 'browse_manga',
    title: 'Browse Manga',
    description: 'Home-pinned & active Manga',
    categoryLink: 'manga',
    showCategoryBadge: false,
  },
  browse_movies: {
    id: 'browse_movies',
    title: 'Browse Movies',
    description: 'Your film collection',
    categoryLink: 'movie',
    showCategoryBadge: false,
  },
};

export const HERO_SOURCE_OPTIONS: ReadonlyArray<{
  value: HeroSourceMode;
  label: string;
  description: string;
}> = [
  {
    value: 'pinned',
    label: 'Pinned / Favorites',
    description: 'Entries marked as Banner or Home',
  },
  {
    value: 'continue_watching',
    label: 'Continue Watching',
    description: 'Currently active Anime & Manga',
  },
  {
    value: 'youtube_linked',
    label: 'YouTube Linked',
    description: 'Official Muse Asia / Ani-One linked series',
  },
  {
    value: 'random',
    label: 'Random Spotlight',
    description: 'Rotating pick from entries with hero art',
  },
  {
    value: 'hidden',
    label: 'Compact Mode (Hide Hero)',
    description: 'Start directly with your rails',
  },
];

export const DEFAULT_HOME_LAYOUT: HomeLayoutConfig = {
  heroSource: 'pinned',
  autoHideSparseRails: true,
  showCardProgress: true,
  railItemCap: 10,
  rails: [
    { id: 'continue_watching', enabled: true },
    { id: 'continue_reading', enabled: true },
    { id: 'ready_to_watch', enabled: true },
    { id: 'marinate', enabled: true },
    { id: 'browse_anime', enabled: true },
    { id: 'browse_manga', enabled: true },
    { id: 'browse_movies', enabled: true },
    { id: 'up_next', enabled: false },
    { id: 'rewatch_reread', enabled: false },
    { id: 'top_rated', enabled: false },
    { id: 'recently_updated', enabled: false },
  ],
};

const VALID_RAIL_IDS = new Set<string>(Object.keys(HOME_RAIL_META));
const VALID_HERO_SOURCES = new Set<string>([
  'pinned',
  'continue_watching',
  'youtube_linked',
  'random',
  'hidden',
]);

/**
 * Parses persisted home_layout_json safely, merging any missing rails and
 * falling back to DEFAULT_HOME_LAYOUT if corrupted or empty.
 */
export function parseHomeLayout(raw?: string | null): HomeLayoutConfig {
  if (!raw || !raw.trim()) return DEFAULT_HOME_LAYOUT;
  try {
    const parsed = JSON.parse(raw) as Partial<HomeLayoutConfig>;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_HOME_LAYOUT;

    const heroSource: HeroSourceMode = VALID_HERO_SOURCES.has(
      String(parsed.heroSource ?? '')
    )
      ? (parsed.heroSource as HeroSourceMode)
      : DEFAULT_HOME_LAYOUT.heroSource;

    const cap = parsed.railItemCap;
    const railItemCap: RailItemCap =
      cap === 6 || cap === 10 || cap === 15 ? cap : DEFAULT_HOME_LAYOUT.railItemCap;

    const seen = new Set<HomeRailId>();
    const rails: HomeRailConfig[] = [];
    if (Array.isArray(parsed.rails)) {
      for (const item of parsed.rails) {
        if (
          item &&
          typeof item === 'object' &&
          VALID_RAIL_IDS.has(String(item.id)) &&
          !seen.has(item.id as HomeRailId)
        ) {
          const id = item.id as HomeRailId;
          seen.add(id);
          rails.push({ id, enabled: Boolean(item.enabled) });
        }
      }
    }
    for (const def of DEFAULT_HOME_LAYOUT.rails) {
      if (!seen.has(def.id)) {
        rails.push({ ...def });
      }
    }

    return {
      heroSource,
      autoHideSparseRails:
        typeof parsed.autoHideSparseRails === 'boolean'
          ? parsed.autoHideSparseRails
          : DEFAULT_HOME_LAYOUT.autoHideSparseRails,
      showCardProgress:
        typeof parsed.showCardProgress === 'boolean'
          ? parsed.showCardProgress
          : DEFAULT_HOME_LAYOUT.showCardProgress,
      railItemCap,
      rails,
    };
  } catch {
    return DEFAULT_HOME_LAYOUT;
  }
}

export function selectRailEntries(
  railId: HomeRailId,
  state: HiggsWatchState,
  cap: number
): MediaEntry[] {
  const { entries, sections } = state;
  const secById = new Map(sections.map((s) => [s.id, s]));
  const secName = (e: MediaEntry) =>
    (secById.get(getEffectiveSectionId(e, sections))?.name ?? '').toLowerCase();

  let picked: MediaEntry[] = [];
  switch (railId) {
    case 'continue_watching':
      picked = sortEntries(
        entries.filter(
          (e) =>
            e.category === 'anime' &&
            matchesQuickStatus(e, sections, 'watching') &&
            hasEntryProgress(e) &&
            !isEntryFullyWatched(e)
        ),
        'updated_desc'
      );
      break;
    case 'continue_reading':
      picked = sortEntries(
        entries.filter(
          (e) =>
            e.category === 'manga' &&
            matchesQuickStatus(e, sections, 'watching') &&
            hasEntryProgress(e)
        ),
        'updated_desc'
      );
      break;
    case 'ready_to_watch':
      picked = sortEntries(
        entries.filter(
          (e) =>
            (e.category === 'anime' &&
              e.parts.some((p) => Boolean(p.youtubePlaylistId))) ||
            (e.category === 'movie' && Boolean(e.youtubeVideoId))
        ),
        'updated_desc'
      );
      break;
    case 'marinate':
      picked = sortEntries(
        entries.filter(
          (e) => e.category === 'manga' && secName(e).includes('marinate')
        ),
        'updated_desc'
      );
      break;
    case 'up_next':
      picked = sortEntries(
        entries.filter((e) => matchesQuickStatus(e, sections, 'to_watch')),
        'updated_desc'
      );
      break;
    case 'rewatch_reread':
      picked = sortEntries(
        entries.filter((e) => matchesQuickStatus(e, sections, 'rewatch')),
        'updated_desc'
      );
      break;
    case 'top_rated':
      picked = sortEntries(
        entries.filter((e) => (RATING_RANK[e.rating] ?? 0) >= RATING_RANK.Goated),
        'rating_desc'
      );
      break;
    case 'recently_updated':
      picked = sortEntries(entries, 'updated_desc');
      break;
    case 'browse_anime': {
      const home = entries.filter((e) => e.category === 'anime' && e.isHome);
      picked = sortEntries(
        home.length > 0 ? home : entries.filter((e) => e.category === 'anime'),
        'updated_desc'
      );
      break;
    }
    case 'browse_manga': {
      const home = entries.filter((e) => e.category === 'manga' && e.isHome);
      picked = sortEntries(
        home.length > 0 ? home : entries.filter((e) => e.category === 'manga'),
        'updated_desc'
      );
      break;
    }
    case 'browse_movies': {
      const home = entries.filter((e) => e.category === 'movie' && e.isHome);
      picked = sortEntries(
        home.length > 0 ? home : entries.filter((e) => e.category === 'movie'),
        'updated_desc'
      );
      break;
    }
  }
  return picked.slice(0, cap);
}

export function selectHeroEntries(
  heroSource: HeroSourceMode,
  state: HiggsWatchState
): MediaEntry[] {
  if (heroSource === 'hidden') return [];
  const { entries, sections } = state;
  const withArt = (list: MediaEntry[]) => {
    const rich = list.filter((e) => Boolean(e.bannerUrl || e.coverUrl));
    return rich.length > 0 ? rich : list;
  };

  switch (heroSource) {
    case 'continue_watching': {
      const active = sortEntries(
        entries.filter(
          (e) =>
            matchesQuickStatus(e, sections, 'watching') &&
            hasEntryProgress(e) &&
            !isEntryFullyWatched(e)
        ),
        'updated_desc'
      );
      return withArt(active).slice(0, 6);
    }
    case 'youtube_linked': {
      const linked = sortEntries(
        entries.filter(
          (e) =>
            e.parts.some((p) => Boolean(p.youtubePlaylistId)) ||
            Boolean(e.youtubeVideoId)
        ),
        'updated_desc'
      );
      return withArt(linked).slice(0, 6);
    }
    case 'random': {
      const pool = withArt(entries);
      if (pool.length <= 6) return pool;
      // Deterministic daily rotation so it feels fresh without jittering on re-render
      const daySeed = Math.floor(Date.now() / (1000 * 60 * 60 * 24));
      const out: MediaEntry[] = [];
      for (let i = 0; i < 6; i++) {
        out.push(pool[(daySeed + i * 7) % pool.length]);
      }
      return out;
    }
    case 'pinned':
    default: {
      const explicit = sortEntries(
        entries.filter((e) => e.isBanner),
        'updated_desc'
      );
      if (explicit.length > 0) return explicit;
      const home = sortEntries(
        entries.filter((e) => e.isHome),
        'updated_desc'
      );
      if (home.length > 0) return home.slice(0, 5);
      return sortEntries(entries, 'updated_desc').slice(0, 5);
    }
  }
}
