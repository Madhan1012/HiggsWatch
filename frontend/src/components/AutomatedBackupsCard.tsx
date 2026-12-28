import { useCallback, useEffect, useState } from 'react';
import { HardDrive, Loader2 } from 'lucide-react';
import { apiClient, type BackupConfig, type BackupStatus } from '../services/api';
import { formatDate, formatDateTime } from '../utils/formatDate';

function formatBytesKB(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function AutomatedBackupsCard() {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await apiClient.backupsStatus();
      setStatus(s);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load backups');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const updateConfig = async (patch: Partial<BackupConfig>) => {
    try {
      const cfg = await apiClient.backupsUpdateConfig(patch);
      setStatus((prev) => (prev ? { ...prev, config: cfg } : prev));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save backup config');
    }
  };

  const handleRunNow = async () => {
    setRunning(true);
    try {
      const s = await apiClient.backupsRun();
      setStatus(s);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup failed');
    } finally {
      setRunning(false);
    }
  };

  if (loading) {
    return (
      <div className="tv-grouped-list flex items-center gap-2 p-5 text-[13px]" style={{ color: 'var(--label-2)' }}>
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Loading automated backups…</span>
      </div>
    );
  }

  if (!status) {
    return (
      <div
        className="tv-grouped-list flex flex-wrap items-center justify-between gap-3 p-5 text-[13px]"
        style={{ color: 'var(--label-2)' }}
      >
        <div>
          <p className="font-semibold" style={{ color: 'var(--label)' }}>
            Automated Rotating Backups
          </p>
          <p className="mt-0.5 text-[12px]">
            {error || 'Unable to reach HiggsWatch server.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            void load();
          }}
          className="tv-btn-glass h-8 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <section
      data-testid="automated-backups-card"
      aria-label="Automated rotating backups"
      className="space-y-2.5"
    >
      <div className="flex items-center justify-between px-1">
        <h3
          className="text-[11.5px] font-semibold uppercase tracking-[0.06em]"
          style={{ color: 'var(--label-2)' }}
        >
          Automated Rotating Backups
        </h3>
        <span className="text-[11px] font-medium" style={{ color: 'var(--label-3)' }}>
          Keep last {status.config.keepCount} backups
        </span>
      </div>

      <div className="tv-grouped-list divide-y" style={{ borderColor: 'var(--hairline)' }}>
        {error && (
          <div className="px-5 py-3 text-[12.5px]" style={{ color: 'var(--label-2)' }}>
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="space-y-0.5">
            <p className="text-[14px] font-semibold" style={{ color: 'var(--label)' }}>
              Snapshot Schedule
            </p>
            <p className="text-[12px]" style={{ color: 'var(--label-2)' }}>
              {status.lastBackupAt
                ? `Last backup: ${formatDateTime(status.lastBackupAt)}`
                : 'No snapshots yet'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div
              role="radiogroup"
              aria-label="Backup interval"
              className="inline-flex items-center gap-0.5 rounded-full p-0.5"
              style={{ backgroundColor: 'var(--seg-track)', boxShadow: 'inset 0 0 0 1px var(--hairline)' }}
            >
              {(['off', 'daily', 'weekly'] as const).map((iv) => {
                const active =
                  iv === 'off'
                    ? !status.config.enabled
                    : status.config.enabled && status.config.interval === iv;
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

            <button
              type="button"
              data-testid="backup-now-btn"
              disabled={running}
              onClick={() => void handleRunNow()}
              className="tv-btn-primary inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold cursor-pointer disabled:opacity-60"
            >
              {running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <HardDrive className="h-3.5 w-3.5" />
              )}
              <span>Backup Now</span>
            </button>
          </div>
        </div>

        <div className="space-y-2 px-5 py-4">
          <p className="truncate font-mono text-[11px]" style={{ color: 'var(--label-3)' }}>
            {status.backupDir}
          </p>

          {status.files.length === 0 ? (
            <p className="text-[12.5px]" style={{ color: 'var(--label-3)' }}>
              {status.lastBackupAt
                ? 'No snapshot files found in this directory. Click “Backup Now” to create a new snapshot.'
                : 'Click “Backup Now” to create your first VACUUM INTO snapshot.'}
            </p>
          ) : (
            <div
              className="max-h-44 divide-y overflow-y-auto rounded-[12px]"
              style={{
                backgroundColor: 'var(--surface-2)',
                borderColor: 'var(--hairline)',
                boxShadow: 'inset 0 0 0 1px var(--hairline)',
              }}
            >
              {status.files.map((f) => (
                <div
                  key={f.name}
                  className="flex items-center justify-between gap-3 px-3.5 py-2 text-[12px]"
                >
                  <span className="truncate font-mono font-medium" style={{ color: 'var(--label)' }}>
                    {f.name}
                  </span>
                  <span className="shrink-0 tabular-nums" style={{ color: 'var(--label-3)' }}>
                    {formatBytesKB(f.sizeBytes)} · {formatDate(f.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
