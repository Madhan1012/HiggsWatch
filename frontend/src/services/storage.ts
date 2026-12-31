import {
  APPLE_SWATCHES,
  RATING_RANK,
  RATING_TIERS,
  type CategorySection,
  type HiggsWatchState,
  type IconKey,
  type MainCategory,
  type MediaEntry,
  type MediaPart,
  type PartEpisode,
  type QuickStatusSlot,
  type RatingTier,
  type SortMode,
  type SwatchKey,
} from '../types/media';

export const STORAGE_KEY = 'higgswatch_state_v1';
const CURRENT_VERSION = 3;

const VALID_CATEGORIES = new Set<MainCategory>(['anime', 'manga', 'movie']);
const VALID_RATINGS = new Set<string>(RATING_TIERS);
const VALID_SWATCHES = new Set<string>(APPLE_SWATCHES.map((s) => s.key));
const VALID_ICONS = new Set<IconKey>([
  'play',
  'bookmark',
  'clock',
  'pause',
  'repeat',
  'check',
  'xcircle',
  'flame',
  'sparkles',
  'star',
  'heart',
  'book',
  'film',
  'tv',
  'layers',
  'archive',
  'flag',
  'zap',
]);

export function createId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function sanitizeUrl(raw: string | undefined, allowLocalAssets = false): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (
    allowLocalAssets &&
    (/^\/src\/assets\/images\/[a-zA-Z0-9._-]+$/.test(trimmed) ||
      /^\/api\/v1\/suwayomi\/manga\/\d+\/cover$/.test(trimmed))
  ) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      // Artwork contexts (allowLocalAssets=true): never accept video thumbnails.
      if (
        allowLocalAssets &&
        (parsed.hostname.endsWith('.ytimg.com') ||
          parsed.hostname.endsWith('.ggpht.com') ||
          parsed.hostname === 'i.ytimg.com' ||
          parsed.hostname === 'img.youtube.com' ||
          parsed.hostname === 'yt3.ggpht.com' ||
          parsed.hostname === 'yt4.ggpht.com')
      ) {
        return '';
      }
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

export function isValidOptionalUrl(raw: string | undefined, allowLocalAssets = false): boolean {
  if (!raw || !raw.trim()) return true;
  return sanitizeUrl(raw, allowLocalAssets) !== '';
}

export function createDefaultSubcategories(): Record<MainCategory, string[]> {
  return {
    anime: ['Default', 'Specials', 'OVA', 'Sub 10'],
    manga: ['Manga', 'Manhua', 'Manhwa', 'Novel'],
    movie: ['Anime', 'English', 'Tamil'],
  };
}

export function createDefaultSections(): CategorySection[] {
  return [
    // Anime
    { id: 'anime-to-watch', category: 'anime', name: 'To Watch', icon: 'bookmark', color: 'gray', order: 0, quickSlot: 'to_watch' },
    { id: 'anime-watching', category: 'anime', name: 'Watching', icon: 'play', color: 'blue', order: 1, quickSlot: 'watching' },
    { id: 'anime-on-hold', category: 'anime', name: 'On Hold', icon: 'pause', color: 'orange', order: 2 },
    { id: 'anime-rewatch', category: 'anime', name: 'Rewatch', icon: 'repeat', color: 'purple', order: 3, isRewatchColumn: true, quickSlot: 'rewatch' },
    { id: 'anime-completed', category: 'anime', name: 'Completed', icon: 'check', color: 'green', order: 4 },
    { id: 'anime-dropped', category: 'anime', name: 'Dropped', icon: 'xcircle', color: 'red', order: 5 },
    { id: 'anime-bitter', category: 'anime', name: 'Bitter & Completed', icon: 'flame', color: 'pink', order: 6 },

    // Manga
    { id: 'manga-to-read', category: 'manga', name: 'To Read', icon: 'bookmark', color: 'gray', order: 0, quickSlot: 'to_watch' },
    { id: 'manga-reading', category: 'manga', name: 'Reading', icon: 'book', color: 'blue', order: 1, quickSlot: 'watching' },
    { id: 'manga-marinate', category: 'manga', name: 'Marinate', icon: 'clock', color: 'teal', order: 2 },
    { id: 'manga-hiatus', category: 'manga', name: 'Hiatus/Axed', icon: 'pause', color: 'orange', order: 3 },
    { id: 'manga-reread', category: 'manga', name: 'ReRead', icon: 'repeat', color: 'purple', order: 4, isRewatchColumn: true, quickSlot: 'rewatch' },
    { id: 'manga-completed', category: 'manga', name: 'Completed', icon: 'check', color: 'green', order: 5 },
    { id: 'manga-dropped', category: 'manga', name: 'Dropped', icon: 'xcircle', color: 'red', order: 6 },

    // Movies
    { id: 'movie-to-watch', category: 'movie', name: 'To Watch', icon: 'bookmark', color: 'gray', order: 0, quickSlot: 'to_watch' },
    { id: 'movie-completed', category: 'movie', name: 'Completed', icon: 'check', color: 'green', order: 1, quickSlot: 'watching' },
    { id: 'movie-rewatch', category: 'movie', name: 'ReWatch', icon: 'repeat', color: 'purple', order: 2, isRewatchColumn: true, quickSlot: 'rewatch' },
    { id: 'movie-dropped', category: 'movie', name: 'Dropped', icon: 'xcircle', color: 'red', order: 3 },
  ];
}

export function createEmptyState(): HiggsWatchState {
  return {
    version: CURRENT_VERSION,
    entries: [],
    sections: createDefaultSections(),
    subcategories: createDefaultSubcategories(),
  };
}

// ============================================================
// Pure Domain Helpers (Testable without DOM/localStorage)
// ============================================================

export function getCategorySections(
  state: HiggsWatchState,
  category: MainCategory
): CategorySection[] {
  return state.sections
    .filter((s) => s.category === category)
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

/**
 * Partitions a category's sections into primary tabs + overflow menu
 * strictly in the user's saved section order.
 */
export function partitionCategorySectionTabs(
  sections: CategorySection[],
  maxPrimary = 3
): { primary: CategorySection[]; overflow: CategorySection[] } {
  const ordered = [...sections].sort(
    (a, b) => a.order - b.order || a.name.localeCompare(b.name)
  );
  return {
    primary: ordered.slice(0, maxPrimary),
    overflow: ordered.slice(maxPrimary),
  };
}

export function getRewatchSection(
  state: HiggsWatchState,
  category: MainCategory
): CategorySection | undefined {
  return getCategorySections(state, category).find((s) => s.isRewatchColumn);
}

/**
 * CRITICAL ReWatch/ReRead rule:
 * When entry.isRewatch === true, its effective displayed section is EXCLUSIVELY
 * the category's ReWatch/ReRead section. It never duplicates in entry.sectionId.
 * When isRewatch is turned off, it cleanly returns to entry.sectionId.
 */
export function getEffectiveSectionId(
  entry: MediaEntry,
  sections: CategorySection[]
): string {
  if (entry.isRewatch) {
    const rewatchCol = sections.find(
      (s) => s.category === entry.category && s.isRewatchColumn
    );
    if (rewatchCol) return rewatchCol.id;
  }
  const direct = sections.find(
    (s) => s.category === entry.category && s.id === entry.sectionId
  );
  if (direct) return direct.id;
  const fallback = sections.find(
    (s) => s.category === entry.category && !s.isRewatchColumn
  );
  return fallback?.id ?? entry.sectionId;
}

export function getQuickStatusSectionId(
  sections: CategorySection[],
  category: MainCategory,
  slot: QuickStatusSlot
): string | null {
  const catSections = sections
    .filter((s) => s.category === category)
    .sort((a, b) => a.order - b.order);

  const bySlot = catSections.find((s) => s.quickSlot === slot);
  if (bySlot) return bySlot.id;

  if (slot === 'rewatch') {
    return catSections.find((s) => s.isRewatchColumn)?.id ?? null;
  }
  const nonRewatch = catSections.filter((s) => !s.isRewatchColumn);
  if (slot === 'to_watch') return nonRewatch[0]?.id ?? null;
  if (slot === 'watching') return nonRewatch[1]?.id ?? nonRewatch[0]?.id ?? null;
  return null;
}

export function matchesQuickStatus(
  entry: MediaEntry,
  sections: CategorySection[],
  slot: QuickStatusSlot
): boolean {
  if (slot === 'rewatch') return entry.isRewatch;
  if (entry.isRewatch) return false;
  const targetId = getQuickStatusSectionId(sections, entry.category, slot);
  if (!targetId) return false;
  return getEffectiveSectionId(entry, sections) === targetId;
}

/**
 * Moves an entry to a target section (via drag-and-drop or manual dropdown).
 * Dragging into ReWatch sets isRewatch = true while preserving previous non-rewatch sectionId.
 * Dragging out into any other section sets isRewatch = false and updates sectionId.
 */
export function moveEntryToSection(
  state: HiggsWatchState,
  entryId: string,
  targetSectionId: string,
  nowIso: string = new Date().toISOString()
): HiggsWatchState {
  const targetSection = state.sections.find((s) => s.id === targetSectionId);
  if (!targetSection) return state;

  return {
    ...state,
    entries: state.entries.map((entry) => {
      if (entry.id !== entryId) return entry;
      if (targetSection.category !== entry.category) return entry;

      if (targetSection.isRewatchColumn) {
        return {
          ...entry,
          isRewatch: true,
          updatedAt: nowIso,
        };
      }

      return {
        ...entry,
        isRewatch: false,
        sectionId: targetSection.id,
        updatedAt: nowIso,
      };
    }),
  };
}

/**
 * Updates a part's episode/chapter counter (increment or direct jump).
 * STRICT RULE: NEVER auto-changes entry.sectionId, status, or isRewatch!
 */
export function updatePartCounter(
  state: HiggsWatchState,
  entryId: string,
  partId: string,
  mode: 'increment' | 'set',
  value: number,
  nowIso: string = new Date().toISOString()
): HiggsWatchState {
  if (!Number.isFinite(value)) return state;

  return {
    ...state,
    entries: state.entries.map((entry) => {
      if (entry.id !== entryId || entry.category === 'movie') return entry;

      const updatedParts = entry.parts.map((part) => {
        if (part.id !== partId) return part;
        const rawNext =
          mode === 'increment' ? part.current + value : value;
        let next = Math.max(0, Math.round(rawNext * 100) / 100);
        if (part.total !== null && next > part.total) {
          next = part.total;
        }
        return { ...part, current: next };
      });

      return {
        ...entry,
        parts: updatedParts,
        updatedAt: nowIso,
      };
    }),
  };
}

/**
 * Bidirectional related entry linking/unlinking across any categories.
 */
export function toggleRelatedLink(
  state: HiggsWatchState,
  entryIdA: string,
  entryIdB: string,
  bidirectional: boolean = true,
  nowIso: string = new Date().toISOString()
): HiggsWatchState {
  if (entryIdA === entryIdB) return state;
  const entryA = state.entries.find((e) => e.id === entryIdA);
  const entryB = state.entries.find((e) => e.id === entryIdB);
  if (!entryA || !entryB) return state;

  const isCurrentlyLinked = entryA.relatedIds.includes(entryIdB);

  return {
    ...state,
    entries: state.entries.map((entry) => {
      if (entry.id === entryIdA) {
        const nextIds = isCurrentlyLinked
          ? entry.relatedIds.filter((id) => id !== entryIdB)
          : Array.from(new Set([...entry.relatedIds, entryIdB]));
        return { ...entry, relatedIds: nextIds, updatedAt: nowIso };
      }
      if (bidirectional && entry.id === entryIdB) {
        const nextIds = isCurrentlyLinked
          ? entry.relatedIds.filter((id) => id !== entryIdA)
          : Array.from(new Set([...entry.relatedIds, entryIdA]));
        return { ...entry, relatedIds: nextIds, updatedAt: nowIso };
      }
      return entry;
    }),
  };
}

export function deleteEntryFromState(
  state: HiggsWatchState,
  entryId: string
): HiggsWatchState {
  return {
    ...state,
    entries: state.entries
      .filter((e) => e.id !== entryId)
      .map((e) =>
        e.relatedIds.includes(entryId)
          ? { ...e, relatedIds: e.relatedIds.filter((id) => id !== entryId) }
          : e
      ),
  };
}

export function deleteSectionWithReassignment(
  state: HiggsWatchState,
  sectionId: string,
  reassignTargetSectionId: string
): HiggsWatchState {
  const victim = state.sections.find((s) => s.id === sectionId);
  const target = state.sections.find((s) => s.id === reassignTargetSectionId);
  if (!victim || !target || victim.id === target.id || victim.category !== target.category) {
    return state;
  }

  const remainingSections = state.sections
    .filter((s) => s.id !== sectionId)
    .map((s) => s);

  // Re-normalize orders for that category
  const catOrder = remainingSections
    .filter((s) => s.category === victim.category)
    .sort((a, b) => a.order - b.order);
  const orderMap = new Map(catOrder.map((s, idx) => [s.id, idx]));

  const normalizedSections = remainingSections.map((s) =>
    orderMap.has(s.id) ? { ...s, order: orderMap.get(s.id)! } : s
  );

  const updatedEntries = state.entries.map((entry) => {
    if (entry.category !== victim.category) return entry;
    if (victim.isRewatchColumn && entry.isRewatch) {
      return {
        ...entry,
        isRewatch: Boolean(target.isRewatchColumn),
        sectionId: target.isRewatchColumn ? entry.sectionId : target.id,
      };
    }
    if (entry.sectionId === victim.id) {
      return {
        ...entry,
        sectionId: target.isRewatchColumn ? entry.sectionId : target.id,
        isRewatch: target.isRewatchColumn ? true : entry.isRewatch,
      };
    }
    return entry;
  });

  return {
    ...state,
    sections: normalizedSections,
    entries: updatedEntries,
  };
}

export function reorderCategorySections(
  state: HiggsWatchState,
  category: MainCategory,
  orderedIds: string[]
): HiggsWatchState {
  const rank = new Map(orderedIds.map((id, idx) => [id, idx]));
  return {
    ...state,
    sections: state.sections.map((s) => {
      if (s.category !== category) return s;
      const nextOrder = rank.get(s.id);
      return nextOrder !== undefined ? { ...s, order: nextOrder } : s;
    }),
  };
}

export function getActivePart(entry: MediaEntry): MediaPart | null {
  if (entry.category === 'movie' || entry.parts.length === 0) return null;
  const ordered = [...entry.parts].sort((a, b) => a.order - b.order);
  const firstIncomplete = ordered.find(
    (p) => p.total === null || p.current < p.total
  );
  return firstIncomplete ?? ordered[ordered.length - 1];
}

export function isEntryInCompletedSection(
  entry: MediaEntry,
  sections?: CategorySection[]
): boolean {
  if (entry.isRewatch) return false;
  if (sections && sections.length > 0) {
    const effId = getEffectiveSectionId(entry, sections);
    const sec = sections.find((s) => s.id === effId);
    if (!sec) return false;
    return (
      sec.id === `${entry.category}-completed` ||
      sec.name.trim().toLowerCase() === 'completed'
    );
  }
  return entry.sectionId === `${entry.category}-completed`;
}

/**
 * Returns true when an entry has >= 1 parts and every part is finished
 * (positive known total with current >= total, or current >= 1 for single-item movies).
 */
export function isEntryFullyWatched(entry: MediaEntry): boolean {
  if (entry.parts.length === 0) return false;
  if (entry.category === 'movie') {
    return entry.parts.every((p) =>
      p.total !== null && p.total > 0 ? p.current >= p.total : p.current >= 1
    );
  }
  return entry.parts.every(
    (p) => p.total !== null && p.total > 0 && p.current >= p.total
  );
}

export function formatSectionName(name: string): string {
  const trimmed = name.trim();
  if (trimmed === 'ReWatch') return 'Rewatch';
  if (trimmed === 'ReRead') return 'Reread';
  return name;
}

export function formatLookupFormat(format?: string): string {
  const raw = (format ?? '').trim();
  if (!raw) return '';
  switch (raw.toUpperCase()) {
    case 'TV':
      return 'TV';
    case 'TV_SHORT':
      return 'TV Short';
    case 'MOVIE':
      return 'Movie';
    case 'SPECIAL':
      return 'Special';
    case 'OVA':
      return 'OVA';
    case 'ONA':
      return 'ONA';
    case 'MUSIC':
      return 'Music';
    case 'MANGA':
      return 'Manga';
    case 'NOVEL':
      return 'Novel';
    case 'ONE_SHOT':
      return 'One-Shot';
    default:
      return raw;
  }
}

export function formatLookupSubtitle(subtitle?: string): string {
  if (!subtitle) return '';
  return subtitle
    .replace(/\bTV_SHORT\b/g, 'TV Short')
    .replace(/\bONE_SHOT\b/g, 'One-Shot');
}

export function hasEntryProgress(entry: MediaEntry): boolean {
  return entry.parts.some((p) => p.current > 0);
}

export function formatCardProgress(
  entry: MediaEntry,
  sections?: CategorySection[]
): string | null {
  if (entry.category === 'movie') return null;
  const part = getActivePart(entry);
  if (!part) return null;

  if (!hasEntryProgress(entry)) {
    return 'Not started';
  }

  const num = Number.isInteger(part.current)
    ? part.current < 10 && entry.category === 'anime'
      ? `0${part.current}`
      : String(part.current)
    : String(part.current);

  if (entry.category === 'manga') {
    if (part.total !== null && part.total > 0) {
      return `Ch. ${num} / ${part.total}`;
    }
    if (entry.latestChapter !== null && entry.latestChapter !== undefined && entry.latestChapter > 0) {
      const lc = Number.isInteger(entry.latestChapter)
        ? String(entry.latestChapter)
        : String(entry.latestChapter);
      return `Ch. ${num} / ${lc}+`;
    }
    return `Ch. ${num}`;
  }

  const seasonMatch = part.label.trim().match(/^season\s+(\d+)(.*)$/i);
  const shortPart = seasonMatch
    ? `S${seasonMatch[1]}${seasonMatch[2].trim() ? ` ${seasonMatch[2].trim()}` : ''}`
    : part.label.trim();

  if (part.current <= 0) {
    return shortPart ? `${shortPart} · Not started` : 'Not started';
  }

  return shortPart ? `${shortPart} E${num}` : `E${num}`;
}

export function sortEntries(entries: MediaEntry[], mode: SortMode): MediaEntry[] {
  return [...entries].sort((a, b) => {
    if (mode === 'manual') {
      const pa = a.position ?? 0;
      const pb = b.position ?? 0;
      if (pa !== pb) return pa - pb;
      return b.updatedAt.localeCompare(a.updatedAt);
    }
    if (mode === 'title_asc') {
      return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    }
    if (mode === 'rating_desc') {
      const diff = RATING_RANK[b.rating] - RATING_RANK[a.rating];
      if (diff !== 0) return diff;
      return b.updatedAt.localeCompare(a.updatedAt);
    }
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

const YT_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YT_PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{12,64}$/;
const JELLYFIN_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function sanitizeId(raw: unknown, re: RegExp): string | undefined {
  const v = typeof raw === 'string' ? raw.trim() : '';
  return v && re.test(v) ? v : undefined;
}

function sanitizeEpisodes(raw: unknown): PartEpisode[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: PartEpisode[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const ep = item as Record<string, unknown>;
    const n = Number(ep.episodeNum);
    if (!Number.isFinite(n) || n <= 0) continue;
    const entry: PartEpisode = { episodeNum: Math.round(n) };
    if (typeof ep.title === 'string' && ep.title.trim()) entry.title = ep.title.trim();
    const yv = sanitizeId(ep.youtubeVideoId, YT_VIDEO_ID_RE);
    if (yv) entry.youtubeVideoId = yv;
    const jf = sanitizeId(ep.jellyfinEpisodeId, JELLYFIN_ID_RE);
    if (jf) entry.jellyfinEpisodeId = jf;
    const d = Number(ep.durationSec);
    if (Number.isFinite(d) && d > 0) entry.durationSec = Math.round(d);
    if (entry.youtubeVideoId || entry.jellyfinEpisodeId) out.push(entry);
  }
  out.sort((a, b) => a.episodeNum - b.episodeNum);
  return out.length ? out : undefined;
}

export function validateImportedState(raw: unknown): HiggsWatchState {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Backup file must be a JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.entries) || !Array.isArray(obj.sections)) {
    throw new Error('Backup JSON must include entries and sections arrays.');
  }

  const defaultSubs = createDefaultSubcategories();
  const rawSubs = (obj.subcategories ?? {}) as Record<string, unknown>;
  const subcategories: Record<MainCategory, string[]> = {
    anime: Array.isArray(rawSubs.anime) && rawSubs.anime.length > 0
      ? rawSubs.anime.map((s) => String(s).trim()).filter(Boolean)
      : defaultSubs.anime,
    manga: Array.isArray(rawSubs.manga) && rawSubs.manga.length > 0
      ? rawSubs.manga.map((s) => String(s).trim()).filter(Boolean)
      : defaultSubs.manga,
    movie: Array.isArray(rawSubs.movie) && rawSubs.movie.length > 0
      ? rawSubs.movie.map((s) => String(s).trim()).filter(Boolean)
      : defaultSubs.movie,
  };

  const sections: CategorySection[] = [];
  for (const s of obj.sections) {
    if (typeof s !== 'object' || s === null) continue;
    const item = s as Record<string, unknown>;
    const cat = String(item.category ?? '') as MainCategory;
    const id = String(item.id ?? '').trim();
    const name = String(item.name ?? '').trim();
    if (!VALID_CATEGORIES.has(cat) || !id || !name) continue;

    const icon = VALID_ICONS.has(item.icon as IconKey)
      ? (item.icon as IconKey)
      : 'layers';
    const color = VALID_SWATCHES.has(String(item.color))
      ? (item.color as SwatchKey)
      : 'blue';

    sections.push({
      id,
      category: cat,
      name: name.slice(0, 80),
      icon,
      color,
      order: Number.isFinite(Number(item.order)) ? Number(item.order) : sections.length,
      isRewatchColumn: Boolean(item.isRewatchColumn),
      quickSlot:
        item.quickSlot === 'to_watch' ||
        item.quickSlot === 'watching' ||
        item.quickSlot === 'rewatch'
          ? item.quickSlot
          : undefined,
    });
  }

  if (sections.length === 0) {
    throw new Error('Backup must contain at least one valid section.');
  }

  const nowIso = new Date().toISOString();
  const entries: MediaEntry[] = [];
  for (const e of obj.entries) {
    if (typeof e !== 'object' || e === null) continue;
    const item = e as Record<string, unknown>;
    const cat = String(item.category ?? '') as MainCategory;
    const title = String(item.title ?? '').trim();
    if (!VALID_CATEGORIES.has(cat) || !title) continue;

    const id = String(item.id ?? '').trim() || createId('entry');
    const sub = String(item.subcategory ?? '').trim() || subcategories[cat][0] || 'Default';
    const catSections = sections.filter((sec) => sec.category === cat);
    const nonRewatch = catSections.find((sec) => !sec.isRewatchColumn) ?? catSections[0];
    const requestedSection = String(item.sectionId ?? '');
    const sectionId = catSections.some((sec) => sec.id === requestedSection)
      ? requestedSection
      : nonRewatch?.id ?? '';

    const rating = VALID_RATINGS.has(String(item.rating))
      ? (item.rating as RatingTier)
      : 'Unrated';

    const labels = Array.isArray(item.labels)
      ? Array.from(new Set(item.labels.map((l) => String(l).trim()).filter(Boolean)))
      : [];

    const parts: MediaPart[] =
      cat === 'movie'
        ? []
        : Array.isArray(item.parts)
        ? item.parts
            .filter((p): p is Record<string, unknown> => typeof p === 'object' && p !== null)
            .map((p, idx) => ({
              id: String(p.id ?? '').trim() || createId('part'),
              label: String(p.label ?? `Part ${idx + 1}`).trim() || `Part ${idx + 1}`,
              current: Math.max(0, Number.isFinite(Number(p.current)) ? Number(p.current) : 0),
              total:
                p.total !== null &&
                p.total !== undefined &&
                Number.isFinite(Number(p.total)) &&
                Number(p.total) > 0
                  ? Math.round(Number(p.total))
                  : null,
              streamUrl: sanitizeUrl(typeof p.streamUrl === 'string' ? p.streamUrl : '', false) || undefined,
              order: Number.isFinite(Number(p.order)) ? Number(p.order) : idx,
              youtubePlaylistId: sanitizeId(p.youtubePlaylistId, YT_PLAYLIST_ID_RE),
              youtubeChannel: typeof p.youtubeChannel === 'string' && p.youtubeChannel.trim() ? p.youtubeChannel.trim().slice(0, 80) : undefined,
              jellyfinSeasonId: sanitizeId(p.jellyfinSeasonId, JELLYFIN_ID_RE),
              episodes: sanitizeEpisodes(p.episodes),
            }))
        : [];

    entries.push({
      id,
      title: title.slice(0, 240),
      category: cat,
      subcategory: sub,
      sectionId,
      isHome: Boolean(item.isHome),
      isBanner: Boolean(item.isBanner),
      isRewatch: Boolean(item.isRewatch),
      labels,
      rating,
      coverUrl: sanitizeUrl(typeof item.coverUrl === 'string' ? item.coverUrl : '', true) || undefined,
      fallbackCoverUrl:
        sanitizeUrl(typeof item.fallbackCoverUrl === 'string' ? item.fallbackCoverUrl : '', true) || undefined,
      streamUrl: sanitizeUrl(typeof item.streamUrl === 'string' ? item.streamUrl : '', false) || undefined,
      jellyfinItemId: sanitizeId(item.jellyfinItemId, JELLYFIN_ID_RE),
      youtubeVideoId: sanitizeId(item.youtubeVideoId, YT_VIDEO_ID_RE),
      parts,
      relatedIds: Array.isArray(item.relatedIds)
        ? item.relatedIds.map((rid) => String(rid)).filter(Boolean)
        : [],
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : nowIso,
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : nowIso,
    });
  }

  return {
    version: CURRENT_VERSION,
    entries,
    sections,
    subcategories,
  };
}

// ============================================================
// Isolated Storage Service (Swappable to REST API later)
// ============================================================

export interface StorageService {
  load(): HiggsWatchState;
  save(state: HiggsWatchState): void;
  reset(): HiggsWatchState;
  exportJson(state: HiggsWatchState): string;
  importJson(jsonText: string): HiggsWatchState;
}

export const storageService: StorageService = {
  load(): HiggsWatchState {
    if (typeof window === 'undefined') {
      return createEmptyState();
    }
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return createEmptyState();
      }
      const parsed = JSON.parse(raw);
      return validateImportedState(parsed);
    } catch {
      return createEmptyState();
    }
  },

  save(state: HiggsWatchState): void {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage errors
    }
  },

  reset(): HiggsWatchState {
    const empty = createEmptyState();
    this.save(empty);
    return empty;
  },

  exportJson(state: HiggsWatchState): string {
    return JSON.stringify(
      {
        version: CURRENT_VERSION,
        exportedAt: new Date().toISOString(),
        entries: state.entries,
        sections: state.sections,
        subcategories: state.subcategories,
      },
      null,
      2
    );
  },

  importJson(jsonText: string): HiggsWatchState {
    const parsed = JSON.parse(jsonText);
    const validated = validateImportedState(parsed);
    this.save(validated);
    return validated;
  },
};
