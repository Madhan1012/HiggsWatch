import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyState,
  deleteSectionWithReassignment,
  formatCardProgress,
  getCategorySections,
  getEffectiveSectionId,
  matchesQuickStatus,
  moveEntryToSection,
  partitionCategorySectionTabs,
  reorderCategorySections,
  sanitizeUrl,
  toggleRelatedLink,
  updatePartCounter,
  validateImportedState,
} from './storage';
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
        parts: [
          { id: 'overlord-s1', label: 'Season 1', current: 13, total: 13, order: 0 },
          { id: 'overlord-s2', label: 'Season 2', current: 13, total: 13, order: 1 },
          { id: 'overlord-s3', label: 'Season 3', current: 13, total: 13, order: 2 },
          { id: 'overlord-s4', label: 'Season 4', current: 7, total: 13, order: 3 },
        ],
        relatedIds: ['entry-tensura'],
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
        parts: [
          { id: 'tensura-s1', label: 'Season 1', current: 24, total: 24, order: 0 },
          { id: 'tensura-s2p1', label: 'Season 2 Part 1', current: 12, total: 12, order: 1 },
          { id: 'tensura-s2p2', label: 'Season 2 Part 2', current: 12, total: 12, order: 2 },
          { id: 'tensura-s3', label: 'Season 3', current: 24, total: 24, order: 3 },
          { id: 'tensura-s4', label: 'Season 4', current: 16, total: 24, order: 4 },
        ],
        relatedIds: ['entry-overlord'],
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
        parts: [{ id: 'nano-main', label: 'Main Story', current: 337, total: null, order: 0 }],
        relatedIds: ['entry-absolute-regression'],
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
        parts: [{ id: 'absreg-main', label: 'Main Story', current: 116, total: null, order: 0 }],
        relatedIds: ['entry-nano-machine'],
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
      {
        id: 'entry-infinity-castle',
        title: 'Demon Slayer: Kimetsu no Yaiba – The Movie: Infinity Castle',
        category: 'movie',
        subcategory: 'Anime',
        sectionId: 'movie-to-watch',
        isHome: true,
        isBanner: false,
        isRewatch: false,
        labels: ['Action', 'Supernatural'],
        rating: 'Unrated',
        parts: [],
        relatedIds: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
}

test('createEmptyState returns empty entries with default sections and subcategories', () => {
  const empty = createEmptyState();
  assert.equal(empty.entries.length, 0);
  assert.ok(empty.sections.length > 0);
  assert.ok(empty.subcategories.anime.length > 0);
  assert.ok(empty.subcategories.manga.length > 0);
  assert.ok(empty.subcategories.movie.length > 0);
});

test('Manga chapter formatting shows read/total ONLY in Completed, and read-only in all other statuses', () => {
  const seed = createTestState();
  const baseNano = seed.entries.find((e) => e.id === 'entry-nano-machine')!;
  const withFiniteTotal = {
    ...baseNano,
    parts: [{ id: 'nano-main', label: 'Main Story', current: 337, total: 400, order: 0 }],
  };

  // Reading (non-Completed) with finite total -> ONLY read chapters
  assert.equal(formatCardProgress(withFiniteTotal, seed.sections), 'Ch. 337');

  // Completed with finite total -> read / total
  const inCompleted = { ...withFiniteTotal, sectionId: 'manga-completed', isRewatch: false };
  assert.equal(formatCardProgress(inCompleted, seed.sections), 'Ch. 337 / 400');

  // ReRead (isRewatch=true even when underlying sectionId is manga-completed) -> ONLY read chapters
  const inReread = { ...inCompleted, isRewatch: true };
  assert.equal(formatCardProgress(inReread, seed.sections), 'Ch. 337');

  // Completed with null total -> ONLY read chapters (never / null)
  const completedNoTotal = { ...baseNano, sectionId: 'manga-completed', isRewatch: false };
  assert.equal(formatCardProgress(completedNoTotal, seed.sections), 'Ch. 337');
});

test('ReWatch rule: isRewatch=true places entry ONLY in ReWatch column and preserves previous sectionId', () => {
  const seed = createTestState();
  const tensura = seed.entries.find((e) => e.id === 'entry-tensura')!;
  assert.equal(tensura.isRewatch, true);
  assert.equal(tensura.sectionId, 'anime-completed');
  assert.equal(getEffectiveSectionId(tensura, seed.sections), 'anime-rewatch');
  assert.equal(matchesQuickStatus(tensura, seed.sections, 'rewatch'), true);
  assert.equal(matchesQuickStatus(tensura, seed.sections, 'watching'), false);

  const infinityWar = seed.entries.find((e) => e.id === 'entry-infinity-war')!;
  assert.equal(infinityWar.isRewatch, true);
  assert.equal(infinityWar.sectionId, 'movie-completed');
  assert.equal(getEffectiveSectionId(infinityWar, seed.sections), 'movie-rewatch');

  // Drag Overlord into Rewatch -> isRewatch becomes true, sectionId stays anime-watching
  const movedIn = moveEntryToSection(seed, 'entry-overlord', 'anime-rewatch');
  const overlordInRewatch = movedIn.entries.find((e) => e.id === 'entry-overlord')!;
  assert.equal(overlordInRewatch.isRewatch, true);
  assert.equal(overlordInRewatch.sectionId, 'anime-watching');
  assert.equal(getEffectiveSectionId(overlordInRewatch, movedIn.sections), 'anime-rewatch');

  // Drag Overlord out to On Hold -> isRewatch becomes false, sectionId becomes anime-on-hold
  const movedOut = moveEntryToSection(movedIn, 'entry-overlord', 'anime-on-hold');
  const overlordOnHold = movedOut.entries.find((e) => e.id === 'entry-overlord')!;
  assert.equal(overlordOnHold.isRewatch, false);
  assert.equal(overlordOnHold.sectionId, 'anime-on-hold');
  assert.equal(getEffectiveSectionId(overlordOnHold, movedOut.sections), 'anime-on-hold');
});

test('binge progress controls NEVER auto-change entry status when reaching total episodes', () => {
  const seed = createTestState();
  // Overlord Season 4 is 7/13 and status is anime-watching
  const afterPlus5 = updatePartCounter(seed, 'entry-overlord', 'overlord-s4', 'increment', 5);
  const s4After5 = afterPlus5.entries.find((e) => e.id === 'entry-overlord')!.parts[3];
  assert.equal(s4After5.current, 12);

  // +12 clamps at 13/13, and status MUST STAY anime-watching (strict manual-only rule)
  const afterFinal = updatePartCounter(afterPlus5, 'entry-overlord', 'overlord-s4', 'increment', 12);
  const overlord = afterFinal.entries.find((e) => e.id === 'entry-overlord')!;
  assert.equal(overlord.parts[3].current, 13);
  assert.equal(overlord.sectionId, 'anime-watching');
  assert.equal(overlord.isRewatch, false);

  // Direct jump to 2 works cleanly
  const afterJump = updatePartCounter(afterFinal, 'entry-overlord', 'overlord-s4', 'set', 2);
  assert.equal(afterJump.entries.find((e) => e.id === 'entry-overlord')!.parts[3].current, 2);

  // Ongoing manga (Main Story: 337/null) accepts +24 cleanly without cap
  const nanoBinge = updatePartCounter(seed, 'entry-nano-machine', 'nano-main', 'increment', 24);
  assert.equal(nanoBinge.entries.find((e) => e.id === 'entry-nano-machine')!.parts[0].current, 361);
});

test('bidirectional related linking links and unlinks cleanly across categories', () => {
  const seed = createTestState();
  const linked = toggleRelatedLink(seed, 'entry-overlord', 'entry-infinity-castle', true);
  assert.ok(linked.entries.find((e) => e.id === 'entry-overlord')!.relatedIds.includes('entry-infinity-castle'));
  assert.ok(linked.entries.find((e) => e.id === 'entry-infinity-castle')!.relatedIds.includes('entry-overlord'));

  const unlinked = toggleRelatedLink(linked, 'entry-overlord', 'entry-infinity-castle', true);
  assert.ok(!unlinked.entries.find((e) => e.id === 'entry-overlord')!.relatedIds.includes('entry-infinity-castle'));
  assert.ok(!unlinked.entries.find((e) => e.id === 'entry-infinity-castle')!.relatedIds.includes('entry-overlord'));
});

test('deleteSectionWithReassignment moves entries cleanly before removing section', () => {
  const seed = createTestState();
  const updated = deleteSectionWithReassignment(seed, 'manga-reading', 'manga-marinate');
  assert.ok(!updated.sections.some((s) => s.id === 'manga-reading'));
  const nano = updated.entries.find((e) => e.id === 'entry-nano-machine')!;
  assert.equal(nano.sectionId, 'manga-marinate');
});

test('URL sanitization blocks unsafe schemes and import validation rejects invalid JSON shapes', () => {
  assert.equal(sanitizeUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeUrl('data:text/html,hi'), '');
  assert.equal(sanitizeUrl('https://example.com/watch'), 'https://example.com/watch');
  assert.throws(() => validateImportedState({ entries: 'bad' }));

  const seed = createTestState();
  const roundtrip = validateImportedState(JSON.parse(JSON.stringify(seed)));
  assert.equal(roundtrip.entries.length, 6);
});

test('reorderCategorySections updates list tabs and board column order immediately and after reload', () => {
  const seed = createTestState();
  const customMangaOrder = [
    'manga-completed',
    'manga-reading',
    'manga-marinate',
    'manga-to-read',
    'manga-hiatus',
    'manga-reread',
    'manga-dropped',
  ];
  const reordered = reorderCategorySections(seed, 'manga', customMangaOrder);

  // Immediate order (Kanban board uses getCategorySections directly).
  const boardOrder = getCategorySections(reordered, 'manga').map((s) => s.id);
  assert.deepEqual(boardOrder, customMangaOrder);

  // List view primary + overflow tabs follow saved order.
  const tabs = partitionCategorySectionTabs(getCategorySections(reordered, 'manga'), 3);
  assert.deepEqual(
    tabs.primary.map((s) => s.id),
    ['manga-completed', 'manga-reading', 'manga-marinate']
  );
  assert.deepEqual(
    tabs.overflow.map((s) => s.id),
    ['manga-to-read', 'manga-hiatus', 'manga-reread', 'manga-dropped']
  );

  // Reload simulation: shuffle raw array order and verify saved `order` still wins.
  const reloaded: HiggsWatchState = {
    ...reordered,
    sections: [...reordered.sections].reverse(),
  };
  assert.deepEqual(
    getCategorySections(reloaded, 'manga').map((s) => s.id),
    customMangaOrder
  );
});
