import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  FolderOpen,
  HardDrive,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import {
  apiClient,
  type SuwayomiCacheSummaryResponse,
  type SuwayomiConfig,
  type SuwayomiLibraryItem,
  type SuwayomiPendingApproval,
} from '../services/api';
import { formatCacheBytes } from './SaveOfflinePopover';
import type { MediaEntry } from '../types/media';
import { clearSuwayomiFailedCovers } from './Artwork';
import { MonochromeSelect } from './MonochromeSelect';

interface SuwayomiSettingsCardProps {
  entries: MediaEntry[];
  onLibraryChanged?: () => void;
  onEntryUpdated?: (entry: MediaEntry) => void;
  onOpenEntry?: (entryId: string) => void;
}

export function SuwayomiSettingsCard({
  entries,
  onLibraryChanged,
  onEntryUpdated,
  onOpenEntry,
}: SuwayomiSettingsCardProps) {
  const [config, setConfig] = useState<SuwayomiConfig | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [urlDraft, setUrlDraft] = useState('http://127.0.0.1:4567');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryItems, setLibraryItems] = useState<SuwayomiLibraryItem[]>([]);
  const [libraryError, setLibraryError] = useState<string | null>(null);

  // "Update from local library" approval queue state
  const [pendingApprovals, setPendingApprovals] = useState<SuwayomiPendingApproval[]>([]);
  const [approvalSelection, setApprovalSelection] = useState<Record<number, string>>({});
  const [updateSummary, setUpdateSummary] = useState<string | null>(null);

  // Per-item "Choose other" picker state
  const [pickerMangaId, setPickerMangaId] = useState<number | null>(null);
  const [pickerEntryId, setPickerEntryId] = useState<string>('');
  const [pickerPartId, setPickerPartId] = useState<string>('');

  // Laptop Offline Cache summary & settings
  const [cacheSummary, setCacheSummary] = useState<SuwayomiCacheSummaryResponse | null>(null);
  const [cacheDirDraft, setCacheDirDraft] = useState('');
  const [cacheMaxGbDraft, setCacheMaxGbDraft] = useState('0');
  const [cacheMessage, setCacheMessage] = useState<string | null>(null);

  const mangaEntries = useMemo(
    () =>
      entries
        .filter((e) => e.category === 'manga' && e.parts.length > 0)
        .sort((a, b) => a.title.localeCompare(b.title)),
    [entries]
  );

  const selectedPickerEntry = useMemo(
    () => mangaEntries.find((e) => e.id === pickerEntryId) ?? null,
    [mangaEntries, pickerEntryId]
  );

  const loadConfig = useCallback(async () => {
    try {
      const cfg = await apiClient.suwayomiConfig();
      setConfig(cfg);
      setEnabled(cfg.enabled);
      setUrlDraft(cfg.url || 'http://127.0.0.1:4567');
    } catch {
      setMessage('Suwayomi config unavailable.');
    }
  }, []);

  const loadCacheSummary = useCallback(async () => {
    try {
      const sum = await apiClient.suwayomiCacheSummary();
      setCacheSummary(sum);
      setCacheDirDraft(sum.config.dir === sum.config.defaultDir ? '' : sum.config.dir);
      setCacheMaxGbDraft(String(sum.config.maxGb ?? 0));
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    void loadConfig();
    void loadCacheSummary();
  }, [loadConfig, loadCacheSummary]);

  const handleSaveCacheConfig = async () => {
    setBusy('cache-config');
    setCacheMessage(null);
    const parsedGb = Number(cacheMaxGbDraft.trim() || '0');
    if (Number.isNaN(parsedGb) || parsedGb < 0) {
      setCacheMessage('Max size must be 0 (unlimited) or a positive number of GB.');
      setBusy(null);
      return;
    }
    try {
      await apiClient.updateSuwayomiCacheConfig({
        dir: cacheDirDraft.trim(),
        maxGb: parsedGb,
      });
      await loadCacheSummary();
      setCacheMessage('Laptop cache settings saved.');
    } catch (err) {
      setCacheMessage(err instanceof Error ? err.message : 'Failed to save cache settings.');
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteSeriesCache = async (partId: string, title: string) => {
    setBusy(`cache-del-${partId}`);
    setCacheMessage(null);
    try {
      const res = await apiClient.partSuwayomiCacheDelete(partId);
      await loadCacheSummary();
      setCacheMessage(`Removed ${res.removed} cached chapter${res.removed === 1 ? '' : 's'} for "${title}".`);
    } catch (err) {
      setCacheMessage(err instanceof Error ? err.message : 'Failed to remove cache.');
    } finally {
      setBusy(null);
    }
  };

  const loadLibrary = useCallback(async () => {
    setBusy('library');
    setLibraryError(null);
    try {
      const res = await apiClient.suwayomiLibrary();
      setLibraryItems(res.items ?? []);
      setLibraryOpen(true);
      clearSuwayomiFailedCovers();
    } catch (err) {
      setLibraryError(
        err instanceof Error ? err.message : 'Unable to reach Suwayomi Local Library.'
      );
      setLibraryOpen(true);
    } finally {
      setBusy(null);
    }
  }, []);

  const handleToggleEnabled = async () => {
    const next = !enabled;
    setEnabled(next);
    setBusy('toggle');
    setMessage(null);
    try {
      const cfg = await apiClient.updateSuwayomiConfig({ enabled: next });
      setConfig(cfg);
      setEnabled(cfg.enabled);
      clearSuwayomiFailedCovers();
    } catch (err) {
      setEnabled(!next);
      setMessage(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleSave = async () => {
    setBusy('save');
    setMessage(null);
    try {
      const cfg = await apiClient.updateSuwayomiConfig({
        enabled,
        url: urlDraft.trim() || 'http://127.0.0.1:4567',
      });
      setConfig(cfg);
      setUrlDraft(cfg.url);
      clearSuwayomiFailedCovers();
      setMessage('Suwayomi settings saved.');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleTest = async () => {
    setBusy('test');
    setMessage(null);
    try {
      const res = await apiClient.testSuwayomi({
        url: urlDraft.trim() || 'http://127.0.0.1:4567',
      });
      if (res.ok) {
        clearSuwayomiFailedCovers();
        setMessage(
          `Connected to ${res.serverName || 'Suwayomi'} ${res.version ?? ''} · ${res.localSeries} local series`
        );
      } else {
        setMessage(res.error || 'Connection failed.');
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Connection failed.');
    } finally {
      setBusy(null);
    }
  };

  const openChooseOther = (item: SuwayomiLibraryItem) => {
    setPickerMangaId(item.mangaId);
    const defaultEntry =
      (item.suggested
        ? mangaEntries.find((e) => e.id === item.suggested?.mediaId)
        : null) ?? mangaEntries[0];
    setPickerEntryId(defaultEntry?.id ?? '');
    const orderedParts = defaultEntry
      ? [...defaultEntry.parts].sort((a, b) => a.order - b.order)
      : [];
    setPickerPartId(orderedParts[0]?.id ?? '');
  };

  const handleLinkToPart = async (item: SuwayomiLibraryItem, partId: string) => {
    if (!partId) return;
    setBusy(`link-${item.mangaId}`);
    setMessage(null);
    try {
      const res = await apiClient.linkPartSuwayomi(partId, {
        mangaId: item.mangaId,
        mangaUrl: item.url,
      });
      clearSuwayomiFailedCovers();
      onEntryUpdated?.(res.entry);
      setPickerMangaId(null);
      setMessage(
        `Linked "${item.title}" to "${res.entry.title}" (${res.chapters.length} chapters).`
      );
      await loadLibrary();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Link failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleUnlink = async (item: SuwayomiLibraryItem) => {
    if (!item.linked) return;
    setBusy(`unlink-${item.mangaId}`);
    setMessage(null);
    try {
      const updated = await apiClient.unlinkPartSuwayomi(item.linked.partId);
      onEntryUpdated?.(updated);
      setMessage(`Unlinked "${item.title}". Progress and artwork preserved.`);
      await loadLibrary();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Unlink failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleUpdateFromLocalLibrary = async () => {
    setBusy('update-local');
    setMessage(null);
    setUpdateSummary(null);
    try {
      const res = await apiClient.suwayomiUpdateLocal();
      clearSuwayomiFailedCovers();
      const autoCount = res.autoLinked?.length ?? 0;
      const syncedCount = res.synced?.length ?? 0;
      const pendingList = res.pendingApprovals ?? [];
      setPendingApprovals(pendingList);

      const nextSel: Record<number, string> = {};
      for (const p of pendingList) {
        if (p.candidates && p.candidates.length > 0) {
          nextSel[p.mangaId] = p.candidates[0].partId;
        }
      }
      setApprovalSelection(nextSel);

      const summaryParts: string[] = [];
      if (autoCount > 0) summaryParts.push(`Auto-linked ${autoCount} exact`);
      if (syncedCount > 0) summaryParts.push(`Refreshed ${syncedCount} linked`);
      if (pendingList.length > 0) {
        summaryParts.push(`${pendingList.length} waiting for approval`);
      }
      if (summaryParts.length === 0) {
        summaryParts.push('Everything up to date');
      }
      if (res.errors && res.errors.length > 0) {
        summaryParts.push(`${res.errors.length} error(s)`);
      }
      setUpdateSummary(summaryParts.join(' · '));
      if (autoCount > 0 || syncedCount > 0) {
        onLibraryChanged?.();
      }
      if (libraryOpen) {
        await loadLibrary();
      }
    } catch (err) {
      setMessage(
        err instanceof Error ? err.message : 'Update from local library failed.'
      );
    } finally {
      setBusy(null);
    }
  };

  const handleApprovePending = async (item: SuwayomiPendingApproval) => {
    setBusy(`approve-${item.mangaId}`);
    setMessage(null);
    try {
      if (item.kind === 'create_entry') {
        await handleAddAndLink({
          mangaId: item.mangaId,
          title: item.title,
          url: item.url,
          coverProxyUrl: item.coverProxyUrl,
          status: 'unmatched',
        });
      } else {
        const chosenPartId =
          approvalSelection[item.mangaId] ?? item.candidates?.[0]?.partId ?? '';
        if (!chosenPartId) return;
        const res = await apiClient.linkPartSuwayomi(chosenPartId, {
          mangaId: item.mangaId,
          mangaUrl: item.url,
        });
        clearSuwayomiFailedCovers();
        onEntryUpdated?.(res.entry);
        setMessage(
          `Approved: linked "${item.title}" to "${res.entry.title}" (${res.chapters.length} chapters).`
        );
        if (libraryOpen) {
          await loadLibrary();
        }
      }
      setPendingApprovals((prev) => prev.filter((p) => p.mangaId !== item.mangaId));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Approval failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleSkipPending = (mangaId: number) => {
    setPendingApprovals((prev) => prev.filter((p) => p.mangaId !== mangaId));
  };

  const handleAddAndLink = async (item: SuwayomiLibraryItem) => {
    setBusy(`add-${item.mangaId}`);
    setMessage(null);
    try {
      let title = item.title;
      let coverUrl = '';
      let bannerUrl = '';
      let coverSource = '';
      let bannerSource = '';
      let synopsis = '';
      let releaseYear: number | null = null;
      let labels: string[] = [];
      let altTitles: string[] = [];
      let anilistId: number | null = null;
      let mangadexId = '';
      let latestChapter: number | null = null;
      let mangaupdatesId: number | null = null;
      let chapterCountSource = '';
      let total: number | null = null;
      let subcategory = 'Manga';

      // Use existing AniList/MangaDex lookup; fall back to manual add if no result.
      try {
        const searchRes = await apiClient.lookup('manga', item.title);
        const first = searchRes.results?.[0];
        if (first) {
          const detail = await apiClient.lookupDetail('manga', first.provider, first.id);
          if (detail.title) title = detail.title;
          coverUrl = detail.coverUrl || '';
          bannerUrl = detail.bannerUrl || '';
          coverSource = detail.coverSource || '';
          bannerSource = detail.bannerSource || '';
          synopsis = detail.synopsis || '';
          if (detail.year) releaseYear = detail.year;
          labels = detail.labels ?? [];
          altTitles = detail.altTitles ?? [];
          if (detail.subcategory) subcategory = detail.subcategory;
          if (detail.provider === 'anilist' && Number(detail.id) > 0) {
            anilistId = Number(detail.id);
          } else if (detail.provider === 'mangadex' && detail.id) {
            mangadexId = detail.id;
          }
          if (detail.latestChapter != null) latestChapter = detail.latestChapter;
          if (detail.mangaupdatesId != null) mangaupdatesId = detail.mangaupdatesId;
          if (detail.chapterCountSource) chapterCountSource = detail.chapterCountSource;
          if (detail.parts && detail.parts[0]?.total) {
            total = detail.parts[0].total;
          }
        }
      } catch {
        // Fallback cleanly to manual add using Suwayomi title.
      }

      const created = await apiClient.createMedia({
        title,
        category: 'manga',
        subcategory,
        sectionId: 'manga-to-read',
        isHome: false,
        isBanner: false,
        isRewatch: false,
        labels,
        rating: 'Unrated',
        coverUrl: coverUrl || undefined,
        bannerUrl: bannerUrl || undefined,
        coverSource: coverSource || undefined,
        bannerSource: bannerSource || undefined,
        synopsis: synopsis || undefined,
        releaseYear,
        altTitles: altTitles.length > 0 ? altTitles : undefined,
        anilistId,
        mangadexId: mangadexId || undefined,
        latestChapter,
        mangaupdatesId,
        chapterCountSource: chapterCountSource || undefined,
        parts: [{ id: '', label: 'Part 1', current: 0, total, order: 0 }],
      });

      const firstPart = created.parts[0];
      if (firstPart) {
        const linked = await apiClient.linkPartSuwayomi(firstPart.id, {
          mangaId: item.mangaId,
          mangaUrl: item.url,
        });
        clearSuwayomiFailedCovers();
        onEntryUpdated?.(linked.entry);
        setMessage(
          `Added "${linked.entry.title}" and linked ${linked.chapters.length} local chapters.`
        );
      }
      onLibraryChanged?.();
      await loadLibrary();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Add & Link failed.');
    } finally {
      setBusy(null);
    }
  };

  const inputClass =
    'h-10 w-full rounded-[11px] px-3 text-[16px] sm:text-[13.5px] focus:outline-none';
  const inputStyle = {
    backgroundColor: 'var(--surface-2)',
    color: 'var(--label)',
    boxShadow: 'inset 0 0 0 1px var(--hairline)',
  } as React.CSSProperties;

  return (
    <section
      data-testid="suwayomi-settings-card"
      aria-label="Suwayomi local manga"
      className="space-y-2.5"
    >
      <div className="flex items-center justify-between px-1">
        <h3
          className="text-[11.5px] font-semibold uppercase tracking-[0.06em]"
          style={{ color: 'var(--label-2)' }}
        >
          Suwayomi Local Manga
        </h3>
        <span className="text-[11px] font-medium" style={{ color: 'var(--label-3)' }}>
          Local Source only (sourceId 0)
        </span>
      </div>

      <div
        className="tv-grouped-list space-y-4 p-5"
        style={{ borderColor: 'var(--hairline)' }}
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <p
              className="flex items-center gap-2 text-[13.5px] font-semibold"
              style={{ color: 'var(--label)' }}
            >
              <BookOpen className="h-4 w-4" />
              <span>Local Suwayomi Server</span>
            </p>
            <p className="mt-0.5 text-[12px]" style={{ color: 'var(--label-3)' }}>
              Reads CBZ chapters from Suwayomi&apos;s Local Source directly inside HiggsWatch.
            </p>
          </div>
          <button
            type="button"
            data-testid="suwayomi-enabled-toggle"
            disabled={busy !== null}
            aria-pressed={enabled}
            onClick={() => void handleToggleEnabled()}
            className="h-8 shrink-0 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer transition-colors disabled:opacity-60"
            style={{
              backgroundColor: enabled ? 'var(--cta-primary-bg)' : 'var(--surface-2)',
              color: enabled ? 'var(--cta-primary-fg)' : 'var(--label-2)',
              boxShadow: enabled ? undefined : 'inset 0 0 0 1px var(--hairline)',
            }}
          >
            {enabled ? 'On' : 'Off'}
          </button>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="suwayomi-url"
            className="block text-[12.5px] font-medium"
            style={{ color: 'var(--label-2)' }}
          >
            Suwayomi Server URL
          </label>
          <input
            id="suwayomi-url"
            type="url"
            value={urlDraft}
            onChange={(e) => setUrlDraft(e.target.value)}
            placeholder="http://127.0.0.1:4567"
            className={inputClass}
            style={inputStyle}
          />
          {config && (
            <p className="text-[11.5px]" style={{ color: 'var(--label-3)' }}>
              Requests stay server-side; pages stream through HiggsWatch so phones work over Tailscale.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="suwayomi-save-btn"
            disabled={busy !== null}
            onClick={() => void handleSave()}
            className="tv-btn-primary inline-flex h-9 items-center gap-2 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-60"
          >
            {busy === 'save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            <span>Save</span>
          </button>
          <button
            type="button"
            data-testid="suwayomi-test-btn"
            disabled={busy !== null}
            onClick={() => void handleTest()}
            className="tv-btn-glass inline-flex h-9 items-center gap-2 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-60"
          >
            {busy === 'test' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            <span>Test</span>
          </button>
          <button
            type="button"
            data-testid="suwayomi-update-local-btn"
            disabled={busy !== null}
            onClick={() => void handleUpdateFromLocalLibrary()}
            className="tv-btn-primary inline-flex h-9 items-center gap-2 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-60"
          >
            {busy === 'update-local' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>Update from local library</span>
          </button>
          <button
            type="button"
            data-testid="suwayomi-library-btn"
            disabled={busy !== null}
            onClick={() => void loadLibrary()}
            className="tv-btn-glass inline-flex h-9 items-center gap-2 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-60"
          >
            {busy === 'library' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FolderOpen className="h-3.5 w-3.5" />
            )}
            <span>Local Library</span>
          </button>
        </div>

        {(updateSummary || message) && (
          <p
            data-testid="suwayomi-status-msg"
            className="text-[12.5px] font-medium"
            style={{ color: 'var(--label-2)' }}
          >
            {[updateSummary, message].filter(Boolean).join(' — ')}
          </p>
        )}

        {pendingApprovals.length > 0 && (
          <div
            data-testid="suwayomi-approval-queue"
            className="space-y-3 rounded-[14px] p-3.5"
            style={{
              backgroundColor: 'var(--surface-2)',
              boxShadow: 'inset 0 0 0 1px var(--hairline-strong)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-[13px] font-semibold" style={{ color: 'var(--label)' }}>
                Needs Approval ({pendingApprovals.length})
              </p>
              <button
                type="button"
                onClick={() => setPendingApprovals([])}
                className="tv-btn-glass h-7 rounded-full px-2.5 text-[11.5px] font-semibold cursor-pointer"
              >
                Skip all
              </button>
            </div>

            <div className="space-y-2.5">
              {pendingApprovals.map((item) => {
                const chosenPartId =
                  approvalSelection[item.mangaId] ?? item.candidates?.[0]?.partId ?? '';
                const chosenCand = item.candidates?.find((c) => c.partId === chosenPartId) ?? item.candidates?.[0];
                const kindLabel =
                  item.kind === 'replace_link'
                    ? 'Replace link'
                    : item.kind === 'multiple_matches'
                    ? 'Multiple matches'
                    : item.kind === 'fuzzy_match'
                    ? 'Fuzzy match'
                    : 'New entry';

                const beforeLine =
                  chosenCand && item.kind !== 'create_entry'
                    ? chosenCand.existingMangaId
                      ? `${chosenCand.mediaTitle} (${chosenCand.partLabel}): linked to "${chosenCand.existingMangaUrl || `Manga #${chosenCand.existingMangaId}`}"`
                      : `${chosenCand.mediaTitle} (${chosenCand.partLabel}): no local source`
                    : item.before;

                const afterLine =
                  chosenCand && item.kind !== 'create_entry'
                    ? `${chosenCand.mediaTitle} (${chosenCand.partLabel}): link local "${item.title}"`
                    : item.after;

                return (
                  <div
                    key={item.mangaId}
                    data-testid={`suwayomi-approval-item-${item.mangaId}`}
                    className="space-y-2 border-t pt-2.5 first:border-t-0 first:pt-0"
                    style={{ borderColor: 'var(--hairline)' }}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-[13px] font-semibold" style={{ color: 'var(--label)' }}>
                            {item.title}
                          </p>
                          <span
                            className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-[0.04em]"
                            style={{
                              backgroundColor: 'var(--surface)',
                              color: 'var(--label-2)',
                              boxShadow: 'inset 0 0 0 1px var(--hairline)',
                            }}
                          >
                            {kindLabel}
                          </span>
                        </div>
                        <p className="text-[11.5px]" style={{ color: 'var(--label-3)' }}>
                          <span className="font-semibold">Before:</span> {beforeLine}
                        </p>
                        <p className="text-[11.5px]" style={{ color: 'var(--label-2)' }}>
                          <span className="font-semibold">After:</span> {afterLine}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          data-testid={`suwayomi-approve-btn-${item.mangaId}`}
                          disabled={busy !== null}
                          onClick={() => void handleApprovePending(item)}
                          className="tv-btn-primary inline-flex h-8 items-center gap-1 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                        >
                          {busy === `approve-${item.mangaId}` ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Check className="h-3 w-3" />
                          )}
                          <span>Approve</span>
                        </button>
                        <button
                          type="button"
                          data-testid={`suwayomi-skip-btn-${item.mangaId}`}
                          disabled={busy !== null}
                          onClick={() => handleSkipPending(item.mangaId)}
                          className="tv-btn-glass inline-flex h-8 items-center rounded-full px-3 text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                        >
                          Skip
                        </button>
                      </div>
                    </div>

                    {item.candidates && item.candidates.length > 1 && (
                      <div className="max-w-sm">
                        <MonochromeSelect
                          variant="compact"
                          value={chosenPartId}
                          options={item.candidates.map((c) => ({
                            value: c.partId,
                            label: `${c.mediaTitle} (${c.partLabel}) · ${Math.round(c.score * 100)}%`,
                          }))}
                          onChange={(nextPartId) =>
                            setApprovalSelection((prev) => ({
                              ...prev,
                              [item.mangaId]: nextPartId,
                            }))
                          }
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {libraryOpen && (
          <div
            data-testid="suwayomi-local-library"
            className="space-y-3 rounded-[14px] p-3.5"
            style={{
              backgroundColor: 'var(--surface-2)',
              boxShadow: 'inset 0 0 0 1px var(--hairline)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-[13px] font-semibold" style={{ color: 'var(--label)' }}>
                Local Library ({libraryItems.length})
              </p>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void loadLibrary()}
                  aria-label="Refresh Suwayomi local library"
                  className="tv-btn-glass inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Refresh</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLibraryOpen(false)}
                  aria-label="Close local library"
                  className="tv-btn-glass flex h-8 w-8 items-center justify-center rounded-full cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {libraryError && (
              <p className="text-[12.5px] font-medium" style={{ color: 'var(--label-2)' }}>
                {libraryError}
              </p>
            )}

            {!libraryError && libraryItems.length === 0 && (
              <p className="text-[12.5px]" style={{ color: 'var(--label-3)' }}>
                No series found in Suwayomi&apos;s Local Source.
              </p>
            )}

            <div className="space-y-2.5">
              {libraryItems.map((item) => {
                const isPicking = pickerMangaId === item.mangaId;
                return (
                  <div
                    key={item.mangaId}
                    data-testid={`suwayomi-lib-item-${item.mangaId}`}
                    className="space-y-2 border-t pt-2.5 first:border-t-0 first:pt-0"
                    style={{ borderColor: 'var(--hairline)' }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <img
                          src={item.coverProxyUrl}
                          alt=""
                          loading="lazy"
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display = 'none';
                          }}
                          className="h-11 w-8 shrink-0 rounded-[6px] object-cover"
                          style={{ backgroundColor: '#141416' }}
                        />
                        <div className="min-w-0 flex-1">
                          <p
                            className="truncate text-[13px] font-semibold"
                            style={{ color: 'var(--label)' }}
                          >
                            {item.title}
                          </p>
                          {item.status === 'linked' && item.linked ? (
                            <p className="truncate text-[11.5px]" style={{ color: 'var(--label-2)' }}>
                              Linked · {item.linked.mediaTitle} ({item.linked.partLabel})
                            </p>
                          ) : item.status === 'suggested' && item.suggested ? (
                            <p className="truncate text-[11.5px]" style={{ color: 'var(--label-2)' }}>
                              Suggested match · {item.suggested.mediaTitle} (
                              {Math.round(item.suggested.score * 100)}%)
                            </p>
                          ) : (
                            <p className="text-[11.5px]" style={{ color: 'var(--label-3)' }}>
                              Not in HiggsWatch
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.status === 'linked' && item.linked && (
                          <>
                            {onOpenEntry && (
                              <button
                                type="button"
                                onClick={() => onOpenEntry(item.linked!.mediaId)}
                                className="tv-btn-glass inline-flex h-8 items-center rounded-full px-3 text-[12px] font-semibold cursor-pointer"
                              >
                                Open
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => void handleUnlink(item)}
                              className="tv-btn-glass inline-flex h-8 items-center gap-1 rounded-full px-3 text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                            >
                              {busy === `unlink-${item.mangaId}` ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Unlink className="h-3 w-3" />
                              )}
                              <span>Unlink</span>
                            </button>
                          </>
                        )}

                        {item.status === 'suggested' && item.suggested && (
                          <>
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() =>
                                void handleLinkToPart(item, item.suggested!.partId)
                              }
                              className="tv-btn-primary inline-flex h-8 items-center gap-1 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                            >
                              {busy === `link-${item.mangaId}` ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Check className="h-3 w-3" />
                              )}
                              <span>Confirm</span>
                            </button>
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() =>
                                isPicking ? setPickerMangaId(null) : openChooseOther(item)
                              }
                              className="tv-btn-glass inline-flex h-8 items-center rounded-full px-3 text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                            >
                              Choose other
                            </button>
                          </>
                        )}

                        {item.status === 'unmatched' && (
                          <>
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => void handleAddAndLink(item)}
                              className="tv-btn-primary inline-flex h-8 items-center gap-1 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                            >
                              {busy === `add-${item.mangaId}` ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Plus className="h-3 w-3" />
                              )}
                              <span>Add &amp; Link</span>
                            </button>
                            {mangaEntries.length > 0 && (
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() =>
                                  isPicking ? setPickerMangaId(null) : openChooseOther(item)
                                }
                                className="tv-btn-glass inline-flex h-8 items-center gap-1 rounded-full px-3 text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                              >
                                <Link2 className="h-3 w-3" />
                                <span>Choose other</span>
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {isPicking && (
                      <div
                        className="flex flex-wrap items-center gap-2 rounded-[10px] p-2.5"
                        style={{
                          backgroundColor: 'var(--surface)',
                          boxShadow: 'inset 0 0 0 1px var(--hairline)',
                        }}
                      >
                        <div className="min-w-[180px] flex-1">
                          <MonochromeSelect
                            variant="compact"
                            value={pickerEntryId}
                            options={mangaEntries.map((e) => ({
                              value: e.id,
                              label: e.title,
                            }))}
                            onChange={(nextId) => {
                              setPickerEntryId(nextId);
                              const found = mangaEntries.find((e) => e.id === nextId);
                              const ordered = found
                                ? [...found.parts].sort((a, b) => a.order - b.order)
                                : [];
                              setPickerPartId(ordered[0]?.id ?? '');
                            }}
                          />
                        </div>
                        {selectedPickerEntry && selectedPickerEntry.parts.length > 1 && (
                          <div className="min-w-[120px]">
                            <MonochromeSelect
                              variant="compact"
                              value={pickerPartId}
                              options={[...selectedPickerEntry.parts]
                                .sort((a, b) => a.order - b.order)
                                .map((p) => ({
                                  value: p.id,
                                  label: p.label,
                                }))}
                              onChange={setPickerPartId}
                            />
                          </div>
                        )}
                        <button
                          type="button"
                          disabled={busy !== null || !pickerPartId}
                          onClick={() => void handleLinkToPart(item, pickerPartId)}
                          className="tv-btn-primary h-8 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                        >
                          Link
                        </button>
                        <button
                          type="button"
                          onClick={() => setPickerMangaId(null)}
                          className="tv-btn-glass h-8 rounded-full px-3 text-[12px] font-semibold cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Laptop Offline Cache settings & storage summary */}
        <div
          data-testid="suwayomi-laptop-cache-section"
          className="space-y-3 border-t pt-4"
          style={{ borderColor: 'var(--hairline)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <HardDrive className="h-4 w-4" style={{ color: 'var(--label-2)' }} />
              <div>
                <h4 className="text-[13.5px] font-bold" style={{ color: 'var(--label)' }}>
                  Laptop Offline Cache
                </h4>
                <p className="text-[11.5px]" style={{ color: 'var(--label-3)' }}>
                  Stored on laptop disk for PC-offline reading ·{' '}
                  {cacheSummary
                    ? `${formatCacheBytes(cacheSummary.totalBytes)} across ${cacheSummary.series.length} series`
                    : 'Loading…'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadCacheSummary()}
              className="tv-btn-glass inline-flex h-8 items-center gap-1 rounded-full px-3 text-[11.5px] font-semibold cursor-pointer"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Refresh</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_140px_auto]">
            <label className="space-y-1">
              <span className="text-[11.5px] font-medium" style={{ color: 'var(--label-2)' }}>
                Cache folder (blank = default)
              </span>
              <input
                type="text"
                value={cacheDirDraft}
                onChange={(e) => setCacheDirDraft(e.target.value)}
                placeholder={cacheSummary?.config.defaultDir || '~/.local/share/higgswatch/manga-cache'}
                className="h-9 w-full rounded-full px-3.5 text-base sm:text-[12.5px] focus:outline-none"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label)',
                  border: '1px solid var(--hairline-strong)',
                }}
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11.5px] font-medium" style={{ color: 'var(--label-2)' }}>
                Max GB (0 = unlimited)
              </span>
              <input
                type="number"
                min="0"
                step="0.5"
                value={cacheMaxGbDraft}
                onChange={(e) => setCacheMaxGbDraft(e.target.value)}
                className="h-9 w-full rounded-full px-3.5 text-base sm:text-[12.5px] focus:outline-none"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label)',
                  border: '1px solid var(--hairline-strong)',
                }}
              />
            </label>
            <div className="flex items-end">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleSaveCacheConfig()}
                className="tv-btn-primary h-9 w-full rounded-full px-4 text-[12.5px] font-semibold cursor-pointer disabled:opacity-60 sm:w-auto"
              >
                {busy === 'cache-config' ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>

          {cacheMessage && (
            <p className="text-[12px]" style={{ color: 'var(--label-2)' }}>
              {cacheMessage}
            </p>
          )}

          {cacheSummary && cacheSummary.series.length > 0 && (
            <div className="space-y-1.5">
              {cacheSummary.series.map((s) => (
                <div
                  key={s.partId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] px-3 py-2"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    border: '1px solid var(--hairline)',
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-semibold" style={{ color: 'var(--label)' }}>
                      {s.mediaTitle}
                      {s.partLabel ? ` · ${s.partLabel}` : ''}
                    </p>
                    <p className="tabular-nums text-[11.5px]" style={{ color: 'var(--label-2)' }}>
                      {s.cachedCount}/{s.totalCount} ch
                      {s.minChapter !== undefined && s.maxChapter !== undefined
                        ? ` (${s.minChapter}–${s.maxChapter})`
                        : ''}{' '}
                      · {formatCacheBytes(s.sizeBytes)}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleDeleteSeriesCache(s.partId, s.mediaTitle)}
                    className="tv-btn-glass inline-flex h-8 items-center gap-1 rounded-full px-3 text-[11.5px] font-semibold cursor-pointer disabled:opacity-60"
                    style={{ color: 'var(--label-2)' }}
                  >
                    {busy === `cache-del-${s.partId}` ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Trash2 className="h-3 w-3" />
                    )}
                    <span>Delete Cache</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
