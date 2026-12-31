import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  Edit3,
  ExternalLink,
  Home,
  Link2,
  Loader2,
  MoreHorizontal,
  Play,
  RefreshCw,
  Plus,
  Repeat,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatCardProgress,
  formatSectionName,
  getCategorySections,
  getEffectiveSectionId,
  isEntryFullyWatched,
  isEntryInCompletedSection,
  sanitizeUrl,
} from '../services/storage';
import { formatDate } from '../utils/formatDate';
import { useUpstreamStatus } from '../contexts/UpstreamStatusContext';
import {
  CATEGORY_LABELS,
  RATING_TIERS,
  type HiggsWatchState,
  type MediaEntry,
  type JellyfinConfigLike,
  type MediaPart,
  type PartChapter,
  type RatingTier,
  type ResolvedTheme,
} from '../types/media';
import { CoverArt, clearSuwayomiFailedCovers } from './Artwork';
import { apiClient, type JellyfinCandidate, type PartMangaCacheStatus, type YouTubeCandidate, type YouTubePreviewResponse } from '../services/api';
import {
  getPartDeviceCacheStatus,
  listOfflinePartChapters,
  queueOfflineMangaProgress,
  type DevicePartCacheStatus,
} from '../services/offlineManga';
import {
  clearPendingLaunch,
  formatEpisodeLabel,
  getSuwayomiCoverProxyUrl,
  getYouTubeMode,
  hasSuwayomiSource,
  isReturnPromptDue,
  readPendingLaunch,
  recordExternalLaunch,
  resolvePlayback,
  resolvePlaybackForEpisode,
  type PendingLaunch,
  type PlaybackSource,
} from '../utils/playback';
import { YouTubeTheaterModal } from './YouTubeTheaterModal';
import { JellyfinTheaterModal } from './JellyfinVideoPlayer';
import { MonochromeSelect } from './MonochromeSelect';
import { RatingPopover } from './RatingPopover';
import { StatusBadge } from './StatusBadge';
import { AnimeEpisodeGrid } from './AnimeEpisodeGrid';
import { MangaChapterList } from './MangaChapterList';
import { ConfirmDialog } from './ConfirmDialog';
import { MediaCard } from './MediaCard';
import {
  computeChapterReadOutcome,
  partitionMangaChapters,
  readSavedMangaPosition,
  selectContinueChapter,
  shouldAutoMoveToReading,
} from '../utils/mangaReading';

const MangaReader = lazy(() => import('./MangaReader'));

interface DetailViewProps {
  entry: MediaEntry;
  state: HiggsWatchState;
  resolvedTheme: ResolvedTheme;
  serverOffline?: boolean;
  onBack: () => void;
  onOpenEditModal: () => void;
  onDeleteEntry: (entryId: string) => void;
  onUpdateFlags: (
    entryId: string,
    patch: Partial<
      Pick<MediaEntry, 'isHome' | 'isBanner' | 'isRewatch' | 'rating' | 'labels'>
    >
  ) => void;
  onMoveToSection: (entryId: string, sectionId: string) => void;
  onUpdatePartCounter: (
    entryId: string,
    partId: string,
    mode: 'increment' | 'set',
    value: number
  ) => void;
  onAddPart: (
    entryId: string,
    input: {
      label: string;
      total: number | null;
      streamUrl?: string;
      youtubePlaylistId?: string;
      youtubeChannel?: string;
      jellyfinSeasonId?: string;
    }
  ) => void;
  onEditPart: (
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
  ) => void;
  onDeletePart: (entryId: string, partId: string) => void;
  onToggleRelated: (
    entryIdA: string,
    entryIdB: string,
    bidirectional: boolean
  ) => void;
  onOpenRelatedEntry: (entryId: string) => void;
  onShowUndoToast?: (message: string, onUndo: () => void) => void;
  onEntryUpdated?: (entry: MediaEntry) => void;
}

export function DetailView({
  entry,
  state,
  resolvedTheme,
  serverOffline = false,
  onBack,
  onOpenEditModal,
  onDeleteEntry,
  onUpdateFlags,
  onMoveToSection,
  onUpdatePartCounter,
  onAddPart,
  onEditPart,
  onDeletePart,
  onToggleRelated,
  onOpenRelatedEntry,
  onShowUndoToast,
  onEntryUpdated,
}: DetailViewProps) {
  const orderedParts = useMemo(
    () => [...entry.parts].sort((a, b) => a.order - b.order),
    [entry.parts]
  );

  const [selectedPartId, setSelectedPartId] = useState<string>(
    () => orderedParts[orderedParts.length - 1]?.id ?? ''
  );
  const [customInc, setCustomInc] = useState('');
  const [jumpInput, setJumpInput] = useState('');

  // Label quick add
  const [addingLabel, setAddingLabel] = useState(false);
  const [newLabelText, setNewLabelText] = useState('');
  const [synopsisExpanded, setSynopsisExpanded] = useState(false);
  const [notesOpen, setNotesOpen] = useState(Boolean(entry.notes && entry.notes.trim()));
  const [notesDraft, setNotesDraft] = useState(entry.notes ?? '');
  const [notesSaving, setNotesSaving] = useState(false);
  const [notesSavedMsg, setNotesSavedMsg] = useState<string | null>(null);
  const [showStickyBar, setShowStickyBar] = useState(false);
  const [appearsMenuOpen, setAppearsMenuOpen] = useState(false);
  const [progressOverflowOpen, setProgressOverflowOpen] = useState(false);
  const heroSentinelRef = useRef<HTMLDivElement>(null);

  // Part modal (Add / Edit Season or Part)
  const [partModalMode, setPartModalMode] = useState<'add' | 'edit' | null>(
    null
  );
  const [partLabelDraft, setPartLabelDraft] = useState('');
  const [partTotalDraft, setPartTotalDraft] = useState('');
  const [partUrlDraft, setPartUrlDraft] = useState('');
  const [partError, setPartError] = useState<string | null>(null);

  // Unified playback (Jellyfin HLS + YouTube theater + return toast).
  const [jellyfinConfig, setJellyfinConfig] = useState<JellyfinConfigLike | null>(null);
  const { jellyfinOffline, suwayomiOffline } = useUpstreamStatus();
  const [preferredSource, setPreferredSource] = useState<'jellyfin' | 'youtube' | null>(null);
  const [theater, setTheater] = useState<{
    source: 'youtube' | 'jellyfin';
    videoId?: string;
    playlistId?: string;
    jellyfinItemId?: string;
    episodeNum: number | null;
    seasonNum: number | null;
  } | null>(null);
  const [returnToast, setReturnToast] = useState<PendingLaunch | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [ytUrlDraft, setYtUrlDraft] = useState('');
  const [ytPinToSeason, setYtPinToSeason] = useState(false);
  const [ytPastePreview, setYtPastePreview] = useState<YouTubePreviewResponse | null>(null);
  const [movieYtDraft, setMovieYtDraft] = useState('');
  const [sourceBusy, setSourceBusy] = useState<string | null>(null);
  const [sourceMsg, setSourceMsg] = useState<string | null>(null);
  const [jfQuery, setJfQuery] = useState('');
  const [jfResults, setJfResults] = useState<JellyfinCandidate[] | null>(null);
  const ytUrlInputRef = useRef<HTMLInputElement>(null);
  const [ytCandidates, setYtCandidates] = useState<YouTubeCandidate[]>([]);
  const [ytDiscoverState, setYtDiscoverState] = useState<{
    kind: 'linked' | 'queued' | 'miss' | 'info' | 'error';
    text: string;
    key: number;
  } | null>(null);

  // Related picker modal
  const [relatedModalOpen, setRelatedModalOpen] = useState(false);
  const [relatedQuery, setRelatedQuery] = useState('');
  const [bidirectionalLink, setBidirectionalLink] = useState(true);

  // Confirm dialogs
  const [confirmDeleteEntry, setConfirmDeleteEntry] = useState(false);
  const [confirmDeletePart, setConfirmDeletePart] = useState<MediaPart | null>(
    null
  );

  // Suwayomi Local Manga chapters & reading tracking (Phase 4/5)
  const [mangaChapters, setMangaChapters] = useState<PartChapter[]>([]);
  const [mangaSyncing, setMangaSyncing] = useState(false);
  const [mangaSyncError, setMangaSyncError] = useState<string | null>(null);
  const [mangaUnlinking, setMangaUnlinking] = useState(false);
  const [mangaClampNotice, setMangaClampNotice] = useState<string | null>(null);
  const [confirmMangaComplete, setConfirmMangaComplete] = useState(false);
  const [readingChapter, setReadingChapter] = useState<PartChapter | null>(null);
  const [mangaCacheStatus, setMangaCacheStatus] = useState<PartMangaCacheStatus | null>(null);
  const [deviceCacheStatus, setDeviceCacheStatus] = useState<DevicePartCacheStatus | null>(null);
  const markedChaptersRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    const firstIncomplete = orderedParts.find(
      (p) => p.total === null || p.current < p.total
    );
    const defaultPart = firstIncomplete ?? orderedParts[orderedParts.length - 1];
    setSelectedPartId(defaultPart?.id ?? '');
    setCustomInc('');
    setJumpInput('');
    setAddingLabel(false);
    setRelatedModalOpen(false);
    setPartModalMode(null);
    setYtDiscoverState(null);
  }, [entry.id]);

  useEffect(() => {
    if (entry.category !== 'anime') {
      setYtCandidates([]);
      return;
    }
    let cancelled = false;
    void apiClient
      .youtubeCandidates(entry.id)
      .then((res) => {
        if (!cancelled) setYtCandidates(res.candidates ?? []);
      })
      .catch(() => {
        if (!cancelled) setYtCandidates([]);
      });
    return () => {
      cancelled = true;
    };
  }, [entry.id, entry.category]);

  useEffect(() => {
    let cancelled = false;
    void apiClient
      .jellyfinConfig()
      .then((cfg) => {
        if (!cancelled) setJellyfinConfig(cfg);
      })
      .catch(() => {
        if (!cancelled) setJellyfinConfig(null);
      });
    return () => {
      cancelled = true;
    };
  }, [entry.id]);

  // External-launch return prompt (Jellyfin deep link / Open in YouTube).
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      const pending = readPendingLaunch();
      if (!pending || pending.mediaId !== entry.id) return;
      if (!isReturnPromptDue(pending.launchedAt, Date.now())) return;
      setReturnToast(pending);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [entry.id]);

  useEffect(() => {
    if (!returnToast) return;
    const timer = window.setTimeout(() => {
      setReturnToast(null);
      clearPendingLaunch();
    }, 10000);
    return () => window.clearTimeout(timer);
  }, [returnToast]);

  useEffect(() => {
    setYtUrlDraft('');
    setSourceMsg(null);
    setJfResults(null);
  }, [selectedPartId]);

  useEffect(() => {
    setMovieYtDraft(entry.youtubeVideoId ?? '');
  }, [entry.id, entry.youtubeVideoId]);

  useEffect(() => {
    if (
      orderedParts.length > 0 &&
      !orderedParts.some((p) => p.id === selectedPartId)
    ) {
      setSelectedPartId(orderedParts[orderedParts.length - 1].id);
    }
  }, [orderedParts, selectedPartId]);

  const activePart =
    orderedParts.find((p) => p.id === selectedPartId) ?? orderedParts[0] ?? null;

  const activePartSuwayomiMangaId =
    entry.category === 'manga' ? activePart?.suwayomiLink?.mangaId ?? 0 : 0;

  const refreshMangaCacheStatus = React.useCallback(async () => {
    if (entry.category !== 'manga' || !activePart?.suwayomiLink || serverOffline) {
      setMangaCacheStatus(null);
      return;
    }
    try {
      const st = await apiClient.partSuwayomiCacheStatus(activePart.id);
      setMangaCacheStatus(st);
    } catch {
      // Non-fatal
    }
  }, [entry.category, activePart?.id, activePart?.suwayomiLink, serverOffline]);

  const refreshDeviceCacheStatus = React.useCallback(async () => {
    if (entry.category !== 'manga' || !activePart) {
      setDeviceCacheStatus(null);
      return;
    }
    const st = await getPartDeviceCacheStatus(activePart.id);
    setDeviceCacheStatus(st);
  }, [entry.category, activePart?.id]);

  useEffect(() => {
    void refreshMangaCacheStatus();
    void refreshDeviceCacheStatus();
  }, [refreshMangaCacheStatus, refreshDeviceCacheStatus]);

  useEffect(() => {
    if (!mangaCacheStatus?.job?.active) return;
    const timer = window.setInterval(() => {
      void refreshMangaCacheStatus();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [mangaCacheStatus?.job?.active, refreshMangaCacheStatus]);

  // Load cached local chapters and auto-sync when opening a linked manga part
  // (falls back to on-device IndexedDB chapters in Airplane Mode).
  useEffect(() => {
    if (entry.category !== 'manga' || !activePart) {
      setMangaChapters([]);
      setMangaSyncError(null);
      setMangaSyncing(false);
      setMangaClampNotice(null);
      return;
    }
    let cancelled = false;
    const partId = activePart.id;

    if (serverOffline) {
      setMangaSyncError(null);
      setMangaSyncing(false);
      void listOfflinePartChapters(partId).then((chs) => {
        if (!cancelled) setMangaChapters(chs);
      });
      return () => {
        cancelled = true;
      };
    }

    if (!activePart.suwayomiLink) {
      setMangaChapters([]);
      setMangaSyncError(null);
      setMangaSyncing(false);
      setMangaClampNotice(null);
      return;
    }

    setMangaSyncError(null);
    setMangaSyncing(true);

    void apiClient
      .partChapters(partId)
      .then((res) => {
        if (!cancelled) {
          setMangaChapters(res.chapters ?? []);
        }
      })
      .catch(async () => {
        // Fallback to on-device IndexedDB chapters if laptop API is unreachable.
        const offlineChs = await listOfflinePartChapters(partId);
        if (!cancelled && offlineChs.length > 0) {
          setMangaChapters(offlineChs);
        }
      });

    void apiClient
      .syncPartSuwayomi(partId)
      .then((res) => {
        if (!cancelled) {
          clearSuwayomiFailedCovers();
          setMangaChapters(res.chapters ?? []);
          setMangaSyncError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setMangaSyncError(
            err instanceof Error ? err.message : 'Unable to reach Suwayomi'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setMangaSyncing(false);
      });

    return () => {
      cancelled = true;
    };
  }, [entry.id, entry.category, activePart?.id, activePartSuwayomiMangaId]);

  const savedMangaPos = useMemo(
    () => (activePart ? readSavedMangaPosition(activePart.id) : null),
    [activePart?.id, readingChapter]
  );

  const continueMangaChapter = useMemo(() => {
    if (entry.category !== 'manga' || !activePart || mangaChapters.length === 0) {
      return null;
    }
    return selectContinueChapter(
      activePart.id,
      mangaChapters,
      activePart.current,
      savedMangaPos
    );
  }, [entry.category, activePart, mangaChapters, savedMangaPos]);

  const handleRefreshMangaChapters = async () => {
    if (!activePart?.suwayomiLink) return;
    setMangaSyncing(true);
    setMangaSyncError(null);
    try {
      const res = await apiClient.syncPartSuwayomi(activePart.id);
      clearSuwayomiFailedCovers();
      setMangaChapters(res.chapters ?? []);
    } catch (err) {
      setMangaSyncError(
        err instanceof Error ? err.message : 'Unable to reach Suwayomi'
      );
    } finally {
      setMangaSyncing(false);
    }
  };

  const handleUnlinkMangaPart = async () => {
    if (!activePart?.suwayomiLink) return;
    setMangaUnlinking(true);
    try {
      const updated = await apiClient.unlinkPartSuwayomi(activePart.id);
      setMangaChapters([]);
      setMangaSyncError(null);
      setMangaClampNotice(null);
      setReadingChapter(null);
      applyUpdatedEntry(updated);
    } catch (err) {
      setMangaSyncError(
        err instanceof Error ? err.message : 'Unlink failed'
      );
    } finally {
      setMangaUnlinking(false);
    }
  };

  const handleOpenMangaChapter = (chapter: PartChapter) => {
    if (!activePart) return;
    const readingSectionId = shouldAutoMoveToReading(entry, sections);
    if (readingSectionId) {
      onMoveToSection(entry.id, readingSectionId);
    }
    markedChaptersRef.current.delete(chapter.chapterId);
    setReadingChapter(chapter);
  };

  const handleMangaChapterLastPage = (chapter: PartChapter) => {
    if (!activePart) return;
    if (markedChaptersRef.current.has(chapter.chapterId)) return;
    markedChaptersRef.current.add(chapter.chapterId);

    const outcome = computeChapterReadOutcome({
      chapterNum: chapter.chapterNum,
      currentEp: activePart.current,
      totalEps: activePart.total,
      isRewatch: entry.isRewatch,
    });

    if (outcome.exceededTotal && activePart.total !== null) {
      setMangaClampNotice(
        `Chapter ${chapter.chapterNum} exceeds this part's total (${activePart.total}). Progress stays clamped at ${activePart.total}.`
      );
    }

    if (outcome.shouldUpdate) {
      const prev = outcome.previousCurrent;
      const partId = activePart.id;
      if (serverOffline) {
        void queueOfflineMangaProgress(partId, outcome.nextCurrent);
      }
      onUpdatePartCounter(entry.id, partId, 'set', outcome.nextCurrent);
      onShowUndoToast?.(
        `Marked Chapter ${outcome.nextCurrent} read`,
        () => onUpdatePartCounter(entry.id, partId, 'set', prev)
      );
    }

    if (outcome.askCompleted && completedSection && currentSectionObj?.id !== completedSection.id) {
      setConfirmMangaComplete(true);
    }
  };

  const sections = useMemo(
    () => getCategorySections(state, entry.category),
    [state, entry.category]
  );
  const effectiveSectionId = getEffectiveSectionId(entry, sections);

  const safeStreamUrl = sanitizeUrl(entry.streamUrl, false);
  const safePartUrl = activePart ? sanitizeUrl(activePart.streamUrl, false) : '';
  const resolvedPlayback = resolvePlayback(entry, activePart, jellyfinConfig);
  const hasDualSources =
    Boolean(jellyfinConfig?.enabled) &&
    resolvedPlayback.sources.some((s) => s.kind === 'jellyfin') &&
    resolvedPlayback.sources.some((s) => s.kind === 'youtube');
  const effectiveSourceKind: 'jellyfin' | 'youtube' | null = hasDualSources
    ? preferredSource ?? 'jellyfin'
    : null;
  const watchPrimary =
    (effectiveSourceKind
      ? resolvedPlayback.sources.find((s) => s.kind === effectiveSourceKind)
      : null) ?? resolvedPlayback.primary;
  const watchLabel =
    entry.category === 'movie'
      ? 'Watch Movie'
      : `Watch ${formatEpisodeLabel(resolvedPlayback.seasonNum, resolvedPlayback.targetEpisode)}`;
  const watchBadge =
    watchPrimary?.kind === 'jellyfin'
      ? 'Jellyfin'
      : watchPrimary?.kind === 'youtube'
      ? 'YouTube'
      : null;

  const launchSource = (source: PlaybackSource, episodeNum?: number | null) => {
    const epNum = episodeNum ?? resolvedPlayback.targetEpisode;
    const seasonNum = resolvedPlayback.seasonNum;
    const epResolved = resolvePlaybackForEpisode(entry, activePart, epNum, jellyfinConfig);
    const ytSource = epResolved.sources.find((s) => s.kind === 'youtube');
    const jfSource = epResolved.sources.find((s) => s.kind === 'jellyfin');

    if (source.kind === 'jellyfin' && source.jellyfinItemId && jellyfinConfig?.enabled) {
      setTheater({
        source: 'jellyfin',
        jellyfinItemId: source.jellyfinItemId,
        videoId: ytSource?.videoId,
        playlistId: ytSource?.playlistId,
        episodeNum: epNum,
        seasonNum,
      });
      return;
    }

    if (source.kind === 'youtube' && source.videoId) {
      if (getYouTubeMode() === 'inline') {
        setTheater({
          source: 'youtube',
          videoId: source.videoId,
          playlistId: source.playlistId,
          jellyfinItemId: jfSource?.jellyfinItemId,
          episodeNum: epNum,
          seasonNum,
        });
        return;
      }
      recordExternalLaunch({
        mediaId: entry.id,
        partId: activePart?.id,
        episodeNum: epNum,
        seasonNum,
        label: formatEpisodeLabel(seasonNum, epNum) || entry.title,
      });
      window.open(source.url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (entry.category === 'anime' || entry.category === 'movie') {
      recordExternalLaunch({
        mediaId: entry.id,
        partId: activePart?.id,
        episodeNum: epNum,
        seasonNum,
        label: formatEpisodeLabel(seasonNum, epNum) || entry.title,
      });
    }
    window.open(source.url, '_blank', 'noopener,noreferrer');
  };

  const launchEpisode = (episodeNum: number) => {
    const resolved = resolvePlaybackForEpisode(entry, activePart, episodeNum, jellyfinConfig);
    const chosen =
      (preferredSource
        ? resolved.sources.find((s) => s.kind === preferredSource)
        : null) ?? resolved.primary;
    if (chosen) launchSource(chosen, episodeNum);
  };

  const relatedEntries = useMemo(
    () =>
      entry.relatedIds
        .map((id) => state.entries.find((e) => e.id === id))
        .filter((e): e is MediaEntry => Boolean(e)),
    [entry.relatedIds, state.entries]
  );

  const linkableCandidates = useMemo(() => {
    const q = relatedQuery.trim().toLowerCase();
    return state.entries.filter((candidate) => {
      if (candidate.id === entry.id) return false;
      if (!q) return true;
      return (
        candidate.title.toLowerCase().includes(q) ||
        candidate.category.toLowerCase().includes(q) ||
        candidate.subcategory.toLowerCase().includes(q)
      );
    });
  }, [state.entries, entry.id, relatedQuery]);

  const handleAddLabelSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newLabelText.trim();
    if (!cleaned) return;
    if (!entry.labels.includes(cleaned)) {
      onUpdateFlags(entry.id, { labels: [...entry.labels, cleaned] });
    }
    setNewLabelText('');
    setAddingLabel(false);
  };

  const handleRemoveLabel = (label: string) => {
    onUpdateFlags(entry.id, {
      labels: entry.labels.filter((l) => l !== label),
    });
  };

  const handleCustomIncrement = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePart) return;
    const val = Number(customInc);
    if (!Number.isFinite(val) || val <= 0) return;
    onUpdatePartCounter(entry.id, activePart.id, 'increment', val);
    setCustomInc('');
  };

  const handleDirectJump = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePart) return;
    const val = Number(jumpInput);
    if (!Number.isFinite(val) || val < 0) return;
    onUpdatePartCounter(entry.id, activePart.id, 'set', val);
    setJumpInput('');
  };

  const openAddPartModal = () => {
    const nextIdx = orderedParts.length + 1;
    setPartLabelDraft(
      entry.category === 'anime' ? `Season ${nextIdx}` : `Part ${nextIdx}`
    );
    setPartTotalDraft('');
    setPartUrlDraft('');
    setPartError(null);
    setPartModalMode('add');
  };

  const openEditPartModal = () => {
    if (!activePart) return;
    setPartLabelDraft(activePart.label);
    setPartTotalDraft(activePart.total !== null ? String(activePart.total) : '');
    setPartUrlDraft(activePart.streamUrl ?? '');
    setPartError(null);
    setPartModalMode('edit');
  };

  const handleSavePartModal = (e: React.FormEvent) => {
    e.preventDefault();
    const label = partLabelDraft.trim();
    if (!label) {
      setPartError('Part name is required.');
      return;
    }
    let total: number | null = null;
    if (partTotalDraft.trim() !== '') {
      const n = Number(partTotalDraft);
      if (!Number.isInteger(n) || n <= 0) {
        setPartError(
          'Total must be a positive whole number or blank for ongoing.'
        );
        return;
      }
      total = n;
    }
    const trimmedUrl = partUrlDraft.trim();
    if (trimmedUrl && !sanitizeUrl(trimmedUrl, false)) {
      setPartError('Season URL must start with http:// or https://.');
      return;
    }

    if (partModalMode === 'add') {
      onAddPart(entry.id, {
        label,
        total,
        streamUrl: trimmedUrl || undefined,
      });
    } else if (partModalMode === 'edit' && activePart) {
      onEditPart(entry.id, activePart.id, {
        label,
        total,
        streamUrl: trimmedUrl || undefined,
      });
    }
    setPartModalMode(null);
  };


  const ytEpisodesCount =
    activePart?.episodes?.filter((e) => e.youtubeVideoId).length ?? 0;
  const jellyfinEpisodesCount =
    activePart?.episodes?.filter((e) => e.jellyfinEpisodeId).length ?? 0;
  const museSearchUrl = `https://www.youtube.com/@MuseAsia/search?query=${encodeURIComponent(
    entry.title.trim()
  )}`;
  const aniOneSearchUrl = `https://www.youtube.com/@AniOneAsia/search?query=${encodeURIComponent(
    entry.title.trim()
  )}`;

  const applyUpdatedEntry = (updated: MediaEntry) => {
    onEntryUpdated?.(updated);
  };

  const handleYouTubePreview = async (pinOverride?: boolean) => {
    if (!activePart || !ytUrlDraft.trim()) return;
    const pin = pinOverride ?? ytPinToSeason;
    setSourceBusy('yt-sync');
    setSourceMsg(null);
    try {
      const prev = await apiClient.previewYouTubeForMedia(entry.id, {
        url: ytUrlDraft.trim(),
        partId: activePart.id,
        pinToSeason: pin,
      });
      setYtPastePreview(prev);
    } catch (err) {
      setYtPastePreview(null);
      setSourceMsg(err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setSourceBusy(null);
    }
  };

  const handleYouTubeLink = async () => {
    if (!activePart || !ytUrlDraft.trim()) return;
    setSourceBusy('yt-sync');
    setSourceMsg(null);
    try {
      const res = await apiClient.linkYouTubeForMedia(entry.id, {
        url: ytUrlDraft.trim(),
        partId: activePart.id,
        pinToSeason: ytPinToSeason,
        lockSource: true,
      });
      const refreshed = await apiClient.getMedia(entry.id);
      applyUpdatedEntry(refreshed);
      setYtUrlDraft('');
      setYtPastePreview(null);
      setSourceMsg(
        res.videoId
          ? 'Linked single YouTube video'
          : `Linked ${res.channel || 'YouTube playlist'} · ${res.syncedCount} eps synced (Locked)`
      );
    } catch (err) {
      setSourceMsg(err instanceof Error ? err.message : 'YouTube sync failed.');
    } finally {
      setSourceBusy(null);
    }
  };

  const handleYouTubeRefresh = async () => {
    if (!activePart) return;
    setSourceBusy('yt-sync');
    setSourceMsg(null);
    try {
      const res = await apiClient.syncYouTube(activePart.id);
      const updated: MediaEntry = {
        ...entry,
        parts: entry.parts.map((part) =>
          part.id === activePart.id
            ? {
                ...part,
                youtubePlaylistId: res.playlistId,
                youtubeChannel: res.channel || part.youtubeChannel,
                episodes: res.episodes,
              }
            : part
        ),
      };
      applyUpdatedEntry(updated);
      setSourceMsg(`Refreshed · ${res.syncedCount} eps synced`);
    } catch (err) {
      setSourceMsg(err instanceof Error ? err.message : 'YouTube refresh failed.');
    } finally {
      setSourceBusy(null);
    }
  };

  const handleYouTubeUnlink = async () => {
    if (!activePart) return;
    setSourceBusy('yt-unlink');
    setSourceMsg(null);
    try {
      const res = await apiClient.unlinkYouTube(activePart.id);
      const updated: MediaEntry = {
        ...entry,
        parts: entry.parts.map((part) =>
          part.id === activePart.id
            ? {
                ...part,
                youtubePlaylistId: '',
                youtubeChannel: '',
                episodes: res.episodes,
              }
            : part
        ),
      };
      applyUpdatedEntry(updated);
      setSourceMsg('YouTube playlist unlinked.');
    } catch (err) {
      setSourceMsg(err instanceof Error ? err.message : 'Unlink failed.');
    } finally {
      setSourceBusy(null);
    }
  };

  const setDiscoverFeedback = (
    kind: 'linked' | 'queued' | 'miss' | 'info' | 'error',
    text: string
  ) => {
    const key = Date.now();
    setYtDiscoverState({ kind, text, key });
  };

  const handleYouTubeAutoFind = async () => {
    setSourceBusy('yt-discover');
    setYtDiscoverState(null);
    try {
      const res = await apiClient.discoverYouTube(entry.id);
      if (res.linkedParts > 0) {
        const refreshed = await apiClient.getMedia(entry.id);
        applyUpdatedEntry(refreshed);
        setDiscoverFeedback(
          'linked',
          `Linked ${res.linkedParts} season${res.linkedParts === 1 ? '' : 's'} from Muse Asia / Ani-One Asia.`
        );
      } else if (res.queuedCount > 0) {
        const cands = await apiClient.youtubeCandidates(entry.id);
        setYtCandidates(cands.candidates ?? []);
        setDiscoverFeedback(
          'queued',
          `Found ${res.queuedCount} match${res.queuedCount === 1 ? '' : 'es'} needing review — check banner above.`
        );
      } else if (res.skipped === 'already_linked') {
        setDiscoverFeedback('info', 'All seasons are already linked.');
      } else if (res.skipped === 'empty_catalog') {
        setDiscoverFeedback(
          'miss',
          'Channel catalog is empty — refresh it in Settings → Playback Sources.'
        );
      } else {
        setDiscoverFeedback(
          'miss',
          'No verified JP-audio / ENG-sub match in Muse Asia or Ani-One Asia catalog.'
        );
      }
    } catch (err) {
      setDiscoverFeedback(
        'error',
        err instanceof Error ? err.message : 'Auto-find failed.'
      );
    } finally {
      setSourceBusy(null);
    }
  };

  const handleOpenManualLink = () => {
    setSourcesOpen(true);
    window.setTimeout(() => {
      ytUrlInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      ytUrlInputRef.current?.focus();
    }, 60);
  };

  const handleApproveDetailCandidate = async (cand: YouTubeCandidate) => {
    setSourceBusy(`yt-cand-${cand.id}`);
    setYtDiscoverState(null);
    try {
      const res = await apiClient.approveYouTubeCandidate(cand.id);
      const refreshed = await apiClient.getMedia(entry.id);
      applyUpdatedEntry(refreshed);
      setYtCandidates((prev) => prev.filter((c) => c.id !== cand.id));
      setDiscoverFeedback('linked', `Linked ${res.channel} · ${res.syncedCount} eps synced.`);
    } catch (err) {
      setDiscoverFeedback('error', err instanceof Error ? err.message : 'Link failed.');
    } finally {
      setSourceBusy(null);
    }
  };

  const handleDismissDetailCandidate = async (cand: YouTubeCandidate) => {
    setSourceBusy(`yt-cand-${cand.id}`);
    try {
      await apiClient.dismissYouTubeCandidate(cand.id);
      setYtCandidates((prev) => prev.filter((c) => c.id !== cand.id));
    } catch (err) {
      setDiscoverFeedback('error', err instanceof Error ? err.message : 'Dismiss failed.');
    } finally {
      setSourceBusy(null);
    }
  };

  const handleMovieYouTubeSave = async () => {
    const raw = movieYtDraft.trim();
    let videoId = raw;
    const watchMatch = raw.match(/[?&]v=([A-Za-z0-9_-]{11})/);
    const shortMatch = raw.match(/youtu\.be\/([A-Za-z0-9_-]{11})/);
    const shortsMatch = raw.match(/\/shorts\/([A-Za-z0-9_-]{11})/);
    if (watchMatch) videoId = watchMatch[1];
    else if (shortMatch) videoId = shortMatch[1];
    else if (shortsMatch) videoId = shortsMatch[1];
    if (videoId && !/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
      setSourceMsg('Enter a valid 11-character YouTube video ID or URL.');
      return;
    }
    setSourceBusy('yt-movie');
    setSourceMsg(null);
    try {
      const saved = await apiClient.updateMedia(entry.id, { youtubeVideoId: videoId });
      applyUpdatedEntry(saved);
      setSourceMsg(videoId ? 'YouTube video linked.' : 'YouTube video cleared.');
    } catch (err) {
      setSourceMsg(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSourceBusy(null);
    }
  };

  const handleJellyfinSearch = async () => {
    if (!jfQuery.trim()) return;
    setSourceBusy('jf-search');
    setSourceMsg(null);
    try {
      const res = await apiClient.searchJellyfin(
        jfQuery.trim(),
        entry.category === 'movie' ? 'movie' : 'anime'
      );
      setJfResults(res.results ?? []);
      if (!res.results?.length) setSourceMsg('No local Jellyfin matches.');
    } catch (err) {
      setSourceMsg(err instanceof Error ? err.message : 'Jellyfin search failed.');
    } finally {
      setSourceBusy(null);
    }
  };

  const handleJellyfinLink = async (itemId: string) => {
    setSourceBusy('jf-link');
    setSourceMsg(null);
    try {
      const res = await apiClient.linkJellyfin(entry.id, itemId);
      applyUpdatedEntry(res.entry);
      setSourceMsg(`Jellyfin linked · ${res.matchedEpisodes} episodes matched`);
    } catch (err) {
      setSourceMsg(err instanceof Error ? err.message : 'Jellyfin link failed.');
    } finally {
      setSourceBusy(null);
    }
  };

  const handleJellyfinUnlink = async () => {
    setSourceBusy('jf-unlink');
    setSourceMsg(null);
    try {
      const saved = await apiClient.unlinkJellyfin(entry.id);
      applyUpdatedEntry(saved);
      setSourceMsg('Jellyfin unlinked.');
    } catch (err) {
      setSourceMsg(err instanceof Error ? err.message : 'Jellyfin unlink failed.');
    } finally {
      setSourceBusy(null);
    }
  };

  const sourceInputStyle = {
    backgroundColor: 'var(--surface-2)',
    color: 'var(--label)',
    boxShadow: 'inset 0 0 0 1px var(--hairline)',
  } as React.CSSProperties;

  const sourcesPanel = sourcesOpen && (
    <div
      data-testid="sources-panel"
      className="space-y-4 rounded-[16px] px-5 py-4"
      style={{
        backgroundColor: 'var(--surface)',
        border: '1px solid var(--hairline)',
      }}
    >
      {sourceMsg && (
        <p className="text-[13px] font-medium" style={{ color: 'var(--label-2)' }}>
          {sourceMsg}
        </p>
      )}

      {/* YouTube source */}
      <div className="space-y-2.5">
        <p className="text-[13px] font-bold" style={{ color: 'var(--label)' }}>
          YouTube — Muse India / Muse Asia / Ani-One Asia
        </p>
        {entry.category === 'anime' && activePart ? (
          activePart.youtubePlaylistId ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px]" style={{ color: 'var(--label-2)' }}>
                {activePart.youtubeChannel || 'YouTube playlist'} · {ytEpisodesCount} eps
              </span>
              {activePart.youtubeSourceLocked && (
                <span
                  className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    color: 'var(--label-2)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                >
                  Locked
                </span>
              )}
              <button
                type="button"
                disabled={sourceBusy !== null}
                onClick={() => void handleYouTubeRefresh()}
                className="tv-btn-glass inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Refresh</span>
              </button>
              <button
                type="button"
                disabled={sourceBusy !== null}
                onClick={() => void handleYouTubeUnlink()}
                className="tv-btn-glass inline-flex h-8 items-center rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer disabled:opacity-60"
                style={{ color: 'var(--label-2)' }}
              >
                Unlink
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={ytUrlInputRef}
                  type="text"
                  aria-label="YouTube playlist or video URL"
                  value={ytUrlDraft}
                  onChange={(e) => {
                    setYtUrlDraft(e.target.value);
                    if (ytPastePreview) setYtPastePreview(null);
                  }}
                  placeholder="Paste playlist URL, iOS share link, ID, or video URL…"
                  className="h-9 min-w-[220px] flex-1 rounded-full px-3.5 text-base sm:text-[13px] focus:outline-none"
                  style={sourceInputStyle}
                />
                <button
                  type="button"
                  disabled={sourceBusy !== null || !ytUrlDraft.trim()}
                  onClick={() => void handleYouTubePreview()}
                  className="tv-btn-glass h-9 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer disabled:opacity-60"
                >
                  Preview
                </button>
                <button
                  type="button"
                  disabled={sourceBusy !== null || !ytUrlDraft.trim()}
                  onClick={() => void handleYouTubeLink()}
                  className="tv-btn-primary h-9 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-60"
                >
                  {ytPastePreview ? 'Confirm & Link' : 'Sync'}
                </button>
              </div>
              {entry.parts.length > 1 && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const next = !ytPinToSeason;
                      setYtPinToSeason(next);
                      if (ytPastePreview) void handleYouTubePreview(next);
                    }}
                    className="tv-btn-glass inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[11.5px] font-semibold cursor-pointer"
                  >
                    <span>
                      {ytPinToSeason
                        ? `Pinned to ${activePart.label} only`
                        : 'Auto-distribute across seasons'}
                    </span>
                  </button>
                </div>
              )}
              {ytPastePreview && (
                <div
                  data-testid="yt-paste-preview-box"
                  className="space-y-1.5 rounded-[14px] px-3.5 py-2.5 text-[12px] backdrop-blur-md"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline-strong)',
                  }}
                >
                  <div className="font-semibold">
                    {ytPastePreview.mode === 'video'
                      ? `Single video detected (${ytPastePreview.videoId})`
                      : `${ytPastePreview.channel || 'YouTube'} · ${ytPastePreview.totalResolved} playable eps`}
                  </div>
                  {ytPastePreview.groups.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {ytPastePreview.groups.map((g) => (
                        <span
                          key={g.partId}
                          className="tabular-nums rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                          style={{
                            backgroundColor: 'var(--surface-3)',
                            color: 'var(--label)',
                          }}
                        >
                          {g.label}: {g.mappedCount}
                          {g.total ? `/${g.total}` : ''}
                        </span>
                      ))}
                    </div>
                  )}
                  {ytPastePreview.warnings && ytPastePreview.warnings.length > 0 && (
                    <p className="text-[11.5px]" style={{ color: 'var(--label-2)' }}>
                      Note: {ytPastePreview.warnings.join(' · ')}
                    </p>
                  )}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3 pt-0.5">
                <a
                  href={museSearchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="search-muse-asia-link"
                  className="inline-flex items-center gap-1 text-[12.5px] font-semibold hover:underline"
                  style={{ color: 'var(--label)' }}
                >
                  <span>Search Muse Asia</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
                <a
                  href={aniOneSearchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="search-anione-asia-link"
                  className="inline-flex items-center gap-1 text-[12.5px] font-medium hover:underline"
                  style={{ color: 'var(--label-2)' }}
                >
                  <span>Search Ani-One</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>
          )
        ) : entry.category === 'movie' ? (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              aria-label="YouTube video URL or ID"
              value={movieYtDraft}
              onChange={(e) => setMovieYtDraft(e.target.value)}
              placeholder="Paste official YouTube video URL or ID…"
              className="h-9 min-w-[220px] flex-1 rounded-full px-3.5 text-base sm:text-[13px] focus:outline-none"
              style={sourceInputStyle}
            />
            <button
              type="button"
              disabled={sourceBusy !== null}
              onClick={() => void handleMovieYouTubeSave()}
              className="tv-btn-primary h-9 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-60"
            >
              {entry.youtubeVideoId ? 'Update' : 'Link'}
            </button>
          </div>
        ) : null}
      </div>

      {/* Jellyfin source (only when enabled in Settings) */}
      {jellyfinConfig?.enabled && (
        <div className="space-y-2.5 border-t pt-3.5" style={{ borderColor: 'var(--hairline)' }}>
          <p className="text-[13px] font-bold" style={{ color: 'var(--label)' }}>
            Jellyfin (local library)
          </p>
          {entry.jellyfinItemId ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px]" style={{ color: 'var(--label-2)' }}>
                Jellyfin linked
                {jellyfinEpisodesCount > 0 ? ` · ${jellyfinEpisodesCount} eps matched` : ''}
              </span>
              {jellyfinOffline && (
                <span
                  data-testid="detail-jellyfin-pc-offline"
                  className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                  style={{
                    backgroundColor: 'rgba(180, 83, 9, 0.22)',
                    color: '#f59e0b',
                    border: '1px solid rgba(245, 158, 11, 0.35)',
                  }}
                >
                  PC offline
                </span>
              )}
              <button
                type="button"
                disabled={sourceBusy !== null}
                onClick={() => void handleJellyfinUnlink()}
                className="tv-btn-glass inline-flex h-8 items-center rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer disabled:opacity-60"
                style={{ color: 'var(--label-2)' }}
              >
                Unlink
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  aria-label="Search local Jellyfin"
                  value={jfQuery}
                  onChange={(e) => setJfQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleJellyfinSearch();
                  }}
                  placeholder="Search your local Jellyfin library…"
                  className="h-9 min-w-[200px] flex-1 rounded-full px-3.5 text-base sm:text-[13px] focus:outline-none"
                  style={sourceInputStyle}
                />
                <button
                  type="button"
                  disabled={sourceBusy !== null || !jfQuery.trim()}
                  onClick={() => void handleJellyfinSearch()}
                  className="tv-btn-primary h-9 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-60"
                >
                  Search
                </button>
              </div>
              {jfResults && jfResults.length > 0 && (
                <div className="space-y-1.5">
                  {jfResults.map((cand) => (
                    <div
                      key={cand.id}
                      className="flex items-center justify-between gap-3 rounded-[12px] px-3 py-2"
                      style={{
                        backgroundColor: 'var(--surface-2)',
                        boxShadow: 'inset 0 0 0 1px var(--hairline)',
                      }}
                    >
                      <span className="min-w-0 truncate text-[13px] font-medium" style={{ color: 'var(--label)' }}>
                        {cand.name}
                        {cand.year ? <span style={{ color: 'var(--label-3)' }}> · {cand.year}</span> : null}
                        {cand.type ? <span style={{ color: 'var(--label-3)' }}> · {cand.type}</span> : null}
                      </span>
                      <button
                        type="button"
                        disabled={sourceBusy !== null}
                        onClick={() => void handleJellyfinLink(cand.id)}
                        className="tv-btn-primary h-8 shrink-0 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer disabled:opacity-60"
                      >
                        Link
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );

  const isCompletedManga =
    entry.category === 'manga' && isEntryInCompletedSection(entry, state.sections);
  const showMangaTotal = isCompletedManga && activePart?.total !== null;

  const isOngoingWithLatest =
    entry.category === 'manga' &&
    activePart?.total === null &&
    Boolean(entry.latestChapter && entry.latestChapter > 0);
  const progressDenominator =
    activePart && activePart.total && activePart.total > 0
      ? activePart.total
      : isOngoingWithLatest
      ? entry.latestChapter!
      : null;

  const progressPercent =
    activePart && progressDenominator && progressDenominator > 0
      ? Math.min(100, Math.round((activePart.current / progressDenominator) * 100))
      : null;

  const completedSection = useMemo(
    () =>
      sections.find(
        (s) => !s.isRewatchColumn && /^completed$/i.test(s.name.trim())
      ) ?? sections.find((s) => !s.isRewatchColumn && /completed/i.test(s.name)),
    [sections]
  );
  const currentSectionObj = useMemo(
    () => sections.find((s) => s.id === effectiveSectionId),
    [sections, effectiveSectionId]
  );
  const showMarkCompletedBar =
    entry.category !== 'movie' &&
    !entry.isRewatch &&
    Boolean(completedSection) &&
    currentSectionObj?.quickSlot === 'watching' &&
    isEntryFullyWatched(entry);

  const [completedToast, setCompletedToast] = useState<string | null>(null);
  useEffect(() => {
    if (!completedToast) return;
    const t = window.setTimeout(() => setCompletedToast(null), 4000);
    return () => window.clearTimeout(t);
  }, [completedToast]);

  const catMeta = CATEGORY_LABELS[entry.category];
  const heroProgress = formatCardProgress(entry, state.sections);
  const inlineMeta = [
    catMeta.name.toUpperCase(),
    entry.subcategory.toUpperCase(),
    entry.rating.toUpperCase(),
    ...(heroProgress ? [heroProgress.toUpperCase()] : []),
  ];

  // Bonus: Next Airing Episode Pill (only for active Watching / To Watch anime with future airing timestamp)
  let nextAiringText: string | null = null;
  if (
    entry.category === 'anime' &&
    !entry.isRewatch &&
    (effectiveSectionId === 'anime-watching' || effectiveSectionId === 'anime-to-watch') &&
    entry.nextAiringEp &&
    entry.nextAiringAt &&
    entry.nextAiringAt * 1000 > Date.now()
  ) {
    const diffMs = entry.nextAiringAt * 1000 - Date.now();
    const diffMin = Math.max(1, Math.round(diffMs / 60000));
    const diffHr = Math.round(diffMin / 60);
    const diffDay = Math.round(diffHr / 24);
    const rel = diffDay >= 1 ? `in ${diffDay}d` : diffHr >= 1 ? `in ${diffHr}h` : `in ${diffMin}m`;
    nextAiringText = `Ep ${entry.nextAiringEp} airs ${rel}`;
  }

  const isLight = resolvedTheme === 'light';

  const togglePillStyle = (active: boolean): React.CSSProperties => ({
    backgroundColor: active
      ? 'rgba(255, 255, 255, 0.16)'
      : 'rgba(255, 255, 255, 0.07)',
    color: active ? '#FFFFFF' : 'rgba(255, 255, 255, 0.82)',
    border: active
      ? '1px solid rgba(255, 255, 255, 0.35)'
      : '1px solid rgba(255, 255, 255, 0.14)',
    backdropFilter: 'blur(18px)',
    WebkitBackdropFilter: 'blur(18px)',
  });

  useEffect(() => {
    setNotesDraft(entry.notes ?? '');
    setNotesOpen(Boolean(entry.notes && entry.notes.trim()));
    setSynopsisExpanded(false);
  }, [entry.id, entry.notes]);

  useEffect(() => {
    const el = heroSentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        const first = entries[0];
        if (first) setShowStickyBar(!first.isIntersecting);
      },
      { threshold: 0 }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [entry.id]);

  const handleSaveNotes = async () => {
    if (notesSaving) return;
    setNotesSaving(true);
    setNotesSavedMsg(null);
    try {
      const updated = await apiClient.updateMedia(entry.id, {
        notes: notesDraft.trim(),
      });
      applyUpdatedEntry(updated);
      setNotesSavedMsg('Saved');
      setTimeout(() => setNotesSavedMsg(null), 1800);
    } catch {
      setNotesSavedMsg('Save failed');
    } finally {
      setNotesSaving(false);
    }
  };

  const activeSectionObj = sections.find((s) => s.id === effectiveSectionId);
  const formattedUpdatedAt = useMemo(
    () => formatDate(entry.updatedAt) || '—',
    [entry.updatedAt]
  );

  const playbackSourceSummary = useMemo(() => {
    if (entry.category === 'anime' && activePart) {
      const jfCount = jellyfinConfig?.enabled
        ? activePart.episodes?.filter((e) => e.jellyfinEpisodeId).length ?? 0
        : 0;
      const parts: string[] = [];
      if (jfCount > 0) parts.push(`Jellyfin · ${jfCount} eps`);
      if (activePart.youtubePlaylistId) {
        parts.push(`${activePart.youtubeChannel || 'YouTube'} · ${ytEpisodesCount} eps`);
      }
      return parts.length > 0 ? parts.join(' / ') : 'Not linked';
    }
    if (entry.category === 'movie') {
      const parts: string[] = [];
      if (jellyfinConfig?.enabled && entry.jellyfinItemId) parts.push('Jellyfin');
      if (entry.youtubeVideoId) parts.push('YouTube');
      return parts.length > 0 ? parts.join(' / ') : 'Not linked';
    }
    if (entry.category === 'manga' && activePart?.suwayomiLink) {
      return mangaChapters.length > 0
        ? `Suwayomi Local · ${mangaChapters.length} ch`
        : 'Suwayomi Local';
    }
    return entry.chapterCountSource ? `Synced (${entry.chapterCountSource})` : 'Manual';
  }, [entry.category, entry.youtubeVideoId, entry.jellyfinItemId, entry.chapterCountSource, activePart, ytEpisodesCount, jellyfinConfig?.enabled, mangaChapters.length]);

  const detailHeroSection = (
    <section
      className={`relative flex w-full flex-col justify-between ${
        isLight
          ? 'rounded-[20px] shadow-[0_20px_50px_rgba(0,0,0,0.16)]'
          : 'bg-black'
      }`}
      style={{
        minHeight:
          entry.category === 'movie'
            ? isLight
              ? 'clamp(400px, 54vh, 560px)'
              : 'clamp(420px, 58vh, 580px)'
            : isLight
            ? 'clamp(310px, 40vh, 420px)'
            : 'clamp(320px, 43vh, 440px)',
      }}
    >
      {/* Background backdrop layer holds overflow-hidden so foreground controls/popovers are never clipped */}
      <div
        className={`pointer-events-none absolute inset-0 overflow-hidden ${
          isLight ? 'rounded-[20px]' : ''
        }`}
        style={{
          background:
            'linear-gradient(145deg, #1C1C1E 0%, #121214 55%, #0A0A0C 100%)',
        }}
      >
        {entry.bannerUrl ? (
          <CoverArt
            key={entry.id}
            entry={{
              id: entry.id,
              title: entry.title,
              coverUrl: entry.bannerUrl,
              fallbackCoverUrl: undefined,
            }}
            size="lg"
            monogramSize="lg"
            eager
          />
        ) : entry.coverUrl || (entry.category === 'manga' && getSuwayomiCoverProxyUrl(entry)) ? (
          <img
            src={
              (entry.category === 'manga' && getSuwayomiCoverProxyUrl(entry)) ||
              entry.coverUrl
            }
            alt=""
            aria-hidden="true"
            data-testid="detail-hero-ambient-backdrop"
            referrerPolicy="no-referrer"
            loading="eager"
            decoding="async"
            onError={(e) => {
              const img = e.currentTarget;
              if (entry.coverUrl && img.src !== entry.coverUrl) {
                img.src = entry.coverUrl;
              } else {
                img.style.display = 'none';
              }
            }}
            className="h-full w-full scale-110 object-cover object-center opacity-30 blur-2xl"
          />
        ) : null}

        {/* Seamless atmospheric gradient scrim dissolving smoothly into page canvas */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background: isLight
              ? 'linear-gradient(to top, rgba(0,0,0,0.88) 0%, rgba(0,0,0,0.52) 42%, rgba(0,0,0,0.16) 76%, rgba(0,0,0,0.34) 100%), radial-gradient(ellipse 65% 85% at 12% 88%, rgba(0,0,0,0.68) 0%, rgba(0,0,0,0) 75%)'
              : 'linear-gradient(to top, var(--bg) 0%, rgba(0,0,0,0.82) 28%, rgba(0,0,0,0.34) 68%, rgba(0,0,0,0.46) 100%), linear-gradient(to right, rgba(0,0,0,0.82) 0%, rgba(0,0,0,0.28) 55%, rgba(0,0,0,0.40) 100%)',
          }}
        />
      </div>

      {/* Floating Top Controls: Back (top-left) + Edit & Delete (top-right) */}
      <div className="relative z-10 flex items-center justify-between px-4 pt-[calc(env(safe-area-inset-top,0px)+8px)] sm:px-8 lg:px-10 lg:pt-5">
        <button
          type="button"
          onClick={onBack}
          className="tv-hero-btn-glass inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back</span>
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenEditModal}
            data-testid="detail-edit-btn"
            className="tv-hero-btn-glass inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold cursor-pointer"
          >
            <Edit3 className="h-3.5 w-3.5" />
            <span>Edit</span>
          </button>
          <button
            type="button"
            onClick={() => setConfirmDeleteEntry(true)}
            aria-label={`Delete ${entry.title}`}
            title="Delete entry"
            className="tv-hero-btn-glass flex h-9 w-9 items-center justify-center rounded-full cursor-pointer"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* 2-Column Atmospheric Hero: Left (2:3 Poster + Title + Synopsis + Action Pills) | Right (Frosted Info Card + Status/Rating) */}
      <div className="relative z-10 w-full px-8 pt-12 pb-8 lg:px-10 sm:pt-16">
        <div className="grid grid-cols-1 items-end gap-6 lg:grid-cols-12">
          {/* Left Column (~62%): Crisp 2:3 poster preserved on ALL categories + Title + Synopsis + Actions */}
          <div className="flex items-end gap-5 lg:col-span-7">
            <div
              data-testid="detail-cover-poster"
              className={`hidden aspect-[2/3] shrink-0 overflow-hidden rounded-[14px] sm:block ${
                entry.category === 'movie' ? 'w-32 md:w-40' : 'w-28 md:w-32'
              }`}
              style={{
                backgroundColor: '#141416',
                boxShadow:
                  '0 18px 42px rgba(0,0,0,0.62), 0 0 0 1px rgba(255,255,255,0.18)',
              }}
            >
              <CoverArt
                key={`${entry.id}-portrait`}
                entry={entry}
                monogramSize="md"
                objectPosition="top"
                eager
              />
            </div>
            <div className="min-w-0 flex-1 space-y-3">
            <div className="space-y-1.5">
              {entry.category !== 'movie' && (
                <div className="flex flex-wrap items-center gap-2">
                  {activeSectionObj && (
                    <StatusBadge
                      label={formatSectionName(activeSectionObj.name)}
                      isRewatch={entry.isRewatch}
                      size="xs"
                      overHero
                    />
                  )}
                  {entry.releaseYear && (
                    <span className="tv-hero-capsule rounded-full px-2.5 py-1 tabular-nums">
                      {entry.releaseYear}
                    </span>
                  )}
                  {entry.category === 'manga' && hasSuwayomiSource(entry) && (
                    <span
                      data-testid="detail-local-manga-chip"
                      className="tv-hero-capsule rounded-full px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-[0.06em]"
                    >
                      Local
                    </span>
                  )}
                </div>
              )}
              <h1 className="font-display text-[30px] leading-[1.06] font-bold tracking-[-0.03em] text-white sm:text-[40px] text-balance">
                {entry.title}
              </h1>
              {entry.category !== 'movie' && (
                <p className="tabular-nums text-[12px] font-semibold tracking-[0.06em] text-white/78">
                  {inlineMeta.join(' · ')}
                </p>
              )}
              {entry.category === 'anime' && entry.synopsis && (
                <div className="pt-1" data-testid="detail-synopsis">
                  <p
                    className={`text-[13.5px] leading-relaxed text-white/82 ${
                      synopsisExpanded ? '' : 'line-clamp-3'
                    }`}
                  >
                    {entry.synopsis}
                  </p>
                  {entry.synopsis.length > 220 && (
                    <button
                      type="button"
                      onClick={() => setSynopsisExpanded((v) => !v)}
                      className="mt-1 text-[12px] font-semibold text-white/90 underline underline-offset-2 cursor-pointer"
                    >
                      {synopsisExpanded ? 'Show less' : 'Read more'}
                    </button>
                  )}
                </div>
              )}
              {nextAiringText && (
                <span
                  data-testid="next-airing-pill"
                  className="inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold text-white/90"
                  style={{
                    backgroundColor: 'rgba(255, 255, 255, 0.12)',
                    border: '1px solid rgba(255, 255, 255, 0.22)',
                    backdropFilter: 'blur(12px)',
                    WebkitBackdropFilter: 'blur(12px)',
                  }}
                >
                  {nextAiringText}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
              {entry.category === 'manga' && continueMangaChapter && (
                <button
                  type="button"
                  onClick={() => handleOpenMangaChapter(continueMangaChapter)}
                  data-testid="detail-read-cta"
                  className="tv-hero-btn-primary inline-flex h-10 items-center gap-2 rounded-full px-5 text-[14px] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  <span>
                    {activePart && activePart.current > 0
                      ? `Continue${continueMangaChapter.chapterNum > 0 ? ` Ch. ${continueMangaChapter.chapterNum}` : ''}`
                      : `Read${continueMangaChapter.chapterNum >= 0 ? ` Ch. ${continueMangaChapter.chapterNum}` : ''}`}
                  </span>
                  <span className="rounded-full bg-black/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
                    Local
                  </span>
                </button>
              )}
              {watchPrimary && (
                <>
                  <button
                    type="button"
                    onClick={() => launchSource(watchPrimary)}
                    data-testid="detail-watch-cta"
                    className="tv-hero-btn-primary inline-flex h-10 items-center gap-2 rounded-full px-5 text-[14px] font-semibold whitespace-nowrap shrink-0"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>{watchLabel}</span>
                    {watchBadge && (
                      <span className="rounded-full bg-black/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
                        {watchBadge}
                      </span>
                    )}
                  </button>
                  {hasDualSources ? (
                    <div
                      data-testid="detail-source-switcher"
                      className="inline-flex h-10 items-center rounded-full border border-white/20 bg-black/40 p-1 backdrop-blur-md"
                      role="group"
                      aria-label="Choose playback source"
                    >
                      <button
                        type="button"
                        aria-pressed={effectiveSourceKind === 'jellyfin'}
                        onClick={() => setPreferredSource('jellyfin')}
                        className={`h-8 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer transition-colors ${
                          effectiveSourceKind === 'jellyfin'
                            ? 'bg-white text-black'
                            : 'text-white/80 hover:text-white'
                        }`}
                      >
                        Jellyfin
                      </button>
                      <button
                        type="button"
                        aria-pressed={effectiveSourceKind === 'youtube'}
                        onClick={() => setPreferredSource('youtube')}
                        className={`h-8 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer transition-colors ${
                          effectiveSourceKind === 'youtube'
                            ? 'bg-white text-black'
                            : 'text-white/80 hover:text-white'
                        }`}
                      >
                        YouTube
                      </button>
                    </div>
                  ) : (
                    resolvedPlayback.sources
                      .filter((s) => s.kind !== watchPrimary.kind)
                      .map((source) => (
                        <button
                          key={source.kind}
                          type="button"
                          onClick={() => launchSource(source)}
                          data-testid={`detail-watch-alt-${source.kind}`}
                          className="tv-hero-btn-glass inline-flex h-10 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold whitespace-nowrap shrink-0"
                        >
                          <span>{source.label}</span>
                          <ExternalLink className="h-3.5 w-3.5 opacity-75" />
                        </button>
                      ))
                  )}
                </>
              )}

              {/* Compact "Appears on" Glass Popover (replaces 3 action-looking toggle buttons) */}
              {(() => {
                const activeCount =
                  Number(entry.isHome) +
                  Number(entry.isBanner) +
                  Number(entry.isRewatch);
                return (
                  <div className="relative">
                    <button
                      type="button"
                      data-testid="detail-appears-on-btn"
                      aria-expanded={appearsMenuOpen}
                      onClick={() => setAppearsMenuOpen((v) => !v)}
                      className="inline-flex h-10 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 hover:brightness-110"
                      style={togglePillStyle(activeCount > 0)}
                    >
                      <Home className="h-3.5 w-3.5" />
                      <span>
                        Appears on{activeCount > 0 ? ` · ${activeCount}` : ''}
                      </span>
                      <ChevronDown
                        className={`h-3.5 w-3.5 transition-transform ${
                          appearsMenuOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    {appearsMenuOpen && (
                      <>
                        <button
                          type="button"
                          aria-label="Close appears on menu"
                          onClick={() => setAppearsMenuOpen(false)}
                          className="fixed inset-0 z-30 cursor-default"
                        />
                        <div
                          data-testid="detail-appears-on-popover"
                          className="tv-vibrancy-strong animate-tv-fade absolute top-12 left-0 z-40 w-56 space-y-1 rounded-[16px] p-2"
                          style={{ border: '1px solid var(--hairline-strong)' }}
                        >
                          <button
                            type="button"
                            data-testid="detail-toggle-home"
                            aria-pressed={entry.isHome}
                            onClick={() =>
                              onUpdateFlags(entry.id, { isHome: !entry.isHome })
                            }
                            className="flex w-full items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-[13px] font-medium transition-colors hover:bg-white/10 cursor-pointer"
                            style={{ color: 'var(--label)' }}
                          >
                            <span className="flex items-center gap-2">
                              <Home className="h-3.5 w-3.5 opacity-80" />
                              <span>Home</span>
                            </span>
                            <span
                              className="flex h-5 w-9 items-center rounded-full p-0.5 transition-colors"
                              style={{
                                backgroundColor: entry.isHome
                                  ? 'var(--cta-primary-bg)'
                                  : 'var(--surface-2)',
                              }}
                            >
                              <span
                                className={`h-4 w-4 rounded-full transition-transform ${
                                  entry.isHome ? 'translate-x-4' : 'translate-x-0'
                                }`}
                                style={{
                                  backgroundColor: entry.isHome
                                    ? 'var(--cta-primary-fg)'
                                    : 'var(--label-2)',
                                }}
                              />
                            </span>
                          </button>

                          <button
                            type="button"
                            data-testid="detail-toggle-banner"
                            aria-pressed={entry.isBanner}
                            onClick={() =>
                              onUpdateFlags(entry.id, {
                                isBanner: !entry.isBanner,
                              })
                            }
                            className="flex w-full items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-[13px] font-medium transition-colors hover:bg-white/10 cursor-pointer"
                            style={{ color: 'var(--label)' }}
                          >
                            <span className="flex items-center gap-2">
                              <Sparkles className="h-3.5 w-3.5 opacity-80" />
                              <span>Banner</span>
                            </span>
                            <span
                              className="flex h-5 w-9 items-center rounded-full p-0.5 transition-colors"
                              style={{
                                backgroundColor: entry.isBanner
                                  ? 'var(--cta-primary-bg)'
                                  : 'var(--surface-2)',
                              }}
                            >
                              <span
                                className={`h-4 w-4 rounded-full transition-transform ${
                                  entry.isBanner
                                    ? 'translate-x-4'
                                    : 'translate-x-0'
                                }`}
                                style={{
                                  backgroundColor: entry.isBanner
                                    ? 'var(--cta-primary-fg)'
                                    : 'var(--label-2)',
                                }}
                              />
                            </span>
                          </button>

                          <button
                            type="button"
                            data-testid="detail-toggle-rewatch"
                            aria-pressed={entry.isRewatch}
                            onClick={() =>
                              onUpdateFlags(entry.id, {
                                isRewatch: !entry.isRewatch,
                              })
                            }
                            className="flex w-full items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-[13px] font-medium transition-colors hover:bg-white/10 cursor-pointer"
                            style={{ color: 'var(--label)' }}
                          >
                            <span className="flex items-center gap-2">
                              <Repeat className="h-3.5 w-3.5 opacity-80" />
                              <span>{catMeta.quickRewatch}</span>
                            </span>
                            <span
                              className="flex h-5 w-9 items-center rounded-full p-0.5 transition-colors"
                              style={{
                                backgroundColor: entry.isRewatch
                                  ? 'var(--cta-primary-bg)'
                                  : 'var(--surface-2)',
                              }}
                            >
                              <span
                                className={`h-4 w-4 rounded-full transition-transform ${
                                  entry.isRewatch
                                    ? 'translate-x-4'
                                    : 'translate-x-0'
                                }`}
                                style={{
                                  backgroundColor: entry.isRewatch
                                    ? 'var(--cta-primary-fg)'
                                    : 'var(--label-2)',
                                }}
                              />
                            </span>
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })()}
            </div>
            </div>
          </div>

          {/* Right Column (~38%): Status/Rating Controls + Frosted Glass Info Card */}
          <div className="space-y-3 lg:col-span-5">
              <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                {/* Manual Status / Section Dropdown */}
                <div>
                  <label htmlFor="detail-section-select" className="sr-only">
                    Section / Status
                  </label>
                  <MonochromeSelect
                    id="detail-section-select"
                    testId="detail-section-select"
                    variant="hero"
                    align="right"
                    value={effectiveSectionId}
                    options={sections.map((sec) => ({
                      value: sec.id,
                      label: formatSectionName(sec.name),
                    }))}
                    onChange={(nextId) => onMoveToSection(entry.id, nextId)}
                  />
                </div>

                {/* Interactive Frosted 1-10 Star Rating Popover */}
                <RatingPopover
                  value={entry.rating}
                  variant="hero"
                  align="right"
                  testId="detail-rating-select"
                  onChange={(nextRating) =>
                    onUpdateFlags(entry.id, {
                      rating: nextRating,
                    })
                  }
                />
              </div>

              {/* Subtle Monochrome Labels Row + Quick Add */}
              <div className="flex flex-wrap items-center gap-1.5 lg:justify-end">
                {entry.labels.map((label) => (
                  <span
                    key={label}
                    className="inline-flex min-h-[36px] items-center gap-0.5 rounded-full bg-white/10 pl-3 pr-1 py-0.5 text-[12px] font-medium text-white/85 sm:min-h-[28px] sm:pl-2.5 sm:text-[11.5px]"
                  >
                    <span>{label}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveLabel(label)}
                      aria-label={`Remove label ${label}`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full opacity-70 transition-colors hover:bg-white/15 hover:opacity-100 cursor-pointer sm:h-6 sm:w-6"
                    >
                      <X className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                    </button>
                  </span>
                ))}

                {!addingLabel ? (
                  <button
                    type="button"
                    onClick={() => setAddingLabel(true)}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-full bg-white/10 px-3 py-1 text-[12px] font-medium text-white/75 transition-colors hover:bg-white/20 hover:text-white cursor-pointer sm:min-h-[28px] sm:px-2.5 sm:text-[11.5px]"
                  >
                    <Plus className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                    <span>Label</span>
                  </button>
                ) : (
                  <form
                    onSubmit={handleAddLabelSubmit}
                    className="inline-flex items-center gap-1"
                  >
                    <input
                      type="text"
                      autoFocus
                      aria-label="New label name"
                      value={newLabelText}
                      onChange={(e) => setNewLabelText(e.target.value)}
                      placeholder="Label…"
                      className="h-7 w-28 rounded-full bg-white/15 px-2.5 text-base sm:text-[11.5px] text-white placeholder-white/60 backdrop-blur-md focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="tv-hero-btn-primary h-7 rounded-full px-2.5 text-[11px] font-semibold cursor-pointer"
                    >
                      Add
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingLabel(false);
                        setNewLabelText('');
                      }}
                      aria-label="Cancel adding label"
                      className="tv-hero-btn-glass flex h-7 w-7 items-center justify-center rounded-full cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </form>
                )}
              </div>

              {/* Frosted Glass Info Card (omitted on Movies, which has dedicated Film Specs below) */}
              {entry.category !== 'movie' && (
                <dl
                  data-testid="detail-frosted-info-card"
                  className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-[18px] p-4 text-left backdrop-blur-xl sm:grid-cols-3 lg:grid-cols-2"
                  style={{
                    backgroundColor: 'rgba(18, 18, 20, 0.56)',
                    border: '1px solid rgba(255, 255, 255, 0.14)',
                  }}
                >
                  <div>
                    <dt className="text-[10px] font-semibold uppercase tracking-[0.06em] text-white/55">
                      Progress
                    </dt>
                    <dd className="mt-0.5 tabular-nums text-[12.5px] font-semibold text-white">
                      {formatCardProgress(entry, state.sections) || 'Not started'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10px] font-semibold uppercase tracking-[0.06em] text-white/55">
                      Format
                    </dt>
                    <dd className="mt-0.5 text-[12.5px] font-semibold text-white">
                      {catMeta.name} · {entry.subcategory}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10px] font-semibold uppercase tracking-[0.06em] text-white/55">
                      Release Year
                    </dt>
                    <dd className="mt-0.5 tabular-nums text-[12.5px] font-semibold text-white">
                      {entry.releaseYear ?? '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10px] font-semibold uppercase tracking-[0.06em] text-white/55">
                      Source
                    </dt>
                    <dd className="mt-0.5 truncate text-[12.5px] font-semibold text-white">
                      {playbackSourceSummary}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10px] font-semibold uppercase tracking-[0.06em] text-white/55">
                      Updated
                    </dt>
                    <dd className="mt-0.5 tabular-nums text-[12.5px] font-semibold text-white">
                      {formattedUpdatedAt}
                    </dd>
                  </div>
                </dl>
              )}
            </div>
        </div>
      </div>
    </section>
  );

  const personalNotesCard = (
    <section
      aria-label="Personal notes"
      data-testid="detail-notes-card"
      className="tv-glass-panel rounded-[18px] p-4 sm:p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setNotesOpen((v) => !v)}
          className="flex items-center gap-2 text-left cursor-pointer"
        >
          <span
            className="text-[13.5px] font-bold"
            style={{ color: 'var(--label)' }}
          >
            Personal Notes
          </span>
          <span className="text-[11.5px]" style={{ color: 'var(--label-3)' }}>
            {notesOpen ? 'Hide' : notesDraft.trim() ? 'View note' : 'Add note'}
          </span>
        </button>
        {notesSavedMsg && (
          <span
            className="text-[11.5px] font-semibold"
            style={{ color: 'var(--label-2)' }}
          >
            {notesSavedMsg}
          </span>
        )}
      </div>
      {notesOpen && (
        <div className="mt-3 space-y-2.5">
          <textarea
            rows={3}
            value={notesDraft}
            onChange={(e) => setNotesDraft(e.target.value)}
            placeholder="Write thoughts, review notes, or a marinate target…"
            className="w-full resize-y rounded-[14px] px-3.5 py-2.5 text-base sm:text-[13px] leading-relaxed focus:outline-none"
            style={{
              backgroundColor: 'var(--surface-2)',
              color: 'var(--label)',
              boxShadow: 'inset 0 0 0 1px var(--hairline)',
            }}
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={notesSaving || notesDraft.trim() === (entry.notes ?? '').trim()}
              onClick={() => void handleSaveNotes()}
              className="tv-btn-primary h-8 rounded-full px-4 text-[12px] font-semibold cursor-pointer disabled:opacity-50"
            >
              {notesSaving ? 'Saving…' : 'Save Note'}
            </button>
          </div>
        </div>
      )}
    </section>
  );

  return (
    <div data-testid="detail-view" className="flex w-full flex-1 flex-col pb-16">
      {/* Sticky Frosted Mini-Bar docked on scroll */}
      {showStickyBar && (
        <div
          data-testid="detail-sticky-bar"
          className="tv-topbar animate-tv-fade sticky top-0 z-30 flex items-center justify-between gap-3 px-4 pt-[calc(env(safe-area-inset-top,0px)+8px)] pb-2 sm:px-8 lg:h-14 lg:px-10 lg:py-0"
          style={{ borderBottom: '1px solid var(--hairline)' }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={onBack}
              aria-label="Back"
              className="tv-btn-icon-glass flex h-8 w-8 shrink-0 items-center justify-center cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <span
              className="font-display truncate text-[15px] font-bold"
              style={{ color: 'var(--label)' }}
            >
              {entry.title}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {entry.category === 'manga' && continueMangaChapter ? (
              <button
                type="button"
                onClick={() => handleOpenMangaChapter(continueMangaChapter)}
                className="tv-btn-primary inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer whitespace-nowrap"
              >
                <BookOpen className="h-3 w-3" />
                <span>
                  {activePart && activePart.current > 0 ? 'Continue' : 'Read'}
                </span>
              </button>
            ) : watchPrimary ? (
              <button
                type="button"
                onClick={() => launchSource(watchPrimary)}
                className="tv-btn-primary inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer whitespace-nowrap"
              >
                <Play className="h-3 w-3 fill-current" />
                <span>{watchLabel}</span>
              </button>
            ) : activePart ? (
              <button
                type="button"
                onClick={() =>
                  onUpdatePartCounter(entry.id, activePart.id, 'increment', 1)
                }
                className="tv-btn-primary inline-flex h-8 items-center rounded-full px-3.5 text-[12px] font-semibold cursor-pointer whitespace-nowrap"
              >
                +1
              </button>
            ) : null}
            <div className="hidden sm:block">
              <MonochromeSelect
                variant="compact"
                align="right"
                value={effectiveSectionId}
                options={sections.map((sec) => ({ value: sec.id, label: sec.name }))}
                onChange={(nextId) => onMoveToSection(entry.id, nextId)}
              />
            </div>
            <RatingPopover
              value={entry.rating}
              variant="surface"
              compact
              align="right"
              testId="sticky-rating-popover-trigger"
              onChange={(nextRating) =>
                onUpdateFlags(entry.id, { rating: nextRating })
              }
            />
          </div>
        </div>
      )}

      {/* 1. Full-Bleed (Dark) or Rounded Floating (Light) Apple TV Hero Header */}
      {isLight ? (
        <div className="w-full px-8 pt-4 lg:px-10">{detailHeroSection}</div>
      ) : (
        detailHeroSection
      )}
      <div ref={heroSentinelRef} className="h-px w-full" aria-hidden="true" />

      {/* Main Content Body: Full-Width px-8 lg:px-10 aligned with Hero */}
      <div className="w-full space-y-7 px-8 pt-5 lg:px-10">
        {entry.category === 'anime' && personalNotesCard}
        {completedToast && (
          <div
            data-testid="mark-completed-toast"
            role="status"
            className="animate-tv-fade rounded-[12px] px-4 py-2.5 text-[13px] font-medium"
            style={{
              backgroundColor: 'var(--surface)',
              color: 'var(--label)',
              boxShadow: 'inset 0 0 0 1px var(--hairline-strong)',
            }}
          >
            {completedToast}
          </div>
        )}

        {showMarkCompletedBar && completedSection && (
          <div
            data-testid="mark-completed-bar"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3"
            style={{
              backgroundColor: 'var(--surface)',
              border: '1px solid var(--hairline-strong)',
            }}
          >
            <span className="text-[13.5px] font-medium" style={{ color: 'var(--label)' }}>
              All parts finished
            </span>
            <button
              type="button"
              data-testid="mark-completed-btn"
              onClick={() => {
                onMoveToSection(entry.id, completedSection.id);
                setCompletedToast(`Moved “${entry.title}” to ${formatSectionName(completedSection.name)}.`);
              }}
              className="tv-btn-primary inline-flex min-h-[40px] sm:min-h-0 h-8 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer whitespace-nowrap"
            >
              <Check className="h-3.5 w-3.5" />
              <span>Mark Completed</span>
            </button>
          </div>
        )}

        {/* 2. Compact Seasons / Parts Section (ANIME & MANGA ONLY — hidden for Movies) */}
        {entry.category !== 'movie' && (
          <section
            aria-label="Seasons and progress"
            data-testid="seasons-section"
            className="space-y-3"
          >
            {/* Separated Season Navigation (left) + Action Cluster (right) */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div
                role="tablist"
                aria-label="Select season or part"
                data-testid="season-nav-group"
                className="flex flex-wrap items-center gap-1.5"
              >
                {orderedParts.map((part) => {
                  const selected = activePart?.id === part.id;
                  return (
                    <button
                      key={part.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => {
                        setSelectedPartId(part.id);
                        setCustomInc('');
                        setJumpInput('');
                      }}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-semibold transition-all cursor-pointer whitespace-nowrap"
                      style={{
                        backgroundColor: selected
                          ? 'var(--cta-primary-bg)'
                          : 'var(--surface)',
                        color: selected
                          ? 'var(--cta-primary-fg)'
                          : 'var(--label-2)',
                        boxShadow: selected
                          ? 'none'
                          : 'inset 0 0 0 1px var(--hairline)',
                      }}
                    >
                      <span>{part.label}</span>
                      <span
                        className="tabular-nums text-[11.5px]"
                        style={{ opacity: selected ? 0.72 : 0.7 }}
                      >
                        {entry.category === 'manga'
                          ? part.total !== null && part.total > 0
                            ? `${part.current}/${part.total}`
                            : entry.latestChapter && entry.latestChapter > 0
                            ? `${part.current}/${entry.latestChapter}+`
                            : `Ch. ${part.current}`
                          : `${part.current}/${part.total ?? '∞'}`}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div
                data-testid="season-action-group"
                className="flex flex-wrap items-center gap-1.5 sm:ml-auto sm:border-l sm:pl-3"
                style={{ borderColor: 'var(--hairline)' }}
              >
                {entry.category === 'anime' && (
                  <>
                    <button
                      type="button"
                      aria-pressed={sourcesOpen}
                      onClick={() => setSourcesOpen((v) => !v)}
                      data-testid="sources-toggle"
                      className="tv-btn-glass inline-flex min-h-[38px] sm:min-h-0 shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-[12.5px] font-medium cursor-pointer whitespace-nowrap"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      <span>Sources</span>
                    </button>
                    <button
                      type="button"
                      disabled={sourceBusy !== null}
                      onClick={() => void handleYouTubeAutoFind()}
                      data-testid="yt-auto-find-btn"
                      className="tv-btn-glass inline-flex min-h-[38px] sm:min-h-0 shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-medium cursor-pointer whitespace-nowrap disabled:opacity-60"
                    >
                      {sourceBusy === 'yt-discover' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {sourceBusy === 'yt-discover' ? 'Scanning…' : 'Auto-Find'}
                      </span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={openAddPartModal}
                  className="tv-btn-glass inline-flex min-h-[38px] sm:min-h-0 shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-[12.5px] font-medium cursor-pointer whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>
                    {entry.category === 'anime' ? 'Add Season' : 'Add Part'}
                  </span>
                </button>
              </div>
            </div>

            {/* Compact Active Season Card with Progress on Top + Unified Horizontal Control Bar */}
            {activePart ? (
              <div
                data-testid={`active-part-panel-${activePart.id}`}
                className="space-y-3.5 rounded-[16px] px-5 py-4"
                style={{
                  backgroundColor: 'var(--surface)',
                  border: '1px solid var(--hairline)',
                }}
              >
                {/* Row 1: Season label + Progress readout */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2
                      className="font-display text-[17px] font-bold"
                      style={{ color: 'var(--label)' }}
                    >
                      {activePart.label}
                    </h2>
                    {safePartUrl && (
                      <a
                        href={safePartUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[12px] font-medium opacity-75 transition-opacity hover:underline hover:opacity-100"
                        style={{ color: 'var(--label)' }}
                      >
                        <span>Season Link</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>

                  <p
                    className="tabular-nums text-[13.5px] font-semibold"
                    style={{ color: 'var(--label-2)' }}
                    data-testid="active-part-counter"
                  >
                    {entry.category === 'manga' ? (
                      activePart.total !== null && activePart.total > 0 ? (
                        <>
                          Chapter {activePart.current} / {activePart.total}
                          {progressPercent !== null ? ` · ${progressPercent}%` : ''}
                        </>
                      ) : isOngoingWithLatest ? (
                        <>
                          Chapter {activePart.current} / {entry.latestChapter} released · Ongoing
                        </>
                      ) : (
                        <>Chapter {activePart.current}</>
                      )
                    ) : (
                      <>
                        {catMeta.unitSingular} {activePart.current} /{' '}
                        {activePart.total !== null ? activePart.total : 'Ongoing'}
                        {progressPercent !== null ? ` · ${progressPercent}%` : ''}
                      </>
                    )}
                  </p>
                </div>

                {/* Progress Bar: strictly hidden for non-completed Manga (no misleading partial bar) */}
                {(entry.category === 'anime' || showMangaTotal) && (
                  <div
                    data-testid="detail-progress-bar"
                    className="h-[4px] w-full overflow-hidden rounded-full"
                    style={{ backgroundColor: 'var(--surface-2)' }}
                  >
                    <div
                      className="h-full rounded-full transition-[width] duration-300"
                      style={{
                        width: `${
                          progressPercent !== null
                            ? progressPercent
                            : activePart.current > 0
                            ? 35
                            : 0
                        }%`,
                        backgroundColor: 'var(--cta-primary-bg)',
                      }}
                    />
                  </div>
                )}

                {/* Compact Progress Controls Row: Catch Up (Manga) + Overflow (⋯) for Steppers / Custom / Jump + Edit/Delete */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <button
                        type="button"
                        data-testid="detail-progress-overflow-btn"
                        aria-expanded={progressOverflowOpen}
                        aria-label="Progress actions"
                        title="Quick increment & jump"
                        onClick={() => setProgressOverflowOpen((v) => !v)}
                        className="tv-btn-glass inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer"
                      >
                        <MoreHorizontal className="h-4 w-4" />
                        <span>Update Progress</span>
                      </button>

                      {progressOverflowOpen && (
                        <>
                          <button
                            type="button"
                            aria-label="Close progress menu"
                            onClick={() => setProgressOverflowOpen(false)}
                            className="fixed inset-0 z-30 cursor-default"
                          />
                          <div
                            data-testid="detail-progress-overflow-popover"
                            className="tv-vibrancy-strong animate-tv-fade absolute top-11 left-0 z-40 w-[290px] space-y-3 rounded-[18px] p-3.5"
                            style={{ border: '1px solid var(--hairline-strong)' }}
                          >
                            <div
                              data-testid="binge-steppers"
                              className="flex flex-wrap items-center gap-1.5"
                            >
                              {(entry.category === 'manga' ? [1, 5, 10, 25] : [1, 3, 12]).map((step) => (
                                <button
                                  key={step}
                                  type="button"
                                  onClick={() =>
                                    onUpdatePartCounter(
                                      entry.id,
                                      activePart.id,
                                      'increment',
                                      step
                                    )
                                  }
                                  aria-label={`Add ${step} to ${activePart.label}`}
                                  className="tv-stepper-pill tabular-nums h-9 min-w-[50px] rounded-full px-3.5 text-[13px] font-semibold cursor-pointer"
                                >
                                  +{step}
                                </button>
                              ))}
                            </div>

                            {/* Custom Increment: +[input] Apply */}
                            <form
                              onSubmit={(e) => {
                                handleCustomIncrement(e);
                                setProgressOverflowOpen(false);
                              }}
                              className="flex h-9 items-center justify-between rounded-full pl-3 pr-1"
                              style={{
                                backgroundColor: 'var(--surface-2)',
                                boxShadow: 'inset 0 0 0 1px var(--hairline)',
                              }}
                            >
                              <label htmlFor="custom-increment-input" className="sr-only">
                                Custom increment
                              </label>
                              <span
                                className="text-[12.5px] font-semibold"
                                style={{ color: 'var(--label-2)' }}
                              >
                                +
                              </span>
                              <input
                                id="custom-increment-input"
                                type="number"
                                min={1}
                                step="any"
                                value={customInc}
                                onChange={(e) => setCustomInc(e.target.value)}
                                placeholder="Custom"
                                className="tabular-nums min-w-0 flex-1 bg-transparent px-1.5 text-base sm:text-[12.5px] focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                style={{ color: 'var(--label)' }}
                              />
                              <button
                                type="submit"
                                className="tv-btn-glass h-7 rounded-full px-2.5 text-[11.5px] font-semibold cursor-pointer"
                              >
                                Apply
                              </button>
                            </form>

                            {/* Direct Jump: Jump to [input] Set */}
                            <form
                              onSubmit={(e) => {
                                handleDirectJump(e);
                                setProgressOverflowOpen(false);
                              }}
                              className="flex h-9 items-center justify-between rounded-full pl-3 pr-1"
                              style={{
                                backgroundColor: 'var(--surface-2)',
                                boxShadow: 'inset 0 0 0 1px var(--hairline)',
                              }}
                            >
                              <label htmlFor="direct-jump-input" className="sr-only">
                                Jump to exact number
                              </label>
                              <span
                                className="text-[11.5px] font-medium whitespace-nowrap"
                                style={{ color: 'var(--label-2)' }}
                              >
                                Jump to
                              </span>
                              <input
                                id="direct-jump-input"
                                type="number"
                                min={0}
                                step="any"
                                value={jumpInput}
                                onChange={(e) => setJumpInput(e.target.value)}
                                placeholder={String(activePart.current)}
                                className="tabular-nums min-w-0 flex-1 bg-transparent px-1.5 text-base sm:text-[12.5px] focus:outline-none"
                                style={{ color: 'var(--label)' }}
                              />
                              <button
                                type="submit"
                                className="tv-btn-glass h-7 rounded-full px-2.5 text-[11.5px] font-semibold cursor-pointer"
                              >
                                Set
                              </button>
                            </form>
                          </div>
                        </>
                      )}
                    </div>

                    {entry.category === 'manga' &&
                      entry.latestChapter != null &&
                      entry.latestChapter > activePart.current && (
                        <button
                          type="button"
                          data-testid="manga-catch-up-btn"
                          onClick={() =>
                            onUpdatePartCounter(
                              entry.id,
                              activePart.id,
                              'set',
                              entry.latestChapter!
                            )
                          }
                          className="tv-btn-primary tabular-nums h-9 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer"
                        >
                          Catch Up (Ch. {entry.latestChapter})
                        </button>
                      )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={openEditPartModal}
                      aria-label={`Edit ${activePart.label}`}
                      title="Edit part"
                      className="tv-btn-glass flex h-9 w-9 items-center justify-center rounded-full cursor-pointer"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    {orderedParts.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setConfirmDeletePart(activePart)}
                        aria-label={`Delete ${activePart.label}`}
                        title="Delete part"
                        className="tv-btn-glass flex h-9 w-9 items-center justify-center rounded-full cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div
                className="flex items-center justify-between rounded-[16px] px-5 py-4"
                style={{ backgroundColor: 'var(--surface)' }}
              >
                <p className="text-[13.5px]" style={{ color: 'var(--label-2)' }}>
                  No seasons or parts yet.
                </p>
                <button
                  type="button"
                  onClick={openAddPartModal}
                  className="tv-btn-primary rounded-full px-4 py-1.5 text-[12.5px] font-semibold cursor-pointer"
                >
                  Add First Part
                </button>
              </div>
            )}
            {sourcesPanel}
            {entry.category === 'manga' && activePart && (activePart.suwayomiLink || (deviceCacheStatus && deviceCacheStatus.cachedCount > 0)) && (
              <>
                {suwayomiOffline && !serverOffline && (
                  <div
                    data-testid="detail-suwayomi-pc-offline"
                    className="flex items-center justify-between gap-3 rounded-[14px] px-4 py-2.5 text-[13px]"
                    style={{
                      backgroundColor: 'rgba(180, 83, 9, 0.16)',
                      color: '#f59e0b',
                      border: '1px solid rgba(245, 158, 11, 0.35)',
                    }}
                  >
                    <span>
                      {(mangaCacheStatus && mangaCacheStatus.cachedCount > 0) || (deviceCacheStatus && deviceCacheStatus.cachedCount > 0)
                        ? `PC offline — ${Math.max(mangaCacheStatus?.cachedCount ?? 0, deviceCacheStatus?.cachedCount ?? 0)} cached chapters remain readable offline; uncached chapters will resume when the PC is back online.`
                        : 'PC offline — chapters and reading progress are saved locally; reading will resume when the PC is back online.'}
                    </span>
                  </div>
                )}
                <MangaChapterList
                partId={activePart.id}
                mediaId={entry.id}
                mediaTitle={entry.title}
                partLabel={activePart.label}
                subcategory={entry.subcategory}
                coverUrl={
                  getSuwayomiCoverProxyUrl(entry) ||
                  entry.coverUrl ||
                  entry.fallbackCoverUrl
                }
                totalEps={activePart.total}
                currentEp={activePart.current}
                chapters={mangaChapters}
                continueChapter={continueMangaChapter}
                syncing={mangaSyncing}
                syncError={serverOffline ? null : mangaSyncError}
                unlinking={mangaUnlinking}
                clampNotice={mangaClampNotice}
                onDismissClampNotice={() => setMangaClampNotice(null)}
                onOpenChapter={handleOpenMangaChapter}
                onRefresh={() => void handleRefreshMangaChapters()}
                onUnlink={() => void handleUnlinkMangaPart()}
                cacheStatus={mangaCacheStatus}
                deviceCacheStatus={deviceCacheStatus}
                suwayomiOffline={suwayomiOffline}
                serverOffline={serverOffline}
                onRefreshCacheStatus={() => void refreshMangaCacheStatus()}
                onRefreshDeviceCacheStatus={() => void refreshDeviceCacheStatus()}
              />
              </>
            )}
            {entry.category === 'anime' && activePart && (
              <AnimeEpisodeGrid
                part={activePart}
                seriesTitle={entry.title}
                jellyfinEnabled={Boolean(jellyfinConfig?.enabled)}
                onPlayEpisode={(epNum) => launchEpisode(epNum)}
                onJumpToEpisode={(epNum) => {
                  const prevCurrent = activePart.current;
                  if (epNum === prevCurrent) return;
                  onUpdatePartCounter(entry.id, activePart.id, 'set', epNum);
                  onShowUndoToast?.(
                    epNum > prevCurrent
                      ? `Marked ${activePart.label} Ep ${epNum} watched`
                      : `Set ${activePart.label} to Ep ${epNum}`,
                    () =>
                      onUpdatePartCounter(
                        entry.id,
                        activePart.id,
                        'set',
                        prevCurrent
                      )
                  );
                }}
              />
            )}
            {entry.category === 'anime' && ytCandidates.length > 0 && (
              <div
                data-testid="detail-yt-candidates-banner"
                className="space-y-2 rounded-[14px] p-3.5"
                style={{
                  backgroundColor: 'var(--surface)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
              >
                <p className="text-[12px] font-semibold uppercase tracking-[0.05em]" style={{ color: 'var(--label-2)' }}>
                  Suggested Official YouTube Match{ytCandidates.length > 1 ? 'es' : ''}
                </p>
                {ytCandidates.map((cand) => (
                  <div
                    key={cand.id}
                    className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 first:border-t-0 first:pt-0"
                    style={{ borderColor: 'var(--hairline)' }}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium" style={{ color: 'var(--label)' }}>
                        {cand.channelName} · {cand.rawTitle}
                      </p>
                      <p className="text-[11.5px]" style={{ color: 'var(--label-3)' }}>
                        {cand.partLabel ? `${cand.partLabel} · ` : ''}
                        {Math.round(cand.score * 100)}% match · {cand.videoCount} videos · {cand.reason}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={sourceBusy !== null}
                        onClick={() => void handleApproveDetailCandidate(cand)}
                        className="tv-btn-primary inline-flex h-8 items-center gap-1 rounded-full px-3 text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                      >
                        <Check className="h-3 w-3" />
                        <span>Link</span>
                      </button>
                      <button
                        type="button"
                        disabled={sourceBusy !== null}
                        onClick={() => void handleDismissDetailCandidate(cand)}
                        className="tv-btn-glass inline-flex h-8 items-center gap-1 rounded-full px-3 text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                      >
                        <X className="h-3 w-3" />
                        <span>Dismiss</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {ytDiscoverState && (
              <div
                key={ytDiscoverState.key}
                data-testid="yt-discover-status"
                role="status"
                className="animate-tv-fade flex flex-wrap items-center justify-between gap-2.5 rounded-[14px] px-4 py-3"
                style={{
                  backgroundColor: 'var(--surface)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
              >
                <p className="text-[12.5px] font-medium" style={{ color: 'var(--label)' }}>
                  {ytDiscoverState.text}
                </p>
                {ytDiscoverState.kind === 'miss' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={museSearchUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="yt-miss-search-link"
                      className="tv-btn-glass inline-flex min-h-[36px] sm:min-h-0 h-8 items-center gap-1 rounded-full px-3 text-[12px] font-semibold whitespace-nowrap"
                    >
                      <span>Search Muse Asia</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                    <a
                      href={aniOneSearchUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="yt-miss-search-anione-link"
                      className="tv-btn-glass inline-flex min-h-[36px] sm:min-h-0 h-8 items-center gap-1 rounded-full px-3 text-[12px] font-semibold whitespace-nowrap"
                    >
                      <span>Search Ani-One</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                    <button
                      type="button"
                      data-testid="yt-miss-manual-btn"
                      onClick={handleOpenManualLink}
                      className="tv-btn-primary inline-flex min-h-[36px] sm:min-h-0 h-8 items-center rounded-full px-3 text-[12px] font-semibold whitespace-nowrap cursor-pointer"
                    >
                      Link Manually
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* Manga Reading Dashboard Split */}
        {entry.category === 'manga' && (
          <section
            aria-label="Manga reading dashboard"
            data-testid="manga-reading-dashboard"
            className="grid grid-cols-1 gap-5 lg:grid-cols-12"
          >
            {/* Left column: Reading Summary & Arc/Volume Breakdown */}
            <div className="space-y-4 lg:col-span-6">
              <div className="tv-glass-panel rounded-[18px] p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3
                    className="font-display text-[15px] font-bold"
                    style={{ color: 'var(--label)' }}
                  >
                    {orderedParts.length > 1 ? 'Arc & Volume Breakdown' : 'Reading Summary'}
                  </h3>
                  {entry.latestChapter != null && (
                    <span
                      className="tabular-nums rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                      style={{
                        backgroundColor: 'var(--surface-2)',
                        color: 'var(--label-2)',
                      }}
                    >
                      Latest Ch. {entry.latestChapter}
                    </span>
                  )}
                </div>

                {orderedParts.length > 1 ? (
                  <div className="space-y-2">
                    {orderedParts.map((p) => {
                      const pct =
                        p.total && p.total > 0
                          ? Math.min(100, Math.round((p.current / p.total) * 100))
                          : null;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => setSelectedPartId(p.id)}
                          className="flex w-full items-center justify-between gap-3 rounded-[12px] px-3 py-2 text-left transition-colors cursor-pointer"
                          style={{
                            backgroundColor:
                              p.id === activePart?.id
                                ? 'var(--active-pill-bg)'
                                : 'var(--surface-2)',
                            border:
                              p.id === activePart?.id
                                ? '1px solid var(--hairline-strong)'
                                : '1px solid var(--hairline)',
                          }}
                        >
                          <span
                            className="truncate text-[13px] font-semibold"
                            style={{ color: 'var(--label)' }}
                          >
                            {p.label}
                          </span>
                          <span
                            className="tabular-nums shrink-0 text-[12px] font-medium"
                            style={{ color: 'var(--label-2)' }}
                          >
                            Ch. {p.current}
                            {p.total ? ` / ${p.total}` : ''}
                            {pct !== null ? ` (${pct}%)` : ''}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <dl className="grid grid-cols-2 gap-3 text-[12.5px]">
                    <div>
                      <dt className="text-[11px] font-semibold uppercase tracking-[0.05em]" style={{ color: 'var(--label-3)' }}>
                        Current Progress
                      </dt>
                      <dd className="mt-0.5 tabular-nums font-semibold" style={{ color: 'var(--label)' }}>
                        {activePart ? `Ch. ${activePart.current}${activePart.total ? ` / ${activePart.total}` : ''}` : '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] font-semibold uppercase tracking-[0.05em]" style={{ color: 'var(--label-3)' }}>
                        Unread Backlog
                      </dt>
                      <dd className="mt-0.5 tabular-nums font-semibold" style={{ color: 'var(--label)' }}>
                        {entry.latestChapter != null && activePart
                          ? `${Math.max(0, Math.round((entry.latestChapter - activePart.current) * 10) / 10)} ch`
                          : '—'}
                      </dd>
                    </div>
                  </dl>
                )}
              </div>
            </div>

            {/* Right column: Synopsis + Personal Notes / Marinate Target */}
            <div className="space-y-4 lg:col-span-6">
              {entry.synopsis && (
                <div className="tv-glass-panel rounded-[18px] p-4 sm:p-5 space-y-1.5">
                  <h3
                    className="font-display text-[15px] font-bold"
                    style={{ color: 'var(--label)' }}
                  >
                    Synopsis
                  </h3>
                  <p
                    className="text-[13px] leading-relaxed"
                    style={{ color: 'var(--label-2)' }}
                  >
                    {entry.synopsis}
                  </p>
                </div>
              )}
              {personalNotesCard}
            </div>
          </section>
        )}

        {/* Movies Cinematic Showcase — centered vertical rhythm spanning >50% of viewport */}
        {entry.category === 'movie' && (
          <section
            aria-label="Movie cinematic showcase"
            data-testid="movie-cinematic-showcase"
            className="grid grid-cols-1 gap-6 py-4 lg:grid-cols-12"
          >
            {/* Left column: Watched Toggle + Synopsis + Playback Sources */}
            <div className="space-y-5 lg:col-span-7">
              <div className="tv-glass-panel rounded-[20px] p-6 sm:p-7 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3
                    className="font-display text-[16px] font-bold"
                    style={{ color: 'var(--label)' }}
                  >
                    Overview
                  </h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="movie-watched-toggle"
                      onClick={() => {
                        const completedSec = sections.find((s) =>
                          s.name.toLowerCase().includes('completed')
                        );
                        const toWatchSec = sections.find((s) =>
                          s.quickSlot === 'to_watch'
                        );
                        const isWatched = isEntryInCompletedSection(entry, state.sections);
                        if (isWatched && toWatchSec) {
                          onMoveToSection(entry.id, toWatchSec.id);
                        } else if (!isWatched && completedSec) {
                          onMoveToSection(entry.id, completedSec.id);
                        }
                      }}
                      className={
                        isEntryInCompletedSection(entry, state.sections)
                          ? 'tv-btn-primary inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer'
                          : 'tv-btn-glass inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer'
                      }
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>
                        {isEntryInCompletedSection(entry, state.sections)
                          ? 'Watched'
                          : 'Mark Watched'}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={sourcesOpen}
                      onClick={() => setSourcesOpen((v) => !v)}
                      data-testid="sources-toggle-movie"
                      className="tv-btn-glass inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      <span>Sources</span>
                    </button>
                  </div>
                </div>

                <p
                  className="text-[13.5px] leading-relaxed"
                  style={{ color: 'var(--label-2)' }}
                >
                  {entry.synopsis ||
                    'No synopsis saved yet. Use Edit → Refresh Metadata to pull the official overview.'}
                </p>

                {sourcesPanel}
              </div>
            </div>

            {/* Right column: Frosted Film Specs Card + Personal Review/Notes */}
            <div className="space-y-5 lg:col-span-5">
              <div
                data-testid="movie-film-specs-card"
                className="tv-glass-panel rounded-[20px] p-6 space-y-4"
              >
                <h3
                  className="font-display text-[15px] font-bold"
                  style={{ color: 'var(--label)' }}
                >
                  Film Specs
                </h3>
                <dl className="grid grid-cols-2 gap-3 text-[12.5px]">
                  <div>
                    <dt className="text-[10.5px] font-semibold uppercase tracking-[0.06em]" style={{ color: 'var(--label-3)' }}>
                      Year
                    </dt>
                    <dd className="mt-0.5 tabular-nums font-semibold" style={{ color: 'var(--label)' }}>
                      {entry.releaseYear ?? '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10.5px] font-semibold uppercase tracking-[0.06em]" style={{ color: 'var(--label-3)' }}>
                      Category
                    </dt>
                    <dd className="mt-0.5 font-semibold" style={{ color: 'var(--label)' }}>
                      {entry.subcategory}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10.5px] font-semibold uppercase tracking-[0.06em]" style={{ color: 'var(--label-3)' }}>
                      Playback Source
                    </dt>
                    <dd className="mt-0.5 font-semibold" style={{ color: 'var(--label)' }}>
                      {playbackSourceSummary}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10.5px] font-semibold uppercase tracking-[0.06em]" style={{ color: 'var(--label-3)' }}>
                      Updated
                    </dt>
                    <dd className="mt-0.5 tabular-nums font-semibold" style={{ color: 'var(--label)' }}>
                      {formattedUpdatedAt}
                    </dd>
                  </div>
                </dl>
              </div>
              {personalNotesCard}
            </div>
          </section>
        )}

        {/* 3. Related Media Shelf (Visible comfortably near/within the initial fold) */}
        <section
          aria-label="Related media"
          data-testid="related-section"
          className="space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2
              className="font-display text-[19px] font-bold sm:text-[20px]"
              style={{ color: 'var(--label)' }}
            >
              Related
            </h2>
            <button
              type="button"
              onClick={() => {
                setRelatedQuery('');
                setRelatedModalOpen(true);
              }}
              className="tv-btn-glass inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium cursor-pointer"
            >
              <Link2 className="h-3.5 w-3.5" />
              <span>Link Related</span>
            </button>
          </div>

          {relatedEntries.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
              {relatedEntries.map((rel) => (
                <MediaCard
                  key={rel.id}
                  entry={rel}
                  sections={state.sections}
                  showCategoryBadge
                  onOpen={onOpenRelatedEntry}
                />
              ))}
            </div>
          ) : (
            <p className="text-[13.5px]" style={{ color: 'var(--label-3)' }}>
              No related titles linked yet. Connect movies, spin-offs, or source manga across categories.
            </p>
          )}
        </section>
      </div>

      {/* Unified Media Theater (Jellyfin HLS + YouTube with frosted dual-source switcher) */}
      {theater && (() => {
        const hasBoth =
          Boolean(jellyfinConfig?.enabled && theater.jellyfinItemId) &&
          Boolean(theater.videoId);
        const switcher = hasBoth ? (
          <div
            data-testid="theater-source-switcher"
            className="inline-flex items-center rounded-full border border-white/15 bg-white/10 p-0.5 backdrop-blur-md"
            role="group"
            aria-label="Playback source"
          >
            <button
              type="button"
              aria-pressed={theater.source === 'jellyfin'}
              onClick={() => setTheater((prev) => (prev ? { ...prev, source: 'jellyfin' } : prev))}
              className={`h-7 rounded-full px-3 text-[11.5px] font-semibold cursor-pointer transition-colors ${
                theater.source === 'jellyfin'
                  ? 'bg-white text-black'
                  : 'text-white/75 hover:text-white'
              }`}
            >
              Jellyfin
            </button>
            <button
              type="button"
              aria-pressed={theater.source === 'youtube'}
              onClick={() => setTheater((prev) => (prev ? { ...prev, source: 'youtube' } : prev))}
              className={`h-7 rounded-full px-3 text-[11.5px] font-semibold cursor-pointer transition-colors ${
                theater.source === 'youtube'
                  ? 'bg-white text-black'
                  : 'text-white/75 hover:text-white'
              }`}
            >
              YouTube
            </button>
          </div>
        ) : undefined;

        const handleTheaterMarkWatched = (episodeNum: number | null) => {
          if (entry.category === 'movie') {
            const completedSec = sections.find((s) =>
              s.name.toLowerCase().includes('completed')
            );
            if (completedSec) {
              onMoveToSection(entry.id, completedSec.id);
            }
            return;
          }
          if (activePart && episodeNum !== null) {
            onUpdatePartCounter(entry.id, activePart.id, 'set', episodeNum);
          }
        };

        if (theater.source === 'jellyfin' && theater.jellyfinItemId) {
          return (
            <JellyfinTheaterModal
              open={true}
              title={entry.title}
              mediaId={entry.id}
              partId={activePart?.id}
              isMovie={entry.category === 'movie'}
              seasonNum={theater.seasonNum}
              episodeNum={theater.episodeNum}
              episodeTitle={resolvedPlayback.episode?.title}
              jellyfinItemId={theater.jellyfinItemId}
              jellyfinConfig={jellyfinConfig}
              episodes={activePart?.episodes ?? []}
              currentProgress={activePart?.current ?? 0}
              sourceSwitcherSlot={switcher}
              onClose={() => setTheater(null)}
              onMarkWatched={handleTheaterMarkWatched}
            />
          );
        }

        if (theater.videoId) {
          return (
            <YouTubeTheaterModal
              open={true}
              title={entry.title}
              mediaId={entry.id}
              partId={activePart?.id}
              seasonNum={theater.seasonNum}
              episodeNum={theater.episodeNum}
              episodeTitle={resolvedPlayback.episode?.title}
              videoId={theater.videoId}
              playlistId={theater.playlistId}
              episodes={activePart?.episodes ?? []}
              currentProgress={activePart?.current ?? 0}
              sourceSwitcherSlot={switcher}
              onClose={() => setTheater(null)}
              onMarkWatched={handleTheaterMarkWatched}
            />
          );
        }
        return null;
      })()}

      {/* External-launch return prompt */}
      {returnToast && (
        <div
          data-testid="return-launch-toast"
          className="fixed bottom-6 left-1/2 z-[70] flex -translate-x-1/2 items-center gap-3 rounded-full border border-white/20 bg-black/90 px-4 py-2.5 text-white shadow-2xl backdrop-blur-md"
        >
          <p className="text-[13px] font-semibold">Finished {returnToast.label}?</p>
          <button
            type="button"
            onClick={() => {
              if (returnToast.partId && returnToast.episodeNum) {
                onUpdatePartCounter(entry.id, returnToast.partId, 'set', returnToast.episodeNum);
              } else if (activePart && returnToast.episodeNum) {
                onUpdatePartCounter(entry.id, activePart.id, 'set', returnToast.episodeNum);
              }
              setReturnToast(null);
              clearPendingLaunch();
            }}
            className="h-8 rounded-full bg-white px-3.5 text-[12.5px] font-semibold text-black hover:opacity-85"
          >
            Mark Watched
          </button>
          <button
            type="button"
            onClick={() => {
              setReturnToast(null);
              clearPendingLaunch();
            }}
            className="h-8 rounded-full bg-white/15 px-3.5 text-[12.5px] font-semibold text-white hover:bg-white/25"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Add / Edit Part Modal */}
      {partModalMode && (
        <div
          className="fixed inset-0 z-[65] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={
            partModalMode === 'add'
              ? 'Add Season or Part'
              : 'Edit Season or Part'
          }
        >
          <button
            type="button"
            aria-label="Close part modal"
            onClick={() => setPartModalMode(null)}
            className="fixed inset-0 backdrop-blur-[8px]"
            style={{ backgroundColor: 'var(--backdrop)' }}
          />
          <form
            onSubmit={handleSavePartModal}
            className="tv-vibrancy-strong animate-tv-modal relative z-10 w-full max-w-[440px] space-y-4 rounded-[20px] p-6"
            style={{
              boxShadow:
                'var(--shadow-modal), inset 0 0 0 1px var(--hairline-strong)',
            }}
          >
            <h3
              className="font-display text-[19px] font-bold"
              style={{ color: 'var(--label)' }}
            >
              {partModalMode === 'add'
                ? entry.category === 'manga'
                  ? 'Add Part / Arc'
                  : 'Add Season / Part'
                : entry.category === 'manga'
                ? 'Edit Part / Arc'
                : 'Edit Part'}
            </h3>

            {partError && (
              <p
                role="alert"
                className="text-[13px] font-medium"
                style={{ color: 'var(--label-2)' }}
              >
                {partError}
              </p>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="part-label-input"
                className="block text-[12.5px] font-medium"
                style={{ color: 'var(--label-2)' }}
              >
                Label *
              </label>
              <input
                id="part-label-input"
                type="text"
                autoFocus
                value={partLabelDraft}
                onChange={(e) => setPartLabelDraft(e.target.value)}
                placeholder={entry.category === 'manga' ? 'e.g. Volume 1 / Arc 2' : 'Season 5'}
                className="h-10 w-full rounded-[11px] px-3 text-base sm:text-[14px]"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="part-total-input"
                className="block text-[12.5px] font-medium"
                style={{ color: 'var(--label-2)' }}
              >
                Total {catMeta.unitSingular}s (leave blank for Ongoing)
              </label>
              <input
                id="part-total-input"
                type="number"
                min={1}
                step={1}
                value={partTotalDraft}
                onChange={(e) => setPartTotalDraft(e.target.value)}
                placeholder="Ongoing"
                className="tabular-nums h-10 w-full rounded-[11px] px-3 text-base sm:text-[14px]"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
              />
            </div>

            {entry.category !== 'manga' && (
              <div className="space-y-1.5">
                <label
                  htmlFor="part-url-input"
                  className="block text-[12.5px] font-medium"
                  style={{ color: 'var(--label-2)' }}
                >
                  Season / Part Stream URL (optional)
                </label>
                <input
                  id="part-url-input"
                  type="url"
                  value={partUrlDraft}
                  onChange={(e) => setPartUrlDraft(e.target.value)}
                  placeholder="https://…"
                  className="h-10 w-full rounded-[11px] px-3 text-base sm:text-[14px]"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                />
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPartModalMode(null)}
                className="tv-btn-glass rounded-full px-4 py-2 text-[13.5px] font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="tv-btn-primary rounded-full px-5 py-2 text-[13.5px] font-semibold cursor-pointer"
              >
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Link Related Entry Modal */}
      {relatedModalOpen && (
        <div
          className="fixed inset-0 z-[65] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Link related media"
        >
          <button
            type="button"
            aria-label="Close related modal"
            onClick={() => setRelatedModalOpen(false)}
            className="fixed inset-0 backdrop-blur-[8px]"
            style={{ backgroundColor: 'var(--backdrop)' }}
          />
          <div
            className="tv-vibrancy-strong animate-tv-modal relative z-10 flex max-h-[82dvh] w-full max-w-[520px] flex-col overflow-hidden rounded-[20px]"
            style={{
              boxShadow:
                'var(--shadow-modal), inset 0 0 0 1px var(--hairline-strong)',
            }}
          >
            <div
              className="flex items-center justify-between px-5 py-4"
              style={{ borderBottom: '1px solid var(--hairline)' }}
            >
              <h3
                className="font-display text-[18px] font-bold"
                style={{ color: 'var(--label)' }}
              >
                Link Related Entry
              </h3>
              <button
                type="button"
                onClick={() => setRelatedModalOpen(false)}
                aria-label="Close modal"
                className="tv-btn-glass flex h-8 w-8 items-center justify-center rounded-full cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-5">
              <div
                className="flex items-center gap-2 rounded-[12px] px-3"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
              >
                <Search className="h-4 w-4" style={{ color: 'var(--label-3)' }} />
                <input
                  type="text"
                  autoFocus
                  value={relatedQuery}
                  onChange={(e) => setRelatedQuery(e.target.value)}
                  placeholder="Search entries across Anime, Manga, Movies…"
                  className="h-10 flex-1 bg-transparent text-[14px] focus:outline-none"
                  style={{ color: 'var(--label)' }}
                />
              </div>

              <label
                className="flex items-center gap-2.5 text-[13px] cursor-pointer"
                style={{ color: 'var(--label-2)' }}
              >
                <input
                  type="checkbox"
                  checked={bidirectionalLink}
                  onChange={(e) => setBidirectionalLink(e.target.checked)}
                  className="h-4 w-4 accent-[#1D1D1F] dark:accent-white"
                />
                <span>Link both ways (bidirectional)</span>
              </label>

              <div className="max-h-[340px] space-y-1.5 overflow-y-auto pt-1">
                {linkableCandidates.map((cand) => {
                  const linked = entry.relatedIds.includes(cand.id);
                  return (
                    <div
                      key={cand.id}
                      className="flex items-center justify-between gap-3 rounded-[12px] p-2.5"
                      style={{
                        backgroundColor: 'var(--surface-2)',
                        boxShadow: linked
                          ? 'inset 0 0 0 1px var(--active-pill-border)'
                          : 'inset 0 0 0 1px var(--hairline)',
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="h-10 w-16 shrink-0 overflow-hidden rounded-[8px]">
                          <CoverArt
                            key={cand.id}
                            entry={cand}
                            monogramSize="sm"
                          />
                        </div>
                        <div className="min-w-0">
                          <p
                            className="truncate text-[14px] font-semibold"
                            style={{ color: 'var(--label)' }}
                          >
                            {cand.title}
                          </p>
                          <p
                            className="text-[11.5px]"
                            style={{ color: 'var(--label-2)' }}
                          >
                            {CATEGORY_LABELS[cand.category].name} ·{' '}
                            {cand.subcategory}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onToggleRelated(entry.id, cand.id, bidirectionalLink)
                        }
                        className={
                          linked
                            ? 'tv-btn-glass shrink-0 rounded-full px-3.5 py-1.5 text-[12px] font-semibold cursor-pointer'
                            : 'tv-btn-primary shrink-0 rounded-full px-3.5 py-1.5 text-[12px] font-semibold cursor-pointer'
                        }
                      >
                        {linked ? 'Unlink' : 'Link'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Ask before moving Manga to Completed when total_eps is known and reached */}
      {readingChapter && activePart && (
        <Suspense fallback={null}>
          <MangaReader
            open={true}
            mediaId={entry.id}
            mediaTitle={entry.title}
            subcategory={entry.subcategory}
            partId={activePart.id}
            chapter={readingChapter}
            orderedChapters={(() => {
              const p = partitionMangaChapters(mangaChapters);
              return [...p.numbered, ...p.extras];
            })()}
            onSelectChapter={(nextCh) => handleOpenMangaChapter(nextCh)}
            onLastPageReached={handleMangaChapterLastPage}
            onClose={() => setReadingChapter(null)}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={confirmMangaComplete && Boolean(completedSection)}
        title={`Mark “${entry.title}” as Completed?`}
        description={
          activePart && activePart.total
            ? `You reached Chapter ${activePart.total} of ${activePart.total}. Move this manga to ${formatSectionName(completedSection?.name ?? 'Completed')}?`
            : 'Move this manga to Completed?'
        }
        confirmLabel="Move to Completed"
        onCancel={() => setConfirmMangaComplete(false)}
        onConfirm={() => {
          setConfirmMangaComplete(false);
          if (completedSection) {
            onMoveToSection(entry.id, completedSection.id);
            setCompletedToast(
              `Moved “${entry.title}” to ${formatSectionName(completedSection.name)}.`
            );
          }
        }}
      />

      {/* Confirm Delete Entry */}
      <ConfirmDialog
        open={confirmDeleteEntry}
        title={`Delete “${entry.title}”?`}
        description="This removes the entry and all of its season progress from your local library."
        confirmLabel="Delete"
        destructive
        onCancel={() => setConfirmDeleteEntry(false)}
        onConfirm={() => {
          setConfirmDeleteEntry(false);
          onDeleteEntry(entry.id);
        }}
      />

      {/* Confirm Delete Part */}
      <ConfirmDialog
        open={Boolean(confirmDeletePart)}
        title={`Delete “${confirmDeletePart?.label ?? ''}”?`}
        description="This permanently removes this season/part and its counter."
        confirmLabel="Delete Part"
        destructive
        onCancel={() => setConfirmDeletePart(null)}
        onConfirm={() => {
          if (confirmDeletePart) {
            onDeletePart(entry.id, confirmDeletePart.id);
          }
          setConfirmDeletePart(null);
        }}
      />
    </div>
  );
}
