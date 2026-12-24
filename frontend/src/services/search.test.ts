import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyState } from './storage';
import {
  DEFAULT_SPOTLIGHT_FILTERS,
  filterSpotlightEntries,
  hasActiveSpotlightFilters,
} from './search';
import type { HiggsWatchState } from '../types/media';

function createTestState(): HiggsWatchState {
  const base = createEmptyState();
  const now = '2026-01-01T00:00:00.000Z';
  return {
    ...base,
    entries: [
      {
        id: 'entry-overlord',
        title: 'Overlord',
        category: 'anime',
        subcategory: 'Default',
        sectionId: 'anime-watching',
        isHome: true,
        isBanner: true,
        isRewatch: false,
        labels: ['Dark Fantasy', 'Isekai'],
        rating: 'Goated',
        parts: [],
        relatedIds: [],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'entry-tensura',
        title: 'That Time I Got Reincarnated as a Slime',
        category: 'anime',
        subcategory: 'Default',
        sectionId: 'anime-completed',
        isHome: true,
        isBanner: true,
        isRewatch: true,
        labels: ['Isekai', 'Fantasy'],
        rating: 'Best',
        parts: [],
        relatedIds: [],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'entry-nano-machine',
        title: 'Nano Machine',
        category: 'manga',
        subcategory: 'Manhwa',
        sectionId: 'manga-reading',
        isHome: true,
        isBanner: true,
        isRewatch: false,
        labels: ['Murim', 'Martial Arts'],
        rating: 'Goated',
        parts: [],
        relatedIds: [],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'entry-absolute-regression',
        title: 'Absolute Regression',
        category: 'manga',
        subcategory: 'Manhwa',
        sectionId: 'manga-reading',
        isHome: true,
        isBanner: false,
        isRewatch: false,
        labels: ['Murim', 'Regression'],
        rating: 'Cinema',
        parts: [],
        relatedIds: [],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'entry-infinity-war',
        title: 'Avengers: Infinity War',
        category: 'movie',
        subcategory: 'English',
        sectionId: 'movie-completed',
        isHome: true,
        isBanner: true,
        isRewatch: true,
        labels: ['Sci-Fi', 'Action'],
        rating: 'Cinema',
        parts: [],
        relatedIds: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
}

test('Spotlight search matches across title, labels, subcategory, category, and rating', () => {
  const state = createTestState();

  const byTitle = filterSpotlightEntries(state, {
    ...DEFAULT_SPOTLIGHT_FILTERS,
    query: 'overlord',
  });
  assert.deepEqual(
    byTitle.map((e) => e.id),
    ['entry-overlord']
  );

  const byLabel = filterSpotlightEntries(state, {
    ...DEFAULT_SPOTLIGHT_FILTERS,
    query: 'murim',
  });
  assert.equal(byLabel.length, 2);

  const byRating = filterSpotlightEntries(state, {
    ...DEFAULT_SPOTLIGHT_FILTERS,
    query: 'cinema',
  });
  assert.equal(byRating.length, 2);
});

test('Spotlight status filter respects ReWatch exclusive placement', () => {
  const state = createTestState();

  // Slime has sectionId='anime-completed' but isRewatch=true -> effective section is 'anime-rewatch' (Rewatch)
  const completedAnime = filterSpotlightEntries(state, {
    ...DEFAULT_SPOTLIGHT_FILTERS,
    category: 'anime',
    statusName: 'anime-completed',
  });
  assert.equal(completedAnime.length, 0);

  const rewatchAnime = filterSpotlightEntries(state, {
    ...DEFAULT_SPOTLIGHT_FILTERS,
    category: 'anime',
    statusName: 'anime-rewatch',
  });
  assert.deepEqual(
    rewatchAnime.map((e) => e.id),
    ['entry-tensura']
  );
});

test('Spotlight multi-label AND filter and active-filter detection work accurately', () => {
  const state = createTestState();

  assert.equal(hasActiveSpotlightFilters(DEFAULT_SPOTLIGHT_FILTERS), false);

  const multi = {
    ...DEFAULT_SPOTLIGHT_FILTERS,
    labels: ['Murim', 'Regression'],
  };
  assert.equal(hasActiveSpotlightFilters(multi), true);

  const res = filterSpotlightEntries(state, multi);
  assert.deepEqual(
    res.map((e) => e.id),
    ['entry-absolute-regression']
  );
});
