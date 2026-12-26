import React from 'react';
import {
  Ban,
  Bookmark,
  Check,
  Hourglass,
  Pause,
  RotateCw,
} from 'lucide-react';

export type StatusKind =
  | 'completed'
  | 'active'
  | 'rewatch'
  | 'marinate'
  | 'dropped'
  | 'paused'
  | 'queued';

export function classifyStatus(name?: string, isRewatch?: boolean): StatusKind {
  if (isRewatch) return 'rewatch';
  const n = (name ?? '').trim().toLowerCase();
  if (n.includes('completed') || n.includes('bitter')) return 'completed';
  if (n.includes('rewatch') || n.includes('reread')) return 'rewatch';
  if (n.includes('marinate')) return 'marinate';
  if (n.includes('dropped')) return 'dropped';
  if (n.includes('hold') || n.includes('hiatus') || n.includes('axed')) return 'paused';
  if (n.includes('watching') || n.includes('reading')) return 'active';
  return 'queued';
}

export function isDroppedStatus(name?: string, isRewatch?: boolean): boolean {
  return !isRewatch && classifyStatus(name, false) === 'dropped';
}

interface StatusBadgeProps {
  label: string;
  isRewatch?: boolean;
  size?: 'xs' | 'sm';
  overHero?: boolean;
  className?: string;
}

/**
 * Pure monochrome Apple TV / visionOS status badge with unmistakable per-status
 * surface hierarchy & iconography (zero blue/purple/red accents).
 */
export function StatusBadge({
  label,
  isRewatch = false,
  size = 'sm',
  overHero = false,
  className = '',
}: StatusBadgeProps) {
  const kind = classifyStatus(label, isRewatch);
  const pad = size === 'xs' ? 'px-2 py-0.5 text-[10px] gap-1' : 'px-2.5 py-1 text-[11px] gap-1.5';
  const iconCls = size === 'xs' ? 'h-2.5 w-2.5 shrink-0' : 'h-3 w-3 shrink-0';

  let style: React.CSSProperties;
  let extraClass = '';

  switch (kind) {
    case 'completed':
      // High-contrast solid white pill (dark text in dark mode, inverted in light mode)
      style = overHero
        ? { backgroundColor: '#FFFFFF', color: '#000000' }
        : { backgroundColor: 'var(--cta-primary-bg)', color: 'var(--cta-primary-fg)' };
      break;
    case 'active':
      // Frosted pill + crisp live dot
      style = overHero
        ? {
            backgroundColor: 'rgba(255,255,255,0.18)',
            color: '#FFFFFF',
            border: '1px solid rgba(255,255,255,0.32)',
          }
        : {
            backgroundColor: 'var(--active-pill-bg)',
            color: 'var(--label)',
            border: '1px solid var(--hairline-strong)',
          };
      break;
    case 'rewatch':
      // Frosted pill + bright specular border + repeat icon
      style = overHero
        ? {
            backgroundColor: 'rgba(255,255,255,0.14)',
            color: '#FFFFFF',
            border: '1px solid rgba(255,255,255,0.48)',
          }
        : {
            backgroundColor: 'var(--cta-glass-bg)',
            color: 'var(--label)',
            border: '1px solid var(--label)',
          };
      break;
    case 'marinate':
      // Frosted pill + dashed border + hourglass
      extraClass = 'border-dashed';
      style = overHero
        ? {
            backgroundColor: 'rgba(20,20,22,0.58)',
            color: '#F5F5F7',
            borderWidth: '1px',
            borderColor: 'rgba(255,255,255,0.42)',
          }
        : {
            backgroundColor: 'var(--cta-glass-bg)',
            color: 'var(--label)',
            borderWidth: '1px',
            borderColor: 'var(--hairline-strong)',
          };
      break;
    case 'dropped':
      // Dimmed muted pill + slash/ban icon
      extraClass = 'opacity-55';
      style = overHero
        ? {
            backgroundColor: 'rgba(20,20,22,0.55)',
            color: 'rgba(255,255,255,0.75)',
            border: '1px solid rgba(255,255,255,0.18)',
          }
        : {
            backgroundColor: 'var(--surface-2)',
            color: 'var(--label-2)',
            border: '1px solid var(--hairline)',
          };
      break;
    case 'paused':
      style = overHero
        ? {
            backgroundColor: 'rgba(20,20,22,0.58)',
            color: 'rgba(255,255,255,0.85)',
            border: '1px solid rgba(255,255,255,0.24)',
          }
        : {
            backgroundColor: 'var(--cta-glass-bg)',
            color: 'var(--label-2)',
            border: '1px solid var(--hairline-strong)',
          };
      break;
    default:
      // To Watch / To Read: clean outline pill
      style = overHero
        ? {
            backgroundColor: 'rgba(20,20,22,0.42)',
            color: '#F5F5F7',
            border: '1px solid rgba(255,255,255,0.28)',
          }
        : {
            backgroundColor: 'transparent',
            color: 'var(--label-2)',
            border: '1px solid var(--hairline-strong)',
          };
      break;
  }

  return (
    <span
      data-testid="status-badge"
      data-status-kind={kind}
      className={`inline-flex items-center rounded-full font-semibold tracking-[0.02em] backdrop-blur-md whitespace-nowrap ${pad} ${extraClass} ${className}`}
      style={style}
    >
      {kind === 'completed' && <Check className={iconCls} strokeWidth={2.6} />}
      {kind === 'active' && (
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-current"
        />
      )}
      {kind === 'rewatch' && <RotateCw className={iconCls} strokeWidth={2.2} />}
      {kind === 'marinate' && <Hourglass className={iconCls} strokeWidth={2.1} />}
      {kind === 'dropped' && <Ban className={iconCls} strokeWidth={2.1} />}
      {kind === 'paused' && <Pause className={iconCls} strokeWidth={2.1} />}
      {kind === 'queued' && <Bookmark className={iconCls} strokeWidth={2.1} />}
      <span>{label}</span>
    </span>
  );
}
