import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Columns3,
  GripVertical,
  ImageOff,
  LayoutGrid,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  formatSectionName,
  getCategorySections,
  getEffectiveSectionId,
  getQuickStatusSectionId,
  sortEntries,
} from '../services/storage';
import {
  CATEGORY_LABELS,
  RATING_TIERS,
  type CategorySection,
  type HiggsWatchState,
  type MainCategory,
  type MediaEntry,
  type QuickStatusSlot,
  type RatingTier,
  type ResolvedTheme,
  type SortMode,
} from '../types/media';
import {
  hasJellyfinSource,
  hasSuwayomiSource,
  hasYouTubeSource,
  matchesSourceAvailability,
  type SourceAvailabilityFilter,
} from '../utils/playback';
import { SectionIcon } from './AppleIcons';
import { HeroBanner } from './HeroBanner';
import { KanbanBoard } from './KanbanBoard';
import { MediaCard } from './MediaCard';
import { MonochromeSelect } from './MonochromeSelect';

type ViewMode = 'list' | 'kanban';

interface StoredSectionChoice {
  slot?: QuickStatusSlot | 'custom' | 'all';
  customIds?: string[];
}

interface ResolvedCategoryTab {
  slot: QuickStatusSlot | 'custom' | 'all';
  customIds: string[];
}

function readStoredSectionChoice(category: MainCategory): StoredSectionChoice | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(`higgswatch_last_section_${category}`);
    if (!raw) return null;
    return JSON.parse(raw) as StoredSectionChoice;
  } catch {
    return null;
  }
}

export function resolveInitialCategoryTab(
  category: MainCategory,
  sections: CategorySection[],
  categoryEntries: MediaEntry[],
  stored: StoredSectionChoice | null
): ResolvedCategoryTab {
  const defaultSlot: QuickStatusSlot = category === 'movie' ? 'to_watch' : 'watching';
  const preferredOrder: QuickStatusSlot[] =
    category === 'movie'
      ? ['to_watch', 'watching', 'rewatch']
      : ['watching', 'to_watch', 'rewatch'];

  const quickIds: Record<QuickStatusSlot, string | null> = {
    to_watch: getQuickStatusSectionId(sections, category, 'to_watch'),
    watching: getQuickStatusSectionId(sections, category, 'watching'),
    rewatch: getQuickStatusSectionId(sections, category, 'rewatch'),
  };

  const validSectionIds = new Set(sections.map((s) => s.id));
  const rawCounts = new Map<string, number>();
  for (const entry of categoryEntries) {
    const eff = getEffectiveSectionId(entry, sections);
    rawCounts.set(eff, (rawCounts.get(eff) ?? 0) + 1);
  }

  const selectionHasEntries = (
    slot: QuickStatusSlot | 'custom' | 'all',
    customIds: string[]
  ): boolean => {
    if (slot === 'all') return categoryEntries.length > 0;
    if (slot === 'custom') {
      if (customIds.length === 0) return categoryEntries.length > 0;
      return customIds.some((id) => validSectionIds.has(id) && (rawCounts.get(id) ?? 0) > 0);
    }
    const secId = quickIds[slot];
    return Boolean(secId && (rawCounts.get(secId) ?? 0) > 0);
  };

  if (stored?.slot) {
    const customIds = Array.isArray(stored.customIds)
      ? stored.customIds.filter((id) => validSectionIds.has(id))
      : [];
    const validCustom = stored.slot !== 'custom' || customIds.length > 0;
    if (validCustom && (categoryEntries.length === 0 || selectionHasEntries(stored.slot, customIds))) {
      return { slot: stored.slot, customIds };
    }
  }

  if (categoryEntries.length === 0) {
    return { slot: defaultSlot, customIds: [] };
  }

  const firstNonEmptyQuick = preferredOrder.find((slot) => selectionHasEntries(slot, []));
  if (firstNonEmptyQuick) {
    return { slot: firstNonEmptyQuick, customIds: [] };
  }

  const firstNonEmptyOther = sections.find((s) => (rawCounts.get(s.id) ?? 0) > 0);
  if (firstNonEmptyOther) {
    return { slot: 'custom', customIds: [firstNonEmptyOther.id] };
  }

  return { slot: defaultSlot, customIds: [] };
}

function readStoredViewMode(category: MainCategory): ViewMode {
  if (typeof window === 'undefined') return 'list';
  try {
    const val = window.localStorage.getItem(`higgswatch_view_mode_${category}`);
    return val === 'kanban' ? 'kanban' : 'list';
  } catch {
    return 'list';
  }
}

interface CategoryViewProps {
  category: MainCategory;
  state: HiggsWatchState;
  resolvedTheme: ResolvedTheme;
  filterRailOpen: boolean;
  onCloseFilterRail?: () => void;
  viewMode?: ViewMode;
  onViewModeChange?: (mode: ViewMode) => void;
  onOpenEntry: (entryId: string) => void;
  onQuickIncrement?: (entryId: string) => void;
  onMoveEntryToSection: (entryId: string, targetSectionId: string) => void;
  onReorderColumn: (
    category: MainCategory,
    sectionId: string,
    isRewatch: boolean,
    orderedIds: string[]
  ) => void;
  onReorderSections: (category: MainCategory, orderedIds: string[]) => void;
  onOpenAddForCategory: (category: MainCategory) => void;
  onOpenSectionManager: (category: MainCategory) => void;
}

export function CategoryView({
  category,
  state,
  resolvedTheme,
  filterRailOpen,
  onCloseFilterRail,
  viewMode: controlledViewMode,
  onViewModeChange,
  onOpenEntry,
  onQuickIncrement,
  onMoveEntryToSection,
  onReorderColumn,
  onReorderSections,
  onOpenAddForCategory,
  onOpenSectionManager,
}: CategoryViewProps) {
  const sections = useMemo(
    () => getCategorySections(state, category),
    [state, category]
  );

  const categoryEntries = useMemo(
    () => state.entries.filter((e) => e.category === category),
    [state.entries, category]
  );

  // Preferred default tab per category (falls back to first non-empty tab when count == 0)
  const defaultQuickSlot: QuickStatusSlot =
    category === 'movie' ? 'to_watch' : 'watching';

  const initialTab = useMemo(
    () =>
      resolveInitialCategoryTab(
        category,
        sections,
        categoryEntries,
        readStoredSectionChoice(category)
      ),
    // Computed synchronously for initial render (component is keyed by category).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [category]
  );

  const [quickSlot, setQuickSlot] = useState<QuickStatusSlot | 'custom' | 'all'>(
    () => initialTab.slot
  );
  const [userSelectedSlot, setUserSelectedSlot] = useState(false);
  const [selectedCustomSectionIds, setSelectedCustomSectionIds] = useState<string[]>(
    () => initialTab.customIds
  );
  const [otherSectionsExpanded, setOtherSectionsExpanded] = useState(false);
  const didResolveWithEntriesRef = useRef(categoryEntries.length > 0);

  const persistSectionChoice = (
    slot: QuickStatusSlot | 'custom' | 'all',
    customIds: string[] = []
  ) => {
    try {
      window.localStorage.setItem(
        `higgswatch_last_section_${category}`,
        JSON.stringify({ slot, customIds })
      );
    } catch {
      // ignore storage errors
    }
  };

  const [selectedSubcategory, setSelectedSubcategory] = useState<string>('all');
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);
  const [selectedRating, setSelectedRating] = useState<RatingTier | 'all'>('all');
  const [sourceFilter, setSourceFilter] = useState<SourceAvailabilityFilter>('all');
  const [localMangaOnly, setLocalMangaOnly] = useState(false);
  const [kanbanMissingCoverOnly, setKanbanMissingCoverOnly] = useState(false);
  const [internalViewMode, setInternalViewMode] = useState<ViewMode>(() =>
    readStoredViewMode(category)
  );
  const viewMode = controlledViewMode ?? internalViewMode;

  const [sortMode, setSortMode] = useState<SortMode>(() =>
    (controlledViewMode ?? readStoredViewMode(category)) === 'kanban'
      ? 'manual'
      : 'updated_desc'
  );

  // Drag state
  const [draggingEntryId, setDraggingEntryId] = useState<string | null>(null);
  const [dragOverSectionId, setDragOverSectionId] = useState<string | null>(null);
  const [draggingSectionId, setDraggingSectionId] = useState<string | null>(null);

  // If mounted before server hydration populated entries, resolve the initial tab once entries arrive.
  useEffect(() => {
    if (didResolveWithEntriesRef.current || userSelectedSlot || categoryEntries.length === 0) {
      return;
    }
    didResolveWithEntriesRef.current = true;
    const resolved = resolveInitialCategoryTab(
      category,
      sections,
      categoryEntries,
      readStoredSectionChoice(category)
    );
    setQuickSlot(resolved.slot);
    setSelectedCustomSectionIds(resolved.customIds);
  }, [category, sections, categoryEntries, userSelectedSlot]);

  const handleSetViewMode = (mode: ViewMode) => {
    if (onViewModeChange) {
      onViewModeChange(mode);
    } else {
      setInternalViewMode(mode);
      try {
        window.localStorage.setItem(`higgswatch_view_mode_${category}`, mode);
      } catch {
        // ignore storage errors
      }
    }
  };

  const bannerEntries = useMemo(
    () => sortEntries(categoryEntries.filter((e) => e.isBanner), 'updated_desc'),
    [categoryEntries]
  );

  const availableLabels = useMemo(() => {
    const set = new Set<string>();
    for (const e of categoryEntries) {
      for (const lbl of e.labels) set.add(lbl);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [categoryEntries]);

  const subcategories = state.subcategories[category] ?? [];

  const quickSectionIds = useMemo(
    () => ({
      to_watch: getQuickStatusSectionId(sections, category, 'to_watch'),
      watching: getQuickStatusSectionId(sections, category, 'watching'),
      rewatch: getQuickStatusSectionId(sections, category, 'rewatch'),
    }),
    [sections, category]
  );

  const otherSections = useMemo(() => {
    const quickSet = new Set(
      Object.values(quickSectionIds).filter(Boolean) as string[]
    );
    return sections.filter((s) => !quickSet.has(s.id));
  }, [sections, quickSectionIds]);

  const visibleSections: CategorySection[] = useMemo(() => {
    if (quickSlot === 'all') return sections;
    if (quickSlot === 'custom') {
      if (selectedCustomSectionIds.length === 0) return sections;
      const set = new Set(selectedCustomSectionIds);
      return sections.filter((s) => set.has(s.id));
    }
    const targetId = quickSectionIds[quickSlot];
    if (!targetId) return sections;
    return sections.filter((s) => s.id === targetId);
  }, [quickSlot, selectedCustomSectionIds, sections, quickSectionIds]);

  const supportsSourceFilter = category === 'anime' || category === 'movie';
  const supportsLocalMangaFilter = category === 'manga';

  const baseFilteredEntries = useMemo(() => {
    return categoryEntries.filter((entry) => {
      if (
        selectedSubcategory !== 'all' &&
        entry.subcategory !== selectedSubcategory
      ) {
        return false;
      }
      if (selectedRating !== 'all' && entry.rating !== selectedRating) {
        return false;
      }
      if (selectedLabels.length > 0) {
        const hasAll = selectedLabels.every((lbl) =>
          entry.labels.includes(lbl)
        );
        if (!hasAll) return false;
      }
      return true;
    });
  }, [
    categoryEntries,
    selectedSubcategory,
    selectedRating,
    selectedLabels,
  ]);

  const filteredEntries = useMemo(() => {
    let list = baseFilteredEntries;
    if (supportsSourceFilter && sourceFilter !== 'all') {
      list = list.filter((entry) =>
        matchesSourceAvailability(entry, sourceFilter)
      );
    }
    if (supportsLocalMangaFilter && localMangaOnly) {
      list = list.filter((entry) => hasSuwayomiSource(entry));
    }
    return sortEntries(list, sortMode);
  }, [
    baseFilteredEntries,
    supportsSourceFilter,
    sourceFilter,
    supportsLocalMangaFilter,
    localMangaOnly,
    sortMode,
  ]);

  const localMangaCount = useMemo(() => {
    if (!supportsLocalMangaFilter) return 0;
    const visibleSectionIdSet =
      viewMode === 'list' ? new Set(visibleSections.map((s) => s.id)) : null;
    let count = 0;
    for (const entry of baseFilteredEntries) {
      if (visibleSectionIdSet) {
        const eff = getEffectiveSectionId(entry, sections);
        if (!visibleSectionIdSet.has(eff)) continue;
      }
      if (hasSuwayomiSource(entry)) count += 1;
    }
    return count;
  }, [supportsLocalMangaFilter, viewMode, visibleSections, baseFilteredEntries, sections]);

  const sourceCounts = useMemo(() => {
    const counts: Record<SourceAvailabilityFilter, number> = {
      all: 0,
      jellyfin: 0,
      youtube: 0,
      neither: 0,
    };
    if (!supportsSourceFilter) return counts;
    const visibleSectionIdSet =
      viewMode === 'list' ? new Set(visibleSections.map((s) => s.id)) : null;
    for (const entry of baseFilteredEntries) {
      if (visibleSectionIdSet) {
        const eff = getEffectiveSectionId(entry, sections);
        if (!visibleSectionIdSet.has(eff)) continue;
      }
      counts.all += 1;
      const jf = hasJellyfinSource(entry);
      const yt = hasYouTubeSource(entry);
      if (jf) counts.jellyfin += 1;
      else if (yt) counts.youtube += 1;
      else counts.neither += 1;
    }
    return counts;
  }, [supportsSourceFilter, viewMode, visibleSections, baseFilteredEntries, sections]);

  const kanbanMissingCoverCount = useMemo(
    () => filteredEntries.filter((e) => !e.coverUrl || !e.coverUrl.trim()).length,
    [filteredEntries]
  );

  const sectionCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of filteredEntries) {
      const eff = getEffectiveSectionId(entry, sections);
      map.set(eff, (map.get(eff) ?? 0) + 1);
    }
    return map;
  }, [filteredEntries, sections]);

  const toggleLabel = (lbl: string) => {
    setSelectedLabels((prev) =>
      prev.includes(lbl) ? prev.filter((l) => l !== lbl) : [...prev, lbl]
    );
  };

  const toggleOtherSection = (sectionId: string) => {
    setQuickSlot('custom');
    setSelectedCustomSectionIds((prev) =>
      prev.includes(sectionId)
        ? prev.filter((id) => id !== sectionId)
        : [...prev, sectionId]
    );
  };

  const hasSecondaryFilters =
    selectedSubcategory !== 'all' ||
    selectedRating !== 'all' ||
    selectedLabels.length > 0 ||
    (supportsSourceFilter && sourceFilter !== 'all') ||
    (supportsLocalMangaFilter && localMangaOnly);

  // Close filter popover/drawer on Escape
  useEffect(() => {
    if (!filterRailOpen || !onCloseFilterRail) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseFilterRail();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [filterRailOpen, onCloseFilterRail]);

  const handleCardDragStart = (e: React.DragEvent, entryId: string) => {
    setDraggingEntryId(entryId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-higgswatch-entry', entryId);
  };

  const handleCardDragEnd = () => {
    setDraggingEntryId(null);
    setDragOverSectionId(null);
  };

  const handleDropOnSection = (e: React.DragEvent, targetSectionId: string) => {
    e.preventDefault();
    const entryId =
      draggingEntryId ||
      e.dataTransfer.getData('application/x-higgswatch-entry');
    const draggedSecId =
      draggingSectionId ||
      e.dataTransfer.getData('application/x-higgswatch-section');

    setDraggingEntryId(null);
    setDraggingSectionId(null);
    setDragOverSectionId(null);

    if (entryId) {
      onMoveEntryToSection(entryId, targetSectionId);
      return;
    }

    if (draggedSecId && draggedSecId !== targetSectionId) {
      const ids = sections.map((s) => s.id);
      const fromIdx = ids.indexOf(draggedSecId);
      const toIdx = ids.indexOf(targetSectionId);
      if (fromIdx !== -1 && toIdx !== -1) {
        ids.splice(fromIdx, 1);
        ids.splice(toIdx, 0, draggedSecId);
        onReorderSections(category, ids);
      }
    }
  };

  const catMeta = CATEGORY_LABELS[category];

  const quickTabs: ReadonlyArray<{
    slot: QuickStatusSlot;
    label: string;
    sectionId: string | null;
  }> = [
    {
      slot: 'to_watch',
      label: catMeta.quickToWatch,
      sectionId: quickSectionIds.to_watch,
    },
    {
      slot: 'watching',
      label: catMeta.quickWatching,
      sectionId: quickSectionIds.watching,
    },
    {
      slot: 'rewatch',
      label: catMeta.quickRewatch,
      sectionId: quickSectionIds.rewatch,
    },
  ];

  const isManga = category === 'manga';
  const gridColsClass = isManga
    ? 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 2xl:grid-cols-6'
    : 'grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5';

  return (
    <div
      data-testid={`category-view-${category}`}
      className={`flex flex-1 flex-col ${viewMode === 'kanban' ? 'pb-3' : 'pb-16'}`}
    >
      {/* Compact Category Hero Banner (hidden in Kanban view; full hero stays on Home) */}
      {viewMode !== 'kanban' && bannerEntries.length > 0 && (
        <HeroBanner
          entries={bannerEntries}
          sections={state.sections}
          resolvedTheme={resolvedTheme}
          compact
          onOpenEntry={onOpenEntry}
        />
      )}

      {/* Full-Width Apple TV Shelves (Filter opens as glass popover/sheet) */}
      <div className="flex w-full flex-1 flex-col px-4 pt-4 md:px-6 lg:px-8 lg:pt-5">
        <div className="min-w-0 flex-1 space-y-5">
          {/* Category Toolbar: Single Section Segmented Bar + Active Filter Chips + View Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2.5">
              {viewMode === 'list' && (
                <div
                  role="tablist"
                  aria-label={`${catMeta.plural} section filter`}
                  className="relative inline-flex max-w-full flex-nowrap items-center gap-0.5 rounded-full p-1"
                  style={{
                    backgroundColor: 'var(--seg-track)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                >
                  {quickTabs.map((tab) => {
                    const active = quickSlot === tab.slot;
                    const count = tab.sectionId
                      ? sectionCountMap.get(tab.sectionId) ?? 0
                      : 0;
                    return (
                      <button
                        key={tab.slot}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => {
                          setUserSelectedSlot(true);
                          setQuickSlot(tab.slot);
                          setSelectedCustomSectionIds([]);
                          setOtherSectionsExpanded(false);
                          persistSectionChoice(tab.slot);
                        }}
                        className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1.5 text-[12px] font-semibold transition-all duration-200 cursor-pointer whitespace-nowrap sm:gap-1.5 sm:px-3.5 sm:text-[13px]"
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
                          className="tabular-nums text-[11px] sm:text-[11.5px]"
                          style={{ opacity: active ? 0.65 : 0.7 }}
                        >
                          {count}
                        </span>
                      </button>
                    );
                  })}

                  {/* Overflow More / All Sections Popover inside the single section bar */}
                  {otherSections.length > 0 && (
                    <div className="relative shrink-0">
                      <button
                        type="button"
                        aria-expanded={otherSectionsExpanded}
                        aria-label="More sections"
                        onClick={() => setOtherSectionsExpanded((v) => !v)}
                        className="inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[12px] font-semibold transition-all duration-200 cursor-pointer whitespace-nowrap sm:px-3 sm:text-[13px]"
                        style={{
                          backgroundColor:
                            quickSlot === 'custom' || quickSlot === 'all'
                              ? 'var(--seg-thumb)'
                              : 'transparent',
                          color:
                            quickSlot === 'custom' || quickSlot === 'all'
                              ? 'var(--seg-thumb-fg)'
                              : 'var(--seg-inactive-fg)',
                          boxShadow:
                            quickSlot === 'custom' || quickSlot === 'all'
                              ? 'var(--seg-thumb-shadow)'
                              : 'none',
                        }}
                      >
                        <span className="max-w-[78px] truncate sm:max-w-[130px]">
                          {quickSlot === 'all'
                            ? 'All'
                            : quickSlot === 'custom' &&
                              selectedCustomSectionIds.length === 1
                            ? (() => {
                                const found = sections.find(
                                  (s) => s.id === selectedCustomSectionIds[0]
                                );
                                return found ? formatSectionName(found.name) : 'More';
                              })()
                            : 'More'}
                        </span>
                        <ChevronDown
                          className={`h-3.5 w-3.5 shrink-0 transition-transform ${
                            otherSectionsExpanded ? 'rotate-180' : ''
                          }`}
                        />
                      </button>

                      {otherSectionsExpanded && (
                        <>
                          <button
                            type="button"
                            aria-label="Close sections menu"
                            onClick={() => setOtherSectionsExpanded(false)}
                            className="fixed inset-0 z-30 cursor-default"
                          />
                          <div
                            className="tv-vibrancy-strong animate-tv-fade absolute top-11 right-0 z-40 w-52 space-y-0.5 rounded-[16px] p-1.5 sm:right-auto sm:left-0"
                            style={{ border: '1px solid var(--hairline-strong)' }}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setUserSelectedSlot(true);
                                setQuickSlot('all');
                                setSelectedCustomSectionIds([]);
                                setOtherSectionsExpanded(false);
                                persistSectionChoice('all');
                              }}
                              className="flex w-full items-center justify-between rounded-[10px] px-2.5 py-2 text-[12.5px] font-semibold transition-colors cursor-pointer"
                              style={{
                                backgroundColor:
                                  quickSlot === 'all'
                                    ? 'var(--sidebar-active-bg)'
                                    : 'transparent',
                                color:
                                  quickSlot === 'all'
                                    ? 'var(--label)'
                                    : 'var(--label-2)',
                              }}
                            >
                              <span>All Sections</span>
                              <span className="tabular-nums text-[11px] opacity-70">
                                {filteredEntries.length}
                              </span>
                            </button>
                            {otherSections.map((sec) => {
                              const active =
                                quickSlot === 'custom' &&
                                selectedCustomSectionIds.includes(sec.id);
                              const count = sectionCountMap.get(sec.id) ?? 0;
                              return (
                                <button
                                  key={sec.id}
                                  type="button"
                                  onClick={() => {
                                    setUserSelectedSlot(true);
                                    setQuickSlot('custom');
                                    setSelectedCustomSectionIds([sec.id]);
                                    setOtherSectionsExpanded(false);
                                    persistSectionChoice('custom', [sec.id]);
                                  }}
                                  className="flex w-full items-center justify-between rounded-[10px] px-2.5 py-2 text-[12.5px] font-medium transition-colors cursor-pointer"
                                  style={{
                                    backgroundColor: active
                                      ? 'var(--sidebar-active-bg)'
                                      : 'transparent',
                                    color: active
                                      ? 'var(--label)'
                                      : 'var(--label-2)',
                                  }}
                                >
                                  <span className="flex min-w-0 items-center gap-2">
                                    <SectionIcon
                                      icon={sec.icon}
                                      className="h-3.5 w-3.5 shrink-0"
                                    />
                                    <span className="truncate">
                                      {formatSectionName(sec.name)}
                                    </span>
                                  </span>
                                  <span className="tabular-nums text-[11px] opacity-70">
                                    {count}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}

              {supportsSourceFilter && (
                <div
                  role="group"
                  aria-label="Availability source filter"
                  data-testid="source-filter-bar"
                  className="inline-flex max-w-full flex-nowrap items-center gap-0.5 rounded-full p-1"
                  style={{
                    backgroundColor: 'var(--seg-track)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                >
                  {(
                    [
                      { value: 'all', label: 'All' },
                      { value: 'jellyfin', label: 'Jellyfin' },
                      { value: 'youtube', label: 'YouTube' },
                      { value: 'neither', label: 'Neither' },
                    ] as const
                  ).map((opt) => {
                    const active = sourceFilter === opt.value;
                    const count = sourceCounts[opt.value];
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        data-testid={`source-filter-${opt.value}`}
                        aria-pressed={active}
                        onClick={() => setSourceFilter(opt.value)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1.5 text-[12px] font-semibold transition-all duration-200 cursor-pointer whitespace-nowrap sm:gap-1.5 sm:px-3 sm:text-[12.5px]"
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
                        <span>{opt.label}</span>
                        {opt.value !== 'all' && (
                          <span
                            className="tabular-nums text-[11px]"
                            style={{ opacity: active ? 0.65 : 0.7 }}
                          >
                            {count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {supportsLocalMangaFilter && (
                <button
                  type="button"
                  data-testid="manga-local-only-toggle"
                  aria-pressed={localMangaOnly}
                  onClick={() => setLocalMangaOnly((v) => !v)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold transition-all cursor-pointer whitespace-nowrap"
                  style={{
                    backgroundColor: localMangaOnly
                      ? 'var(--cta-primary-bg)'
                      : 'var(--surface-2)',
                    color: localMangaOnly
                      ? 'var(--cta-primary-fg)'
                      : 'var(--label-2)',
                    boxShadow: localMangaOnly
                      ? 'none'
                      : 'inset 0 0 0 1px var(--hairline)',
                  }}
                >
                  <span>Local only</span>
                  <span className="tabular-nums opacity-75">
                    {localMangaCount}
                  </span>
                </button>
              )}

              {viewMode === 'kanban' && (
                <button
                  type="button"
                  data-testid="kanban-missing-cover-toggle"
                  aria-pressed={kanbanMissingCoverOnly}
                  onClick={() => setKanbanMissingCoverOnly((v) => !v)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold transition-all cursor-pointer whitespace-nowrap"
                  style={{
                    backgroundColor: kanbanMissingCoverOnly
                      ? 'var(--cta-primary-bg)'
                      : 'var(--surface-2)',
                    color: kanbanMissingCoverOnly
                      ? 'var(--cta-primary-fg)'
                      : 'var(--label-2)',
                    boxShadow: kanbanMissingCoverOnly
                      ? 'none'
                      : 'inset 0 0 0 1px var(--hairline)',
                  }}
                >
                  <ImageOff className="h-3.5 w-3.5" />
                  <span>Missing cover</span>
                  <span className="tabular-nums opacity-75">
                    {kanbanMissingCoverCount}
                  </span>
                </button>
              )}

              {/* Active secondary filter chips inline when applied */}
              {selectedSubcategory !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSelectedSubcategory('all')}
                  className="tv-capsule inline-flex items-center gap-1 rounded-full px-2.5 py-1 cursor-pointer"
                >
                  <span>{selectedSubcategory}</span>
                  <X className="h-3 w-3" />
                </button>
              )}

              {selectedRating !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSelectedRating('all')}
                  className="tv-capsule inline-flex items-center gap-1 rounded-full px-2.5 py-1 cursor-pointer"
                >
                  <span>{selectedRating}</span>
                  <X className="h-3 w-3" />
                </button>
              )}

              {selectedLabels.map((lbl) => (
                <button
                  key={lbl}
                  type="button"
                  onClick={() => toggleLabel(lbl)}
                  className="tv-capsule inline-flex items-center gap-1 rounded-full px-2.5 py-1 cursor-pointer"
                >
                  <span>{lbl}</span>
                  <X className="h-3 w-3" />
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              {supportsLocalMangaFilter && (
                <button
                  type="button"
                  data-testid="manga-local-only-toggle"
                  aria-pressed={localMangaOnly}
                  onClick={() => setLocalMangaOnly((v) => !v)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold transition-all cursor-pointer whitespace-nowrap"
                  style={{
                    backgroundColor: localMangaOnly
                      ? 'var(--cta-primary-bg)'
                      : 'var(--surface-2)',
                    color: localMangaOnly
                      ? 'var(--cta-primary-fg)'
                      : 'var(--label-2)',
                    boxShadow: localMangaOnly
                      ? 'none'
                      : 'inset 0 0 0 1px var(--hairline)',
                  }}
                >
                  <span>Local only</span>
                  <span className="tabular-nums opacity-75">
                    {localMangaCount}
                  </span>
                </button>
              )}

              {viewMode === 'kanban' && (
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="kanban-sort-select"
                    className="text-[12px] font-medium"
                    style={{ color: 'var(--label-2)' }}
                  >
                    Sort
                  </label>
                  <MonochromeSelect
                    id="kanban-sort-select"
                    testId="kanban-sort-select"
                    value={sortMode}
                    align="right"
                    buttonClassName="flex h-8 items-center justify-between gap-2 rounded-full pl-3 pr-7 text-[12px] font-semibold cursor-pointer whitespace-nowrap"
                    options={[
                      { value: 'manual', label: 'Manual Order' },
                      { value: 'updated_desc', label: 'Recently Updated' },
                      { value: 'title_asc', label: 'Title' },
                      { value: 'rating_desc', label: 'Rating' },
                    ]}
                    onChange={(val) => setSortMode(val as SortMode)}
                  />
                </div>
              )}

              {viewMode === 'list' && (quickSlot === 'all' || quickSlot === 'custom') ? (
                <button
                  type="button"
                  onClick={() => {
                    setUserSelectedSlot(true);
                    setQuickSlot(defaultQuickSlot);
                    setSelectedCustomSectionIds([]);
                  }}
                  className="text-[12.5px] font-semibold cursor-pointer transition-opacity hover:opacity-75"
                  style={{ color: 'var(--label)' }}
                >
                  Back to{' '}
                  {category === 'movie'
                    ? catMeta.quickToWatch
                    : catMeta.quickWatching}
                </button>
              ) : null}

              {/* Grid / Kanban View Toggle (persisted per category in localStorage) */}
              <div
                role="group"
                aria-label="View mode"
                data-testid="view-mode-toggle"
                className="inline-flex items-center gap-0.5 rounded-full p-0.5"
                style={{
                  backgroundColor: 'var(--seg-track)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
              >
                <button
                  type="button"
                  data-testid="view-mode-list"
                  aria-label="Grid view"
                  aria-pressed={viewMode === 'list'}
                  title="Grid view"
                  onClick={() => handleSetViewMode('list')}
                  className="flex h-10 w-11 items-center justify-center rounded-full transition-all cursor-pointer sm:h-8 sm:w-9"
                  style={{
                    backgroundColor:
                      viewMode === 'list' ? 'var(--seg-thumb)' : 'transparent',
                    color:
                      viewMode === 'list'
                        ? 'var(--seg-thumb-fg)'
                        : 'var(--seg-inactive-fg)',
                    boxShadow:
                      viewMode === 'list' ? 'var(--seg-thumb-shadow)' : 'none',
                  }}
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  data-testid="view-mode-kanban"
                  aria-label="Kanban board view"
                  aria-pressed={viewMode === 'kanban'}
                  title="Kanban board view"
                  onClick={() => handleSetViewMode('kanban')}
                  className="flex h-10 w-11 items-center justify-center rounded-full transition-all cursor-pointer sm:h-8 sm:w-9"
                  style={{
                    backgroundColor:
                      viewMode === 'kanban' ? 'var(--seg-thumb)' : 'transparent',
                    color:
                      viewMode === 'kanban'
                        ? 'var(--seg-thumb-fg)'
                        : 'var(--seg-inactive-fg)',
                    boxShadow:
                      viewMode === 'kanban' ? 'var(--seg-thumb-shadow)' : 'none',
                  }}
                >
                  <Columns3 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Kanban Board View */}
          {viewMode === 'kanban' ? (
            <KanbanBoard
              category={category}
              sections={sections}
              entries={filteredEntries}
              sortMode={sortMode}
              renderToolbar={false}
              missingCoverOnly={kanbanMissingCoverOnly}
              onToggleMissingCover={() => setKanbanMissingCoverOnly((v) => !v)}
              onChangeSort={setSortMode}
              onOpenEntry={onOpenEntry}
              onMoveEntryToSection={onMoveEntryToSection}
              onReorderColumn={onReorderColumn}
            />
          ) : (
            <>
          {/* Compact Frosted Drag-Drop Dock: revealed ONLY while dragging a card */}
          {draggingEntryId && (
            <div
              data-testid="drag-drop-dock"
              className="tv-vibrancy-strong animate-tv-fade rounded-[16px] px-4 py-3"
              style={{
                boxShadow: 'inset 0 0 0 1px var(--active-pill-border)',
              }}
            >
              <p
                className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em]"
                style={{ color: 'var(--label-2)' }}
              >
                Drop onto a section to move
              </p>
              <div className="flex flex-wrap gap-2">
                {sections.map((sec) => {
                  const isOver = dragOverSectionId === sec.id;
                  return (
                    <div
                      key={sec.id}
                      data-testid={`drop-chip-${sec.id}`}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOverSectionId(sec.id);
                      }}
                      onDragLeave={() =>
                        setDragOverSectionId((prev) =>
                          prev === sec.id ? null : prev
                        )
                      }
                      onDrop={(e) => handleDropOnSection(e, sec.id)}
                      className="inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[12.5px] font-semibold transition-all"
                      style={{
                        backgroundColor: isOver
                          ? 'var(--cta-primary-bg)'
                          : 'var(--surface-2)',
                        color: isOver ? 'var(--cta-primary-fg)' : 'var(--label)',
                        boxShadow: isOver
                          ? '0 0 0 2px var(--active-pill-border)'
                          : 'inset 0 0 0 1px var(--hairline)',
                      }}
                    >
                      <span
                        style={{
                          color: isOver
                            ? 'var(--cta-primary-fg)'
                            : 'var(--label-2)',
                        }}
                      >
                        <SectionIcon icon={sec.icon} className="h-3.5 w-3.5" />
                      </span>
                      <span>{formatSectionName(sec.name)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Clean Borderless Apple TV Shelves (Zero Trello dashed empty boxes) */}
          <div className="space-y-8">
            {visibleSections.map((section) => {
              const secEntries = filteredEntries.filter(
                (entry) => getEffectiveSectionId(entry, sections) === section.id
              );
              const isDropTarget = dragOverSectionId === section.id;
              const displayName = formatSectionName(section.name);

              return (
                <section
                  key={section.id}
                  data-testid={`section-shelf-${section.id}`}
                  aria-label={`${displayName} section`}
                  draggable={visibleSections.length > 1}
                  onDragStart={(e) => {
                    if (draggingEntryId) return;
                    setDraggingSectionId(section.id);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData(
                      'application/x-higgswatch-section',
                      section.id
                    );
                  }}
                  onDragEnd={() => {
                    setDraggingSectionId(null);
                    setDragOverSectionId(null);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverSectionId(section.id);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setDragOverSectionId((prev) =>
                        prev === section.id ? null : prev
                      );
                    }
                  }}
                  onDrop={(e) => handleDropOnSection(e, section.id)}
                  className="rounded-[16px] transition-all duration-200"
                  style={
                    isDropTarget
                      ? {
                          padding: '14px',
                          backgroundColor: 'var(--active-pill-bg)',
                          boxShadow: 'inset 0 0 0 1.5px var(--active-pill-border)',
                        }
                      : undefined
                  }
                >
                  <header className="mb-3.5 flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      {visibleSections.length > 1 && (
                        <GripVertical
                          aria-hidden="true"
                          className="h-4 w-4 shrink-0 cursor-grab opacity-40"
                          style={{ color: 'var(--label-2)' }}
                        />
                      )}
                      <span
                        className="shrink-0"
                        style={{ color: 'var(--label-2)' }}
                      >
                        <SectionIcon icon={section.icon} className="h-4 w-4" />
                      </span>
                      <h2
                        className="font-display truncate text-[19px] font-bold sm:text-[20px]"
                        style={{ color: 'var(--label)' }}
                      >
                        {displayName}
                      </h2>
                      <span
                        className="tabular-nums text-[13px] font-medium"
                        style={{ color: 'var(--label-3)' }}
                        data-testid={`section-count-${section.id}`}
                      >
                        {secEntries.length}
                      </span>
                    </div>
                  </header>

                  {secEntries.length > 0 ? (
                    <div className={`grid gap-4 ${gridColsClass}`}>
                      {secEntries.map((entry) => (
                        <MediaCard
                          key={entry.id}
                          entry={entry}
                          sections={state.sections}
                          hideSectionBadge
                          draggable
                          onOpen={onOpenEntry}
                          onQuickIncrement={onQuickIncrement}
                          onDragStart={handleCardDragStart}
                          onDragEnd={handleCardDragEnd}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="flex items-center justify-between py-4">
                      <p
                        className="text-[13.5px]"
                        style={{ color: 'var(--label-3)' }}
                      >
                        No entries in {displayName}
                      </p>
                      {categoryEntries.length === 0 ? (
                        <button
                          type="button"
                          onClick={() => onOpenAddForCategory(category)}
                          className="tv-btn-primary rounded-full px-4 py-1.5 text-[12.5px] font-semibold cursor-pointer"
                        >
                          Add {catMeta.name}
                        </button>
                      ) : supportsSourceFilter && sourceFilter !== 'all' ? (
                        <button
                          type="button"
                          onClick={() => setSourceFilter('all')}
                          className="tv-btn-glass rounded-full px-3.5 py-1.5 text-[12px] font-semibold cursor-pointer"
                        >
                          Show all sources
                        </button>
                      ) : null}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
            </>
          )}
        </div>

        {/* Glass Filter Popover (desktop) / Slide-Over Sheet (mobile) — zero permanent 230px rail */}
        {filterRailOpen && (
          <>
            <button
              type="button"
              aria-label="Close filters backdrop"
              onClick={() => onCloseFilterRail?.()}
              className="animate-tv-fade fixed inset-0 z-[65] backdrop-blur-[6px] lg:backdrop-blur-none"
              style={{ backgroundColor: 'var(--backdrop)' }}
            />
            <aside
              aria-label="Category filters"
              data-testid="category-filter-rail"
              className="tv-vibrancy-strong animate-tv-slide-right fixed inset-y-0 right-0 z-[70] flex w-[min(86vw,320px)] flex-col overflow-hidden border-l border-[var(--hairline-strong)] lg:inset-y-auto lg:top-16 lg:right-6 lg:max-h-[calc(100dvh-96px)] lg:w-[300px] lg:rounded-[20px] lg:border"
            >
              {/* Popover / Sheet Header */}
              <div
                className="flex shrink-0 items-center justify-between gap-3 px-4 py-3.5 pt-[max(14px,env(safe-area-inset-top))] lg:pt-3.5"
                style={{ borderBottom: '1px solid var(--hairline)' }}
              >
                <span
                  className="font-display text-[15px] font-bold"
                  style={{ color: 'var(--label)' }}
                >
                  Filters & Sort
                </span>
                <button
                  type="button"
                  aria-label="Close filters"
                  onClick={() => onCloseFilterRail?.()}
                  className="tv-btn-icon-glass flex h-8 w-8 items-center justify-center cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="tv-main-scroll flex-1 space-y-5 overflow-y-auto p-4 pb-[max(20px,env(safe-area-inset-bottom))] lg:pb-5">
              {/* Availability Filter (Anime & Movies) */}
              {supportsSourceFilter && (
                <div className="space-y-2">
                  <span
                    className="block text-[11px] font-semibold uppercase tracking-[0.06em]"
                    style={{ color: 'var(--label-3)' }}
                  >
                    Availability
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { value: 'all', label: 'All' },
                        { value: 'jellyfin', label: 'Jellyfin' },
                        { value: 'youtube', label: 'YouTube' },
                        { value: 'neither', label: 'Neither' },
                      ] as const
                    ).map((opt) => {
                      const active = sourceFilter === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setSourceFilter(opt.value)}
                          className="rounded-full px-2.5 py-1 text-[11.5px] font-medium cursor-pointer transition-colors"
                          style={{
                            backgroundColor: active
                              ? 'var(--cta-primary-bg)'
                              : 'var(--surface)',
                            color: active
                              ? 'var(--cta-primary-fg)'
                              : 'var(--label-2)',
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Local Filter (Manga) */}
              {supportsLocalMangaFilter && (
                <div className="space-y-2">
                  <span
                    className="block text-[11px] font-semibold uppercase tracking-[0.06em]"
                    style={{ color: 'var(--label-3)' }}
                  >
                    Availability
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setLocalMangaOnly(false)}
                      className="rounded-full px-2.5 py-1 text-[11.5px] font-medium cursor-pointer transition-colors"
                      style={{
                        backgroundColor: !localMangaOnly
                          ? 'var(--cta-primary-bg)'
                          : 'var(--surface)',
                        color: !localMangaOnly
                          ? 'var(--cta-primary-fg)'
                          : 'var(--label-2)',
                      }}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      onClick={() => setLocalMangaOnly(true)}
                      className="rounded-full px-2.5 py-1 text-[11.5px] font-medium cursor-pointer transition-colors"
                      style={{
                        backgroundColor: localMangaOnly
                          ? 'var(--cta-primary-bg)'
                          : 'var(--surface)',
                        color: localMangaOnly
                          ? 'var(--cta-primary-fg)'
                          : 'var(--label-2)',
                      }}
                    >
                      Local only
                    </button>
                  </div>
                </div>
              )}

              {/* Subcategory Filter */}
              <div
                className={`space-y-2 ${supportsSourceFilter || supportsLocalMangaFilter ? 'pt-4' : ''}`}
                style={
                  supportsSourceFilter || supportsLocalMangaFilter
                    ? { borderTop: '1px solid var(--hairline)' }
                    : undefined
                }
              >
                <span
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em]"
                  style={{ color: 'var(--label-3)' }}
                >
                  Subcategory
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSelectedSubcategory('all')}
                    className="rounded-full px-2.5 py-1 text-[11.5px] font-medium cursor-pointer transition-colors"
                    style={{
                      backgroundColor:
                        selectedSubcategory === 'all'
                          ? 'var(--cta-primary-bg)'
                          : 'var(--surface)',
                      color:
                        selectedSubcategory === 'all'
                          ? 'var(--cta-primary-fg)'
                          : 'var(--label-2)',
                    }}
                  >
                    All
                  </button>
                  {subcategories.map((sub) => {
                    const active = selectedSubcategory === sub;
                    return (
                      <button
                        key={sub}
                        type="button"
                        onClick={() =>
                          setSelectedSubcategory(active ? 'all' : sub)
                        }
                        className="rounded-full px-2.5 py-1 text-[11.5px] font-medium cursor-pointer transition-colors"
                        style={{
                          backgroundColor: active
                            ? 'var(--cta-primary-bg)'
                            : 'var(--surface)',
                          color: active
                            ? 'var(--cta-primary-fg)'
                            : 'var(--label-2)',
                        }}
                      >
                        {sub}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Rating Tier Filter */}
              <div
                className="space-y-2 pt-4"
                style={{ borderTop: '1px solid var(--hairline)' }}
              >
                <label
                  htmlFor="category-rating-filter"
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em]"
                  style={{ color: 'var(--label-3)' }}
                >
                  Rating
                </label>
                <MonochromeSelect
                  id="category-rating-filter"
                  variant="compact"
                  value={selectedRating}
                  buttonStyle={{
                    backgroundColor: 'var(--surface)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                  options={[
                    { value: 'all', label: 'All Ratings' },
                    ...[...RATING_TIERS].reverse().map((tier) => ({ value: tier, label: tier })),
                  ]}
                  onChange={(val) => setSelectedRating(val as RatingTier | 'all')}
                />
              </div>

              {/* Labels Multi-Select */}
              {availableLabels.length > 0 && (
                <div
                  className="space-y-2 pt-4"
                  style={{ borderTop: '1px solid var(--hairline)' }}
                >
                  <span
                    className="block text-[11px] font-semibold uppercase tracking-[0.06em]"
                    style={{ color: 'var(--label-3)' }}
                  >
                    Labels
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {availableLabels.map((lbl) => {
                      const active = selectedLabels.includes(lbl);
                      return (
                        <button
                          key={lbl}
                          type="button"
                          onClick={() => toggleLabel(lbl)}
                          className="rounded-md px-2 py-1 text-[11px] font-medium cursor-pointer transition-colors"
                          style={{
                            backgroundColor: active
                              ? 'var(--cta-primary-bg)'
                              : 'var(--surface)',
                            color: active
                              ? 'var(--cta-primary-fg)'
                              : 'var(--label-2)',
                          }}
                        >
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Sort Dropdown */}
              <div
                className="space-y-2 pt-4"
                style={{ borderTop: '1px solid var(--hairline)' }}
              >
                <label
                  htmlFor="category-sort-select"
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em]"
                  style={{ color: 'var(--label-3)' }}
                >
                  Sort By
                </label>
                <MonochromeSelect
                  id="category-sort-select"
                  variant="compact"
                  value={sortMode}
                  buttonStyle={{
                    backgroundColor: 'var(--surface)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                  options={[
                    { value: 'updated_desc', label: 'Recently Updated' },
                    { value: 'title_asc', label: 'Title A–Z' },
                    { value: 'rating_desc', label: 'Rating High–Low' },
                  ]}
                  onChange={(val) => setSortMode(val as SortMode)}
                />
              </div>

              {hasSecondaryFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedSubcategory('all');
                    setSelectedRating('all');
                    setSelectedLabels([]);
                    setSourceFilter('all');
                    setLocalMangaOnly(false);
                  }}
                  className="tv-btn-glass flex w-full items-center justify-center gap-1.5 rounded-full py-1.5 text-[12px] font-medium cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Reset filters</span>
                </button>
              )}

              {/* Mobile-only Manage Sections & Columns row (moved out of crowded mobile top bar) */}
              <div
                className="pt-4 lg:hidden"
                style={{ borderTop: '1px solid var(--hairline)' }}
              >
                <button
                  type="button"
                  onClick={() => {
                    onCloseFilterRail?.();
                    onOpenSectionManager(category);
                  }}
                  className="tv-btn-glass flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full px-4 text-[13px] font-semibold cursor-pointer"
                >
                  <Columns3 className="h-4 w-4" />
                  <span>Manage sections &amp; columns</span>
                </button>
              </div>
              </div>
            </aside>
          </>
        )}
      </div>
    </div>
  );
}
