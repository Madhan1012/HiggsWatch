import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  HardDrive,
  LayoutGrid,
  Plus,
  Search,
  Settings,
  SunMoon,
  X,
} from 'lucide-react';
import {
  DEFAULT_SPOTLIGHT_FILTERS,
  filterSpotlightEntries,
  hasActiveSpotlightFilters,
  type SpotlightFilters,
} from '../services/search';
import {
  formatCardProgress,
  formatSectionName,
  getCategorySections,
  getEffectiveSectionId,
} from '../services/storage';
import {
  CATEGORY_LABELS,
  RATING_TIERS,
  type HiggsWatchState,
  type MainCategory,
  type RatingTier,
  type SortMode,
} from '../types/media';
import { CoverArt } from './Artwork';
import { StatusBadge } from './StatusBadge';

interface SpotlightSearchModalProps {
  open: boolean;
  state: HiggsWatchState;
  onClose: () => void;
  onOpenEntry: (entryId: string) => void;
  onAddEntry?: () => void;
  onOpenSettings?: () => void;
  onToggleTheme?: () => void;
  onOpenHomeCustomize?: () => void;
  onRunBackup?: () => void;
}

type PopoverKey =
  | 'category'
  | 'subcategory'
  | 'status'
  | 'rating'
  | 'labels'
  | 'sort'
  | null;

const SORT_LABELS: Record<SortMode, string> = {
  manual: 'Manual',
  updated_desc: 'Recent',
  title_asc: 'Title A–Z',
  rating_desc: 'Top Rated',
};

/**
 * In-Place macOS Spotlight / Apple TV Command Palette Overlay
 * - Never navigates away from the current page or loses scroll position.
 * - Single-line compact dropdown filter bar (NO 16-chip wall).
 * - Full keyboard navigation (↑ / ↓ to highlight, Enter to open, Esc to close).
 */
export function SpotlightSearchModal({
  open,
  state,
  onClose,
  onOpenEntry,
  onAddEntry,
  onOpenSettings,
  onToggleTheme,
  onOpenHomeCustomize,
  onRunBackup,
}: SpotlightSearchModalProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const popoverBarRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const [filters, setFilters] = useState<SpotlightFilters>(
    DEFAULT_SPOTLIGHT_FILTERS
  );
  const [openPopover, setOpenPopover] = useState<PopoverKey>(null);
  const [labelSearch, setLabelSearch] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [sheetHeight, setSheetHeight] = useState<number | null>(null);

  // Focus input cleanly on open
  useEffect(() => {
    if (!open) return;
    setOpenPopover(null);
    setLabelSearch('');
    setActiveIndex(0);
    const id = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(id);
  }, [open]);

  // Lock background scroll while Search is open (mobile sheet).
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  // Track visualViewport so the mobile sheet sits above the iOS keyboard.
  useEffect(() => {
    if (!open) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      setSheetHeight(window.innerWidth < 640 ? Math.round(vv.height) : null);
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      setSheetHeight(null);
    };
  }, [open]);

  // Close open filter popover when clicking outside filter bar
  useEffect(() => {
    if (!openPopover) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        popoverBarRef.current &&
        !popoverBarRef.current.contains(e.target as Node)
      ) {
        setOpenPopover(null);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [openPopover]);

  const sectionById = useMemo(
    () => new Map(state.sections.map((s) => [s.id, s])),
    [state.sections]
  );

  const availableSubcategories = useMemo(() => {
    if (filters.category !== 'all') {
      return state.subcategories[filters.category] ?? [];
    }
    const set = new Set<string>();
    for (const cat of ['anime', 'manga', 'movie'] as MainCategory[]) {
      for (const s of state.subcategories[cat] ?? []) set.add(s);
    }
    return Array.from(set);
  }, [state.subcategories, filters.category]);

  const availableStatuses = useMemo(() => {
    if (filters.category !== 'all') {
      return getCategorySections(state, filters.category).map((sec) => ({
        value: sec.id,
        label: formatSectionName(sec.name),
      }));
    }
    const seen = new Map<string, { value: string; label: string }>();
    for (const sec of state.sections) {
      const key = sec.name.toLowerCase();
      if (!seen.has(key)) {
        seen.set(key, {
          value: sec.name,
          label: formatSectionName(sec.name),
        });
      }
    }
    return Array.from(seen.values());
  }, [state, filters.category]);

  const availableLabels = useMemo(() => {
    const set = new Set<string>();
    for (const entry of state.entries) {
      if (filters.category !== 'all' && entry.category !== filters.category) {
        continue;
      }
      for (const lbl of entry.labels) set.add(lbl);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [state.entries, filters.category]);

  const filteredLabels = useMemo(() => {
    const q = labelSearch.trim().toLowerCase();
    if (!q) return availableLabels;
    return availableLabels.filter((l) => l.toLowerCase().includes(q));
  }, [availableLabels, labelSearch]);

  const results = useMemo(
    () => filterSpotlightEntries(state, filters),
    [state, filters]
  );

  // Keep activeIndex in bounds
  useEffect(() => {
    if (activeIndex >= results.length) {
      setActiveIndex(Math.max(0, results.length - 1));
    }
  }, [results.length, activeIndex]);

  // Scroll highlighted row into view
  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeRow = listRef.current.querySelector<HTMLElement>(
      `[data-spotlight-idx="${activeIndex}"]`
    );
    activeRow?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  // Keyboard navigation inside modal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (openPopover) {
          setOpenPopover(null);
        } else {
          onClose();
        }
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setOpenPopover(null);
        setActiveIndex((prev) =>
          results.length === 0 ? 0 : (prev + 1) % results.length
        );
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setOpenPopover(null);
        setActiveIndex((prev) =>
          results.length === 0
            ? 0
            : (prev - 1 + results.length) % results.length
        );
        return;
      }
      if (e.key === 'Enter' && !openPopover && results[activeIndex]) {
        const activeEl = document.activeElement;
        if (
          activeEl === inputRef.current ||
          activeEl === document.body ||
          activeEl?.getAttribute('data-spotlight-idx') !== null
        ) {
          e.preventDefault();
          const chosen = results[activeIndex];
          onClose();
          onOpenEntry(chosen.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, openPopover, results, activeIndex, onClose, onOpenEntry]);

  if (!open) return null;

  const isFiltered = hasActiveSpotlightFilters(filters);

  const toggleLabel = (lbl: string) => {
    setFilters((prev) => ({
      ...prev,
      labels: prev.labels.includes(lbl)
        ? prev.labels.filter((l) => l !== lbl)
        : [...prev.labels, lbl],
    }));
  };

  const resetFilters = () => {
    setFilters(DEFAULT_SPOTLIGHT_FILTERS);
    setOpenPopover(null);
    setActiveIndex(0);
    inputRef.current?.focus();
  };

  const currentStatusLabel =
    filters.statusName === 'all'
      ? 'Status'
      : availableStatuses.find((s) => s.value === filters.statusName)?.label ??
        filters.statusName;

  const pillClass = (active: boolean) =>
    `inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0`;

  const pillStyle = (active: boolean): React.CSSProperties =>
    active
      ? {
          backgroundColor: 'var(--active-pill-bg)',
          color: 'var(--active-pill-fg)',
          border: '1px solid var(--active-pill-border)',
        }
      : {
          backgroundColor: 'var(--inactive-pill-bg)',
          color: 'var(--label)',
          border: '1px solid var(--hairline)',
        };

  return (
    <div
      data-testid="spotlight-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Spotlight Search"
      className="fixed inset-0 z-[70] flex flex-col px-0 pt-0 sm:flex-row sm:items-start sm:justify-center sm:px-4 sm:pt-[10vh]"
    >
      {/* Dimmed blurred backdrop */}
      <button
        type="button"
        aria-label="Close Spotlight Search"
        onClick={onClose}
        className="animate-tv-fade fixed inset-0 backdrop-blur-[8px]"
        style={{ backgroundColor: 'rgba(0, 0, 0, 0.55)' }}
      />

      {/* Centered macOS Spotlight Command Palette */}
      <div
        data-testid="spotlight-panel"
        className="tv-spotlight-panel animate-tv-modal relative z-10 flex h-[100dvh] max-h-[100dvh] w-full max-w-none flex-col overflow-hidden rounded-none pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:h-auto sm:max-h-none sm:max-w-[740px] sm:overflow-visible sm:rounded-[20px] sm:pt-0 sm:pb-0"
        style={{
          border: '1px solid var(--hairline-strong)',
          boxShadow: 'var(--shadow-modal)',
          ...(sheetHeight ? { height: `${sheetHeight}px`, maxHeight: `${sheetHeight}px` } : {}),
        }}
      >
        {/* 1. Top Search Input Row */}
        <div
          className="flex h-14 items-center gap-3 px-4 sm:px-5"
          style={{ borderBottom: '1px solid var(--hairline)' }}
        >
          <Search
            className="h-5 w-5 shrink-0"
            style={{ color: 'var(--label-2)' }}
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            data-testid="spotlight-input"
            type="search"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={filters.query}
            onChange={(e) => {
              setFilters((prev) => ({ ...prev, query: e.target.value }));
              setActiveIndex(0);
            }}
            placeholder="Search titles, labels, subcategories, ratings…"
            aria-label="Search library"
            className="h-full min-w-0 flex-1 bg-transparent text-base font-normal focus:outline-none sm:text-[17px]"
            style={{ color: 'var(--label)' }}
          />
          {filters.query && (
            <button
              type="button"
              onClick={() => {
                setFilters((prev) => ({ ...prev, query: '' }));
                inputRef.current?.focus();
              }}
              aria-label="Clear search query"
              className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full cursor-pointer transition-colors"
              style={{
                backgroundColor: 'var(--cta-glass-bg)',
                color: 'var(--label-2)',
              }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            data-testid="spotlight-cancel"
            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center px-2 text-[15px] font-medium cursor-pointer sm:hidden"
            style={{ color: 'var(--label)' }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close search (Esc)"
            className="hidden shrink-0 rounded-md px-2 py-0.5 font-mono text-[10.5px] font-semibold cursor-pointer sm:inline-flex"
            style={{
              backgroundColor: 'var(--cta-glass-bg)',
              color: 'var(--label-2)',
              border: '1px solid var(--hairline)',
            }}
          >
            ESC
          </button>
        </div>

        {/* Mobile quick category pills (<640px) */}
        <div
          data-testid="spotlight-mobile-categories"
          className="flex items-center gap-1.5 overflow-x-auto px-4 py-2 sm:hidden"
          style={{ borderBottom: '1px solid var(--hairline)' }}
        >
          {(
            [
              { value: 'all', label: 'All' },
              { value: 'anime', label: 'Anime' },
              { value: 'manga', label: 'Manga' },
              { value: 'movie', label: 'Movies' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              aria-pressed={filters.category === opt.value}
              onClick={() => {
                setFilters((prev) => ({
                  ...prev,
                  category: opt.value,
                  subcategory: 'all',
                  statusName: 'all',
                }));
                setActiveIndex(0);
              }}
              className="inline-flex min-h-[44px] shrink-0 items-center rounded-full px-4 text-[13px] font-semibold cursor-pointer"
              style={pillStyle(filters.category === opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* 2. Single-Line Compact Dropdown Filter Bar (Zero 16-chip wall) */}
        <div
          ref={popoverBarRef}
          data-testid="spotlight-filter-bar"
          className="relative hidden flex-wrap items-center justify-between gap-2 px-4 py-2.5 sm:flex sm:px-5"
          style={{ borderBottom: '1px solid var(--hairline)' }}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Category Dropdown */}
            <div className="relative">
              <button
                type="button"
                aria-expanded={openPopover === 'category'}
                onClick={() =>
                  setOpenPopover((p) => (p === 'category' ? null : 'category'))
                }
                className={pillClass(filters.category !== 'all')}
                style={pillStyle(filters.category !== 'all')}
              >
                <span>
                  {filters.category === 'all'
                    ? 'Category'
                    : CATEGORY_LABELS[filters.category].plural}
                </span>
                <ChevronDown className="h-3 w-3 opacity-75" />
              </button>

              {openPopover === 'category' && (
                <div
                  className="tv-vibrancy-strong absolute top-9 left-0 z-30 w-40 rounded-[12px] p-1 shadow-xl"
                  style={{ border: '1px solid var(--hairline-strong)' }}
                >
                  {(
                    [
                      { value: 'all', label: 'All Categories' },
                      { value: 'anime', label: 'Anime' },
                      { value: 'manga', label: 'Manga' },
                      { value: 'movie', label: 'Movies' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setFilters((prev) => ({
                          ...prev,
                          category: opt.value,
                          subcategory: 'all',
                          statusName: 'all',
                        }));
                        setOpenPopover(null);
                      }}
                      className="tv-nav-item flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[12.5px] font-medium cursor-pointer"
                      style={{ color: 'var(--label)' }}
                    >
                      <span>{opt.label}</span>
                      {filters.category === opt.value && (
                        <Check
                          className="h-3.5 w-3.5"
                          style={{ color: 'var(--label)' }}
                        />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Subcategory Dropdown */}
            <div className="relative">
              <button
                type="button"
                aria-expanded={openPopover === 'subcategory'}
                onClick={() =>
                  setOpenPopover((p) =>
                    p === 'subcategory' ? null : 'subcategory'
                  )
                }
                className={pillClass(filters.subcategory !== 'all')}
                style={pillStyle(filters.subcategory !== 'all')}
              >
                <span>
                  {filters.subcategory === 'all'
                    ? 'Subcategory'
                    : filters.subcategory}
                </span>
                <ChevronDown className="h-3 w-3 opacity-75" />
              </button>

              {openPopover === 'subcategory' && (
                <div
                  className="tv-vibrancy-strong absolute top-9 left-0 z-30 max-h-56 w-44 overflow-y-auto rounded-[12px] p-1 shadow-xl"
                  style={{ border: '1px solid var(--hairline-strong)' }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setFilters((prev) => ({ ...prev, subcategory: 'all' }));
                      setOpenPopover(null);
                    }}
                    className="tv-nav-item flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[12.5px] font-medium cursor-pointer"
                    style={{ color: 'var(--label)' }}
                  >
                    <span>All Subcategories</span>
                    {filters.subcategory === 'all' && (
                      <Check
                        className="h-3.5 w-3.5"
                        style={{ color: 'var(--label)' }}
                      />
                    )}
                  </button>
                  {availableSubcategories.map((sub) => (
                    <button
                      key={sub}
                      type="button"
                      onClick={() => {
                        setFilters((prev) => ({ ...prev, subcategory: sub }));
                        setOpenPopover(null);
                      }}
                      className="tv-nav-item flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[12.5px] font-medium cursor-pointer"
                      style={{ color: 'var(--label)' }}
                    >
                      <span>{sub}</span>
                      {filters.subcategory === sub && (
                        <Check
                          className="h-3.5 w-3.5"
                          style={{ color: 'var(--label)' }}
                        />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Status / Section Dropdown */}
            <div className="relative">
              <button
                type="button"
                aria-expanded={openPopover === 'status'}
                onClick={() =>
                  setOpenPopover((p) => (p === 'status' ? null : 'status'))
                }
                className={pillClass(filters.statusName !== 'all')}
                style={pillStyle(filters.statusName !== 'all')}
              >
                <span>{currentStatusLabel}</span>
                <ChevronDown className="h-3 w-3 opacity-75" />
              </button>

              {openPopover === 'status' && (
                <div
                  className="tv-vibrancy-strong absolute top-9 left-0 z-30 max-h-60 w-48 overflow-y-auto rounded-[12px] p-1 shadow-xl"
                  style={{ border: '1px solid var(--hairline-strong)' }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setFilters((prev) => ({ ...prev, statusName: 'all' }));
                      setOpenPopover(null);
                    }}
                    className="tv-nav-item flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[12.5px] font-medium cursor-pointer"
                    style={{ color: 'var(--label)' }}
                  >
                    <span>All Statuses</span>
                    {filters.statusName === 'all' && (
                      <Check
                        className="h-3.5 w-3.5"
                        style={{ color: 'var(--label)' }}
                      />
                    )}
                  </button>
                  {availableStatuses.map((st) => (
                    <button
                      key={st.value}
                      type="button"
                      onClick={() => {
                        setFilters((prev) => ({
                          ...prev,
                          statusName: st.value,
                        }));
                        setOpenPopover(null);
                      }}
                      className="tv-nav-item flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[12.5px] font-medium cursor-pointer"
                      style={{ color: 'var(--label)' }}
                    >
                      <span className="truncate">{st.label}</span>
                      {filters.statusName === st.value && (
                        <Check
                          className="h-3.5 w-3.5 shrink-0"
                          style={{ color: 'var(--label)' }}
                        />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Rating Dropdown */}
            <div className="relative">
              <button
                type="button"
                aria-expanded={openPopover === 'rating'}
                onClick={() =>
                  setOpenPopover((p) => (p === 'rating' ? null : 'rating'))
                }
                className={pillClass(filters.rating !== 'all')}
                style={pillStyle(filters.rating !== 'all')}
              >
                <span>
                  {filters.rating === 'all' ? 'Rating' : filters.rating}
                </span>
                <ChevronDown className="h-3 w-3 opacity-75" />
              </button>

              {openPopover === 'rating' && (
                <div
                  className="tv-vibrancy-strong absolute top-9 left-0 z-30 max-h-60 w-40 overflow-y-auto rounded-[12px] p-1 shadow-xl"
                  style={{ border: '1px solid var(--hairline-strong)' }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setFilters((prev) => ({ ...prev, rating: 'all' }));
                      setOpenPopover(null);
                    }}
                    className="tv-nav-item flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[12.5px] font-medium cursor-pointer"
                    style={{ color: 'var(--label)' }}
                  >
                    <span>All Ratings</span>
                    {filters.rating === 'all' && (
                      <Check
                        className="h-3.5 w-3.5"
                        style={{ color: 'var(--label)' }}
                      />
                    )}
                  </button>
                  {[...RATING_TIERS].reverse().map((tier) => (
                    <button
                      key={tier}
                      type="button"
                      onClick={() => {
                        setFilters((prev) => ({
                          ...prev,
                          rating: tier as RatingTier,
                        }));
                        setOpenPopover(null);
                      }}
                      className="tv-nav-item flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[12.5px] font-medium cursor-pointer"
                      style={{ color: 'var(--label)' }}
                    >
                      <span>{tier}</span>
                      {filters.rating === tier && (
                        <Check
                          className="h-3.5 w-3.5"
                          style={{ color: 'var(--label)' }}
                        />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Labels Multi-Select Popover with Mini Search */}
            <div className="relative">
              <button
                type="button"
                aria-expanded={openPopover === 'labels'}
                onClick={() => {
                  setLabelSearch('');
                  setOpenPopover((p) => (p === 'labels' ? null : 'labels'));
                }}
                className={pillClass(filters.labels.length > 0)}
                style={pillStyle(filters.labels.length > 0)}
              >
                <span>
                  {filters.labels.length > 0
                    ? `Labels (${filters.labels.length})`
                    : 'Labels'}
                </span>
                <ChevronDown className="h-3 w-3 opacity-75" />
              </button>

              {openPopover === 'labels' && (
                <div
                  className="tv-vibrancy-strong absolute top-9 left-0 z-30 w-56 rounded-[12px] p-2 shadow-xl"
                  style={{ border: '1px solid var(--hairline-strong)' }}
                >
                  <input
                    type="text"
                    value={labelSearch}
                    onChange={(e) => setLabelSearch(e.target.value)}
                    placeholder="Filter labels…"
                    aria-label="Filter labels"
                    className="mb-1.5 h-7 w-full rounded-[8px] px-2.5 text-[12px] focus:outline-none"
                    style={{
                      backgroundColor: 'var(--cta-glass-bg)',
                      color: 'var(--label)',
                      border: '1px solid var(--hairline)',
                    }}
                  />
                  <div className="max-h-44 space-y-0.5 overflow-y-auto">
                    {filteredLabels.length > 0 ? (
                      filteredLabels.map((lbl) => {
                        const checked = filters.labels.includes(lbl);
                        return (
                          <button
                            key={lbl}
                            type="button"
                            onClick={() => toggleLabel(lbl)}
                            className="tv-nav-item flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12.5px] font-medium cursor-pointer"
                            style={{ color: 'var(--label)' }}
                          >
                            <span
                              className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px]"
                              style={{
                                backgroundColor: checked
                                  ? 'var(--cta-primary-bg)'
                                  : 'transparent',
                                border: checked
                                  ? '1px solid var(--cta-primary-bg)'
                                  : '1px solid var(--hairline-strong)',
                              }}
                            >
                              {checked && (
                                <Check
                                  className="h-3 w-3"
                                  style={{ color: 'var(--cta-primary-fg)' }}
                                />
                              )}
                            </span>
                            <span className="truncate">{lbl}</span>
                          </button>
                        );
                      })
                    ) : (
                      <p
                        className="px-2 py-2 text-[12px]"
                        style={{ color: 'var(--label-3)' }}
                      >
                        No matching labels
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right side: Sort + Clear Filters (only shown when active) */}
          <div className="flex items-center gap-2">
            {isFiltered && (
              <button
                type="button"
                onClick={resetFilters}
                className="text-[12px] font-semibold cursor-pointer whitespace-nowrap transition-opacity hover:opacity-75"
                style={{ color: 'var(--label)' }}
              >
                Clear Filters
              </button>
            )}

            <div className="relative">
              <button
                type="button"
                aria-expanded={openPopover === 'sort'}
                onClick={() =>
                  setOpenPopover((p) => (p === 'sort' ? null : 'sort'))
                }
                className={pillClass(false)}
                style={pillStyle(false)}
              >
                <span>Sort: {SORT_LABELS[filters.sort]}</span>
                <ChevronDown className="h-3 w-3 opacity-75" />
              </button>

              {openPopover === 'sort' && (
                <div
                  className="tv-vibrancy-strong absolute top-9 right-0 z-30 w-44 rounded-[12px] p-1 shadow-xl"
                  style={{ border: '1px solid var(--hairline-strong)' }}
                >
                  {(
                    [
                      { value: 'updated_desc', label: 'Recently Updated' },
                      { value: 'title_asc', label: 'Title A–Z' },
                      { value: 'rating_desc', label: 'Rating High–Low' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setFilters((prev) => ({ ...prev, sort: opt.value }));
                        setOpenPopover(null);
                      }}
                      className="tv-nav-item flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[12.5px] font-medium cursor-pointer"
                      style={{ color: 'var(--label)' }}
                    >
                      <span>{opt.label}</span>
                      {filters.sort === opt.value && (
                        <Check
                          className="h-3.5 w-3.5"
                          style={{ color: 'var(--label)' }}
                        />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Optional tiny active selected-label chips (max 3 + '+N') */}
        {filters.labels.length > 0 && (
          <div
            className="flex flex-wrap items-center gap-1.5 px-4 py-2 sm:px-5"
            style={{ borderBottom: '1px solid var(--hairline)' }}
          >
            {filters.labels.slice(0, 3).map((lbl) => (
              <button
                key={lbl}
                type="button"
                onClick={() => toggleLabel(lbl)}
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold cursor-pointer"
                style={{
                  backgroundColor: 'var(--active-pill-bg)',
                  color: 'var(--active-pill-fg)',
                  border: '1px solid var(--active-pill-border)',
                }}
              >
                <span>{lbl}</span>
                <X className="h-3 w-3" />
              </button>
            ))}
            {filters.labels.length > 3 && (
              <span
                className="tabular-nums text-[11px] font-semibold"
                style={{ color: 'var(--label-2)' }}
              >
                +{filters.labels.length - 3} more
              </span>
            )}
          </div>
        )}

        {/* Quick Command Palette Actions */}
        {(() => {
          const q = filters.query.trim().toLowerCase();
          const commands = [
            onAddEntry && {
              id: 'cmd-add',
              label: 'Add entry',
              keywords: 'add new entry create anime manga movie',
              icon: <Plus className="h-3.5 w-3.5" />,
              run: onAddEntry,
            },
            onOpenSettings && {
              id: 'cmd-settings',
              label: 'Go to Settings',
              keywords: 'settings preferences config',
              icon: <Settings className="h-3.5 w-3.5" />,
              run: onOpenSettings,
            },
            onToggleTheme && {
              id: 'cmd-theme',
              label: 'Toggle theme',
              keywords: 'theme dark light appearance mode',
              icon: <SunMoon className="h-3.5 w-3.5" />,
              run: onToggleTheme,
            },
            onOpenHomeCustomize && {
              id: 'cmd-customize',
              label: 'Customize Home',
              keywords: 'customize home layout rails hero',
              icon: <LayoutGrid className="h-3.5 w-3.5" />,
              run: onOpenHomeCustomize,
            },
            onRunBackup && {
              id: 'cmd-backup',
              label: 'Backup now',
              keywords: 'backup snapshot vacuum export',
              icon: <HardDrive className="h-3.5 w-3.5" />,
              run: onRunBackup,
            },
          ].filter(Boolean) as Array<{
            id: string;
            label: string;
            keywords: string;
            icon: React.ReactNode;
            run: () => void;
          }>;

          const matched = q
            ? commands.filter(
                (c) =>
                  c.label.toLowerCase().includes(q) || c.keywords.includes(q)
              )
            : commands;

          if (matched.length === 0) return null;
          return (
            <div
              className="flex flex-wrap items-center gap-1.5 border-b px-4 py-2"
              style={{ borderColor: 'var(--hairline)' }}
            >
              {matched.map((cmd) => (
                <button
                  key={cmd.id}
                  type="button"
                  onClick={() => {
                    onClose();
                    cmd.run();
                  }}
                  className="tv-btn-glass inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-semibold cursor-pointer"
                >
                  {cmd.icon}
                  <span>{cmd.label}</span>
                </button>
              ))}
            </div>
          );
        })()}

        {/* 3. Scrollable Live Results List (max-h-[55vh]) */}
        <div
          ref={listRef}
          data-testid="spotlight-results"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 sm:max-h-[55dvh] sm:flex-none"
          onTouchStart={() => inputRef.current?.blur()}
          onTouchMove={() => inputRef.current?.blur()}
        >
          {results.length > 0 ? (
            <div role="listbox" aria-label="Search results" className="space-y-0.5">
              {results.map((entry, idx) => {
                const effId = getEffectiveSectionId(entry, state.sections);
                const section = sectionById.get(effId);
                const progress = formatCardProgress(entry, state.sections);
                const isSelected = idx === activeIndex;

                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-spotlight-idx={idx}
                    data-testid={`spotlight-row-${entry.id}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      onClose();
                      onOpenEntry(entry.id);
                    }}
                    className="flex min-h-[56px] w-full items-center gap-3 rounded-[12px] px-2.5 py-1.5 text-left transition-colors cursor-pointer sm:gap-3.5 sm:py-0"
                    style={{
                      backgroundColor: isSelected
                        ? 'var(--spotlight-row-hover)'
                        : 'transparent',
                    }}
                  >
                    {/* 96x54px rounded-[8px] cover thumbnail */}
                    <div
                      className="h-[52px] w-9 shrink-0 overflow-hidden rounded-[8px] sm:h-[54px] sm:w-[96px]"
                      style={{
                        backgroundColor: 'var(--surface-2)',
                        boxShadow: '0 0 0 1px var(--hairline)',
                      }}
                    >
                      <CoverArt entry={entry} monogramSize="sm" eager />
                    </div>

                    {/* Title + Plain Monochrome Metadata */}
                    <div className="min-w-0 flex-1">
                      <p
                        className="truncate text-[14.5px] font-semibold"
                        style={{ color: 'var(--label)' }}
                      >
                        {entry.title}
                      </p>
                      <div
                        className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] font-medium"
                        style={{ color: 'var(--label-2)' }}
                      >
                        <span className="uppercase tracking-[0.04em] text-[11px] font-semibold">
                          {CATEGORY_LABELS[entry.category].name}
                        </span>
                        {section && (
                          <StatusBadge
                            label={formatSectionName(section.name)}
                            isRewatch={entry.isRewatch}
                            size="xs"
                          />
                        )}
                        {progress && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">{progress}</span>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Rating Capsule (hidden when Unrated) + Right Chevron */}
                    <div className="hidden shrink-0 items-center gap-2 sm:flex">
                      {entry.rating && entry.rating !== 'Unrated' && (
                        <span className="tv-capsule rounded-md px-2 py-1">
                          {entry.rating}
                        </span>
                      )}
                      <ChevronRight
                        className="h-4 w-4"
                        style={{ color: 'var(--label-3)' }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="py-12 text-center">
              <p
                className="text-[14.5px] font-semibold"
                style={{ color: 'var(--label)' }}
              >
                No matching entries
              </p>
              <p
                className="mt-1 text-[12.5px]"
                style={{ color: 'var(--label-2)' }}
              >
                Try another keyword or clear your active filters.
              </p>
            </div>
          )}
        </div>

        {/* Quiet keyboard shortcut footer */}
        <div
          className="hidden items-center justify-between px-4 py-2 text-[11px] sm:flex"
          style={{
            borderTop: '1px solid var(--hairline)',
            color: 'var(--label-3)',
          }}
        >
          <span className="tabular-nums">
            {results.length} {results.length === 1 ? 'result' : 'results'}
          </span>
          <div className="flex items-center gap-3">
            <span>↑↓ Navigate</span>
            <span>↵ Open</span>
            <span>ESC Dismiss</span>
          </div>
        </div>
      </div>
    </div>
  );
}
