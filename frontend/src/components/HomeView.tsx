import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  type CategorySection,
  type HiggsWatchState,
  type MainCategory,
  type MediaEntry,
  type QuickStatusSlot,
  type ResolvedTheme,
} from '../types/media';
import {
  DEFAULT_HOME_LAYOUT,
  HOME_RAIL_META,
  selectHeroEntries,
  selectRailEntries,
  type HomeLayoutConfig,
} from '../utils/homeLayout';
import { HeroBanner } from './HeroBanner';
import { MediaCard } from './MediaCard';

interface HomeViewProps {
  state: HiggsWatchState;
  resolvedTheme: ResolvedTheme;
  defaultQuickSlot: QuickStatusSlot;
  homeLayout?: HomeLayoutConfig;
  onOpenEntry: (entryId: string) => void;
  onQuickIncrement?: (entryId: string) => void;
  onNavigateCategory: (category: MainCategory) => void;
  onOpenAdd: () => void;
}

/**
 * Full-width Apple TV horizontal poster rail with smooth snap scrolling
 * and subtle hover-revealed left/right overflow chevrons.
 */
function HorizontalPosterRail({
  entries,
  sections,
  showCategoryBadge = false,
  showProgress = true,
  onOpenEntry,
  onQuickIncrement,
  testId,
}: {
  entries: MediaEntry[];
  sections: CategorySection[];
  showCategoryBadge?: boolean;
  showProgress?: boolean;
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

  const scrollByAmount = (direction: -1 | 1) => {
    const el = railRef.current;
    if (!el) return;
    const distance = Math.max(340, el.clientWidth * 0.78);
    el.scrollBy({ left: direction * distance, behavior: 'smooth' });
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
            boxShadow:
              '0 8px 24px rgba(0,0,0,0.45), inset 0 0 0 1px var(--hairline-strong)',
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
            showProgress={showProgress}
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
            boxShadow:
              '0 8px 24px rgba(0,0,0,0.45), inset 0 0 0 1px var(--hairline-strong)',
          }}
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      )}
    </div>
  );
}

/**
 * Modular, Customizable Apple TV / visionOS Home View
 * Driven by SQLite-synced home_layout_json (rails, order, hero source, sparse auto-hide, item cap).
 */
export function HomeView({
  state,
  resolvedTheme,
  homeLayout = DEFAULT_HOME_LAYOUT,
  onOpenEntry,
  onQuickIncrement,
  onNavigateCategory,
  onOpenAdd,
}: HomeViewProps) {
  const bannerEntries = useMemo(
    () => selectHeroEntries(homeLayout.heroSource, state),
    [homeLayout.heroSource, state]
  );

  const visibleRails = useMemo(() => {
    return homeLayout.rails
      .filter((r) => r.enabled)
      .map((r) => {
        const meta = HOME_RAIL_META[r.id];
        const items = selectRailEntries(r.id, state, homeLayout.railItemCap);
        return { id: r.id, meta, entries: items };
      })
      .filter((r) => {
        if (r.entries.length === 0) return false;
        if (homeLayout.autoHideSparseRails && r.entries.length < 2) return false;
        return true;
      });
  }, [homeLayout, state]);

  const showHero = homeLayout.heroSource !== 'hidden' && bannerEntries.length > 0;

  return (
    <div data-testid="home-view" className="w-full pb-16">
      {/* 1. Optional Cinematic Apple TV Hero Spotlight */}
      {showHero && (
        <HeroBanner
          entries={bannerEntries}
          sections={state.sections}
          resolvedTheme={resolvedTheme}
          onOpenEntry={onOpenEntry}
        />
      )}

      {/* 2. Modular Reorderable Rails */}
      {visibleRails.length > 0 ? (
        <div className={`w-full space-y-6 ${showHero ? 'mt-7' : 'mt-4'}`}>
          {visibleRails.map(({ id, meta, entries }, idx) => (
            <section
              key={id}
              aria-label={meta.title}
              data-testid={`home-rail-${id}`}
              className={`w-full ${idx > 0 ? 'pt-6' : ''}`}
              style={
                idx > 0 ? { borderTop: '1px solid var(--hairline)' } : undefined
              }
            >
              <div className="mb-2 flex items-center justify-between px-8 lg:px-10">
                {meta.categoryLink ? (
                  <button
                    type="button"
                    onClick={() => onNavigateCategory(meta.categoryLink!)}
                    className="group inline-flex items-center gap-1 text-left cursor-pointer"
                  >
                    <h2
                      className="font-display text-[20px] font-bold tracking-tight sm:text-[22px]"
                      style={{ color: 'var(--label)' }}
                    >
                      {meta.title}
                    </h2>
                    <ChevronRight
                      className="h-5 w-5 transition-transform duration-200 group-hover:translate-x-0.5"
                      style={{ color: 'var(--label-2)' }}
                    />
                  </button>
                ) : (
                  <h2
                    className="font-display text-[20px] font-bold tracking-tight sm:text-[22px]"
                    style={{ color: 'var(--label)' }}
                  >
                    {meta.title}
                  </h2>
                )}
                <span
                  className="tabular-nums text-[12px] font-medium"
                  style={{ color: 'var(--label-3)' }}
                >
                  {entries.length}
                </span>
              </div>

              <HorizontalPosterRail
                entries={entries}
                sections={state.sections}
                showCategoryBadge={meta.showCategoryBadge}
                showProgress={homeLayout.showCardProgress}
                onOpenEntry={onOpenEntry}
                onQuickIncrement={onQuickIncrement}
              />
            </section>
          ))}
        </div>
      ) : (
        <div className="px-8 py-12 lg:px-10">
          <div className="tv-glass-panel flex flex-wrap items-center justify-between gap-4 rounded-[20px] px-6 py-6">
            <div>
              <h3
                className="font-display text-[17px] font-bold"
                style={{ color: 'var(--label)' }}
              >
                Your Home shelves are quiet
              </h3>
              <p
                className="mt-0.5 text-[13px]"
                style={{ color: 'var(--label-2)' }}
              >
                Add an entry or open Customize to enable more shelves.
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
    </div>
  );
}
