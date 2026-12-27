import type { BootstrapResponse } from './api';

const SNAPSHOT_KEY = 'higgswatch-bootstrap-snapshot-v1';

export function saveBootstrapSnapshot(payload: BootstrapResponse): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function loadBootstrapSnapshot(): BootstrapResponse | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BootstrapResponse>;
    if (
      !parsed ||
      !Array.isArray(parsed.entries) ||
      !Array.isArray(parsed.sections) ||
      !parsed.subcategories
    ) {
      return null;
    }
    return parsed as BootstrapResponse;
  } catch {
    return null;
  }
}

export function patchBootstrapSnapshotPreferences(
  patch: Partial<BootstrapResponse['preferences']>
): void {
  const existing = loadBootstrapSnapshot();
  if (!existing) return;
  saveBootstrapSnapshot({
    ...existing,
    preferences: {
      ...existing.preferences,
      ...patch,
    },
  });
}

/**
 * Identifies Tailscale-OFF / DNS / timeout / gateway errors cleanly even when
 * iOS Safari reports `navigator.onLine === true` over Wi-Fi/5G.
 */
export function isOfflineNetworkError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err instanceof TypeError) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /abort|timeout|load failed|failed to fetch|networkerror|request failed \(50[234]\)/i.test(
    msg
  );
}
