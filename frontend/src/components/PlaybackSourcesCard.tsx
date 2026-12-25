import { useCallback, useEffect, useState } from 'react';
import { Loader2, MonitorPlay, RefreshCw } from 'lucide-react';
import { apiClient, type JellyfinConfig } from '../services/api';
import { getYouTubeMode, setYouTubeMode, type YouTubeMode } from '../utils/playback';

export function PlaybackSourcesCard() {
  const [config, setConfig] = useState<JellyfinConfig | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [internalUrl, setInternalUrl] = useState('http://127.0.0.1:8096');
  const [publicUrl, setPublicUrl] = useState('');
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [ytMode, setYtMode] = useState<YouTubeMode>(() => getYouTubeMode());
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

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

  useEffect(() => {
    void load();
  }, [load]);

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
        setMessage(
          `Connected to ${res.serverName || 'Jellyfin'} · ${res.librariesCount} libraries${
            res.serverId ? ` · ${res.serverId.slice(0, 8)}…` : ''
          }`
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
      setMessage(
        `Synced library: ${res.matchedEntries} matched, ${res.matchedEpisodes} episodes${
          res.lastSyncAt ? ` · ${res.lastSyncAt}` : ''
        }`
      );
      void load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Sync failed.');
    } finally {
      setBusy(null);
    }
  };

  const inputClass =
    'h-10 w-full rounded-[11px] px-3 text-[13.5px] focus:outline-none';
  const inputStyle = {
    backgroundColor: 'var(--surface-2)',
    color: 'var(--label)',
    boxShadow: 'inset 0 0 0 1px var(--hairline)',
  } as React.CSSProperties;

  return (
    <section data-testid="playback-sources-card" aria-label="Playback sources" className="space-y-2.5">
      <div className="flex items-center justify-between px-1">
        <h3
          className="text-[11.5px] font-semibold uppercase tracking-[0.06em]"
          style={{ color: 'var(--label-2)' }}
        >
          Playback Sources
        </h3>
        <span className="text-[11px] font-medium" style={{ color: 'var(--label-3)' }}>
          {config?.lastSyncAt ? `Jellyfin synced ${config.lastSyncAt}` : 'YouTube keyless · Jellyfin local'}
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

        {/* Local Jellyfin */}
        <div className="space-y-3 border-t pt-4" style={{ borderColor: 'var(--hairline)' }}>
          <div className="flex items-center justify-between">
            <p className="text-[13.5px] font-semibold" style={{ color: 'var(--label)' }}>
              Local Jellyfin Server
            </p>
            <button
              type="button"
              aria-pressed={enabled}
              onClick={() => setEnabled((v) => !v)}
              className="h-8 rounded-full px-4 text-[12.5px] font-semibold cursor-pointer transition-colors"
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
              <span>Sync Local Library</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
