import { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, MonitorPlay, Music, Plus, RefreshCw, Sparkles, X } from 'lucide-react';
import {
  apiClient,
  type JellyfinCandidate,
  type JellyfinConfig,
  type YouTubeCandidate,
  type YouTubeCatalogStatus,
} from '../services/api';
import type { UserPreferences } from '../types/media';
import { getYouTubeMode, setYouTubeMode, type YouTubeMode } from '../utils/playback';
import { formatDateTime, formatRelativeTime } from '../utils/formatDate';
import { MonochromeSelect } from './MonochromeSelect';

interface PlaybackSourcesCardProps {
  preferences?: UserPreferences;
  onUpdatePreferences?: (patch: Partial<UserPreferences>) => void;
  onLibraryChanged?: () => void;
}

const BITRATE_OPTIONS = [
  { value: '0', label: 'Original (Direct Stream)' },
  { value: '320000', label: '320 kbps (High)' },
  { value: '192000', label: '192 kbps (Balanced)' },
  { value: '128000', label: '128 kbps (Mobile / Tailscale)' },
];

export function PlaybackSourcesCard({
  preferences,
  onUpdatePreferences,
  onLibraryChanged,
}: PlaybackSourcesCardProps = {}) {
  const [config, setConfig] = useState<JellyfinConfig | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [internalUrl, setInternalUrl] = useState('http://127.0.0.1:8096');
  const [publicUrl, setPublicUrl] = useState('');
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [localDirDraft, setLocalDirDraft] = useState(preferences?.musicLocalDir ?? '');
  const [musicMsg, setMusicMsg] = useState<string | null>(null);
  const [unmatchedJf, setUnmatchedJf] = useState<JellyfinCandidate[]>([]);
  const [ytMode, setYtMode] = useState<YouTubeMode>(() => getYouTubeMode());
  const [ytStatus, setYtStatus] = useState<YouTubeCatalogStatus | null>(null);
  const [ytCandidates, setYtCandidates] = useState<YouTubeCandidate[]>([]);
  const [ytBusy, setYtBusy] = useState<string | null>(null);
  const [ytMsg, setYtMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    setLocalDirDraft(preferences?.musicLocalDir ?? '');
  }, [preferences?.musicLocalDir]);

  const load = useCallback(async () => {
    try {
      const cfg = await apiClient.jellyfinConfig();
      setConfig(cfg);
      setEnabled(cfg.enabled);
      setInternalUrl(cfg.internalUrl || 'http://127.0.0.1:8096');
      setPublicUrl(cfg.publicUrl ?? '');
    } catch {
      setMessage('Jellyfin config unavailable.');
    }
  }, []);

  const loadYouTube = useCallback(async () => {
    try {
      const [status, cands] = await Promise.all([
        apiClient.youtubeCatalogStatus(),
        apiClient.youtubeCandidates(),
      ]);
      setYtStatus(status);
      setYtCandidates(cands.candidates ?? []);
    } catch {
      // Non-fatal if scanner is not ready.
    }
  }, []);

  useEffect(() => {
    void load();
    void loadYouTube();
  }, [load, loadYouTube]);

  // Poll gently while catalog sync is running.
  useEffect(() => {
    if (!ytStatus?.running) return;
    const id = window.setInterval(() => {
      void loadYouTube();
    }, 2500);
    return () => window.clearInterval(id);
  }, [ytStatus?.running, loadYouTube]);

  const handleToggleYtDiscovery = async () => {
    if (!ytStatus) return;
    setYtBusy('toggle');
    setYtMsg(null);
    try {
      const next = await apiClient.updateYouTubeConfig({ enabled: !ytStatus.enabled });
      setYtStatus(next);
    } catch (err) {
      setYtMsg(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setYtBusy(null);
    }
  };

  const handleToggleIndia = async () => {
    if (!ytStatus) return;
    setYtBusy('india');
    setYtMsg(null);
    try {
      const next = await apiClient.updateYouTubeConfig({
        includeIndiaChannels: !ytStatus.includeIndiaChannels,
      });
      setYtStatus(next);
    } catch (err) {
      setYtMsg(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setYtBusy(null);
    }
  };

  const handleCatalogSync = async (full = false) => {
    setYtBusy(full ? 'sync-full' : 'sync');
    setYtMsg(null);
    try {
      const next = await apiClient.youtubeCatalogSync(full);
      setYtStatus(next);
      setYtMsg(full ? 'Full catalog re-index started.' : 'Incremental catalog refresh started.');
    } catch (err) {
      setYtMsg(err instanceof Error ? err.message : 'Catalog refresh failed.');
    } finally {
      setYtBusy(null);
    }
  };

  const handleApproveCandidate = async (cand: YouTubeCandidate) => {
    setYtBusy(`approve-${cand.id}`);
    setYtMsg(null);
    try {
      const res = await apiClient.approveYouTubeCandidate(cand.id);
      setYtCandidates((prev) => prev.filter((c) => c.id !== cand.id));
      setYtMsg(
        `Linked ${cand.mediaTitle || 'entry'} · ${res.channel} (${res.syncedCount} eps)`
      );
    } catch (err) {
      setYtMsg(err instanceof Error ? err.message : 'Link failed.');
    } finally {
      setYtBusy(null);
    }
  };

  const handleDismissCandidate = async (cand: YouTubeCandidate) => {
    setYtBusy(`dismiss-${cand.id}`);
    setYtMsg(null);
    try {
      await apiClient.dismissYouTubeCandidate(cand.id);
      setYtCandidates((prev) => prev.filter((c) => c.id !== cand.id));
    } catch (err) {
      setYtMsg(err instanceof Error ? err.message : 'Dismiss failed.');
    } finally {
      setYtBusy(null);
    }
  };

  const handleSave = async () => {
    setBusy('save');
    setMessage(null);
    try {
      const cfg = await apiClient.updateJellyfinConfig({
        enabled,
        internalUrl,
        publicUrl,
        ...(apiKeyDraft.trim() ? { apiKey: apiKeyDraft.trim() } : {}),
      });
      setConfig(cfg);
      setApiKeyDraft('');
      setMessage('Playback sources saved.');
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
      const res = await apiClient.testJellyfin({
        internalUrl,
        publicUrl,
        ...(apiKeyDraft.trim() ? { apiKey: apiKeyDraft.trim() } : {}),
      });
      if (res.ok) {
        const parts: string[] = [];
        if (typeof res.seriesCount === 'number' && res.seriesCount > 0) {
          parts.push(`${res.seriesCount} Series`);
        }
        if (typeof res.moviesCount === 'number' && res.moviesCount > 0) {
          parts.push(`${res.moviesCount} Movies`);
        }
        if (typeof res.musicPlaylistsCount === 'number' && res.musicPlaylistsCount > 0) {
          parts.push(`${res.musicPlaylistsCount} Music Playlists`);
        }
        if (parts.length === 0) {
          parts.push(`${res.librariesCount} libraries`);
        }
        setMessage(
          `Connected to ${res.serverName || 'Jellyfin'} · ${parts.join(' · ')}`
        );
        void load();
      } else {
        setMessage(res.error || 'Connection failed.');
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Connection failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleSync = async () => {
    setBusy('sync');
    setMessage(null);
    try {
      const res = await apiClient.syncJellyfin();
      setUnmatchedJf(res.unmatchedItems ?? []);
      setMessage(
        `Synced library: ${res.matchedEntries} matched, ${res.matchedEpisodes} episodes${
          res.unmatchedLocalItems ? ` · ${res.unmatchedLocalItems} not in library yet` : ''
        }`
      );
      if (res.matchedEntries > 0) {
        onLibraryChanged?.();
      }
      void load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Sync failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleImportJellyfinItem = async (item: JellyfinCandidate) => {
    setBusy(`import-${item.id}`);
    setMessage(null);
    try {
      const isMovie = item.type.toLowerCase() === 'movie';
      const category: 'movie' | 'anime' = isMovie ? 'movie' : 'anime';
      let title = item.name;
      let coverUrl = '';
      let bannerUrl = '';
      let coverSource = '';
      let bannerSource = '';
      let synopsis = '';
      let releaseYear: number | null = item.year ?? null;
      let labels: string[] = [];
      let altTitles: string[] = [];

      // Fetch official metadata (4-domain CDN artwork, title, synopsis, year) when possible.
      try {
        if (isMovie && item.tmdbId) {
          const detail = await apiClient.lookupDetail('movie', 'tmdb', item.tmdbId);
          if (detail.title) title = detail.title;
          coverUrl = detail.coverUrl || '';
          bannerUrl = detail.bannerUrl || '';
          coverSource = detail.coverSource || '';
          bannerSource = detail.bannerSource || '';
          synopsis = detail.synopsis || '';
          if (detail.year) releaseYear = detail.year;
          labels = detail.labels ?? [];
        } else if (!isMovie && item.anilistId) {
          const detail = await apiClient.lookupDetail('anime', 'anilist', item.anilistId);
          if (detail.title) title = detail.title;
          coverUrl = detail.coverUrl || '';
          bannerUrl = detail.bannerUrl || '';
          coverSource = detail.coverSource || '';
          bannerSource = detail.bannerSource || '';
          synopsis = detail.synopsis || '';
          if (detail.year) releaseYear = detail.year;
          labels = detail.labels ?? [];
          altTitles = detail.altTitles ?? [];
        } else {
          const searchRes = await apiClient.lookup(category, item.name);
          const first = searchRes.results?.[0];
          if (first) {
            const detail = await apiClient.lookupDetail(category, first.provider, first.id);
            if (detail.title) title = detail.title;
            coverUrl = detail.coverUrl || '';
            bannerUrl = detail.bannerUrl || '';
            coverSource = detail.coverSource || '';
            bannerSource = detail.bannerSource || '';
            synopsis = detail.synopsis || '';
            if (detail.year) releaseYear = detail.year;
            labels = detail.labels ?? [];
            altTitles = detail.altTitles ?? [];
          }
        }
      } catch {
        // Fallback to Jellyfin title/year if metadata provider is unreachable.
      }

      const created = await apiClient.createMedia({
        title,
        category,
        subcategory: isMovie ? 'Anime' : 'Default',
        sectionId: isMovie ? 'movie-to-watch' : 'anime-to-watch',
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
        jellyfinItemId: item.id,
      });
      await apiClient.linkJellyfin(created.id, item.id);
      setUnmatchedJf((prev) => prev.filter((x) => x.id !== item.id));
      setMessage(`Added "${created.title}" to ${isMovie ? 'Movies' : 'Anime'} and linked Jellyfin.`);
      onLibraryChanged?.();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Import failed.');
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

  const visibleChannels = (ytStatus?.channels ?? []).filter(
    (ch) => ch.channelTier <= 2 || ytStatus?.includeIndiaChannels || ch.count > 0
  );

  return (
    <section data-testid="playback-sources-card" aria-label="Playback sources" className="space-y-2.5">
      <div className="flex items-center justify-between px-1">
        <h3
          className="text-[11.5px] font-semibold uppercase tracking-[0.06em]"
          style={{ color: 'var(--label-2)' }}
        >
          Playback Sources
        </h3>
        <span
          className="text-[11px] font-medium"
          style={{ color: 'var(--label-3)' }}
          title={config?.lastSyncAt ? formatDateTime(config.lastSyncAt) : undefined}
        >
          {config?.lastSyncAt
            ? `Jellyfin synced ${formatRelativeTime(config.lastSyncAt)}`
            : 'YouTube keyless · Jellyfin local'}
        </span>
      </div>

      <div className="tv-grouped-list space-y-5 p-5" style={{ borderColor: 'var(--hairline)' }}>
        {message && (
          <p className="text-[13px] font-medium" style={{ color: 'var(--label-2)' }}>
            {message}
          </p>
        )}

        {/* YouTube playback (this device) */}
        <div className="space-y-2">
          <p className="flex items-center gap-2 text-[13.5px] font-semibold" style={{ color: 'var(--label)' }}>
            <MonitorPlay className="h-4 w-4" />
            <span>YouTube Playback (This Device)</span>
          </p>
          <div className="flex items-center gap-1.5" role="group" aria-label="YouTube playback mode">
            {(
              [
                { value: 'inline' as YouTubeMode, label: 'Inline Theater' },
                { value: 'external' as YouTubeMode, label: 'Open in YouTube' },
              ]
            ).map((opt) => {
              const active = ytMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setYtMode(opt.value);
                    setYouTubeMode(opt.value);
                  }}
                  className="h-9 rounded-full px-4 text-[13px] font-semibold cursor-pointer transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--cta-primary-bg)' : 'var(--surface-2)',
                    color: active ? 'var(--cta-primary-fg)' : 'var(--label-2)',
                    boxShadow: active ? undefined : 'inset 0 0 0 1px var(--hairline)',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <p className="text-[12px]" style={{ color: 'var(--label-3)' }}>
            Open in YouTube launches the native app on iPhone/iPad so YouTube Premium stays ad-free.
            Inline Theater plays directly inside HiggsWatch on desktop.
          </p>
        </div>

        {/* YouTube Auto-Discovery (Official Catalog Index) */}
        <div
          data-testid="yt-auto-discovery-section"
          className="space-y-3 border-t pt-4"
          style={{ borderColor: 'var(--hairline)' }}
        >
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="flex items-center gap-2 text-[13.5px] font-semibold" style={{ color: 'var(--label)' }}>
                <Sparkles className="h-4 w-4" />
                <span>YouTube Auto-Discovery</span>
              </p>
              <p className="mt-0.5 text-[12px]" style={{ color: 'var(--label-3)' }}>
                Matches Anime against cached Muse Asia &amp; Ani-One Asia catalogs (JP audio + EN sub).
              </p>
            </div>
            <button
              type="button"
              data-testid="yt-discovery-toggle"
              disabled={!ytStatus || ytBusy !== null}
              aria-pressed={ytStatus?.enabled ?? false}
              onClick={() => void handleToggleYtDiscovery()}
              className="h-8 shrink-0 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer transition-colors disabled:opacity-60"
              style={{
                backgroundColor: ytStatus?.enabled ? 'var(--cta-primary-bg)' : 'var(--surface-2)',
                color: ytStatus?.enabled ? 'var(--cta-primary-fg)' : 'var(--label-2)',
                boxShadow: ytStatus?.enabled ? undefined : 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              {ytStatus?.enabled ? 'On' : 'Off'}
            </button>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-[13px] font-medium" style={{ color: 'var(--label)' }}>
                Include Muse India &amp; Ani-One India (EN Sub fallback)
              </p>
              <p className="text-[12px]" style={{ color: 'var(--label-3)' }}>
                Optional fallback when Asia channels lack a title; Hindi/Tamil/Telugu/English dubs are automatically filtered out.
              </p>
            </div>
            <button
              type="button"
              data-testid="yt-india-toggle"
              disabled={!ytStatus || ytBusy !== null}
              aria-pressed={ytStatus?.includeIndiaChannels ?? false}
              onClick={() => void handleToggleIndia()}
              className="h-8 shrink-0 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer transition-colors disabled:opacity-60"
              style={{
                backgroundColor: ytStatus?.includeIndiaChannels ? 'var(--cta-primary-bg)' : 'var(--surface-2)',
                color: ytStatus?.includeIndiaChannels ? 'var(--cta-primary-fg)' : 'var(--label-2)',
                boxShadow: ytStatus?.includeIndiaChannels ? undefined : 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              {ytStatus?.includeIndiaChannels ? 'On' : 'Off'}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="space-y-0.5 text-[12px]" style={{ color: 'var(--label-2)' }}>
              <p>
                {visibleChannels.length > 0
                  ? visibleChannels.map((ch) => `${ch.channelName}: ${ch.count}`).join(' · ')
                  : 'No cached playlists yet'}
              </p>
              <p className="text-[11.5px]" style={{ color: 'var(--label-3)' }}>
                {ytStatus?.running
                  ? 'Refreshing official channel catalogs…'
                  : ytStatus?.lastSyncAt
                  ? `Last catalog sync: ${formatDateTime(ytStatus.lastSyncAt)}`
                  : 'Catalog has not been synced yet'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="yt-catalog-sync-btn"
                disabled={ytBusy !== null || ytStatus?.running}
                onClick={() => void handleCatalogSync(false)}
                className="tv-btn-glass inline-flex h-9 items-center gap-2 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-60"
              >
                {ytBusy === 'sync' || ytStatus?.running ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>Refresh Catalog</span>
              </button>
              <button
                type="button"
                data-testid="yt-catalog-full-sync-btn"
                disabled={ytBusy !== null || ytStatus?.running}
                onClick={() => void handleCatalogSync(true)}
                className="tv-btn-glass inline-flex h-9 items-center gap-2 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer disabled:opacity-60"
              >
                {ytBusy === 'sync-full' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : null}
                <span>Full Re-Index</span>
              </button>
            </div>
          </div>

          {(ytMsg || ytStatus?.lastError) && (
            <p className="text-[12.5px] font-medium" style={{ color: 'var(--label-2)' }}>
              {ytMsg || ytStatus?.lastError}
            </p>
          )}

          {ytCandidates.length > 0 && (
            <div
              data-testid="yt-candidates-review"
              className="space-y-2 rounded-[12px] p-3"
              style={{
                backgroundColor: 'var(--surface-2)',
                boxShadow: 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              <div className="flex items-center justify-between">
                <p className="text-[12.5px] font-semibold" style={{ color: 'var(--label)' }}>
                  YouTube Matches to Review ({ytCandidates.length})
                </p>
              </div>
              <div className="space-y-2">
                {ytCandidates.map((cand) => (
                  <div
                    key={cand.id}
                    className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 first:border-t-0 first:pt-0"
                    style={{ borderColor: 'var(--hairline)' }}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12.5px] font-semibold" style={{ color: 'var(--label)' }}>
                        {cand.mediaTitle}
                        {cand.partLabel ? ` · ${cand.partLabel}` : ''}
                      </p>
                      <p className="truncate text-[12px]" style={{ color: 'var(--label-2)' }}>
                        {cand.channelName} · {cand.rawTitle}
                      </p>
                      <p className="text-[11px]" style={{ color: 'var(--label-3)' }}>
                        {Math.round(cand.score * 100)}% match · {cand.videoCount} videos · {cand.reason}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={ytBusy !== null}
                        onClick={() => void handleApproveCandidate(cand)}
                        className="tv-btn-primary inline-flex h-8 items-center gap-1 rounded-full px-3 text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                      >
                        {ytBusy === `approve-${cand.id}` ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Check className="h-3 w-3" />
                        )}
                        <span>Link</span>
                      </button>
                      <button
                        type="button"
                        disabled={ytBusy !== null}
                        onClick={() => void handleDismissCandidate(cand)}
                        className="tv-btn-glass inline-flex h-8 items-center gap-1 rounded-full px-3 text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                      >
                        <X className="h-3 w-3" />
                        <span>Dismiss</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Local Jellyfin */}
        <div className="space-y-3 border-t pt-4" style={{ borderColor: 'var(--hairline)' }}>
          <div className="flex items-center justify-between">
            <p className="text-[13.5px] font-semibold" style={{ color: 'var(--label)' }}>
              Local Jellyfin Server
            </p>
            <button
              type="button"
              data-testid="jellyfin-enabled-toggle"
              disabled={busy !== null}
              aria-pressed={enabled}
              onClick={async () => {
                const next = !enabled;
                setEnabled(next);
                setBusy('toggle-jf');
                setMessage(null);
                try {
                  const cfg = await apiClient.updateJellyfinConfig({ enabled: next });
                  setConfig(cfg);
                  setEnabled(cfg.enabled);
                } catch (err) {
                  setEnabled(!next);
                  setMessage(err instanceof Error ? err.message : 'Update failed.');
                } finally {
                  setBusy(null);
                }
              }}
              className="h-8 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer transition-colors disabled:opacity-60"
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
            <label htmlFor="jellyfin-internal-url" className="block text-[12.5px] font-medium" style={{ color: 'var(--label-2)' }}>
              Internal API URL
            </label>
            <input
              id="jellyfin-internal-url"
              type="url"
              value={internalUrl}
              onChange={(e) => setInternalUrl(e.target.value)}
              placeholder="http://127.0.0.1:8096"
              className={inputClass}
              style={inputStyle}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="jellyfin-public-url" className="block text-[12.5px] font-medium" style={{ color: 'var(--label-2)' }}>
              Tailscale / Browser URL
            </label>
            <input
              id="jellyfin-public-url"
              type="url"
              value={publicUrl}
              onChange={(e) => setPublicUrl(e.target.value)}
              placeholder="https://your-host.tailnet.ts.net:8096"
              className={inputClass}
              style={inputStyle}
            />
            <p className="text-[12px]" style={{ color: 'var(--label-3)' }}>
              Used to build deep links from phones and tablets on your tailnet.
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="jellyfin-api-key" className="block text-[12.5px] font-medium" style={{ color: 'var(--label-2)' }}>
              API Key{' '}
              {config?.hasApiKey && (
                <span style={{ color: 'var(--label-3)' }}>
                  · Saved {config.apiKeyHint ?? ''}
                </span>
              )}
            </label>
            <input
              id="jellyfin-api-key"
              type="password"
              autoComplete="off"
              value={apiKeyDraft}
              onChange={(e) => setApiKeyDraft(e.target.value)}
              placeholder={config?.hasApiKey ? 'Leave blank to keep saved key' : 'Paste Jellyfin API key'}
              className={inputClass}
              style={inputStyle}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleSave()}
              className="tv-btn-primary inline-flex h-9 items-center gap-2 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-60"
            >
              {busy === 'save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              <span>Save</span>
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleTest()}
              className="tv-btn-glass inline-flex h-9 items-center gap-2 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-60"
            >
              {busy === 'test' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              <span>Test Connection</span>
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleSync()}
              className="tv-btn-glass inline-flex h-9 items-center gap-2 rounded-full px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-60"
            >
              {busy === 'sync' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span>Sync Local Anime &amp; Movies</span>
            </button>
          </div>

          {unmatchedJf.length > 0 && (
            <div
              data-testid="jellyfin-unmatched-items"
              className="space-y-2 rounded-[12px] p-3"
              style={{
                backgroundColor: 'var(--surface-2)',
                boxShadow: 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              <p className="text-[12.5px] font-semibold" style={{ color: 'var(--label)' }}>
                Found on Jellyfin, Not in Your Library ({unmatchedJf.length})
              </p>
              <div className="space-y-2">
                {unmatchedJf.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 first:border-t-0 first:pt-0"
                    style={{ borderColor: 'var(--hairline)' }}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-semibold" style={{ color: 'var(--label)' }}>
                        {item.name}
                      </p>
                      <p className="text-[11.5px]" style={{ color: 'var(--label-3)' }}>
                        {[item.type, item.year, item.tmdbId ? `TMDB ${item.tmdbId}` : null]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void handleImportJellyfinItem(item)}
                      className="tv-btn-primary inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                    >
                      {busy === `import-${item.id}` ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Plus className="h-3.5 w-3.5" />
                      )}
                      <span>Add &amp; Link</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Music Module */}
        <div
          data-testid="music-settings-section"
          className="space-y-3 border-t pt-4"
          style={{ borderColor: 'var(--hairline)' }}
        >
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="flex items-center gap-2 text-[13.5px] font-semibold" style={{ color: 'var(--label)' }}>
                <Music className="h-4 w-4" />
                <span>Music Tab</span>
              </p>
              <p className="mt-0.5 text-[12px]" style={{ color: 'var(--label-3)' }}>
                Optional continuous-playback audio module (Jellyfin Music Playlists + Local Folder).
              </p>
            </div>
            <button
              type="button"
              data-testid="music-enabled-toggle"
              aria-pressed={Boolean(preferences?.musicEnabled)}
              onClick={() => {
                onUpdatePreferences?.({ musicEnabled: !preferences?.musicEnabled });
                setMusicMsg(null);
              }}
              className="h-8 shrink-0 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer transition-colors"
              style={{
                backgroundColor: preferences?.musicEnabled ? 'var(--cta-primary-bg)' : 'var(--surface-2)',
                color: preferences?.musicEnabled ? 'var(--cta-primary-fg)' : 'var(--label-2)',
                boxShadow: preferences?.musicEnabled ? undefined : 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              {preferences?.musicEnabled ? 'On' : 'Off'}
            </button>
          </div>

          {preferences?.musicEnabled && (
            <div className="space-y-3 pt-1">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[13px] font-medium" style={{ color: 'var(--label)' }}>
                    Jellyfin Music Library
                  </p>
                  <p className="text-[12px]" style={{ color: 'var(--label-3)' }}>
                    Stream Playlists, Albums, Artists, and Tracks from your local Jellyfin server.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="music-jellyfin-toggle"
                  aria-pressed={preferences.musicJellyfinEnabled ?? true}
                  onClick={() =>
                    onUpdatePreferences?.({
                      musicJellyfinEnabled: !(preferences.musicJellyfinEnabled ?? true),
                    })
                  }
                  className="h-8 shrink-0 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer transition-colors"
                  style={{
                    backgroundColor:
                      (preferences.musicJellyfinEnabled ?? true)
                        ? 'var(--cta-primary-bg)'
                        : 'var(--surface-2)',
                    color:
                      (preferences.musicJellyfinEnabled ?? true)
                        ? 'var(--cta-primary-fg)'
                        : 'var(--label-2)',
                    boxShadow:
                      (preferences.musicJellyfinEnabled ?? true)
                        ? undefined
                        : 'inset 0 0 0 1px var(--hairline)',
                  }}
                >
                  {(preferences.musicJellyfinEnabled ?? true) ? 'On' : 'Off'}
                </button>
              </div>

              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[13px] font-medium" style={{ color: 'var(--label)' }}>
                    Local Music Folder
                  </p>
                  <p className="text-[12px]" style={{ color: 'var(--label-3)' }}>
                    Read-only direct folder streamer (.mp3, .m4a, .opus, .flac, .ogg, .wav).
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="music-local-toggle"
                  aria-pressed={Boolean(preferences.musicLocalEnabled)}
                  onClick={() =>
                    onUpdatePreferences?.({
                      musicLocalEnabled: !preferences.musicLocalEnabled,
                    })
                  }
                  className="h-8 shrink-0 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer transition-colors"
                  style={{
                    backgroundColor: preferences.musicLocalEnabled
                      ? 'var(--cta-primary-bg)'
                      : 'var(--surface-2)',
                    color: preferences.musicLocalEnabled
                      ? 'var(--cta-primary-fg)'
                      : 'var(--label-2)',
                    boxShadow: preferences.musicLocalEnabled
                      ? undefined
                      : 'inset 0 0 0 1px var(--hairline)',
                  }}
                >
                  {preferences.musicLocalEnabled ? 'On' : 'Off'}
                </button>
              </div>

              {preferences.musicLocalEnabled && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="music-local-dir"
                    className="block text-[12.5px] font-medium"
                    style={{ color: 'var(--label-2)' }}
                  >
                    Local Folder Path
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="music-local-dir"
                      type="text"
                      value={localDirDraft}
                      onChange={(e) => setLocalDirDraft(e.target.value)}
                      placeholder="/home/user/Music"
                      className={inputClass}
                      style={inputStyle}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        onUpdatePreferences?.({ musicLocalDir: localDirDraft.trim() });
                        setMusicMsg('Local music folder saved.');
                      }}
                      className="tv-btn-glass h-10 shrink-0 rounded-full px-4 text-[13px] font-semibold cursor-pointer"
                    >
                      Save
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-[12.5px] font-medium" style={{ color: 'var(--label-2)' }}>
                  Streaming Bitrate (Jellyfin Audio)
                </label>
                <MonochromeSelect
                  value={String(preferences.musicDefaultBitrate ?? 192000)}
                  options={BITRATE_OPTIONS}
                  onChange={(val) =>
                    onUpdatePreferences?.({ musicDefaultBitrate: Number(val) })
                  }
                  ariaLabel="Streaming bitrate"
                />
              </div>

              {musicMsg && (
                <p className="text-[12.5px] font-medium" style={{ color: 'var(--label-2)' }}>
                  {musicMsg}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
