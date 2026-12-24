import type { ComponentType } from 'react';
import {
  Archive,
  BookOpen,
  Bookmark,
  CheckCircle2,
  Clock,
  Film,
  Flag,
  Flame,
  Heart,
  Layers,
  PauseCircle,
  Play,
  Repeat,
  Sparkles,
  Star,
  Tv,
  XCircle,
  Zap,
} from 'lucide-react';
import { APPLE_SWATCHES, type IconKey, type SwatchKey } from '../types/media';

export const ICON_OPTIONS: ReadonlyArray<{
  key: IconKey;
  label: string;
  Icon: ComponentType<{ className?: string; strokeWidth?: number }>;
}> = [
  { key: 'play', label: 'Play', Icon: Play },
  { key: 'bookmark', label: 'Bookmark', Icon: Bookmark },
  { key: 'clock', label: 'Clock', Icon: Clock },
  { key: 'pause', label: 'Pause', Icon: PauseCircle },
  { key: 'repeat', label: 'Rewatch', Icon: Repeat },
  { key: 'check', label: 'Completed', Icon: CheckCircle2 },
  { key: 'xcircle', label: 'Dropped', Icon: XCircle },
  { key: 'flame', label: 'Flame', Icon: Flame },
  { key: 'sparkles', label: 'Sparkles', Icon: Sparkles },
  { key: 'star', label: 'Star', Icon: Star },
  { key: 'heart', label: 'Heart', Icon: Heart },
  { key: 'book', label: 'Book', Icon: BookOpen },
  { key: 'film', label: 'Film', Icon: Film },
  { key: 'tv', label: 'TV', Icon: Tv },
  { key: 'layers', label: 'Layers', Icon: Layers },
  { key: 'archive', label: 'Archive', Icon: Archive },
  { key: 'flag', label: 'Flag', Icon: Flag },
  { key: 'zap', label: 'Zap', Icon: Zap },
];

const ICON_MAP = new Map(ICON_OPTIONS.map((item) => [item.key, item.Icon]));

export function SectionIcon({
  icon,
  className = 'h-4 w-4',
  strokeWidth = 1.9,
}: {
  icon: IconKey;
  className?: string;
  strokeWidth?: number;
}) {
  const Comp = ICON_MAP.get(icon) ?? Layers;
  return <Comp className={className} strokeWidth={strokeWidth} />;
}

export function VisualIconPicker({
  value,
  onChange,
}: {
  value: IconKey;
  onChange: (next: IconKey) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Choose section icon"
      className="grid grid-cols-6 gap-2 sm:grid-cols-9"
    >
      {ICON_OPTIONS.map(({ key, label, Icon }) => {
        const selected = value === key;
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={label}
            title={label}
            onClick={() => onChange(key)}
            className="flex h-9 w-full items-center justify-center rounded-[10px] transition-all cursor-pointer"
            style={{
              backgroundColor: selected
                ? 'var(--cta-primary-bg)'
                : 'var(--surface-2)',
              color: selected ? 'var(--cta-primary-fg)' : 'var(--label-2)',
              boxShadow: selected
                ? 'none'
                : 'inset 0 0 0 1px var(--hairline)',
            }}
          >
            <Icon className="h-4 w-4" strokeWidth={1.9} />
          </button>
        );
      })}
    </div>
  );
}

export function VisualColorSwatchPicker({
  value,
  onChange,
}: {
  value: SwatchKey;
  onChange: (next: SwatchKey) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Choose section color"
      className="flex flex-wrap items-center gap-2.5"
    >
      {APPLE_SWATCHES.map((swatch) => {
        const selected = value === swatch.key;
        return (
          <button
            key={swatch.key}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={swatch.label}
            title={swatch.label}
            onClick={() => onChange(swatch.key)}
            className="flex h-7 w-7 items-center justify-center rounded-full transition-transform cursor-pointer hover:scale-110"
            style={{
              backgroundColor: swatch.hex,
              boxShadow: selected
                ? '0 0 0 2px var(--surface), 0 0 0 4px var(--cta-primary-bg)'
                : 'inset 0 0 0 1px rgba(0, 0, 0, 0.25)',
            }}
          />
        );
      })}
    </div>
  );
}
