export type MainCategory = 'anime' | 'manga' | 'movie';

export type RatingTier =
  | 'Unrated'
  | 'Slop'
  | 'Good Slop'
  | 'Decent'
  | 'Good'
  | 'Nice'
  | 'Best'
  | 'Goated'
  | 'Cinema';

export const RATING_TIERS: readonly RatingTier[] = [
  'Unrated',
  'Slop',
  'Good Slop',
  'Decent',
  'Good',
  'Nice',
  'Best',
  'Goated',
  'Cinema',
] as const;

export const RATING_RANK: Record<RatingTier, number> = {
  Unrated: 0,
  Slop: 1,
  'Good Slop': 2,
  Decent: 3,
  Good: 4,
  Nice: 5,
  Best: 6,
  Goated: 7,
  Cinema: 8,
};

export type IconKey =
  | 'play'
  | 'bookmark'
  | 'clock'
  | 'pause'
  | 'repeat'
  | 'check'
  | 'xcircle'
  | 'flame'
  | 'sparkles'
  | 'star'
  | 'heart'
  | 'book'
  | 'film'
  | 'tv'
  | 'layers'
  | 'archive'
  | 'flag'
  | 'zap';

export type SwatchKey =
  | 'white'
  | 'blue'
  | 'green'
  | 'orange'
  | 'red'
  | 'purple'
  | 'pink'
  | 'teal'
  | 'indigo'
  | 'gray';

export interface SwatchSpec {
  key: SwatchKey;
  label: string;
  hex: string;
}

export const APPLE_SWATCHES: readonly SwatchSpec[] = [
  { key: 'white', label: 'White', hex: '#F5F5F7' },
  { key: 'blue', label: 'Blue', hex: '#0A84FF' },
  { key: 'green', label: 'Green', hex: '#30D158' },
  { key: 'orange', label: 'Orange', hex: '#FF9F0A' },
  { key: 'red', label: 'Red', hex: '#FF453A' },
  { key: 'purple', label: 'Purple', hex: '#BF5AF2' },
  { key: 'pink', label: 'Pink', hex: '#FF375F' },
  { key: 'teal', label: 'Teal', hex: '#64D2FF' },
  { key: 'indigo', label: 'Indigo', hex: '#5E5CE6' },
  { key: 'gray', label: 'Gray', hex: '#8E8E93' },
] as const;

export const SWATCH_HEX_MAP: Record<SwatchKey, string> = APPLE_SWATCHES.reduce(
  (acc, s) => {
    acc[s.key] = s.hex;
    return acc;
  },
  {} as Record<SwatchKey, string>
);

export type QuickStatusSlot = 'to_watch' | 'watching' | 'rewatch';

export interface CategorySection {
  id: string;
  category: MainCategory;
  name: string;
  icon: IconKey;
  color: SwatchKey;
  order: number;
  isRewatchColumn?: boolean;
  quickSlot?: QuickStatusSlot;
}

export interface PartEpisode {
  episodeNum: number;
  title?: string;
  youtubeVideoId?: string;
  jellyfinEpisodeId?: string;
  durationSec?: number;
}

export interface PartSuwayomiLink {
  mangaId: number;
  mangaUrl: string;
}

export interface PartChapter {
  chapterId: number;
  chapterNum: number;
  title: string;
  pageCount: number;
  chapterUrl?: string;
}

export interface MediaPart {
  id: string;
  label: string;
  current: number;
  total: number | null;
  streamUrl?: string;
  order: number;
  youtubePlaylistId?: string;
  youtubeChannel?: string;
  youtubeSourceLocked?: boolean;
  jellyfinSeasonId?: string;
  episodes?: PartEpisode[];
  suwayomiLink?: PartSuwayomiLink;
}

export type ArtworkSource = 'anilist' | 'mangadex' | 'tmdb' | 'fanart' | 'manual' | '';

export interface MediaEntry {
  id: string;
  title: string;
  category: MainCategory;
  subcategory: string;
  /** Non-rewatch section id; restored cleanly whenever isRewatch is turned off */
  sectionId: string;
  isHome: boolean;
  isBanner: boolean;
  isRewatch: boolean;
  labels: string[];
  rating: RatingTier;
  coverUrl?: string;
  bannerUrl?: string;
  coverSource?: ArtworkSource;
  bannerSource?: ArtworkSource;
  artworkFlags?: string[];
  lastScannedAt?: string;
  position?: number;
  anilistId?: number | null;
  mangadexId?: string;
  tmdbId?: number | null;
  nextAiringEp?: number | null;
  nextAiringAt?: number | null;
  latestChapter?: number | null;
  mangaupdatesId?: number | null;
  chapterCountSource?: string;
  fallbackCoverUrl?: string;
  streamUrl?: string;
  jellyfinItemId?: string;
  youtubeVideoId?: string;
  altTitles?: string[];
  synopsis?: string;
  releaseYear?: number | null;
  notes?: string;
  parts: MediaPart[];
  relatedIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface JellyfinConfigLike {
  enabled: boolean;
  internalUrl: string;
  publicUrl?: string;
  serverId?: string;
  userId?: string;
  hasApiKey?: boolean;
  apiKeyHint?: string;
  lastSyncAt?: string;
}

export interface SuwayomiConfigLike {
  enabled: boolean;
  url: string;
}

export interface HiggsWatchState {
  version: number;
  entries: MediaEntry[];
  sections: CategorySection[];
  subcategories: Record<MainCategory, string[]>;
}

export type SortMode = 'manual' | 'updated_desc' | 'title_asc' | 'rating_desc';

export type ThemePreference = 'dark' | 'light' | 'auto';
export type ResolvedTheme = 'dark' | 'light';

export interface UserPreferences {
  defaultHomeQuickSlot: QuickStatusSlot;
  defaultCategoryFilterRailOpen: boolean;
  musicEnabled?: boolean;
  musicJellyfinEnabled?: boolean;
  musicLocalEnabled?: boolean;
  musicLocalDir?: string;
  musicDefaultBitrate?: number;
}

export type AppRoute =
  | { view: 'home' }
  | { view: 'category'; category: MainCategory }
  | { view: 'music' }
  | {
      view: 'detail';
      entryId: string;
      returnTo?:
        | { view: 'home' }
        | { view: 'category'; category: MainCategory };
    }
  | { view: 'settings' };

export const CATEGORY_LABELS: Record<MainCategory, { name: string; plural: string; quickToWatch: string; quickWatching: string; quickRewatch: string; unitSingular: string; unitShort: string }> = {
  anime: {
    name: 'Anime',
    plural: 'Anime',
    quickToWatch: 'To Watch',
    quickWatching: 'Watching',
    quickRewatch: 'Rewatch',
    unitSingular: 'Episode',
    unitShort: 'E',
  },
  manga: {
    name: 'Manga',
    plural: 'Manga',
    quickToWatch: 'To Read',
    quickWatching: 'Reading',
    quickRewatch: 'Reread',
    unitSingular: 'Chapter',
    unitShort: 'Ch.',
  },
  movie: {
    name: 'Movie',
    plural: 'Movies',
    quickToWatch: 'To Watch',
    quickWatching: 'Completed',
    quickRewatch: 'Rewatch',
    unitSingular: '',
    unitShort: '',
  },
};
