import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { isEntryFullyWatched, matchesQuickStatus, sortEntries } from '../services/storage';
import {
  CATEGORY_LABELS,
  type CategorySection,
  type HiggsWatchState,
  type MainCategory,
  type MediaEntry,
  type QuickStatusSlot,
  type ResolvedTheme,
} from '../types/media';
import { HeroBanner } from './HeroBanner';
import { MediaCard } from './MediaCard';

interface HomeViewProps {
  state: HiggsWatchState;
  resolvedTheme: ResolvedTheme;
  defaultQuickSlot: QuickStatusSlot;
  onOpenEntry: (entryId: string) => void;
  onQuickIncrement?: (entryId: string) => void;
  onNavigateCategory: (category: MainCategory) => void;
  onOpenAdd: () => void;
}

const HOME_QUICK_TABS: ReadonlyArray<{
  slot: QuickStatusSlot;
  label: string;
  shelfTitle: string;
}> = [
  { slot: 'to_watch', label: 'To Watch', shelfTitle: 'Up Next' },
  { slot: 'watching', label: 'Watching', shelfTitle: 'Continue Watching' },
  { slot: 'rewatch', label: 'ReWatch', shelfTitle: 'ReWatch & ReRead' },
];

/**
 * Full-width Apple TV horizontal poster rail with smooth snap scrolling
 * and subtle hover-revealed left/right overflow chevrons.
 */
function HorizontalPosterRail({
  entries,
  sections,
  showCategoryBadge = false,
  onOpenEntry,
  onQuickIncrement,
  testId,
}: {
  entries: MediaEntry[];
  sections: CategorySection[];
  showCategoryBadge?: boolean;
  onOpenEntry: (entryId: string) => void;
  onQuickIncrement?: (entryId: string) => void;
  testId?: string;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const updateScrollArrows = () => {
    const el = railRef.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 8);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 8);
  };

  useEffect(() => {
    updateScrollArrows();
    const el = railRef.current;
    if (!el) return;
    const ro = new ResizeObserver(updateScrollArrows);
    ro.observe(el);
    return () => ro.disconnect();
  }, [entries.length]);

  const scrollByAmount = (dir: -1 | 1) => {
    const el = railRef.current;
    if (!el) return;
    const delta = Math.max(320, el.clientWidth * 0.72) * dir;
    el.scrollBy({ left: delta, behavior: 'smooth' });
  };

  return (
    <div className="group/rail relative w-full" data-testid={testId}>
      {canLeft && (
        <button
          type="button"
          onClick={() => scrollByAmount(-1)}
          aria-label="Scroll shelf left"
          className="tv-vibrancy-strong absolute top-[38%] left-3 z-20 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full shadow-lg opacity-0 transition-opacity duration-200 group-hover/rail:opacity-100 focus-visible:opacity-100 sm:flex cursor-pointer"
          style={{
            color: 'var(--label)',
            border: '1px solid var(--hairline-strong)',
          }}
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
      )}

      <div
        ref={railRef}
        onScroll={updateScrollArrows}
        className="tv-rail-scroll flex w-full gap-5 overflow-x-auto snap-x snap-mandatory scroll-pl-8 px-8 pt-2 pb-4 lg:scroll-pl-10 lg:px-10"
      >
        {entries.map((entry) => (
          <MediaCard
            key={entry.id}
            entry={entry}
            sections={sections}
            showCategoryBadge={showCategoryBadge}
            className="w-[280px] shrink-0 snap-start sm:w-[300px] lg:w-[320px]"
            onOpen={onOpenEntry}
            onQuickIncrement={onQuickIncrement}
          />
        ))}
      </div>

      {canRight && (
        <button
          type="button"
          onClick={() => scrollByAmount(1)}
          aria-label="Scroll shelf right"
          className="tv-vibrancy-strong absolute top-[38%] right-3 z-20 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full shadow-lg opacity-0 transition-opacity duration-200 group-hover/rail:opacity-100 focus-visible:opacity-100 sm:flex cursor-pointer"
          style={{
            color: 'var(--label)',
            border: '1px solid var(--hairline-strong)',
          }}
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      )}
    </div>
  );
}

export function HomeView({
  state,
  resolvedTheme,
  defaultQuickSlot,
  onOpenEntry,
  onQuickIncrement,
  onNavigateCategory,
  onOpenAdd,
}: HomeViewProps) {
  const [quickSlot, setQuickSlot] = useState<QuickStatusSlot>(defaultQuickSlot);

  useEffect(() => {
    setQuickSlot(defaultQuickSlot);
  }, [defaultQuickSlot]);

  const bannerEntries = useMemo(
    () => sortEntries(state.entries.filter((e) => e.isBanner), 'updated_desc'),
    [state.entries]
  );

  const homeEntries = useMemo(
    () => state.entries.filter((e) => e.isHome),
    [state.entries]
  );

  const unifiedActiveEntries = useMemo(
    () =>
      sortEntries(
        homeEntries.filter((entry) => {
          if (!matchesQuickStatus(entry, state.sections, quickSlot)) return false;
          if (quickSlot === 'watching' && entry.category !== 'movie' && isEntryFullyWatched(entry)) {
            return false;
          }
          return true;
        }),
        'updated_desc'
      ),
    [homeEntries, state.sections, quickSlot]
  );

  const quickCounts = useMemo(
    () => ({
      to_watch: homeEntries.filter((e) =>
        matchesQuickStatus(e, state.sections, 'to_watch')
      ).length,
      watching: homeEntries.filter(
        (e) =>
          matchesQuickStatus(e, state.sections, 'watching') &&
          (e.category === 'movie' || !isEntryFullyWatched(e))
      ).length,
      rewatch: homeEntries.filter((e) =>
        matchesQuickStatus(e, state.sections, 'rewatch')
      ).length,
    }),
    [homeEntries, state.sections]
  );

  // Category rows below show each category's Home-tagged items cleanly
  const categoryShelves = useMemo(() => {
    const categories: MainCategory[] = ['anime', 'manga', 'movie'];
    return categories
      .map((category) => ({
        category,
        entries: sortEntries(
          homeEntries.filter((e) => e.category === category),
          'updated_desc'
        ),
      }))
      .filter((row) => row.entries.length > 0);
  }, [homeEntries]);

  const activeTabMeta =
    HOME_QUICK_TABS.find((t) => t.slot === quickSlot) ?? HOME_QUICK_TABS[1];

  return (
    <div data-testid="home-view" className="flex w-full flex-1 flex-col pb-16">
      {/* 1. Cinematic Apple TV Hero Banner */}
      <HeroBanner
        entries={bannerEntries}
        sections={state.sections}
        resolvedTheme={resolvedTheme}
        onOpenEntry={onOpenEntry}
      />

      {/* 2. Primary Unified "Continue Watching / Up Next / ReWatch & ReRead" Horizontal Rail */}
      <section
        aria-label={activeTabMeta.shelfTitle}
        data-testid="home-primary-shelf"
        className="w-full pt-5"
      >
        {/* Full-width edge-to-edge header bar aligned to px-8 lg:px-10 */}
        <div className="mb-2 flex flex-wrap items-center justify-between gap-4 px-8 lg:px-10">
          <h2
            className="font-display text-[22px] font-bold tracking-tight sm:text-[24px]"
            style={{ color: 'var(--label)' }}
          >
            {activeTabMeta.shelfTitle}
          </h2>

          {/* Apple Segmented Pill Switcher (To Watch | Watching [default] | ReWatch) */}
          <div
            role="tablist"
            aria-label="Home quick status filter"
            className="inline-flex items-center gap-0.5 rounded-full p-1"
            style={{
              backgroundColor: 'var(--seg-track)',
            }}
          >
            {HOME_QUICK_TABS.map((tab) => {
              const active = quickSlot === tab.slot;
              return (
                <button
                  key={tab.slot}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setQuickSlot(tab.slot)}
                  className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-semibold transition-all duration-200 cursor-pointer whitespace-nowrap"
                    style={{
                      backgroundColor: active
                        ? 'var(--seg-thumb)'
                        : 'transparent',
                      color: active
                        ? 'var(--seg-thumb-fg)'
                        : 'var(--seg-inactive-fg)',
                      boxShadow: active ? 'var(--seg-thumb-shadow)' : 'none',
                    }}
                  >
                    <span>{tab.label}</span>
                    <span
                      className="tabular-nums text-[11.5px]"
                      style={{ opacity: active ? 0.65 : 0.78 }}
                    >
                      {quickCounts[tab.slot]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {unifiedActiveEntries.length > 0 ? (
            <HorizontalPosterRail
              entries={unifiedActiveEntries}
              sections={state.sections}
              showCategoryBadge
              onOpenEntry={onOpenEntry}
              onQuickIncrement={onQuickIncrement}
              testId="home-unified-rail"
            />
        ) : (
          <div className="px-8 py-10 lg:px-10">
            <div
              className="flex flex-wrap items-center justify-between gap-4 rounded-[16px] px-6 py-5"
              style={{
                backgroundColor: 'var(--surface)',
                border: '1px solid var(--hairline)',
              }}
            >
              <div>
                <h3
                  className="font-display text-[16px] font-semibold"
                  style={{ color: 'var(--label)' }}
                >
                  No Home titles in {activeTabMeta.label}
                </h3>
                <p
                  className="mt-0.5 text-[13px]"
                  style={{ color: 'var(--label-2)' }}
                >
                  Switch status above or pin entries to Home from their detail page.
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenAdd}
                className="tv-btn-primary inline-flex h-9 items-center rounded-full px-5 text-[13px] font-semibold cursor-pointer whitespace-nowrap"
              >
                Add Entry
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 3. Hairline-Separated Full-Width Category Rows (Anime ›, Manga ›, Movies ›) */}
      {categoryShelves.length > 0 && (
        <div className="mt-4 w-full space-y-6">
          {categoryShelves.map(({ category, entries }) => (
            <section
              key={category}
              aria-label={`${CATEGORY_LABELS[category].plural} shelf`}
              data-testid={`home-category-row-${category}`}
              className="w-full pt-6"
              style={{ borderTop: '1px solid var(--hairline)' }}
            >
              <div className="mb-2 flex items-center justify-between px-8 lg:px-10">
                <button
                  type="button"
                  onClick={() => onNavigateCategory(category)}
                  className="group inline-flex items-center gap-1 text-left cursor-pointer"
                >
                  <h2
                    className="font-display text-[20px] font-bold tracking-tight sm:text-[22px]"
                    style={{ color: 'var(--label)' }}
                  >
                    {CATEGORY_LABELS[category].plural}
                  </h2>
                  <ChevronRight
                    className="h-5 w-5 transition-transform duration-200 group-hover:translate-x-0.5"
                    style={{ color: 'var(--label-2)' }}
                  />
                </button>
              </div>

              <HorizontalPosterRail
                entries={entries}
                sections={state.sections}
                showCategoryBadge={false}
                onOpenEntry={onOpenEntry}
                onQuickIncrement={onQuickIncrement}
              />
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
