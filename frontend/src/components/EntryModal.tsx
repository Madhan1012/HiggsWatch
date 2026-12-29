import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Image as ImageIcon, Loader2, Plus, Sparkles, X } from 'lucide-react';
import { apiClient, type LookupCandidate, type LookupDetailPart, type YouTubeCatalogPreviewResult } from '../services/api';
import {
  formatLookupFormat,
  formatLookupSubtitle,
  formatSectionName,
  getCategorySections,
  getEffectiveSectionId,
  isValidOptionalUrl,
} from '../services/storage';
import {
  CATEGORY_LABELS,
  RATING_TIERS,
  type HiggsWatchState,
  type MainCategory,
  type MediaEntry,
  type RatingTier,
} from '../types/media';
import { Artwork, clearFailedUrl } from './Artwork';
import { MonochromeSelect } from './MonochromeSelect';

export interface EntryFormPayload {
  title: string;
  category: MainCategory;
  subcategory: string;
  sectionId: string;
  isHome: boolean;
  isBanner: boolean;
  isRewatch: boolean;
  rating: RatingTier;
  labels: string[];
  coverUrl?: string;
  bannerUrl?: string;
  coverSource?: string;
  bannerSource?: string;
  streamUrl?: string;
  jellyfinItemId?: string;
  youtubeVideoId?: string;
  altTitles?: string[];
  synopsis?: string;
  releaseYear?: number | null;
  notes?: string;
  autoLinkYouTube?: boolean;
  clearAniListId?: boolean;
  clearTmdbId?: boolean;
  mangadexId?: string;
  latestChapter?: number | null;
  clearLatestChapter?: boolean;
  chapterCountSource?: string;
  initialPart?: {
    label: string;
    current: number;
    total: number | null;
  };
  autoParts?: LookupDetailPart[];
}

interface EntryModalProps {
  open: boolean;
  mode: 'add' | 'edit';
  state: HiggsWatchState;
  defaultCategory?: MainCategory;
  editingEntry?: MediaEntry | null;
  onClose: () => void;
  onSubmit: (payload: EntryFormPayload) => void;
}

export function EntryModal({
  open,
  mode,
  state,
  defaultCategory = 'anime',
  editingEntry = null,
  onClose,
  onSubmit,
}: EntryModalProps) {
  const titleRef = useRef<HTMLInputElement>(null);
  const lookupWrapRef = useRef<HTMLDivElement>(null);

  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<MainCategory>(defaultCategory);
  const [subcategory, setSubcategory] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [rating, setRating] = useState<RatingTier>('Unrated');
  const [labels, setLabels] = useState<string[]>([]);
  const [altTitles, setAltTitles] = useState<string[]>([]);
  const [synopsis, setSynopsis] = useState('');
  const [releaseYear, setReleaseYear] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [labelDraft, setLabelDraft] = useState('');
  const [coverUrl, setCoverUrl] = useState('');
  const [bannerUrl, setBannerUrl] = useState('');
  const [coverSource, setCoverSource] = useState('');
  const [bannerSource, setBannerSource] = useState('');
  const [overwriteManual, setOverwriteManual] = useState(false);
  const [clearAniListId, setClearAniListId] = useState(false);
  const [clearTmdbId, setClearTmdbId] = useState(false);
  const [clearMangaDexId, setClearMangaDexId] = useState(false);
  const [latestChapterDraft, setLatestChapterDraft] = useState('');
  const [chapterCountSource, setChapterCountSource] = useState('');
  const [coverBroken, setCoverBroken] = useState(false);
  const [streamUrl, setStreamUrl] = useState('');
  const [jellyfinItemId, setJellyfinItemId] = useState('');
  const [youtubeVideoDraft, setYoutubeVideoDraft] = useState('');
  const [isHome, setIsHome] = useState(false);
  const [isBanner, setIsBanner] = useState(false);
  const [isRewatch, setIsRewatch] = useState(false);

  // Optional initial part setup (Add mode, Anime/Manga only)
  const [partLabel, setPartLabel] = useState('');
  const [partCurrent, setPartCurrent] = useState('');
  const [partTotal, setPartTotal] = useState('');
  const [autoParts, setAutoParts] = useState<LookupDetailPart[] | null>(null);

  // Live metadata lookup state
  const [lookupLoading, setLookupLoading] = useState(false);
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [lookupResults, setLookupResults] = useState<LookupCandidate[]>([]);
  const [lookupOpen, setLookupOpen] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [matchedCanonicalTitle, setMatchedCanonicalTitle] = useState<string | null>(null);
  const [metadataSummary, setMetadataSummary] = useState<string | null>(null);
  const [ytPreview, setYtPreview] = useState<YouTubeCatalogPreviewResult | null>(null);
  const [autoLinkYouTube, setAutoLinkYouTube] = useState(true);

  const [linksOpen, setLinksOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const catSubcategories = useMemo(
    () => state.subcategories[category] ?? [],
    [state.subcategories, category]
  );

  // Exclude isRewatchColumn from the section dropdown so Rewatch/Reread lives solely in the flag control.
  // Also place To Watch / To Read first logically (especially for Movies).
  const catSections = useMemo(() => {
    const raw = getCategorySections(state, category);
    const filtered = raw.filter(
      (s) => !s.isRewatchColumn || (mode === 'edit' && editingEntry?.sectionId === s.id)
    );
    return [...filtered].sort((a, b) => {
      const aToWatch = a.quickSlot === 'to_watch' ? 0 : 1;
      const bToWatch = b.quickSlot === 'to_watch' ? 0 : 1;
      if (aToWatch !== bToWatch) return aToWatch - bToWatch;
      return a.order - b.order;
    });
  }, [state, category, mode, editingEntry?.sectionId]);

  const titlePlaceholder =
    category === 'manga'
      ? 'e.g. Vagabond'
      : category === 'movie'
      ? 'e.g. Spirited Away'
      : 'e.g. Overlord';

  const linksSetCount = useMemo(() => {
    let count = 0;
    if (coverUrl.trim()) count++;
    if (bannerUrl.trim()) count++;
    if (streamUrl.trim()) count++;
    if (category !== 'manga' && youtubeVideoDraft.trim()) count++;
    if (category !== 'manga' && jellyfinItemId.trim()) count++;
    return count;
  }, [coverUrl, bannerUrl, streamUrl, category, youtubeVideoDraft, jellyfinItemId]);

  // Initialize fields on open
  useEffect(() => {
    if (!open) return;
    setError(null);
    setLinksOpen(false);
    setCoverBroken(false);
    setLabelDraft('');
    setOverwriteManual(false);
    setClearAniListId(false);
    setClearTmdbId(false);
    setClearMangaDexId(false);
    setAutoParts(null);
    setLookupResults([]);
    setLookupOpen(false);
    setLookupError(null);
    setDetailLoadingId(null);
    setMatchedCanonicalTitle(null);
    setMetadataSummary(null);
    setYtPreview(null);
    setAutoLinkYouTube(true);

    if (mode === 'edit' && editingEntry) {
      // Keep the entry's underlying non-rewatch sectionId selected; isRewatch is edited via the flag pill.
      const allCatSecs = getCategorySections(state, editingEntry.category);
      const rawSec = allCatSecs.find((s) => s.id === editingEntry.sectionId);
      const effSec = rawSec && !rawSec.isRewatchColumn
        ? rawSec.id
        : allCatSecs.find((s) => !s.isRewatchColumn)?.id ?? getEffectiveSectionId(editingEntry, state.sections);
      setTitle(editingEntry.title);
      setCategory(editingEntry.category);
      setSubcategory(editingEntry.subcategory);
      setSectionId(effSec);
      setRating(editingEntry.rating);
      setLabels(editingEntry.labels);
      setAltTitles(editingEntry.altTitles ?? []);
      setSynopsis(editingEntry.synopsis ?? '');
      setReleaseYear(editingEntry.releaseYear ?? null);
      setNotes(editingEntry.notes ?? '');
      setCoverUrl(editingEntry.coverUrl ?? '');
      setBannerUrl(editingEntry.bannerUrl ?? '');
      setCoverSource(editingEntry.coverSource ?? '');
      setBannerSource(editingEntry.bannerSource ?? '');
      setLatestChapterDraft(
        editingEntry.latestChapter !== null && editingEntry.latestChapter !== undefined
          ? String(editingEntry.latestChapter)
          : ''
      );
      setChapterCountSource(editingEntry.chapterCountSource ?? '');
      setStreamUrl(editingEntry.streamUrl ?? '');
      setJellyfinItemId(editingEntry.jellyfinItemId ?? '');
      setYoutubeVideoDraft(editingEntry.youtubeVideoId ?? '');
      setIsHome(editingEntry.isHome);
      setIsBanner(editingEntry.isBanner);
      setIsRewatch(editingEntry.isRewatch);
    } else {
      const cat = defaultCategory;
      const subs = state.subcategories[cat] ?? [];
      const secs = getCategorySections(state, cat);
      const defaultSec =
        secs.find((s) => s.quickSlot === 'to_watch') ??
        secs.find((s) => !s.isRewatchColumn) ??
        secs[0];

      setTitle('');
      setCategory(cat);
      setSubcategory(subs[0] ?? '');
      setSectionId(defaultSec?.id ?? '');
      setAltTitles([]);
      setSynopsis('');
      setReleaseYear(null);
      setNotes('');
      setRating('Unrated');
      setLabels([]);
      setCoverUrl('');
      setBannerUrl('');
      setCoverSource('');
      setBannerSource('');
      setLatestChapterDraft('');
      setChapterCountSource('');
      setStreamUrl('');
      setJellyfinItemId('');
      setYoutubeVideoDraft('');
      setIsHome(true);
      setIsBanner(false);
      setIsRewatch(false);
      setPartLabel(cat === 'anime' ? 'Season 1' : 'Main Story');
      setPartCurrent('0');
      setPartTotal('');
    }

    const timer = window.setTimeout(() => {
      const el = titleRef.current;
      if (!el) return;
      if (mode === 'add') {
        el.focus();
      } else {
        el.setSelectionRange(0, 0);
        el.scrollLeft = 0;
      }
    }, 30);
    return () => window.clearTimeout(timer);
  }, [open, mode, editingEntry?.id, editingEntry?.sectionId, defaultCategory]);

  // Keep subcategory & section valid ONLY when user switches category away from the entry's own category
  useEffect(() => {
    if (!open) return;
    if (mode === 'edit' && editingEntry && category === editingEntry.category) {
      return;
    }
    if (subcategory && !catSubcategories.includes(subcategory)) {
      setSubcategory(catSubcategories[0] ?? '');
    }
    if (sectionId && !catSections.some((s) => s.id === sectionId)) {
      const defaultSec =
        catSections.find((s) => s.quickSlot === 'to_watch') ??
        catSections.find((s) => !s.isRewatchColumn) ??
        catSections[0];
      setSectionId(defaultSec?.id ?? '');
    }
    if (mode === 'add') {
      setPartLabel(category === 'anime' ? 'Season 1' : 'Main Story');
    }
  }, [open, mode, editingEntry, category, catSubcategories, catSections, subcategory, sectionId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (lookupOpen) {
          e.preventDefault();
          e.stopPropagation();
          setLookupOpen(false);
          return;
        }
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, lookupOpen]);

  useEffect(() => {
    if (!lookupOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (lookupWrapRef.current && !lookupWrapRef.current.contains(e.target as Node)) {
        setLookupOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [lookupOpen]);

  if (!open) return null;

  const commitLabelDraft = () => {
    const pieces = labelDraft
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (pieces.length > 0) {
      setLabels((prev) => Array.from(new Set([...prev, ...pieces])));
      setLabelDraft('');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('Title is required.');
      titleRef.current?.focus();
      return;
    }
    if (!subcategory) {
      setError('Subcategory is required.');
      return;
    }
    if (!sectionId) {
      setError('Section / Status is required.');
      return;
    }
    if (!isValidOptionalUrl(coverUrl, true)) {
      setLinksOpen(true);
      setError('Cover URL must be a valid http(s) URL.');
      return;
    }
    if (!isValidOptionalUrl(bannerUrl, true)) {
      setLinksOpen(true);
      setError('Banner URL must be a valid http(s) URL.');
      return;
    }
    if (!isValidOptionalUrl(streamUrl, false)) {
      setLinksOpen(true);
      setError('Streaming/Site URL must be a valid http(s) URL.');
      return;
    }
    if (
      category !== 'manga' &&
      jellyfinItemId.trim() &&
      !/^[A-Za-z0-9_-]{1,64}$/.test(jellyfinItemId.trim())
    ) {
      setLinksOpen(true);
      setError('Jellyfin Item ID must contain only letters, numbers, "-" or "_".');
      return;
    }
    const parsedYouTubeVideoId = (() => {
      if (category === 'manga') return '';
      const raw = youtubeVideoDraft.trim();
      if (!raw) return '';
      const watch = raw.match(/[?&]v=([A-Za-z0-9_-]{11})/);
      if (watch) return watch[1];
      const short = raw.match(/youtu\.be\/([A-Za-z0-9_-]{11})/);
      if (short) return short[1];
      const shorts = raw.match(/\/shorts\/([A-Za-z0-9_-]{11})/);
      if (shorts) return shorts[1];
      return raw;
    })();
    if (
      category !== 'manga' &&
      parsedYouTubeVideoId &&
      !/^[A-Za-z0-9_-]{11}$/.test(parsedYouTubeVideoId)
    ) {
      setLinksOpen(true);
      setError('YouTube video must be a valid 11-character video ID or URL.');
      return;
    }

    // Merge any pending label text
    const pendingLabels = labelDraft
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const mergedLabels = Array.from(new Set([...labels, ...pendingLabels]));

    const selectedSectionObj = catSections.find((s) => s.id === sectionId);
    const effectiveRewatch = selectedSectionObj?.isRewatchColumn ? true : isRewatch;
    const nonRewatchSectionId = selectedSectionObj?.isRewatchColumn
      ? editingEntry?.sectionId &&
        catSections.some(
          (s) => s.id === editingEntry.sectionId && !s.isRewatchColumn
        )
        ? editingEntry.sectionId
        : catSections.find((s) => !s.isRewatchColumn)?.id ?? sectionId
      : sectionId;

    let initialPart: EntryFormPayload['initialPart'] = undefined;
    if (mode === 'add' && category !== 'movie') {
      const cur = partCurrent.trim() === '' ? 0 : Number(partCurrent);
      if (!Number.isFinite(cur) || cur < 0) {
        setError('Initial progress must be 0 or greater.');
        return;
      }
      let tot: number | null = null;
      if (partTotal.trim() !== '') {
        const parsedTot = Number(partTotal);
        if (!Number.isInteger(parsedTot) || parsedTot <= 0) {
          setError('Total must be a positive whole number or blank for ongoing.');
          return;
        }
        tot = parsedTot;
      }
      initialPart = {
        label: partLabel.trim() || (category === 'anime' ? 'Season 1' : 'Main Story'),
        current: tot !== null ? Math.min(cur, tot) : cur,
        total: tot,
      };
    }

    onSubmit({
      title: cleanTitle,
      category,
      subcategory,
      sectionId: nonRewatchSectionId,
      isHome,
      isBanner,
      isRewatch: effectiveRewatch,
      rating,
      labels: mergedLabels,
      coverUrl: coverUrl.trim() || undefined,
      bannerUrl: bannerUrl.trim() || undefined,
      coverSource: coverUrl.trim() ? coverSource || 'manual' : '',
      bannerSource: bannerUrl.trim() ? bannerSource || 'manual' : '',
      streamUrl: streamUrl.trim() || undefined,
      ...(category !== 'manga'
        ? {
            jellyfinItemId: jellyfinItemId.trim() || undefined,
            youtubeVideoId: parsedYouTubeVideoId || undefined,
          }
        : {}),
      ...(altTitles.length > 0 ? { altTitles } : {}),
      ...(synopsis.trim() ? { synopsis: synopsis.trim() } : {}),
      ...(releaseYear && releaseYear > 0 ? { releaseYear } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      ...(mode === 'add' && category === 'anime' ? { autoLinkYouTube } : {}),
      clearAniListId,
      clearTmdbId,
      ...(clearMangaDexId ? { mangadexId: '' } : {}),
      ...(category === 'manga'
        ? latestChapterDraft.trim() === ''
          ? { clearLatestChapter: true, latestChapter: null, chapterCountSource: '' }
          : {
              latestChapter: Number(latestChapterDraft),
              chapterCountSource: chapterCountSource || 'manual',
            }
        : {}),
      initialPart,
      autoParts: autoParts && autoParts.length > 0 ? autoParts : undefined,
    });
  };

  const handleTriggerLookup = async () => {
    if (lookupLoading || detailLoadingId) return;
    const q = title.trim();
    if (!q) {
      setLookupResults([]);
      setLookupError('Type a title first to auto-fill.');
      setLookupOpen(true);
      titleRef.current?.focus();
      return;
    }
    setLookupLoading(true);
    setLookupError(null);
    setLookupOpen(true);
    try {
      const res = await apiClient.lookup(category, q);
      setLookupResults(res.results ?? []);
      if (!res.results || res.results.length === 0) {
        setLookupError(`No matches found for “${q}”.`);
      }
    } catch (err) {
      setLookupResults([]);
      setLookupError(
        err instanceof Error ? err.message : 'Metadata lookup failed.'
      );
    } finally {
      setLookupLoading(false);
    }
  };

  const handleSelectCandidate = async (cand: LookupCandidate) => {
    setDetailLoadingId(`${cand.provider}:${cand.id}`);
    setLookupError(null);
    setMetadataSummary(null);
    setMatchedCanonicalTitle(null);
    try {
      const detail = await apiClient.lookupDetail(
        category,
        cand.provider,
        cand.id
      );
      const canonicalTitle = (detail.title || cand.title || '').trim();
      const updated: string[] = [];
      const missing: string[] = [];

      // Preserve the user's existing non-empty display title on Edit -> Refresh Metadata.
      if (mode === 'edit' && title.trim() !== '') {
        if (canonicalTitle && canonicalTitle !== title.trim()) {
          setMatchedCanonicalTitle(canonicalTitle);
        }
      } else if (canonicalTitle) {
        setTitle(canonicalTitle);
        updated.push('title');
      }

      if (detail.altTitles && detail.altTitles.length > 0) {
        setAltTitles(detail.altTitles);
      }
      if (detail.synopsis && detail.synopsis.trim()) {
        setSynopsis(detail.synopsis.trim());
      }
      if (detail.year && detail.year > 0) {
        setReleaseYear(detail.year);
      }
      if (mode === 'add' && category === 'anime') {
        void apiClient
          .previewYouTubeCatalog({
            title: canonicalTitle || title.trim(),
            altTitles: detail.altTitles ?? [],
            partsCount: detail.parts?.length ?? 1,
          })
          .then((prev) => {
            setYtPreview(prev.matches && prev.matches.length > 0 ? prev : null);
          })
          .catch(() => {
            setYtPreview(null);
          });
      }
      if (detail.subcategory && catSubcategories.includes(detail.subcategory)) {
        setSubcategory(detail.subcategory);
        updated.push('subcategory');
      }
      const isManualCover = mode === 'edit' && coverSource === 'manual' && !overwriteManual;
      const isManualBanner = mode === 'edit' && bannerSource === 'manual' && !overwriteManual;
      if (detail.coverUrl && !isManualCover) {
        clearFailedUrl(detail.coverUrl);
        setCoverUrl(detail.coverUrl);
        setCoverSource(detail.coverSource || cand.provider);
        setCoverBroken(false);
        updated.push('cover');
      } else if (!detail.coverUrl) {
        missing.push('official cover');
      }
      if (detail.bannerUrl && !isManualBanner) {
        clearFailedUrl(detail.bannerUrl);
        setBannerUrl(detail.bannerUrl);
        setBannerSource(detail.bannerSource || cand.provider);
        updated.push('banner');
      } else if (!detail.bannerUrl) {
        missing.push('16:9 banner');
      }
      if (detail.labels && detail.labels.length > 0) {
        setLabels((prev) => Array.from(new Set([...prev, ...detail.labels])));
        updated.push('genres');
      }
      if (category === 'manga') {
        const isManualCh = mode === 'edit' && chapterCountSource === 'manual' && !overwriteManual;
        const resolvedChapter =
          detail.latestChapter && detail.latestChapter > 0
            ? detail.latestChapter
            : detail.parts?.[0]?.total && detail.parts[0].total > 0
            ? detail.parts[0].total
            : null;
        if (resolvedChapter !== null && !isManualCh) {
          setLatestChapterDraft(String(resolvedChapter));
          setChapterCountSource(detail.chapterCountSource || cand.provider);
          updated.push('chapter count');
        } else if (resolvedChapter === null) {
          missing.push('chapter count');
        }
      }
      if (category !== 'movie' && detail.parts?.length > 0) {
        setAutoParts(detail.parts);
        updated.push(
          category === 'anime'
            ? `${detail.parts.length} season${detail.parts.length === 1 ? '' : 's'}`
            : 'part total'
        );
        if (mode === 'add') {
          setPartLabel(detail.parts[0].label);
          setPartCurrent('0');
          setPartTotal(
            detail.parts[0].total !== null && detail.parts[0].total !== undefined
              ? String(detail.parts[0].total)
              : ''
          );
        }
      }

      if (mode === 'edit') {
        const partsMsg: string[] = [];
        if (updated.length > 0) {
          partsMsg.push(`Updated ${updated.join(', ')}`);
        } else {
          partsMsg.push('No fields changed');
        }
        if (missing.length > 0) {
          partsMsg.push(`No ${missing.join(' or ')} returned`);
        }
        setMetadataSummary(partsMsg.join(' · '));
      }

      setLookupOpen(false);
    } catch (err) {
      setLookupError(
        err instanceof Error ? err.message : 'Could not fetch metadata details.'
      );
    } finally {
      setDetailLoadingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="entry-modal-title"
      data-testid="entry-modal"
    >
      <button
        type="button"
        aria-label="Close modal"
        onClick={onClose}
        className="fixed inset-0 backdrop-blur-[10px]"
        style={{ backgroundColor: 'var(--backdrop)' }}
      />

      <form
        onSubmit={handleSubmit}
        noValidate
        className="tv-vibrancy-strong animate-tv-modal relative z-10 flex max-h-[90dvh] w-full max-w-[580px] flex-col overflow-hidden rounded-[20px]"
        style={{
          boxShadow: 'var(--shadow-modal), inset 0 0 0 1px var(--hairline-strong)',
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-6 py-4"
          style={{ borderBottom: '1px solid var(--hairline)' }}
        >
          <h2
            id="entry-modal-title"
            className="font-display text-[20px] font-bold"
            style={{ color: 'var(--label)' }}
          >
            {mode === 'add' ? 'Add Entry' : `Edit ${editingEntry?.title ?? ''}`}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="tv-btn-glass flex h-8 w-8 items-center justify-center rounded-full cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {error && (
            <div
              role="alert"
              className="rounded-[12px] px-4 py-2.5 text-base sm:text-[13px] font-medium"
              style={{
                backgroundColor: 'rgba(255, 69, 58, 0.14)',
                color: 'var(--red)',
                boxShadow: 'inset 0 0 0 1px var(--red)',
              }}
            >
              {error}
            </div>
          )}

          {/* Required Field 1: Title + Monochrome Auto-fill */}
          <div ref={lookupWrapRef} className="relative space-y-1.5">
            <label
              htmlFor="entry-title-input"
              className="block text-[12.5px] font-semibold"
              style={{ color: 'var(--label-2)' }}
            >
              Title <span style={{ color: 'var(--red)' }}>*</span>
            </label>
            <div className="flex items-center gap-2">
              <input
                ref={titleRef}
                id="entry-title-input"
                type="text"
                required
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && lookupOpen) {
                    e.preventDefault();
                    void handleTriggerLookup();
                  }
                }}
                placeholder={titlePlaceholder}
                className="h-11 min-w-0 flex-1 rounded-[12px] px-3.5 text-base font-medium sm:text-[15px]"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
              />
              <button
                type="button"
                data-testid="autofill-btn"
                disabled={lookupLoading || Boolean(detailLoadingId)}
                onClick={() => void handleTriggerLookup()}
                className="tv-btn-glass inline-flex h-11 shrink-0 items-center gap-1.5 rounded-[12px] px-3.5 text-base sm:text-[13px] font-semibold whitespace-nowrap cursor-pointer disabled:opacity-60"
                style={{ color: 'var(--label)' }}
              >
                {lookupLoading || detailLoadingId ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span>
                  {lookupLoading
                    ? 'Searching…'
                    : detailLoadingId
                    ? 'Applying…'
                    : mode === 'edit'
                    ? 'Refresh Metadata'
                    : 'Auto-fill'}
                </span>
              </button>
            </div>

            {matchedCanonicalTitle && (
              <div
                data-testid="canonical-title-chip"
                className="flex flex-wrap items-center gap-2 rounded-[10px] px-3 py-1.5 text-[12px]"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label-2)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
              >
                <span className="min-w-0 truncate">
                  Matched: <strong style={{ color: 'var(--label)' }}>“{matchedCanonicalTitle}”</strong>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setTitle(matchedCanonicalTitle);
                    setMatchedCanonicalTitle(null);
                  }}
                  className="shrink-0 font-semibold underline underline-offset-2 cursor-pointer"
                  style={{ color: 'var(--label)' }}
                >
                  Use title
                </button>
              </div>
            )}

            {metadataSummary && (
              <p
                data-testid="metadata-refresh-summary"
                className="text-[12px] font-medium"
                style={{ color: 'var(--label-2)' }}
              >
                {metadataSummary}
              </p>
            )}

            {autoParts && autoParts.length > 0 && (
              <div
                data-testid="detected-seasons-strip"
                className="flex flex-wrap items-center gap-1.5 pt-0.5"
              >
                <span
                  className="text-[11px] font-semibold uppercase tracking-[0.05em]"
                  style={{ color: 'var(--label-3)' }}
                >
                  {mode === 'edit' ? 'Sync on save' : 'Detected'}
                </span>
                {autoParts.map((p, idx) => {
                  const shortLabel = p.label
                    .replace(/^Season\s+(\d+)/i, 'S$1')
                    .replace(/\s+Part\s+(\d+)/i, ' P$1');
                  return (
                    <span
                      key={`${p.label}-${idx}`}
                      className="tabular-nums rounded-full px-2 py-0.5 text-[11px] font-semibold"
                      style={{
                        backgroundColor: 'var(--surface-2)',
                        color: 'var(--label-2)',
                        boxShadow: 'inset 0 0 0 1px var(--hairline)',
                      }}
                    >
                      {p.total ? `${shortLabel} · ${p.total} ep` : shortLabel}
                    </span>
                  );
                })}
              </div>
            )}

            {mode === 'add' && category === 'anime' && ytPreview && ytPreview.matches.length > 0 && (
              <div
                data-testid="yt-catalog-preview-pill"
                className="flex flex-wrap items-center justify-between gap-2 rounded-full px-3.5 py-2 text-[12px] backdrop-blur-md"
                style={{
                  backgroundColor: 'var(--glass-fill, var(--surface-2))',
                  color: 'var(--label)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline-strong)',
                }}
              >
                <span className="min-w-0 truncate font-medium">
                  {ytPreview.primaryChannel || 'YouTube'} ·{' '}
                  {ytPreview.matchedSeasons > 1
                    ? `${ytPreview.matchedSeasons} seasons detected`
                    : `${ytPreview.matches[0]?.videoCount || 1}+ eps detected`}
                  {autoLinkYouTube ? ' · Auto-link on save' : ' · Auto-link off'}
                </span>
                <button
                  type="button"
                  onClick={() => setAutoLinkYouTube((v) => !v)}
                  className="shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold cursor-pointer transition-opacity hover:opacity-80"
                  style={{
                    backgroundColor: autoLinkYouTube ? 'var(--label)' : 'var(--surface-3)',
                    color: autoLinkYouTube ? 'var(--bg)' : 'var(--label-2)',
                  }}
                >
                  {autoLinkYouTube ? 'Auto-link: On' : 'Auto-link: Off'}
                </button>
              </div>
            )}

            {lookupOpen && (
              <div
                data-testid="autofill-results"
                className="absolute right-0 left-0 z-50 mt-1.5 max-h-[45dvh] overflow-y-auto overscroll-contain rounded-[14px] border border-black/15 bg-white p-1.5 shadow-[0_20px_50px_rgba(0,0,0,0.18)] sm:max-h-[300px] dark:border-white/15 dark:bg-[#1C1C1E] dark:shadow-[0_20px_50px_rgba(0,0,0,0.85)]"
              >
                <div className="flex items-center justify-between px-2.5 py-1.5">
                  <span
                    className="text-[11px] font-semibold uppercase tracking-[0.06em]"
                    style={{ color: 'var(--label-3)' }}
                  >
                    Select a match
                  </span>
                  <button
                    type="button"
                    onClick={() => setLookupOpen(false)}
                    className="rounded-full p-0.5 cursor-pointer"
                    style={{ color: 'var(--label-3)' }}
                    aria-label="Close results"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {lookupLoading && (
                  <div
                    className="flex items-center justify-center gap-2 py-5 text-base sm:text-[13px]"
                    style={{ color: 'var(--label-2)' }}
                  >
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Searching metadata…</span>
                  </div>
                )}

                {!lookupLoading && lookupError && (
                  <div
                    className="px-3 py-4 text-center text-base sm:text-[13px]"
                    style={{ color: 'var(--label-2)' }}
                  >
                    {lookupError}
                  </div>
                )}

                {!lookupLoading && lookupResults.length > 0 && (
                  <div className="space-y-1">
                    {lookupResults.map((cand) => {
                      const key = `${cand.provider}:${cand.id}`;
                      const busy = detailLoadingId === key;
                      const countText =
                        cand.category === 'anime' && cand.episodes
                          ? `${cand.episodes} ep`
                          : cand.category === 'manga' && cand.chapters
                          ? `${cand.chapters} ch`
                          : null;
                      const metaPill =
                        formatLookupSubtitle(cand.subtitle) ||
                        [
                          formatLookupFormat(cand.format) || cand.subcategory,
                          cand.countryOfOrigin || '',
                          cand.year ? String(cand.year) : '',
                        ]
                          .filter(Boolean)
                          .join(' · ');
                      const showCountText = Boolean(
                        countText && !(metaPill && /\b\d+\s*(?:ep|ch)\b/i.test(metaPill))
                      );

                      const isPinnedMatch =
                        mode === 'edit' &&
                        editingEntry &&
                        ((cand.provider === 'anilist' &&
                          editingEntry.anilistId &&
                          String(editingEntry.anilistId) === String(cand.id)) ||
                          (cand.provider === 'mangadex' &&
                            editingEntry.mangadexId &&
                            editingEntry.mangadexId === cand.id) ||
                          (cand.provider === 'tmdb' &&
                            editingEntry.tmdbId &&
                            String(editingEntry.tmdbId) === String(cand.id)));

                      return (
                        <button
                          key={key}
                          type="button"
                          disabled={Boolean(detailLoadingId)}
                          onClick={() => void handleSelectCandidate(cand)}
                          className="flex min-h-[52px] w-full items-center gap-3 rounded-[10px] px-2.5 py-2 text-left transition-colors hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer disabled:opacity-60 sm:min-h-0"
                        >
                          <div
                            className="h-12 w-9 shrink-0 overflow-hidden rounded-[6px]"
                            style={{ backgroundColor: '#141416' }}
                          >
                            {cand.coverUrl && (
                              <img
                                src={cand.coverUrl}
                                alt=""
                                loading="lazy"
                                decoding="async"
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover"
                              />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <p
                                className="truncate text-base sm:text-[13.5px] font-semibold"
                                style={{ color: 'var(--label)' }}
                              >
                                {cand.title}
                              </p>
                              {isPinnedMatch && (
                                <span
                                  className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em]"
                                  style={{
                                    backgroundColor: 'var(--cta-primary-bg)',
                                    color: 'var(--cta-primary-fg)',
                                  }}
                                >
                                  Pinned
                                </span>
                              )}
                            </div>
                            <div
                              className="mt-0.5 flex flex-wrap items-center gap-2 text-[11.5px]"
                              style={{ color: 'var(--label-2)' }}
                            >
                              {metaPill && (
                                <span
                                  className="rounded px-1.5 py-0.5 font-medium"
                                  style={{
                                    backgroundColor: 'var(--surface-2)',
                                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                                  }}
                                >
                                  {metaPill}
                                </span>
                              )}
                              {showCountText && <span>{countText}</span>}
                            </div>
                          </div>
                          {busy && (
                            <Loader2
                              className="h-4 w-4 shrink-0 animate-spin"
                              style={{ color: 'var(--label-2)' }}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Required Field 2: Main Category */}
          <div className="space-y-1.5">
            <span
              className="block text-[12.5px] font-semibold"
              style={{ color: 'var(--label-2)' }}
            >
              Main Category <span style={{ color: 'var(--red)' }}>*</span>
            </span>
            <div className="grid grid-cols-3 gap-2">
              {(['anime', 'manga', 'movie'] as MainCategory[]).map((cat) => {
                const selected = category === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setCategory(cat);
                      const nextSubs = state.subcategories[cat] ?? [];
                      if (!nextSubs.includes(subcategory)) {
                        setSubcategory(nextSubs[0] ?? '');
                      }
                      const rawSecs = getCategorySections(state, cat);
                      const nextSecs = rawSecs
                        .filter((s) => !s.isRewatchColumn || (mode === 'edit' && editingEntry?.sectionId === s.id))
                        .sort((a, b) => {
                          const aTW = a.quickSlot === 'to_watch' ? 0 : 1;
                          const bTW = b.quickSlot === 'to_watch' ? 0 : 1;
                          return aTW !== bTW ? aTW - bTW : a.order - b.order;
                        });
                      if (!nextSecs.some((s) => s.id === sectionId)) {
                        const defSec =
                          nextSecs.find((s) => s.quickSlot === 'to_watch') ??
                          nextSecs.find((s) => !s.isRewatchColumn) ??
                          nextSecs[0];
                        setSectionId(defSec?.id ?? '');
                      }
                      if (mode === 'add') {
                        setPartLabel(cat === 'anime' ? 'Season 1' : 'Main Story');
                      }
                    }}
                    className="min-h-[44px] sm:min-h-0 h-10 rounded-[11px] text-base sm:text-[13.5px] font-semibold transition-all cursor-pointer"
                    style={{
                      backgroundColor: selected
                        ? 'var(--cta-primary-bg)'
                        : 'var(--surface-2)',
                      color: selected
                        ? 'var(--cta-primary-fg)'
                        : 'var(--label-2)',
                      boxShadow: selected
                        ? 'none'
                        : 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    {CATEGORY_LABELS[cat].plural}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Required Fields 3 & 4: Subcategory + Section / Status */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="entry-subcategory-select"
                className="block text-[12.5px] font-semibold"
                style={{ color: 'var(--label-2)' }}
              >
                Subcategory <span style={{ color: 'var(--red)' }}>*</span>
              </label>
              <MonochromeSelect
                id="entry-subcategory-select"
                value={subcategory}
                options={catSubcategories.map((sub) => ({ value: sub, label: sub }))}
                onChange={setSubcategory}
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="entry-section-select"
                className="block text-[12.5px] font-semibold"
                style={{ color: 'var(--label-2)' }}
              >
                Section / Status <span style={{ color: 'var(--red)' }}>*</span>
              </label>
              <MonochromeSelect
                id="entry-section-select"
                testId="entry-section-select"
                value={sectionId}
                options={catSections.map((sec) => ({
                  value: sec.id,
                  label: formatSectionName(sec.name),
                }))}
                onChange={(nextId) => {
                  setSectionId(nextId);
                }}
              />
            </div>
          </div>

          {/* Optional Rating & Structural Tags */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="entry-rating-select"
                className="block text-[12.5px] font-semibold"
                style={{ color: 'var(--label-2)' }}
              >
                My Rating
              </label>
              <MonochromeSelect
                id="entry-rating-select"
                value={rating}
                options={RATING_TIERS.map((tier) => ({ value: tier, label: tier }))}
                onChange={(val) => setRating(val as RatingTier)}
              />
            </div>

            <div className="space-y-1.5">
              <span
                className="block text-[12.5px] font-semibold"
                style={{ color: 'var(--label-2)' }}
              >
                Visibility Tags
              </span>
              <div className="flex h-10 items-center gap-1.5">
                {[
                  { label: 'Home', active: isHome, toggle: () => setIsHome((v) => !v) },
                  { label: 'Banner', active: isBanner, toggle: () => setIsBanner((v) => !v) },
                  {
                    label: CATEGORY_LABELS[category].quickRewatch,
                    active: isRewatch,
                    toggle: () => setIsRewatch((v) => !v),
                  },
                ].map((tag) => (
                  <button
                    key={tag.label}
                    type="button"
                    aria-pressed={tag.active}
                    onClick={tag.toggle}
                    className="flex-1 min-h-[38px] sm:min-h-0 rounded-full py-1.5 text-[12px] font-semibold transition-colors cursor-pointer"
                    style={{
                      backgroundColor: tag.active
                        ? 'var(--active-pill-bg)'
                        : 'var(--inactive-pill-bg)',
                      color: tag.active
                        ? 'var(--active-pill-fg)'
                        : 'var(--label-2)',
                      boxShadow: tag.active
                        ? 'inset 0 0 0 1px var(--active-pill-border)'
                        : 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    {tag.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Collapsible Links & Artwork section (collapsed by default in Add & Edit) */}
          <div
            className="rounded-[14px]"
            style={{
              backgroundColor: 'var(--surface-2)',
              boxShadow: 'inset 0 0 0 1px var(--hairline)',
            }}
          >
            <button
              type="button"
              data-testid="links-artwork-toggle"
              aria-expanded={linksOpen}
              onClick={() => setLinksOpen((v) => !v)}
              className="flex min-h-[44px] w-full items-center justify-between gap-2 px-4 py-2.5 text-left cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <span
                  className="text-[12.5px] font-semibold"
                  style={{ color: 'var(--label)' }}
                >
                  Links &amp; Artwork
                </span>
                {linksSetCount > 0 && (
                  <span
                    className="tabular-nums rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                    style={{
                      backgroundColor: 'var(--surface)',
                      color: 'var(--label-2)',
                      boxShadow: 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    {linksSetCount} set
                  </span>
                )}
              </span>
              <ChevronDown
                aria-hidden="true"
                className={`h-4 w-4 transition-transform ${linksOpen ? 'rotate-180' : ''}`}
                style={{ color: 'var(--label-3)' }}
              />
            </button>

            {linksOpen && (
              <div
                className="space-y-4 border-t px-4 pt-3.5 pb-4"
                style={{ borderColor: 'var(--hairline)' }}
              >
          {/* Optional Cover Image URL (Portrait) + Banner URL (Landscape) with Provenance Pills */}
          <div className="space-y-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="entry-cover-url"
                  className="block text-[12.5px] font-semibold"
                  style={{ color: 'var(--label-2)' }}
                >
                  Cover URL (Portrait 2:3)
                </label>
                {coverSource && (
                  <span
                    className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold capitalize"
                    style={{
                      backgroundColor: 'var(--surface)',
                      color: 'var(--label-2)',
                      boxShadow: 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    {coverSource}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                {coverUrl.trim() === '' ? (
                  <div
                    data-testid="cover-url-empty-placeholder"
                    aria-hidden="true"
                    className="flex aspect-[2/3] w-11 shrink-0 items-center justify-center rounded-[8px]"
                    style={{
                      backgroundColor: 'var(--surface)',
                      color: 'var(--label-3)',
                      boxShadow: 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    <ImageIcon className="h-4 w-4" />
                  </div>
                ) : (
                  <div
                    data-testid="cover-url-preview"
                    className="aspect-[2/3] w-11 shrink-0 overflow-hidden rounded-[8px]"
                    style={{
                      backgroundColor: '#141416',
                      boxShadow: 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    <Artwork
                      src={coverUrl}
                      fallbackSrc={
                        mode === 'edit' &&
                        editingEntry &&
                        coverUrl === (editingEntry.coverUrl ?? '')
                          ? editingEntry.fallbackCoverUrl
                          : undefined
                      }
                      title={title || 'Cover'}
                      monogramSize="sm"
                      objectPosition="top"
                      onStatusChange={setCoverBroken}
                    />
                  </div>
                )}
                <input
                  id="entry-cover-url"
                  type="url"
                  value={coverUrl}
                  onChange={(e) => {
                    clearFailedUrl(e.target.value);
                    setCoverUrl(e.target.value);
                    setCoverSource(e.target.value.trim() ? 'manual' : '');
                    setCoverBroken(false);
                  }}
                  placeholder="https://… (portrait official poster)"
                  className="h-10 flex-1 rounded-[11px] px-3 text-base sm:text-[13.5px]"
                  style={{
                    backgroundColor: 'var(--surface)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                />
              </div>
              {coverBroken && coverUrl.trim() !== '' && (
                <p className="text-[12px]" style={{ color: 'var(--label-2)' }}>
                  Image couldn’t load — neutral dark monogram fallback will be shown automatically.
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="entry-banner-url"
                  className="block text-[12.5px] font-semibold"
                  style={{ color: 'var(--label-2)' }}
                >
                  Banner URL (Landscape 16:9)
                </label>
                {bannerSource && (
                  <span
                    className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold capitalize"
                    style={{
                      backgroundColor: 'var(--surface)',
                      color: 'var(--label-2)',
                      boxShadow: 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    {bannerSource}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                {bannerUrl.trim() === '' ? (
                  <div
                    aria-hidden="true"
                    className="flex aspect-[16/9] w-[76px] shrink-0 items-center justify-center rounded-[8px]"
                    style={{
                      backgroundColor: 'var(--surface)',
                      color: 'var(--label-3)',
                      boxShadow: 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    <ImageIcon className="h-4 w-4" />
                  </div>
                ) : (
                  <div
                    className="aspect-[16/9] w-[76px] shrink-0 overflow-hidden rounded-[8px]"
                    style={{
                      backgroundColor: '#141416',
                      boxShadow: 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    <Artwork src={bannerUrl} title={title || 'Banner'} monogramSize="sm" />
                  </div>
                )}
                <input
                  id="entry-banner-url"
                  type="url"
                  value={bannerUrl}
                  onChange={(e) => {
                    clearFailedUrl(e.target.value);
                    setBannerUrl(e.target.value);
                    setBannerSource(e.target.value.trim() ? 'manual' : '');
                  }}
                  placeholder="https://… (widescreen hero banner)"
                  className="h-10 flex-1 rounded-[11px] px-3 text-base sm:text-[13.5px]"
                  style={{
                    backgroundColor: 'var(--surface)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                />
              </div>
            </div>

            {mode === 'edit' && (coverSource === 'manual' || bannerSource === 'manual') && (
              <label className="flex items-center gap-2 text-[12px] cursor-pointer" style={{ color: 'var(--label-2)' }}>
                <input
                  type="checkbox"
                  checked={overwriteManual}
                  onChange={(e) => setOverwriteManual(e.target.checked)}
                  className="h-3.5 w-3.5 accent-neutral-400"
                />
                <span>Allow Refresh Metadata to overwrite manual artwork</span>
              </label>
            )}

            {mode === 'edit' && editingEntry && (
              <div className="flex flex-wrap items-center gap-1.5">
                {editingEntry.anilistId && !clearAniListId && (
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
                    style={{
                      backgroundColor: 'var(--surface)',
                      color: 'var(--label-2)',
                      boxShadow: 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    <span>AniList #{editingEntry.anilistId}</span>
                    <button
                      type="button"
                      aria-label="Clear pinned AniList ID"
                      onClick={() => setClearAniListId(true)}
                      className="cursor-pointer opacity-70 hover:opacity-100"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                )}
                {editingEntry.mangadexId && !clearMangaDexId && (
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
                    style={{
                      backgroundColor: 'var(--surface)',
                      color: 'var(--label-2)',
                      boxShadow: 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    <span>MangaDex pinned</span>
                    <button
                      type="button"
                      aria-label="Clear pinned MangaDex ID"
                      onClick={() => setClearMangaDexId(true)}
                      className="cursor-pointer opacity-70 hover:opacity-100"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                )}
                {editingEntry.tmdbId && !clearTmdbId && (
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
                    style={{
                      backgroundColor: 'var(--surface)',
                      color: 'var(--label-2)',
                      boxShadow: 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    <span>TMDb #{editingEntry.tmdbId}</span>
                    <button
                      type="button"
                      aria-label="Clear pinned TMDb ID"
                      onClick={() => setClearTmdbId(true)}
                      className="cursor-pointer opacity-70 hover:opacity-100"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Optional Stream / Site URL */}
          <div className="space-y-1.5">
            <label
              htmlFor="entry-stream-url"
              className="block text-[12.5px] font-semibold"
              style={{ color: 'var(--label-2)' }}
            >
              {category === 'manga' ? 'Reading Site URL (optional)' : 'Streaming / Site URL (optional)'}
            </label>
            <input
              id="entry-stream-url"
              type="url"
              value={streamUrl}
              onChange={(e) => setStreamUrl(e.target.value)}
              placeholder="https://…"
              className="h-10 w-full rounded-[11px] px-3 text-base sm:text-[13.5px]"
              style={{
                backgroundColor: 'var(--surface)',
                color: 'var(--label)',
                boxShadow: 'inset 0 0 0 1px var(--hairline)',
              }}
            />
          </div>

          {/* Optional Playback Sources: strictly hidden for Manga */}
          {category !== 'manga' && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="entry-youtube-video"
                  className="block text-[12.5px] font-semibold"
                  style={{ color: 'var(--label-2)' }}
                >
                  Official YouTube Video (Movies / OVAs, optional)
                </label>
                <input
                  id="entry-youtube-video"
                  type="text"
                  value={youtubeVideoDraft}
                  onChange={(e) => setYoutubeVideoDraft(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=… or video ID"
                  className="h-10 w-full rounded-[11px] px-3 text-base sm:text-[13.5px]"
                  style={{
                    backgroundColor: 'var(--surface)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="entry-jellyfin-item"
                  className="block text-[12.5px] font-semibold"
                  style={{ color: 'var(--label-2)' }}
                >
                  Jellyfin Item ID (optional)
                </label>
                <input
                  id="entry-jellyfin-item"
                  type="text"
                  value={jellyfinItemId}
                  onChange={(e) => setJellyfinItemId(e.target.value)}
                  placeholder="Local Series/Movie ID from Jellyfin (link via Detail → Sources)"
                  className="h-10 w-full rounded-[11px] px-3 text-base sm:text-[13.5px]"
                  style={{
                    backgroundColor: 'var(--surface)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                />
              </div>
            </div>
          )}
              </div>
            )}
          </div>

          {/* Optional Latest Released Chapter (Manga Edit/Add) */}
          {category === 'manga' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="entry-latest-chapter"
                  className="block text-[12.5px] font-semibold"
                  style={{ color: 'var(--label-2)' }}
                >
                  Latest Released Chapter (optional)
                </label>
                {chapterCountSource && (
                  <span
                    className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold capitalize"
                    style={{
                      backgroundColor: 'var(--surface-2)',
                      color: 'var(--label-2)',
                      boxShadow: 'inset 0 0 0 1px var(--hairline)',
                    }}
                  >
                    {chapterCountSource}
                  </span>
                )}
              </div>
              <input
                id="entry-latest-chapter"
                type="number"
                min={0}
                step="any"
                value={latestChapterDraft}
                onChange={(e) => {
                  setLatestChapterDraft(e.target.value);
                  setChapterCountSource(e.target.value.trim() ? 'manual' : '');
                }}
                placeholder="e.g. 248 (shows Ch. 0 / 248+ for ongoing)"
                className="tabular-nums h-10 w-full rounded-[11px] px-3 text-base sm:text-[13.5px]"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
              />
            </div>
          )}

          {/* Optional Labels (Genre / Custom Chips) */}
          <div className="space-y-2">
            <label
              htmlFor="entry-labels-input"
              className="block text-[12.5px] font-semibold"
              style={{ color: 'var(--label-2)' }}
            >
              Labels (optional, comma-separated)
            </label>
            <div className="flex items-center gap-2">
              <input
                id="entry-labels-input"
                type="text"
                value={labelDraft}
                onChange={(e) => setLabelDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ',') {
                    e.preventDefault();
                    commitLabelDraft();
                  }
                }}
                placeholder="Dark Fantasy, Isekai, Action…"
                className="h-10 flex-1 rounded-[11px] px-3 text-base sm:text-[13.5px]"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
              />
              <button
                type="button"
                onClick={commitLabelDraft}
                className="tv-btn-glass flex h-10 items-center gap-1 rounded-[11px] px-3 text-[12.5px] font-medium cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add</span>
              </button>
            </div>
            {labels.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {labels.map((lbl) => (
                  <span
                    key={lbl}
                    className="tv-capsule inline-flex items-center gap-1 rounded-full px-2.5 py-1"
                  >
                    <span>{lbl}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setLabels((prev) => prev.filter((l) => l !== lbl))
                      }
                      aria-label={`Remove ${lbl}`}
                      className="cursor-pointer opacity-70 hover:opacity-100"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Optional Initial Part Setup (Add mode, Anime & Manga ONLY — never Movies) */}
          {mode === 'add' && category !== 'movie' && (
            <div
              className="space-y-3 rounded-[14px] p-4"
              style={{
                backgroundColor: 'var(--surface-2)',
                boxShadow: 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              <span
                className="block text-[11.5px] font-semibold uppercase tracking-[0.06em]"
                style={{ color: 'var(--label-2)' }}
              >
                Initial {category === 'anime' ? 'Season' : 'Part'} (optional)
              </span>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <input
                  type="text"
                  aria-label="Initial part label"
                  value={partLabel}
                  onChange={(e) => setPartLabel(e.target.value)}
                  placeholder={category === 'anime' ? 'Season 1' : 'Main Story'}
                  className="h-9 rounded-[10px] px-3 text-base sm:text-[13px]"
                  style={{
                    backgroundColor: 'var(--surface)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                />
                <input
                  type="number"
                  min={0}
                  step="any"
                  aria-label="Initial current episode or chapter"
                  value={partCurrent}
                  onChange={(e) => setPartCurrent(e.target.value)}
                  placeholder="Current (0)"
                  className="tabular-nums h-9 rounded-[10px] px-3 text-base sm:text-[13px]"
                  style={{
                    backgroundColor: 'var(--surface)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                />
                <input
                  type="number"
                  min={1}
                  step={1}
                  aria-label="Initial total episodes or chapters"
                  value={partTotal}
                  onChange={(e) => setPartTotal(e.target.value)}
                  placeholder="Total (Ongoing)"
                  className="tabular-nums h-9 rounded-[10px] px-3 text-base sm:text-[13px]"
                  style={{
                    backgroundColor: 'var(--surface)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-end gap-2.5 px-6 py-4"
          style={{ borderTop: '1px solid var(--hairline)' }}
        >
          <button
            type="button"
            onClick={onClose}
            className="tv-btn-glass rounded-full px-4 py-2 text-base sm:text-[13.5px] font-medium cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="tv-btn-primary rounded-full px-6 py-2 text-base sm:text-[13.5px] font-semibold cursor-pointer"
          >
            {mode === 'add' ? 'Add Entry' : 'Save Changes'}
          </button>
        </div>
      </form>
    </div>
  );
}
