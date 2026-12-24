import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Loader2, Play, RefreshCw, Square } from 'lucide-react';
import { apiClient, type ScannerConfig, type ScannerStatus } from '../services/api';

interface MetadataScannerCardProps {
  onOpenEntry?: (entryId: string) => void;
}

export function MetadataScannerCard({ onOpenEntry }: MetadataScannerCardProps) {
  const [status, setStatus] = useState<ScannerStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const s = await apiClient.scannerStatus();
      setStatus(s);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load scanner status');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Poll ONLY while running === true.
  useEffect(() => {
    if (!status?.running) return;
    const id = window.setInterval(() => {
      void loadStatus();
    }, 1500);
    return () => window.clearInterval(id);
  }, [status?.running, loadStatus]);

  const updateConfig = async (patch: Partial<ScannerConfig>) => {
    try {
      const cfg = await apiClient.scannerUpdateConfig(patch);
      setStatus((prev) => (prev ? { ...prev, config: cfg } : prev));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save scanner config');
    }
  };

  const handleRun = async (mode: 'missing_only' | 'all') => {
    try {
      const s = await apiClient.scannerRun(
        mode,
        Boolean(status?.config.forceOverwriteManual)
      );
      setStatus(s);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start scan');
    }
  };

  const handleStop = async () => {
    try {
      const s = await apiClient.scannerStop();
      setStatus(s);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not stop scan');
    }
  };

  if (loading) {
    return (
      <div className="tv-grouped-list flex items-center gap-2 p-5 text-[13px]" style={{ color: 'var(--label-2)' }}>
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Loading metadata scanner…</span>
      </div>
    );
  }

  if (!status) {
    return (
      <div className="tv-grouped-list p-5 text-[13px]" style={{ color: 'var(--label-2)' }}>
        {error || 'Scanner unavailable.'}
      </div>
    );
  }

  const { config, providers, lastSummary, flaggedEntries } = status;
  const pct =
    status.total > 0 ? Math.min(100, Math.round((status.processed / status.total) * 100)) : 0;

  return (
    <section
      data-testid="metadata-scanner-card"
      aria-label="Metadata scanner"
      className="space-y-2.5"
    >
      <div className="flex items-center justify-between px-1">
        <h3
          className="text-[11.5px] font-semibold uppercase tracking-[0.06em]"
          style={{ color: 'var(--label-2)' }}
        >
          Metadata Scanner
        </h3>
        <div className="flex items-center gap-1.5 text-[11px] font-medium" style={{ color: 'var(--label-3)' }}>
          <span
            className="rounded-full px-2 py-0.5"
            style={{ backgroundColor: 'var(--surface-2)', boxShadow: 'inset 0 0 0 1px var(--hairline)' }}
          >
            TMDb: {providers.tmdbConfigured ? 'Ready' : 'No Key'}
          </span>
          <span
            className="rounded-full px-2 py-0.5"
            style={{ backgroundColor: 'var(--surface-2)', boxShadow: 'inset 0 0 0 1px var(--hairline)' }}
          >
            Fanart: {providers.fanartConfigured ? 'Ready' : 'No Key'}
          </span>
        </div>
      </div>

      <div className="tv-grouped-list divide-y" style={{ borderColor: 'var(--hairline)' }}>
        {error && (
          <div className="px-5 py-3 text-[12.5px]" style={{ color: 'var(--red)' }}>
            {error}
          </div>
        )}

        {/* Routine Schedule + Run Controls */}
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="space-y-0.5">
            <p className="text-[14px] font-semibold" style={{ color: 'var(--label)' }}>
              Routine Schedule
            </p>
            <p className="text-[12px]" style={{ color: 'var(--label-2)' }}>
              {status.finishedAt
                ? `Last scan: ${new Date(status.finishedAt).toLocaleString()}`
                : 'No completed scan yet'}
              {status.nextRunAt ? ` · Next: ${new Date(status.nextRunAt).toLocaleString()}` : ''}
            </p>
          </div>

          <div
            role="radiogroup"
            aria-label="Routine scan interval"
            className="inline-flex items-center gap-0.5 rounded-full p-0.5"
            style={{ backgroundColor: 'var(--seg-track)', boxShadow: 'inset 0 0 0 1px var(--hairline)' }}
          >
            {(['off', 'daily', 'weekly'] as const).map((iv) => {
              const active = config.interval === iv;
              return (
                <button
                  key={iv}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() =>
                    void updateConfig({ interval: iv, enabled: iv !== 'off' })
                  }
                  className="rounded-full px-3 py-1 text-[12px] font-semibold capitalize transition-all cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--seg-thumb)' : 'transparent',
                    color: active ? 'var(--seg-thumb-fg)' : 'var(--seg-inactive-fg)',
                  }}
                >
                  {iv}
                </button>
              );
            })}
          </div>
        </div>

        {/* Manual Trigger & Progress */}
        <div className="space-y-3 px-5 py-4">
          <div className="flex flex-wrap items-center gap-2">
            {!status.running ? (
              <>
                <button
                  type="button"
                  data-testid="scan-missing-btn"
                  onClick={() => void handleRun('missing_only')}
                  className="tv-btn-primary inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>Scan Missing Now</span>
                </button>
                <button
                  type="button"
                  data-testid="rescan-all-btn"
                  onClick={() => void handleRun('all')}
                  className="tv-btn-glass inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Re-scan All</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                data-testid="scan-stop-btn"
                onClick={() => void handleStop()}
                className="tv-btn-glass inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>Stop</span>
              </button>
            )}
          </div>

          {status.running && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[12px]" style={{ color: 'var(--label-2)' }}>
                <span className="truncate">
                  Scanning {status.processed} / {status.total}
                  {status.currentTitle ? ` · ${status.currentTitle}` : '…'}
                </span>
                <span className="tabular-nums">{pct}%</span>
              </div>
              <div
                className="h-1.5 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{ width: `${pct}%`, backgroundColor: 'var(--label)' }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Cover Source Priority Selectors */}
        <div className="grid grid-cols-1 gap-3 px-5 py-4 sm:grid-cols-3">
          {(
            [
              {
                key: 'anime',
                label: 'Anime priority',
                options: [
                  { value: 'anilist,tmdb', label: 'AniList → TMDb' },
                  { value: 'tmdb,anilist', label: 'TMDb → AniList' },
                  { value: 'anilist', label: 'AniList only' },
                ],
              },
              {
                key: 'manga',
                label: 'Manga priority',
                options: [
                  { value: 'anilist,mangadex', label: 'AniList → MangaDex' },
                  { value: 'mangadex,anilist', label: 'MangaDex → AniList' },
                  { value: 'anilist', label: 'AniList only' },
                  { value: 'mangadex', label: 'MangaDex only' },
                ],
              },
              {
                key: 'movie',
                label: 'Movies priority',
                options: [
                  { value: 'tmdb,fanart', label: 'TMDb → Fanart' },
                  { value: 'fanart,tmdb', label: 'Fanart → TMDb' },
                  { value: 'tmdb', label: 'TMDb only' },
                ],
              },
            ] as const
          ).map((item) => (
            <div key={item.key} className="space-y-1">
              <label
                htmlFor={`scanner-prio-${item.key}`}
                className="block text-[11.5px] font-semibold"
                style={{ color: 'var(--label-2)' }}
              >
                {item.label}
              </label>
              <div className="relative">
                <select
                  id={`scanner-prio-${item.key}`}
                  value={config.coverSourcePriority[item.key] || item.options[0].value}
                  onChange={(e) =>
                    void updateConfig({
                      coverSourcePriority: {
                        ...config.coverSourcePriority,
                        [item.key]: e.target.value,
                      },
                    })
                  }
                  className="h-9 w-full appearance-none rounded-[10px] pl-3 pr-7 text-[12.5px] font-medium cursor-pointer"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    color: 'var(--label)',
                    boxShadow: 'inset 0 0 0 1px var(--hairline)',
                  }}
                >
                  {item.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 right-2 h-3.5 w-3.5 -translate-y-1/2"
                  style={{ color: 'var(--label-3)' }}
                />
              </div>
            </div>
          ))}
        </div>

        {/* Toggles */}
        <div className="space-y-3 px-5 py-4">
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div>
              <p className="text-[13.5px] font-medium" style={{ color: 'var(--label)' }}>
                Prefer Volume 1 cover on MangaDex
              </p>
              <p className="text-[12px]" style={{ color: 'var(--label-2)' }}>
                Selects Volume 1 instead of the latest volume when fetching MangaDex covers.
              </p>
            </div>
            <input
              type="checkbox"
              checked={config.mangadexPreferVol1}
              onChange={(e) =>
                void updateConfig({ mangadexPreferVol1: e.target.checked })
              }
              className="h-4 w-4 accent-neutral-400"
            />
          </label>

          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div>
              <p className="text-[13.5px] font-medium" style={{ color: 'var(--label)' }}>
                Force overwrite manual artwork
              </p>
              <p className="text-[12px]" style={{ color: 'var(--label-3)' }}>
                Protected by default. Enable only if you want scans to replace custom URLs.
              </p>
            </div>
            <input
              type="checkbox"
              checked={config.forceOverwriteManual}
              onChange={(e) =>
                void updateConfig({ forceOverwriteManual: e.target.checked })
              }
              className="h-4 w-4 accent-neutral-400"
            />
          </label>
        </div>

        {/* Last Scan Stats & Flagged Entries */}
        <div className="space-y-3 px-5 py-4">
          <div className="flex flex-wrap items-center gap-2 text-[11.5px] font-semibold">
            {[
              { label: 'Updated', value: lastSummary.updated },
              { label: 'Manual Protected', value: lastSummary.skippedManual },
              { label: 'Missing Official Cover', value: lastSummary.missingOfficialCover },
              { label: 'Missing Official Banner', value: lastSummary.missingOfficialBanner },
            ].map((pill) => (
              <span
                key={pill.label}
                className="tabular-nums rounded-full px-2.5 py-1"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--label-2)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
              >
                {pill.label}: {pill.value}
              </span>
            ))}
          </div>

          {flaggedEntries.length > 0 && (
            <div className="space-y-1.5">
              <p
                className="text-[11.5px] font-semibold uppercase tracking-[0.05em]"
                style={{ color: 'var(--label-3)' }}
              >
                Flagged Entries ({flaggedEntries.length})
              </p>
              <div
                className="max-h-52 divide-y overflow-y-auto rounded-[12px]"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  borderColor: 'var(--hairline)',
                  boxShadow: 'inset 0 0 0 1px var(--hairline)',
                }}
              >
                {flaggedEntries.slice(0, 100).map((fe) => (
                  <button
                    key={fe.id}
                    type="button"
                    onClick={() => onOpenEntry?.(fe.id)}
                    className="flex w-full items-center justify-between gap-3 px-3.5 py-2 text-left text-[12.5px] transition-colors hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                  >
                    <span className="truncate font-medium" style={{ color: 'var(--label)' }}>
                      {fe.title}
                    </span>
                    <span className="shrink-0 text-[11px]" style={{ color: 'var(--label-3)' }}>
                      {fe.category.toUpperCase()} ·{' '}
                      {fe.flags.includes('missing_official_cover') ? 'no cover' : ''}
                      {fe.flags.includes('missing_official_cover') &&
                      fe.flags.includes('missing_official_banner')
                        ? ' · '
                        : ''}
                      {fe.flags.includes('missing_official_banner') ? 'no banner' : ''}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
