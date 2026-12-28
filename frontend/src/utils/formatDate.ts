/**
 * Shared date/time formatting helpers for consistent display across HiggsWatch.
 */

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

function parseDate(input?: string | number | Date | null): Date | null {
  if (input === null || input === undefined || input === '') return null;
  const d = input instanceof Date ? input : new Date(input);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Formats as "28 Dec 2026". */
export function formatDate(input?: string | number | Date | null): string {
  const d = parseDate(input);
  if (!d) return '';
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** Formats as "28 Dec 2026, 16:29". */
export function formatDateTime(input?: string | number | Date | null): string {
  const d = parseDate(input);
  if (!d) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${formatDate(d)}, ${hh}:${mm}`;
}

/** Formats as relative time ("just now", "12 m ago", "3 h ago", "2 d ago"), falling back to "28 Dec 2026". */
export function formatRelativeTime(input?: string | number | Date | null): string {
  const d = parseDate(input);
  if (!d) return '';
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay <= 14) return `${diffDay} d ago`;
  return formatDate(d);
}
