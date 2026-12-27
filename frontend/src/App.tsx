import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CategoryView } from './components/CategoryView';
import { DetailView } from './components/DetailView';
import { EntryModal, type EntryFormPayload } from './components/EntryModal';
import { HomeCustomizeDrawer } from './components/HomeCustomizeDrawer';
import { HomeView } from './components/HomeView';
import { SectionManagerModal } from './components/SectionManagerModal';
import { SettingsView } from './components/SettingsView';
import { MusicView } from './components/MusicView';
import { MusicMiniPlayer } from './components/MusicMiniPlayer';
import { useAudioPlayer } from './contexts/AudioPlayerContext';
import { Sidebar } from './components/Sidebar';
import { SpotlightSearchModal } from './components/SpotlightSearchModal';
import { TopBar } from './components/TopBar';
import { useTheme } from './hooks/useTheme';
import {
  DEFAULT_HOME_LAYOUT,
  parseHomeLayout,
  type HomeLayoutConfig,
} from './utils/homeLayout';
import { apiClient } from './services/api';
import { getOfflineLibrarySummary } from './services/offlineMusicDb';
import {
  createEmptyState,
  createId,
  deleteEntryFromState,
  deleteSectionWithReassignment,
  getActivePart,
  getCategorySections,
  moveEntryToSection,
  reorderCategorySections,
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
  type ThemePreference,
  type UserPreferences,
} from './types/media';

const DEFAULT_USER_PREFS: UserPreferences = {
  defaultHomeQuickSlot: 'watching',
  defaultCategoryFilterRailOpen: false,
};

export default function App() {
  const { preference, resolved, setPreference } = useTheme();

  const [state, setState] = useState<HiggsWatchState>(() => createEmptyState());
  const stateRef = useRef(state);
  stateRef.current = state;

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);

  const [route, setRoute] = useState<AppRoute>({ view: 'home' });

  const [userPrefs, setUserPrefs] = useState<UserPreferences>(DEFAULT_USER_PREFS);
  const [homeLayout, setHomeLayout] = useState<HomeLayoutConfig>(DEFAULT_HOME_LAYOUT);
  const [homeCustomizeOpen, setHomeCustomizeOpen] = useState(false);
  const [lastExportedAt, setLastExportedAt] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // In-place Spotlight Search Overlay (NEVER navigates away from current page)
  const [spotlightOpen, setSpotlightOpen] = useState(false);

  // Right-side filter rail on Category pages
  const [categoryFilterOpen, setCategoryFilterOpen] = useState<boolean>(
    DEFAULT_USER_PREFS.defaultCategoryFilterRailOpen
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

  const [undoToast, setUndoToast] = useState<{
    message: string;
    onUndo: () => void;
  } | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const undoHoveredRef = useRef(false);

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);

  const scheduleUndoDismiss = useCallback(() => {
    clearUndoTimer();
    undoTimerRef.current = window.setTimeout(() => {
      if (!undoHoveredRef.current) {
        setUndoToast(null);
      }
    }, 6000);
  }, [clearUndoTimer]);

  const showUndoToast = useCallback(
    (message: string, onUndo: () => void) => {
      setNotice(null);
      setUndoToast({ message, onUndo });
      scheduleUndoDismiss();
    },
    [scheduleUndoDismiss]
  );

  // Global Ctrl+Z / Cmd+Z handler (strictly ignored when typing inside inputs).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!undoToast) return;
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || e.shiftKey) {
        return;
      }
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }
      e.preventDefault();
      const fn = undoToast.onUndo;
      clearUndoTimer();
      setUndoToast(null);
      fn();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undoToast, clearUndoTimer]);

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
    }, 2800);
  }, []);

  const hydrateFromServer = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const boot = await apiClient.bootstrap();
      setOfflineMode(false);
      setState({
        version: boot.version,
        entries: boot.entries,
        sections: boot.sections,
        subcategories: boot.subcategories,
      });
      if (boot.preferences) {
        if (
          boot.preferences.theme === 'dark' ||
          boot.preferences.theme === 'light' ||
          boot.preferences.theme === 'auto'
        ) {
          setPreference(boot.preferences.theme);
        }
        const nextUserPrefs: UserPreferences = {
          defaultHomeQuickSlot:
            boot.preferences.defaultHomeQuickSlot === 'to_watch' ||
            boot.preferences.defaultHomeQuickSlot === 'watching' ||
            boot.preferences.defaultHomeQuickSlot === 'rewatch'
              ? boot.preferences.defaultHomeQuickSlot
              : 'watching',
          defaultCategoryFilterRailOpen: Boolean(
            boot.preferences.defaultCategoryFilterRailOpen
          ),
          musicEnabled: Boolean(boot.preferences.musicEnabled),
          musicJellyfinEnabled: boot.preferences.musicJellyfinEnabled ?? true,
          musicLocalEnabled: Boolean(boot.preferences.musicLocalEnabled),
          musicLocalDir: boot.preferences.musicLocalDir ?? '',
          musicDefaultBitrate: boot.preferences.musicDefaultBitrate ?? 192000,
        };
        setUserPrefs(nextUserPrefs);
        setHomeLayout(parseHomeLayout(boot.preferences.homeLayoutJson));
        setCategoryFilterOpen(nextUserPrefs.defaultCategoryFilterRailOpen);
        setSidebarCollapsed(Boolean(boot.preferences.sidebarCollapsed));
        setLastExportedAt(boot.preferences.lastExportedAt || null);
      }
    } catch (err) {
      const summary = await getOfflineLibrarySummary().catch(() => ({
        playlists: [],
        totalTracks: 0,
        totalBytes: 0,
        storageUsedMB: 0,
      }));
      if (summary.totalTracks > 0) {
        setOfflineMode(true);
        setLoadError(null);
      } else {
        setLoadError(
          err instanceof Error ? err.message : 'Unable to reach HiggsWatch server'
        );
      }
    } finally {
      setLoading(false);
    }
  }, [setPreference]);

  useEffect(() => {
    void hydrateFromServer();
  }, [hydrateFromServer]);

  const handleChangeTheme = useCallback(
    (next: ThemePreference) => {
      setPreference(next);
      void apiClient.updatePreferences({ theme: next }).catch((err) => {
        showNotice(
          `Theme sync failed: ${err instanceof Error ? err.message : 'error'}`
        );
      });
    },
    [setPreference, showNotice]
  );

  const handleToggleSidebarCollapse = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      void apiClient
        .updatePreferences({ sidebarCollapsed: next })
        .catch(() => {});
      return next;
    });
  }, []);

  const handleChangeUserPrefs = useCallback(
    (patch: Partial<UserPreferences>) => {
      setUserPrefs((prev) => ({ ...prev, ...patch }));
      if (patch.defaultCategoryFilterRailOpen !== undefined) {
        setCategoryFilterOpen(patch.defaultCategoryFilterRailOpen);
      }
      void apiClient.updatePreferences(patch).catch((err) => {
        showNotice(
          `Preference sync failed: ${err instanceof Error ? err.message : 'error'}`
        );
      });
    },
    [showNotice]
  );

  const handleUpdateHomeLayout = useCallback(
    (next: HomeLayoutConfig) => {
      setHomeLayout(next);
      void apiClient
        .updatePreferences({ homeLayoutJson: JSON.stringify(next) })
        .catch((err) => {
          showNotice(
            `Home layout sync failed: ${err instanceof Error ? err.message : 'error'}`
          );
        });
    },
    [showNotice]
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
    if (route.view === 'detail' && !activeEntry && !loading) {
      setRoute({ view: 'home' });
    }
  }, [route.view, activeEntry, loading]);

  const counts = useMemo(
    () => ({
      home: state.entries.filter((e) => e.isHome).length,
      anime: state.entries.filter((e) => e.category === 'anime').length,
      manga: state.entries.filter((e) => e.category === 'manga').length,
      movie: state.entries.filter((e) => e.category === 'movie').length,
    }),
    [state.entries]
  );

function readStoredCategoryViewMode(category: MainCategory): 'list' | 'kanban' {
  if (typeof window === 'undefined') return 'list';
  try {
    const val = window.localStorage.getItem(`higgswatch_view_mode_${category}`);
    return val === 'kanban' ? 'kanban' : 'list';
  } catch {
    return 'list';
  }
}

  const [categoryViewMode, setCategoryViewMode] = useState<'list' | 'kanban'>(() =>
    route.view === 'category' ? readStoredCategoryViewMode(route.category) : 'list'
  );

  useEffect(() => {
    if (route.view === 'category') {
      setCategoryViewMode(readStoredCategoryViewMode(route.category));
    }
  }, [route]);

  const handleCategoryViewModeChange = useCallback(
    (category: MainCategory, mode: 'list' | 'kanban') => {
      setCategoryViewMode(mode);
      try {
        window.localStorage.setItem(`higgswatch_view_mode_${category}`, mode);
      } catch {
        // ignore storage errors
      }
    },
    []
  );

  const hasHeroBanner = useMemo(() => {
    if (route.view === 'home') {
      return state.entries.some((e) => e.isBanner);
    }
    if (route.view === 'category') {
      if (categoryViewMode === 'kanban') return false;
      return state.entries.some(
        (e) => e.category === route.category && e.isBanner
      );
    }
    return false;
  }, [route, state.entries, categoryViewMode]);

  // ============================================================
  // Entry Handlers (Optimistic + Backend Sync)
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
      const snapshot = stateRef.current;

      if (entryModal.mode === 'add') {
        const newId = createId('entry');
        const parts =
          payload.category === 'movie'
            ? []
            : payload.autoParts && payload.autoParts.length > 0
            ? payload.autoParts.map((p, idx) => ({
                id: createId('part'),
                label: p.label,
                current: p.current ?? 0,
                total: p.total ?? null,
                order: p.order ?? idx,
              }))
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
          bannerUrl: payload.bannerUrl,
          coverSource: (payload.coverSource as MediaEntry['coverSource']) || undefined,
          bannerSource: (payload.bannerSource as MediaEntry['bannerSource']) || undefined,
          streamUrl: payload.streamUrl,
          jellyfinItemId: payload.jellyfinItemId,
          youtubeVideoId: payload.youtubeVideoId,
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

        void apiClient
          .createMedia({
            id: created.id,
            title: created.title,
            category: created.category,
            subcategory: created.subcategory,
            sectionId: created.sectionId,
            isHome: created.isHome,
            isBanner: created.isBanner,
            isRewatch: created.isRewatch,
            labels: created.labels,
            rating: created.rating,
            coverUrl: created.coverUrl,
            bannerUrl: created.bannerUrl,
            coverSource: created.coverSource,
            bannerSource: created.bannerSource,
            streamUrl: created.streamUrl,
            jellyfinItemId: created.jellyfinItemId,
            youtubeVideoId: created.youtubeVideoId,
            altTitles: payload.altTitles,
            synopsis: payload.synopsis,
            releaseYear: payload.releaseYear ?? null,
            notes: payload.notes,
            parts: created.parts,
          })
          .then((saved) => {
            setState((prev) => ({
              ...prev,
              entries: prev.entries.map((e) => (e.id === newId ? saved : e)),
            }));
            // Non-blocking Stage 2: run YouTube auto-discovery in the background for new Anime.
            if (saved.category === 'anime' && payload.autoLinkYouTube !== false) {
              void apiClient
                .discoverYouTube(saved.id)
                .then((disc) => {
                  if (disc.linkedParts > 0) {
                    showNotice(
                      `Linked ${disc.linkedParts} YouTube season${disc.linkedParts > 1 ? 's' : ''} (${disc.linkedEps} eps)`
                    );
                    return apiClient.getMedia(saved.id).then((refreshed) => {
                      setState((prev) => ({
                        ...prev,
                        entries: prev.entries.map((e) =>
                          e.id === saved.id ? refreshed : e
                        ),
                      }));
                    });
                  }
                })
                .catch(() => {
                  // Never surface background discovery errors on modal add.
                });
            }
          })
          .catch((err) => {
            setState(snapshot);
            showNotice(
              `Save failed: ${err instanceof Error ? err.message : 'error'}`
            );
          });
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
            bannerUrl: payload.bannerUrl,
            coverSource: payload.coverSource as MediaEntry['coverSource'],
            bannerSource: payload.bannerSource as MediaEntry['bannerSource'],
            fallbackCoverUrl: coverChanged ? undefined : e.fallbackCoverUrl,
            streamUrl: payload.streamUrl,
            jellyfinItemId: payload.jellyfinItemId || undefined,
            youtubeVideoId: payload.youtubeVideoId || undefined,
            parts: nextParts,
            updatedAt: nowIso,
          };
        }),
      }));
      setEntryModal((prev) => ({ ...prev, open: false }));
      showNotice('Saved changes');

      const existing = snapshot.entries.find((e) => e.id === editId);
      const coverChanged =
        (payload.coverUrl ?? '') !== (existing?.coverUrl ?? '');
      void apiClient
        .updateMedia(editId, {
          title: payload.title,
          category: payload.category,
          subcategory: payload.subcategory,
          sectionId: payload.sectionId,
          isHome: payload.isHome,
          isBanner: payload.isBanner,
          isRewatch: payload.isRewatch,
          rating: payload.rating,
          labels: payload.labels,
          coverUrl: payload.coverUrl ?? '',
          bannerUrl: payload.bannerUrl ?? '',
          coverSource: payload.coverSource ?? '',
          bannerSource: payload.bannerSource ?? '',
          clearAniListId: Boolean(payload.clearAniListId),
          clearTmdbId: Boolean(payload.clearTmdbId),
          mangadexId: payload.mangadexId ?? '',
          latestChapter: payload.latestChapter ?? null,
          clearLatestChapter: Boolean(payload.clearLatestChapter),
          chapterCountSource: payload.chapterCountSource ?? '',
          ...(coverChanged ? { fallbackCoverUrl: '' } : {}),
          streamUrl: payload.streamUrl ?? '',
          jellyfinItemId: payload.jellyfinItemId ?? '',
          youtubeVideoId: payload.youtubeVideoId ?? '',
          ...(payload.altTitles && payload.altTitles.length > 0 ? { altTitles: payload.altTitles } : {}),
          ...(payload.synopsis !== undefined ? { synopsis: payload.synopsis } : {}),
          ...(payload.releaseYear !== undefined ? { releaseYear: payload.releaseYear } : {}),
          ...(payload.notes !== undefined ? { notes: payload.notes } : {}),
        })
        .then(async (saved) => {
          // If user clicked Refresh Metadata in Edit mode, non-destructively sync season/episode/chapter totals.
          if (payload.category !== 'movie' && payload.autoParts && payload.autoParts.length > 0) {
            const orderedExisting = [...saved.parts].sort((a, b) => a.order - b.order);
            for (let idx = 0; idx < payload.autoParts.length; idx++) {
              const ap = payload.autoParts[idx];
              if (idx < orderedExisting.length) {
                const ex = orderedExisting[idx];
                if (ap.total !== null && ap.total > 0 && ex.total !== ap.total) {
                  try {
                    const updatedPart = await apiClient.updatePart(ex.id, { total: ap.total });
                    orderedExisting[idx] = updatedPart;
                  } catch {
                    // keep going
                  }
                }
              } else {
                try {
                  const createdPart = await apiClient.addPart(editId, {
                    label: ap.label,
                    current: 0,
                    total: ap.total,
                    order: idx,
                  });
                  orderedExisting.push(createdPart);
                } catch {
                  // keep going
                }
              }
            }
            saved = { ...saved, parts: orderedExisting };
          }
          setState((prev) => ({
            ...prev,
            entries: prev.entries.map((e) => (e.id === editId ? saved : e)),
          }));
        })
        .catch((err) => {
          setState(snapshot);
          showNotice(
            `Save failed: ${err instanceof Error ? err.message : 'error'}`
          );
        });
    },
    [entryModal.mode, entryModal.editingEntryId, showNotice]
  );

  const handleDeleteEntry = useCallback(
    (entryId: string) => {
      const snapshot = stateRef.current;
      const target = snapshot.entries.find((e) => e.id === entryId);
      setState((prev) => deleteEntryFromState(prev, entryId));
      if (route.view === 'detail' && route.entryId === entryId) {
        navigate(route.returnTo ?? { view: 'home' });
      }

      void apiClient
        .deleteMedia(entryId)
        .then((res) => {
          if (target && res?.undoToken) {
            showUndoToast(`Deleted “${target.title}”`, () => {
              void apiClient
                .undoDelete(res.undoToken)
                .then((restored) => {
                  setState((prev) => ({
                    ...prev,
                    entries: [restored, ...prev.entries],
                  }));
                  showNotice(`Restored “${restored.title}”`);
                })
                .catch(() => {
                  showNotice('Could not restore entry');
                });
            });
          } else if (target) {
            showNotice(`Deleted “${target.title}”`);
          }
        })
        .catch((err) => {
          setState(snapshot);
          showNotice(
            `Delete failed: ${err instanceof Error ? err.message : 'error'}`
          );
        });
    },
    [route, navigate, showNotice, showUndoToast]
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
      const snapshot = stateRef.current;
      const nowIso = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        entries: prev.entries.map((entry) =>
          entry.id === entryId
            ? { ...entry, ...patch, updatedAt: nowIso }
            : entry
        ),
      }));

      void apiClient.updateMedia(entryId, patch).catch((err) => {
        setState(snapshot);
        showNotice(
          `Update failed: ${err instanceof Error ? err.message : 'error'}`
        );
      });
    },
    [showNotice]
  );

  const handleMoveEntryToSection = useCallback(
    (entryId: string, targetSectionId: string) => {
      const snapshot = stateRef.current;
      const entry = snapshot.entries.find((e) => e.id === entryId);
      const targetSec = snapshot.sections.find((s) => s.id === targetSectionId);
      if (!entry || !targetSec) return;

      const catSections = snapshot.sections.filter(
        (s) => s.category === entry.category
      );
      const completedSec = catSections.find(
        (s) =>
          s.id === `${entry.category}-completed` ||
          s.name.trim().toLowerCase() === 'completed'
      );

      let nextSectionId = targetSectionId;
      let nextIsRewatch = false;
      if (targetSec.isRewatchColumn) {
        nextIsRewatch = true;
        nextSectionId = completedSec?.id ?? entry.sectionId;
      }

      setState((prev) => ({
        ...prev,
        entries: prev.entries.map((e) =>
          e.id === entryId
            ? {
                ...e,
                sectionId: nextSectionId,
                isRewatch: nextIsRewatch,
                updatedAt: new Date().toISOString(),
              }
            : e
        ),
      }));

      const prevSectionId = entry.sectionId;
      const prevIsRewatch = entry.isRewatch;

      void apiClient
        .updateMedia(entryId, {
          sectionId: nextSectionId,
          isRewatch: nextIsRewatch,
        })
        .then((saved) => {
          setState((prev) => ({
            ...prev,
            entries: prev.entries.map((e) => (e.id === entryId ? saved : e)),
          }));
          showUndoToast(`Moved “${entry.title}” to ${targetSec.name}`, () => {
            void apiClient
              .updateMedia(entryId, {
                sectionId: prevSectionId,
                isRewatch: prevIsRewatch,
              })
              .then((reverted) => {
                setState((prev) => ({
                  ...prev,
                  entries: prev.entries.map((e) => (e.id === entryId ? reverted : e)),
                }));
              })
              .catch(() => showNotice('Undo move failed'));
          });
        })
        .catch((err) => {
          setState(snapshot);
          showNotice(
            `Move failed: ${err instanceof Error ? err.message : 'error'}`
          );
        });
    },
    [showNotice, showUndoToast]
  );

  const handleReorderColumn = useCallback(
    (
      category: MainCategory,
      sectionId: string,
      isRewatch: boolean,
      orderedIds: string[]
    ) => {
      const snapshot = stateRef.current;
      const posMap = new Map(orderedIds.map((id, idx) => [id, idx]));
      setState((prev) => ({
        ...prev,
        entries: prev.entries.map((e) =>
          posMap.has(e.id) ? { ...e, position: posMap.get(e.id)! } : e
        ),
      }));

      void apiClient
        .reorderMedia({ category, sectionId, isRewatch, orderedIds })
        .catch((err) => {
          setState(snapshot);
          showNotice(
            `Reorder failed: ${err instanceof Error ? err.message : 'error'}`
          );
        });
    },
    [showNotice]
  );

  const handleUpdatePartCounter = useCallback(
    (
      entryId: string,
      partId: string,
      mode: 'increment' | 'set',
      value: number
    ) => {
      const snapshot = stateRef.current;
      setState((prev) => updatePartCounter(prev, entryId, partId, mode, value));

      const payload = mode === 'increment' ? { delta: value } : { current: value };
      void apiClient
        .updatePart(partId, payload)
        .then((savedPart) => {
          setState((prev) => ({
            ...prev,
            entries: prev.entries.map((e) =>
              e.id !== entryId
                ? e
                : {
                    ...e,
                    parts: e.parts.map((p) => (p.id === partId ? savedPart : p)),
                  }
            ),
          }));
        })
        .catch((err) => {
          setState(snapshot);
          showNotice(
            `Progress update failed: ${err instanceof Error ? err.message : 'error'}`
          );
        });
    },
    [showNotice]
  );

  const handleAddPart = useCallback(
    (
      entryId: string,
      input: {
        label: string;
        total: number | null;
        streamUrl?: string;
        youtubePlaylistId?: string;
        youtubeChannel?: string;
        jellyfinSeasonId?: string;
      }
    ) => {
      const snapshot = stateRef.current;
      const nowIso = new Date().toISOString();
      const newPartId = createId('part');
      const existing = snapshot.entries.find((e) => e.id === entryId);
      const nextOrder =
        existing && existing.parts.length > 0
          ? Math.max(...existing.parts.map((p) => p.order)) + 1
          : 0;

      setState((prev) => ({
        ...prev,
        entries: prev.entries.map((e) => {
          if (e.id !== entryId || e.category === 'movie') return e;
          return {
            ...e,
            parts: [
              ...e.parts,
              {
                id: newPartId,
                label: input.label,
                current: 0,
                total: input.total,
                streamUrl: input.streamUrl,
                youtubePlaylistId: input.youtubePlaylistId,
                youtubeChannel: input.youtubeChannel,
                jellyfinSeasonId: input.jellyfinSeasonId,
                order: nextOrder,
              },
            ],
            updatedAt: nowIso,
          };
        }),
      }));
      showNotice(`Added ${input.label}`);

      void apiClient
        .addPart(entryId, {
          id: newPartId,
          label: input.label,
          current: 0,
          total: input.total,
          streamUrl: input.streamUrl,
          order: nextOrder,
          youtubePlaylistId: input.youtubePlaylistId,
          youtubeChannel: input.youtubeChannel,
          jellyfinSeasonId: input.jellyfinSeasonId,
        })
        .catch((err) => {
          setState(snapshot);
          showNotice(
            `Add part failed: ${err instanceof Error ? err.message : 'error'}`
          );
        });
    },
    [showNotice]
  );

  const handleEditPart = useCallback(
    (
      entryId: string,
      partId: string,
      patch: {
        label: string;
        total: number | null;
        streamUrl?: string;
        youtubePlaylistId?: string;
        youtubeChannel?: string;
        jellyfinSeasonId?: string;
      }
    ) => {
      const snapshot = stateRef.current;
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
                youtubePlaylistId: patch.youtubePlaylistId ?? p.youtubePlaylistId,
                youtubeChannel: patch.youtubeChannel ?? p.youtubeChannel,
                jellyfinSeasonId: patch.jellyfinSeasonId ?? p.jellyfinSeasonId,
              };
            }),
            updatedAt: nowIso,
          };
        }),
      }));
      showNotice('Updated part');

      void apiClient
        .updatePart(partId, {
          label: patch.label,
          total: patch.total,
          clearTotal: patch.total === null,
          streamUrl: patch.streamUrl ?? '',
          ...(patch.youtubePlaylistId !== undefined ? { youtubePlaylistId: patch.youtubePlaylistId } : {}),
          ...(patch.youtubeChannel !== undefined ? { youtubeChannel: patch.youtubeChannel } : {}),
          ...(patch.jellyfinSeasonId !== undefined ? { jellyfinSeasonId: patch.jellyfinSeasonId } : {}),
        })
        .catch((err) => {
          setState(snapshot);
          showNotice(
            `Part update failed: ${err instanceof Error ? err.message : 'error'}`
          );
        });
    },
    [showNotice]
  );

  const handleDeletePart = useCallback(
    (entryId: string, partId: string) => {
      const snapshot = stateRef.current;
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

      void apiClient.deletePart(partId).catch((err) => {
        setState(snapshot);
        showNotice(
          `Remove part failed: ${err instanceof Error ? err.message : 'error'}`
        );
      });
    },
    [showNotice]
  );

  const handleToggleRelated = useCallback(
    (entryIdA: string, entryIdB: string, bidirectional: boolean) => {
      const snapshot = stateRef.current;
      const entryA = snapshot.entries.find((e) => e.id === entryIdA);
      const isCurrentlyLinked = Boolean(entryA?.relatedIds.includes(entryIdB));

      setState((prev) =>
        toggleRelatedLink(prev, entryIdA, entryIdB, bidirectional)
      );

      const req = isCurrentlyLinked
        ? apiClient.unlinkRelation(entryIdA, entryIdB, bidirectional)
        : apiClient.linkRelation(entryIdA, entryIdB, bidirectional);

      void req.catch((err) => {
        setState(snapshot);
        showNotice(
          `Relation update failed: ${err instanceof Error ? err.message : 'error'}`
        );
      });
    },
    [showNotice]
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
      const snapshot = stateRef.current;
      const newSecId = createId(`${category}-sec`);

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
              id: newSecId,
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

      void apiClient
        .createSection({
          id: newSecId,
          category,
          ...input,
        })
        .catch((err) => {
          setState(snapshot);
          showNotice(
            `Create section failed: ${err instanceof Error ? err.message : 'error'}`
          );
        });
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
      const snapshot = stateRef.current;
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

      void apiClient.updateSection(sectionId, patch).catch((err) => {
        setState(snapshot);
        showNotice(
          `Update section failed: ${err instanceof Error ? err.message : 'error'}`
        );
      });
    },
    [showNotice]
  );

  const handleReorderSections = useCallback(
    (category: MainCategory, orderedIds: string[]) => {
      const snapshot = stateRef.current;
      setState((prev) => reorderCategorySections(prev, category, orderedIds));

      void apiClient
        .reorderSections(category, orderedIds)
        .then((res) => {
          setState((prev) => ({ ...prev, sections: res.sections }));
        })
        .catch((err) => {
          setState(snapshot);
          showNotice(
            `Reorder failed: ${err instanceof Error ? err.message : 'error'}`
          );
        });
    },
    [showNotice]
  );

  const handleDeleteSection = useCallback(
    (sectionId: string, reassignTargetSectionId: string) => {
      const snapshot = stateRef.current;
      setState((prev) =>
        deleteSectionWithReassignment(prev, sectionId, reassignTargetSectionId)
      );
      showNotice('Deleted section');

      void apiClient
        .deleteSection(sectionId, reassignTargetSectionId)
        .catch((err) => {
          setState(snapshot);
          showNotice(
            `Delete section failed: ${err instanceof Error ? err.message : 'error'}`
          );
        });
    },
    [showNotice]
  );

  const handleAddSubcategory = useCallback(
    (category: MainCategory, name: string) => {
      const snapshot = stateRef.current;
      setState((prev) => ({
        ...prev,
        subcategories: {
          ...prev.subcategories,
          [category]: [...(prev.subcategories[category] ?? []), name],
        },
      }));
      showNotice(`Added subcategory “${name}”`);

      void apiClient.createSubcategory(category, name).catch((err) => {
        setState(snapshot);
        showNotice(
          `Add subcategory failed: ${err instanceof Error ? err.message : 'error'}`
        );
      });
    },
    [showNotice]
  );

  const handleRenameSubcategory = useCallback(
    (category: MainCategory, oldName: string, newName: string) => {
      const snapshot = stateRef.current;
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

      void apiClient
        .updateSubcategory(category, oldName, newName)
        .catch((err) => {
          setState(snapshot);
          showNotice(
            `Rename failed: ${err instanceof Error ? err.message : 'error'}`
          );
        });
    },
    [showNotice]
  );

  const handleDeleteSubcategory = useCallback(
    (category: MainCategory, name: string, reassignTo: string) => {
      const snapshot = stateRef.current;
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

      void apiClient
        .deleteSubcategory(category, name, reassignTo)
        .catch((err) => {
          setState(snapshot);
          showNotice(
            `Delete subcategory failed: ${err instanceof Error ? err.message : 'error'}`
          );
        });
    },
    [showNotice]
  );

  const handleExportJson = useCallback(async () => {
    try {
      const payload = await apiClient.exportBackup();
      const json = JSON.stringify(payload, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `higgswatch-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setLastExportedAt(payload.exportedAt);
      showNotice('Backup exported');
    } catch (err) {
      showNotice(
        `Export failed: ${err instanceof Error ? err.message : 'error'}`
      );
    }
  }, [showNotice]);

  const handleImportState = useCallback(
    (nextState: HiggsWatchState) => {
      void apiClient
        .importBackup(nextState)
        .then((boot) => {
          setState({
            version: boot.version,
            entries: boot.entries,
            sections: boot.sections,
            subcategories: boot.subcategories,
          });
          navigate({ view: 'home' });
          showNotice(`Imported ${boot.entries.length} entries`);
        })
        .catch((err) => {
          showNotice(
            `Import failed: ${err instanceof Error ? err.message : 'error'}`
          );
        });
    },
    [navigate, showNotice]
  );

  const handleResetSeed = useCallback(() => {
    void apiClient
      .reset()
      .then((boot) => {
        setState({
          version: boot.version,
          entries: boot.entries,
          sections: boot.sections,
          subcategories: boot.subcategories,
        });
        navigate({ view: 'home' });
        showNotice('Library cleared');
      })
      .catch((err) => {
        showNotice(
          `Reset failed: ${err instanceof Error ? err.message : 'error'}`
        );
      });
  }, [navigate, showNotice]);

  // ============================================================
  // TopBar Title & Contextual Flags
  // ============================================================

  const { currentTrack } = useAudioPlayer();
  const hasMiniPlayer = Boolean(
    currentTrack && (userPrefs.musicEnabled || currentTrack.source === 'offline' || offlineMode)
  );

  const topBarTitle =
    route.view === 'home'
      ? 'Home'
      : route.view === 'category'
      ? CATEGORY_LABELS[route.category].plural
      : route.view === 'music'
      ? 'Music'
      : route.view === 'settings'
      ? 'Account & Settings'
      : '';

  const showFilterToggle = route.view === 'category';
  const showSectionManagerBtn = route.view === 'category';

  const editingEntry = entryModal.editingEntryId
    ? state.entries.find((e) => e.id === entryModal.editingEntryId) ?? null
    : null;

  if (loading) {
    return (
      <div
        className="flex h-screen w-screen flex-col items-center justify-center gap-3"
        style={{ backgroundColor: 'var(--bg, #000000)', color: 'var(--label, #F5F5F7)' }}
      >
        <div
          className="h-6 w-6 animate-spin rounded-full border-2 border-current border-t-transparent opacity-60"
          aria-hidden="true"
        />
        <p className="text-[13px] font-medium opacity-70">Loading HiggsWatch…</p>
      </div>
    );
  }

  if (offlineMode) {
    return (
      <div
        data-testid="offline-mode-shell"
        className="flex h-[100dvh] w-screen flex-col overflow-hidden"
        style={{ backgroundColor: 'var(--bg, #000000)', color: 'var(--label, #F5F5F7)' }}
      >
        <header
          className="flex shrink-0 items-center justify-between border-b px-4 py-3 backdrop-blur-xl sm:px-6"
          style={{
            borderColor: 'var(--hairline)',
            backgroundColor: 'color-mix(in srgb, var(--surface-1) 86%, transparent)',
            paddingTop: 'max(env(safe-area-inset-top, 12px), 12px)',
          }}
        >
          <div className="flex items-center gap-2.5">
            <h1 className="font-display text-[17px] font-bold tracking-tight">
              HiggsWatch Music
            </h1>
            <span
              data-testid="offline-mode-badge"
              className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
              style={{
                backgroundColor: 'var(--surface-2)',
                color: 'var(--label-2)',
                boxShadow: 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              Offline Mode
            </span>
          </div>
          <button
            type="button"
            onClick={() => void hydrateFromServer()}
            className="tv-btn-glass min-h-[40px] rounded-full px-4 text-[12.5px] font-semibold cursor-pointer"
          >
            Reconnect
          </button>
        </header>

        <main
          className={`min-h-0 flex-1 overflow-y-auto overflow-x-hidden ${
            hasMiniPlayer ? 'pb-24' : ''
          }`}
        >
          <MusicView
            preferences={userPrefs}
            onOpenSettings={() => void hydrateFromServer()}
            offlineOnly
          />
        </main>

        <MusicMiniPlayer />
      </div>
    );
  }

  if (loadError) {
    return (
      <div
        className="flex h-screen w-screen flex-col items-center justify-center gap-4 px-6 text-center"
        style={{ backgroundColor: 'var(--bg, #000000)', color: 'var(--label, #F5F5F7)' }}
      >
        <h1 className="font-display text-[20px] font-bold">
          Unable to connect to HiggsWatch
        </h1>
        <p className="max-w-md text-[13.5px] opacity-70">{loadError}</p>
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() => void hydrateFromServer()}
            className="tv-btn-primary min-h-[44px] rounded-full px-5 text-[13px] font-semibold cursor-pointer sm:min-h-[38px]"
          >
            Retry
          </button>
          <button
            type="button"
            data-testid="open-offline-music-btn"
            onClick={() => {
              setLoadError(null);
              setOfflineMode(true);
            }}
            className="tv-btn-glass min-h-[44px] rounded-full px-5 text-[13px] font-semibold cursor-pointer sm:min-h-[38px]"
          >
            Open Offline Music
          </button>
        </div>
      </div>
    );
  }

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
        musicEnabled={Boolean(userPrefs.musicEnabled)}
        counts={counts}
        onNavigate={navigate}
        onOpenAdd={() => openAddModal()}
        onToggleCollapse={handleToggleSidebarCollapse}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      {/* Single Main Scroll Container */}
      <main
        ref={mainScrollRef}
        data-testid="main-scroll-pane"
        className={`tv-main-scroll relative flex h-full min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden ${
          hasMiniPlayer ? 'pb-24' : ''
        }`}
      >
        {route.view !== 'detail' && (
          <TopBar
            title={topBarTitle}
            overlayHero={hasHeroBanner && homeLayout.heroSource !== 'hidden'}
            resolvedTheme={resolved}
            scrollContainerRef={mainScrollRef}
            showFilterToggle={showFilterToggle}
            filterActive={categoryFilterOpen}
            showSectionManager={showSectionManagerBtn}
            showHomeCustomize={route.view === 'home'}
            onOpenMobileMenu={() => setMobileMenuOpen(true)}
            onOpenSearch={() => setSpotlightOpen(true)}
            onOpenHomeCustomize={() => setHomeCustomizeOpen(true)}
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
              homeLayout={homeLayout}
              onOpenEntry={openEntryDetail}
              onQuickIncrement={(entryId) => {
                const target = state.entries.find((e) => e.id === entryId);
                const part = target ? getActivePart(target) : null;
                if (target && part) {
                  handleUpdatePartCounter(target.id, part.id, 'increment', 1);
                  showNotice(`${target.title} +1`);
                }
              }}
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
              viewMode={categoryViewMode}
              onViewModeChange={(mode) =>
                handleCategoryViewModeChange(route.category, mode)
              }
              onOpenEntry={openEntryDetail}
              onQuickIncrement={(entryId) => {
                const target = state.entries.find((e) => e.id === entryId);
                const part = target ? getActivePart(target) : null;
                if (target && part) {
                  handleUpdatePartCounter(target.id, part.id, 'increment', 1);
                  showNotice(`${target.title} +1`);
                }
              }}
              onMoveEntryToSection={handleMoveEntryToSection}
              onReorderColumn={handleReorderColumn}
              onReorderSections={handleReorderSections}
              onOpenAddForCategory={(cat) => openAddModal(cat)}
              onOpenSectionManager={(cat) =>
                setSectionManager({ open: true, category: cat })
              }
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
              onEntryUpdated={(updated) =>
                setState((prev) => ({
                  ...prev,
                  entries: prev.entries.map((e) => (e.id === updated.id ? updated : e)),
                }))
              }
            />
          )}

          {route.view === 'music' && userPrefs.musicEnabled && (
            <MusicView
              preferences={userPrefs}
              onOpenSettings={() => navigate({ view: 'settings' })}
            />
          )}

          {route.view === 'settings' && (
            <SettingsView
              state={state}
              themePreference={preference}
              userPrefs={userPrefs}
              lastExportedAt={lastExportedAt}
              onChangeTheme={handleChangeTheme}
              onChangeUserPrefs={handleChangeUserPrefs}
              onExportJson={handleExportJson}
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
              onOpenEntry={openEntryDetail}
              onRefreshLibrary={() => void hydrateFromServer()}
              onEntryUpdated={(updated) =>
                setState((prev) => ({
                  ...prev,
                  entries: prev.entries.map((e) => (e.id === updated.id ? updated : e)),
                }))
              }
            />
          )}
        </div>
      </main>

      {/* In-Place macOS Spotlight Search Command Palette Overlay */}
      <HomeCustomizeDrawer
        open={homeCustomizeOpen}
        layout={homeLayout}
        onChange={handleUpdateHomeLayout}
        onClose={() => setHomeCustomizeOpen(false)}
      />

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

      {/* Global 6-second Monochrome Undo Toast (Ctrl+Z / Cmd+Z) */}
      {undoToast && (
        <div
          role="status"
          aria-live="polite"
          data-testid="undo-toast"
          onMouseEnter={() => {
            undoHoveredRef.current = true;
            clearUndoTimer();
          }}
          onMouseLeave={() => {
            undoHoveredRef.current = false;
            scheduleUndoDismiss();
          }}
          className="tv-vibrancy-strong animate-tv-modal fixed bottom-6 left-1/2 z-[85] flex -translate-x-1/2 items-center gap-3 rounded-full py-2 pl-4 pr-2 text-[13px] font-medium"
          style={{
            color: 'var(--label)',
            boxShadow:
              'var(--shadow-modal), inset 0 0 0 1px var(--hairline-strong)',
          }}
        >
          <span className="truncate max-w-[260px]">{undoToast.message}</span>
          <button
            type="button"
            data-testid="undo-toast-btn"
            onClick={() => {
              const fn = undoToast.onUndo;
              clearUndoTimer();
              setUndoToast(null);
              fn();
            }}
            className="tv-btn-primary rounded-full px-3 py-1 text-[12px] font-semibold cursor-pointer whitespace-nowrap"
          >
            Undo
          </button>
        </div>
      )}

      {/* Subtle Apple HUD Notice */}
      {notice && !undoToast && (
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
      {(userPrefs.musicEnabled || currentTrack?.source === 'offline') && <MusicMiniPlayer />}
    </div>
  );
}
