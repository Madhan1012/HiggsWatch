import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CategoryView } from './components/CategoryView';
import { DetailView } from './components/DetailView';
import { EntryModal, type EntryFormPayload } from './components/EntryModal';
import { HomeView } from './components/HomeView';
import { SectionManagerModal } from './components/SectionManagerModal';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { SpotlightSearchModal } from './components/SpotlightSearchModal';
import { TopBar } from './components/TopBar';
import { useTheme } from './hooks/useTheme';
import {
  createId,
  deleteEntryFromState,
  deleteSectionWithReassignment,
  getCategorySections,
  moveEntryToSection,
  reorderCategorySections,
  storageService,
  toggleRelatedLink,
  updatePartCounter,
} from './services/storage';
import {
  CATEGORY_LABELS,
  type AppRoute,
  type HiggsWatchState,
  type IconKey,
  type MainCategory,
  type MediaEntry,
  type SwatchKey,
  type UserPreferences,
} from './types/media';

const SIDEBAR_PREF_KEY = 'higgswatch_sidebar_collapsed';
const USER_PREFS_KEY = 'higgswatch_user_prefs';

const DEFAULT_USER_PREFS: UserPreferences = {
  defaultHomeQuickSlot: 'watching',
  defaultCategoryFilterRailOpen: false,
};

function readUserPrefs(): UserPreferences {
  if (typeof window === 'undefined') return DEFAULT_USER_PREFS;
  try {
    const raw = localStorage.getItem(USER_PREFS_KEY);
    if (!raw) return DEFAULT_USER_PREFS;
    const parsed = JSON.parse(raw) as Partial<UserPreferences>;
    return {
      defaultHomeQuickSlot:
        parsed.defaultHomeQuickSlot === 'to_watch' ||
        parsed.defaultHomeQuickSlot === 'watching' ||
        parsed.defaultHomeQuickSlot === 'rewatch'
          ? parsed.defaultHomeQuickSlot
          : 'watching',
      defaultCategoryFilterRailOpen: Boolean(
        parsed.defaultCategoryFilterRailOpen
      ),
    };
  } catch {
    return DEFAULT_USER_PREFS;
  }
}

export default function App() {
  const { preference, resolved, setPreference } = useTheme();

  const [state, setState] = useState<HiggsWatchState>(() =>
    storageService.load()
  );
  const [route, setRoute] = useState<AppRoute>({ view: 'home' });

  const [userPrefs, setUserPrefs] = useState<UserPreferences>(() =>
    readUserPrefs()
  );

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_PREF_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // In-place Spotlight Search Overlay (NEVER navigates away from current page)
  const [spotlightOpen, setSpotlightOpen] = useState(false);

  // Right-side filter rail on Category pages
  const [categoryFilterOpen, setCategoryFilterOpen] = useState<boolean>(
    () => readUserPrefs().defaultCategoryFilterRailOpen
  );

  // Modals
  const [entryModal, setEntryModal] = useState<{
    open: boolean;
    mode: 'add' | 'edit';
    defaultCategory: MainCategory;
    editingEntryId: string | null;
  }>({
    open: false,
    mode: 'add',
    defaultCategory: 'anime',
    editingEntryId: null,
  });

  const [sectionManager, setSectionManager] = useState<{
    open: boolean;
    category: MainCategory;
  }>({ open: false, category: 'anime' });

  const mainScrollRef = useRef<HTMLElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
    }, 2400);
  }, []);

  useEffect(() => {
    storageService.save(state);
  }, [state]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_PREF_KEY, String(sidebarCollapsed));
    } catch {
      // ignore
    }
  }, [sidebarCollapsed]);

  const handleChangeUserPrefs = useCallback(
    (patch: Partial<UserPreferences>) => {
      setUserPrefs((prev) => {
        const next = { ...prev, ...patch };
        try {
          localStorage.setItem(USER_PREFS_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
      if (patch.defaultCategoryFilterRailOpen !== undefined) {
        setCategoryFilterOpen(patch.defaultCategoryFilterRailOpen);
      }
    },
    []
  );

  // Global keyboard shortcuts: Cmd/Ctrl+K or '/' opens in-place Spotlight Search overlay
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSpotlightOpen((open) => !open);
        return;
      }
      if (
        e.key === '/' &&
        !spotlightOpen &&
        !entryModal.open &&
        !sectionManager.open
      ) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          e.preventDefault();
          setSpotlightOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [spotlightOpen, entryModal.open, sectionManager.open]);

  const navigate = useCallback((next: AppRoute) => {
    setRoute(next);
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
  }, []);

  const openEntryDetail = useCallback(
    (entryId: string) => {
      const returnTo =
        route.view === 'home' || route.view === 'category'
          ? route
          : route.view === 'detail'
          ? route.returnTo
          : { view: 'home' as const };
      navigate({ view: 'detail', entryId, returnTo });
    },
    [route, navigate]
  );

  const activeEntry: MediaEntry | null = useMemo(() => {
    if (route.view !== 'detail') return null;
    return state.entries.find((e) => e.id === route.entryId) ?? null;
  }, [route, state.entries]);

  useEffect(() => {
    if (route.view === 'detail' && !activeEntry) {
      setRoute({ view: 'home' });
    }
  }, [route.view, activeEntry]);

  const counts = useMemo(
    () => ({
      home: state.entries.filter((e) => e.isHome).length,
      anime: state.entries.filter((e) => e.category === 'anime').length,
      manga: state.entries.filter((e) => e.category === 'manga').length,
      movie: state.entries.filter((e) => e.category === 'movie').length,
    }),
    [state.entries]
  );

  const hasHeroBanner = useMemo(() => {
    if (route.view === 'home') {
      return state.entries.some((e) => e.isBanner);
    }
    if (route.view === 'category') {
      return state.entries.some(
        (e) => e.category === route.category && e.isBanner
      );
    }
    return false;
  }, [route, state.entries]);

  // ============================================================
  // Entry Handlers
  // ============================================================

  const openAddModal = useCallback(
    (cat?: MainCategory) => {
      const fallbackCat: MainCategory =
        cat ??
        (route.view === 'category'
          ? route.category
          : activeEntry?.category ?? 'anime');
      setEntryModal({
        open: true,
        mode: 'add',
        defaultCategory: fallbackCat,
        editingEntryId: null,
      });
    },
    [route, activeEntry]
  );

  const openEditModal = useCallback((entry: MediaEntry) => {
    setEntryModal({
      open: true,
      mode: 'edit',
      defaultCategory: entry.category,
      editingEntryId: entry.id,
    });
  }, []);

  const handleSubmitEntryModal = useCallback(
    (payload: EntryFormPayload) => {
      const nowIso = new Date().toISOString();

      if (entryModal.mode === 'add') {
        const newId = createId('entry');
        const parts =
          payload.category === 'movie'
            ? []
            : [
                {
                  id: createId('part'),
                  label:
                    payload.initialPart?.label ||
                    (payload.category === 'anime' ? 'Season 1' : 'Main Story'),
                  current: payload.initialPart?.current ?? 0,
                  total: payload.initialPart?.total ?? null,
                  order: 0,
                },
              ];

        const created: MediaEntry = {
          id: newId,
          title: payload.title,
          category: payload.category,
          subcategory: payload.subcategory,
          sectionId: payload.sectionId,
          isHome: payload.isHome,
          isBanner: payload.isBanner,
          isRewatch: payload.isRewatch,
          labels: payload.labels,
          rating: payload.rating,
          coverUrl: payload.coverUrl,
          streamUrl: payload.streamUrl,
          parts,
          relatedIds: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        setState((prev) => ({
          ...prev,
          entries: [created, ...prev.entries],
        }));
        setEntryModal((prev) => ({ ...prev, open: false }));
        showNotice(`Added “${created.title}”`);
        return;
      }

      if (!entryModal.editingEntryId) return;
      const editId = entryModal.editingEntryId;

      setState((prev) => ({
        ...prev,
        entries: prev.entries.map((e) => {
          if (e.id !== editId) return e;
          const nextParts =
            payload.category === 'movie'
              ? []
              : e.parts.length > 0
              ? e.parts
              : [
                  {
                    id: createId('part'),
                    label:
                      payload.category === 'anime' ? 'Season 1' : 'Main Story',
                    current: 0,
                    total: null,
                    order: 0,
                  },
                ];
          const coverChanged = (payload.coverUrl ?? '') !== (e.coverUrl ?? '');
          return {
            ...e,
            title: payload.title,
            category: payload.category,
            subcategory: payload.subcategory,
            sectionId: payload.sectionId,
            isHome: payload.isHome,
            isBanner: payload.isBanner,
            isRewatch: payload.isRewatch,
            rating: payload.rating,
            labels: payload.labels,
            coverUrl: payload.coverUrl,
            fallbackCoverUrl: coverChanged ? undefined : e.fallbackCoverUrl,
            streamUrl: payload.streamUrl,
            parts: nextParts,
            updatedAt: nowIso,
          };
        }),
      }));
      setEntryModal((prev) => ({ ...prev, open: false }));
      showNotice('Saved changes');
    },
    [entryModal.mode, entryModal.editingEntryId, showNotice]
  );

  const handleDeleteEntry = useCallback(
    (entryId: string) => {
      const target = state.entries.find((e) => e.id === entryId);
      setState((prev) => deleteEntryFromState(prev, entryId));
      if (route.view === 'detail' && route.entryId === entryId) {
        navigate(route.returnTo ?? { view: 'home' });
      }
      if (target) showNotice(`Deleted “${target.title}”`);
    },
    [state.entries, route, navigate, showNotice]
  );

  const handleUpdateFlags = useCallback(
    (
      entryId: string,
      patch: Partial<
        Pick<
          MediaEntry,
          'isHome' | 'isBanner' | 'isRewatch' | 'rating' | 'labels'
        >
      >
    ) => {
      const nowIso = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        entries: prev.entries.map((entry) =>
          entry.id === entryId
            ? { ...entry, ...patch, updatedAt: nowIso }
            : entry
        ),
      }));
    },
    []
  );

  const handleMoveEntryToSection = useCallback(
    (entryId: string, targetSectionId: string) => {
      setState((prev) => moveEntryToSection(prev, entryId, targetSectionId));
    },
    []
  );

  const handleUpdatePartCounter = useCallback(
    (
      entryId: string,
      partId: string,
      mode: 'increment' | 'set',
      value: number
    ) => {
      setState((prev) => updatePartCounter(prev, entryId, partId, mode, value));
    },
    []
  );

  const handleAddPart = useCallback(
    (
      entryId: string,
      input: { label: string; total: number | null; streamUrl?: string }
    ) => {
      const nowIso = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        entries: prev.entries.map((e) => {
          if (e.id !== entryId || e.category === 'movie') return e;
          const nextOrder =
            e.parts.length > 0
              ? Math.max(...e.parts.map((p) => p.order)) + 1
              : 0;
          return {
            ...e,
            parts: [
              ...e.parts,
              {
                id: createId('part'),
                label: input.label,
                current: 0,
                total: input.total,
                streamUrl: input.streamUrl,
                order: nextOrder,
              },
            ],
            updatedAt: nowIso,
          };
        }),
      }));
      showNotice(`Added ${input.label}`);
    },
    [showNotice]
  );

  const handleEditPart = useCallback(
    (
      entryId: string,
      partId: string,
      patch: { label: string; total: number | null; streamUrl?: string }
    ) => {
      const nowIso = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        entries: prev.entries.map((e) => {
          if (e.id !== entryId) return e;
          return {
            ...e,
            parts: e.parts.map((p) => {
              if (p.id !== partId) return p;
              const nextCurrent =
                patch.total !== null
                  ? Math.min(p.current, patch.total)
                  : p.current;
              return {
                ...p,
                label: patch.label,
                total: patch.total,
                current: nextCurrent,
                streamUrl: patch.streamUrl,
              };
            }),
            updatedAt: nowIso,
          };
        }),
      }));
      showNotice('Updated part');
    },
    [showNotice]
  );

  const handleDeletePart = useCallback(
    (entryId: string, partId: string) => {
      const nowIso = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        entries: prev.entries.map((e) => {
          if (e.id !== entryId) return e;
          return {
            ...e,
            parts: e.parts.filter((p) => p.id !== partId),
            updatedAt: nowIso,
          };
        }),
      }));
      showNotice('Removed part');
    },
    [showNotice]
  );

  const handleToggleRelated = useCallback(
    (entryIdA: string, entryIdB: string, bidirectional: boolean) => {
      setState((prev) =>
        toggleRelatedLink(prev, entryIdA, entryIdB, bidirectional)
      );
    },
    []
  );

  // ============================================================
  // Section & Subcategory Handlers
  // ============================================================

  const handleCreateSection = useCallback(
    (
      category: MainCategory,
      input: {
        name: string;
        icon: IconKey;
        color: SwatchKey;
        isRewatchColumn: boolean;
      }
    ) => {
      setState((prev) => {
        const catSecs = getCategorySections(prev, category);
        const nextOrder =
          catSecs.length > 0
            ? Math.max(...catSecs.map((s) => s.order)) + 1
            : 0;
        const baseSections = input.isRewatchColumn
          ? prev.sections.map((s) =>
              s.category === category ? { ...s, isRewatchColumn: false } : s
            )
          : prev.sections;

        return {
          ...prev,
          sections: [
            ...baseSections,
            {
              id: createId(`${category}-sec`),
              category,
              name: input.name,
              icon: input.icon,
              color: input.color,
              order: nextOrder,
              isRewatchColumn: input.isRewatchColumn,
            },
          ],
        };
      });
      showNotice(`Created section “${input.name}”`);
    },
    [showNotice]
  );

  const handleUpdateSection = useCallback(
    (
      sectionId: string,
      patch: {
        name: string;
        icon: IconKey;
        color: SwatchKey;
        isRewatchColumn: boolean;
      }
    ) => {
      setState((prev) => {
        const target = prev.sections.find((s) => s.id === sectionId);
        if (!target) return prev;
        return {
          ...prev,
          sections: prev.sections.map((s) => {
            if (s.id === sectionId) {
              return { ...s, ...patch };
            }
            if (patch.isRewatchColumn && s.category === target.category) {
              return { ...s, isRewatchColumn: false };
            }
            return s;
          }),
        };
      });
      showNotice('Updated section');
    },
    [showNotice]
  );

  const handleReorderSections = useCallback(
    (category: MainCategory, orderedIds: string[]) => {
      setState((prev) => reorderCategorySections(prev, category, orderedIds));
    },
    []
  );

  const handleDeleteSection = useCallback(
    (sectionId: string, reassignTargetSectionId: string) => {
      setState((prev) =>
        deleteSectionWithReassignment(prev, sectionId, reassignTargetSectionId)
      );
      showNotice('Deleted section');
    },
    [showNotice]
  );

  const handleAddSubcategory = useCallback(
    (category: MainCategory, name: string) => {
      setState((prev) => ({
        ...prev,
        subcategories: {
          ...prev.subcategories,
          [category]: [...(prev.subcategories[category] ?? []), name],
        },
      }));
      showNotice(`Added subcategory “${name}”`);
    },
    [showNotice]
  );

  const handleRenameSubcategory = useCallback(
    (category: MainCategory, oldName: string, newName: string) => {
      setState((prev) => ({
        ...prev,
        subcategories: {
          ...prev.subcategories,
          [category]: (prev.subcategories[category] ?? []).map((s) =>
            s === oldName ? newName : s
          ),
        },
        entries: prev.entries.map((e) =>
          e.category === category && e.subcategory === oldName
            ? { ...e, subcategory: newName }
            : e
        ),
      }));
      showNotice(`Renamed to “${newName}”`);
    },
    [showNotice]
  );

  const handleDeleteSubcategory = useCallback(
    (category: MainCategory, name: string, reassignTo: string) => {
      setState((prev) => ({
        ...prev,
        subcategories: {
          ...prev.subcategories,
          [category]: (prev.subcategories[category] ?? []).filter(
            (s) => s !== name
          ),
        },
        entries: prev.entries.map((e) =>
          e.category === category && e.subcategory === name
            ? { ...e, subcategory: reassignTo }
            : e
        ),
      }));
      showNotice(`Deleted subcategory “${name}”`);
    },
    [showNotice]
  );

  const handleImportState = useCallback(
    (nextState: HiggsWatchState) => {
      setState(nextState);
      navigate({ view: 'home' });
      showNotice(`Imported ${nextState.entries.length} entries`);
    },
    [navigate, showNotice]
  );

  const handleResetSeed = useCallback(() => {
    const empty = storageService.reset();
    setState(empty);
    navigate({ view: 'home' });
    showNotice('Library cleared');
  }, [navigate, showNotice]);

  // ============================================================
  // TopBar Title & Contextual Flags
  // ============================================================

  const topBarTitle =
    route.view === 'home'
      ? 'Home'
      : route.view === 'category'
      ? CATEGORY_LABELS[route.category].plural
      : route.view === 'settings'
      ? 'Account & Settings'
      : '';

  const showFilterToggle = route.view === 'category';
  const showSectionManagerBtn = route.view === 'category';

  const editingEntry = entryModal.editingEntryId
    ? state.entries.find((e) => e.id === entryModal.editingEntryId) ?? null
    : null;

  return (
    <div
      data-testid="app-shell"
      className="flex h-screen w-screen overflow-hidden"
      style={{ backgroundColor: 'var(--bg)', color: 'var(--label)' }}
    >
      {/* Left Fixed Collapsible Apple TV Sidebar (NEVER scrolls or gets cut off) */}
      <Sidebar
        route={route}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileMenuOpen}
        counts={counts}
        onNavigate={navigate}
        onOpenAdd={() => openAddModal()}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      {/* Single Main Scroll Container */}
      <main
        ref={mainScrollRef}
        data-testid="main-scroll-pane"
        className="tv-main-scroll relative flex h-full min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden"
      >
        {route.view !== 'detail' && (
          <TopBar
            title={topBarTitle}
            overlayHero={hasHeroBanner}
            resolvedTheme={resolved}
            scrollContainerRef={mainScrollRef}
            showFilterToggle={showFilterToggle}
            filterActive={categoryFilterOpen}
            showSectionManager={showSectionManagerBtn}
            onOpenMobileMenu={() => setMobileMenuOpen(true)}
            onOpenSearch={() => setSpotlightOpen(true)}
            onToggleFilter={() => setCategoryFilterOpen((v) => !v)}
            onOpenSectionManager={() => {
              if (route.view === 'category') {
                setSectionManager({ open: true, category: route.category });
              }
            }}
          />
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          {route.view === 'home' && (
            <HomeView
              state={state}
              resolvedTheme={resolved}
              defaultQuickSlot={userPrefs.defaultHomeQuickSlot}
              onOpenEntry={openEntryDetail}
              onNavigateCategory={(category) =>
                navigate({ view: 'category', category })
              }
              onOpenAdd={() => openAddModal()}
            />
          )}

          {route.view === 'category' && (
            <CategoryView
              category={route.category}
              state={state}
              resolvedTheme={resolved}
              filterRailOpen={categoryFilterOpen}
              onOpenEntry={openEntryDetail}
              onMoveEntryToSection={handleMoveEntryToSection}
              onReorderSections={handleReorderSections}
              onOpenAddForCategory={(cat) => openAddModal(cat)}
            />
          )}

          {route.view === 'detail' && activeEntry && (
            <DetailView
              entry={activeEntry}
              state={state}
              resolvedTheme={resolved}
              onBack={() => navigate(route.returnTo ?? { view: 'home' })}
              onOpenEditModal={() => openEditModal(activeEntry)}
              onDeleteEntry={handleDeleteEntry}
              onUpdateFlags={handleUpdateFlags}
              onMoveToSection={handleMoveEntryToSection}
              onUpdatePartCounter={handleUpdatePartCounter}
              onAddPart={handleAddPart}
              onEditPart={handleEditPart}
              onDeletePart={handleDeletePart}
              onToggleRelated={handleToggleRelated}
              onOpenRelatedEntry={(relId) => openEntryDetail(relId)}
            />
          )}

          {route.view === 'settings' && (
            <SettingsView
              state={state}
              themePreference={preference}
              userPrefs={userPrefs}
              onChangeTheme={setPreference}
              onChangeUserPrefs={handleChangeUserPrefs}
              onNavigateCategory={(category) =>
                navigate({ view: 'category', category })
              }
              onCreateSection={handleCreateSection}
              onUpdateSection={handleUpdateSection}
              onReorderSections={handleReorderSections}
              onDeleteSection={handleDeleteSection}
              onAddSubcategory={handleAddSubcategory}
              onRenameSubcategory={handleRenameSubcategory}
              onDeleteSubcategory={handleDeleteSubcategory}
              onImportState={handleImportState}
              onResetSeed={handleResetSeed}
            />
          )}
        </div>
      </main>

      {/* In-Place macOS Spotlight Search Command Palette Overlay */}
      <SpotlightSearchModal
        open={spotlightOpen}
        state={state}
        onClose={() => setSpotlightOpen(false)}
        onOpenEntry={openEntryDetail}
      />

      {/* Add / Edit Entry Frosted-Glass Modal */}
      <EntryModal
        open={entryModal.open}
        mode={entryModal.mode}
        state={state}
        defaultCategory={entryModal.defaultCategory}
        editingEntry={editingEntry}
        onClose={() => setEntryModal((prev) => ({ ...prev, open: false }))}
        onSubmit={handleSubmitEntryModal}
      />

      {/* 2-Column Section Manager Frosted Sheet (accessible from Category TopBar) */}
      <SectionManagerModal
        open={sectionManager.open}
        initialCategory={sectionManager.category}
        state={state}
        onClose={() => setSectionManager((prev) => ({ ...prev, open: false }))}
        onCreateSection={handleCreateSection}
        onUpdateSection={handleUpdateSection}
        onReorderSections={handleReorderSections}
        onDeleteSection={handleDeleteSection}
      />

      {/* Subtle Apple HUD Notice */}
      {notice && (
        <div
          role="status"
          aria-live="polite"
          data-testid="hud-notice"
          className="tv-vibrancy-strong animate-tv-modal pointer-events-none fixed bottom-6 left-1/2 z-[80] -translate-x-1/2 rounded-full px-5 py-2.5 text-[13.5px] font-semibold"
          style={{
            color: 'var(--label)',
            boxShadow:
              'var(--shadow-modal), inset 0 0 0 1px var(--hairline-strong)',
          }}
        >
          {notice}
        </div>
      )}
    </div>
  );
}
