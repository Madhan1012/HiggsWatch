import { getEffectiveSectionId, sortEntries } from './storage';
import {
  CATEGORY_LABELS,
  type HiggsWatchState,
  type MainCategory,
  type MediaEntry,
  type RatingTier,
  type SortMode,
} from '../types/media';

export interface SpotlightFilters {
  query: string;
  category: MainCategory | 'all';
  subcategory: string;
  statusName: string; // 'all' or normalized section name (e.g. 'Watching', 'Rewatch') or exact section id
  rating: RatingTier | 'all';
  labels: string[];
  sort: SortMode;
}

export const DEFAULT_SPOTLIGHT_FILTERS: SpotlightFilters = {
  query: '',
  category: 'all',
  subcategory: 'all',
  statusName: 'all',
  rating: 'all',
  labels: [],
  sort: 'updated_desc',
};

export function hasActiveSpotlightFilters(f: SpotlightFilters): boolean {
  return (
    f.query.trim().length > 0 ||
    f.category !== 'all' ||
    f.subcategory !== 'all' ||
    f.statusName !== 'all' ||
    f.rating !== 'all' ||
    f.labels.length > 0
  );
}

/**
 * Pure filter + sort engine for the in-place Spotlight Search overlay.
 * Searches across Title, Labels, Subcategory, Category, and Rating.
 */
export function filterSpotlightEntries(
  state: HiggsWatchState,
  filters: SpotlightFilters
): MediaEntry[] {
  const q = filters.query.trim().toLowerCase();
  const sectionById = new Map(state.sections.map((s) => [s.id, s]));

  const matched = state.entries.filter((entry) => {
    if (filters.category !== 'all' && entry.category !== filters.category) {
      return false;
    }
    if (
      filters.subcategory !== 'all' &&
      entry.subcategory !== filters.subcategory
    ) {
      return false;
    }
    if (filters.rating !== 'all' && entry.rating !== filters.rating) {
      return false;
    }
    if (filters.statusName !== 'all') {
      const effId = getEffectiveSectionId(entry, state.sections);
      const sec = sectionById.get(effId);
      const matchesId = effId === filters.statusName;
      const matchesName =
        sec && sec.name.toLowerCase() === filters.statusName.toLowerCase();
      if (!matchesId && !matchesName) {
        return false;
      }
    }
    if (filters.labels.length > 0) {
      const hasAll = filters.labels.every((lbl) => entry.labels.includes(lbl));
      if (!hasAll) return false;
    }
    if (q) {
      const catMeta = CATEGORY_LABELS[entry.category];
      const haystack = [
        entry.title,
        catMeta.name,
        catMeta.plural,
        entry.subcategory,
        entry.rating,
        ...entry.labels,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  return sortEntries(matched, filters.sort);
}
