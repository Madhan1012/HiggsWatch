import React, { useEffect } from 'react';
import { ArrowDown, ArrowUp, RotateCcw, Sliders, X } from 'lucide-react';
import {
  DEFAULT_HOME_LAYOUT,
  HERO_SOURCE_OPTIONS,
  HOME_RAIL_META,
  type HeroSourceMode,
  type HomeLayoutConfig,
  type HomeRailId,
  type RailItemCap,
} from '../utils/homeLayout';

interface HomeCustomizeDrawerProps {
  open: boolean;
  layout: HomeLayoutConfig;
  onChange: (next: HomeLayoutConfig) => void;
  onClose: () => void;
}

/**
 * Frosted Apple TV / visionOS Home Customization Drawer synced via SQLite home_layout_json.
 */
export function HomeCustomizeDrawer({
  open,
  layout,
  onChange,
  onClose,
}: HomeCustomizeDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const setHeroSource = (heroSource: HeroSourceMode) => {
    onChange({ ...layout, heroSource });
  };

  const toggleRail = (id: HomeRailId) => {
    onChange({
      ...layout,
      rails: layout.rails.map((r) =>
        r.id === id ? { ...r, enabled: !r.enabled } : r
      ),
    });
  };

  const moveRail = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= layout.rails.length) return;
    const next = [...layout.rails];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onChange({ ...layout, rails: next });
  };

  const setCap = (railItemCap: RailItemCap) => {
    onChange({ ...layout, railItemCap });
  };

  return (
    <div
      className="fixed inset-0 z-[75] flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Customize Home"
      data-testid="home-customize-drawer"
    >
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Close Customize drawer"
        onClick={onClose}
        className="fixed inset-0 backdrop-blur-[10px]"
        style={{ backgroundColor: 'var(--backdrop)' }}
      />

      {/* Frosted Glass Drawer */}
      <div
        className="tv-vibrancy-strong animate-tv-modal relative z-10 flex h-full w-full max-w-[420px] flex-col overflow-hidden"
        style={{
          borderLeft: '1px solid var(--hairline-strong)',
          boxShadow: 'var(--shadow-modal)',
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-3 px-5 py-4"
          style={{ borderBottom: '1px solid var(--hairline)' }}
        >
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4" style={{ color: 'var(--label)' }} />
            <h2
              className="font-display text-[18px] font-bold"
              style={{ color: 'var(--label)' }}
            >
              Customize Home
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Customize drawer"
            className="tv-btn-icon-glass flex h-9 w-9 items-center justify-center cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="tv-main-scroll flex-1 space-y-6 overflow-y-auto px-5 py-5">
          {/* 1. Hero Spotlight Source */}
          <section className="space-y-2.5">
            <h3
              className="text-[11px] font-semibold uppercase tracking-[0.06em]"
              style={{ color: 'var(--label-3)' }}
            >
              Hero Spotlight
            </h3>
            <div className="space-y-1.5">
              {HERO_SOURCE_OPTIONS.map((opt) => {
                const active = layout.heroSource === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`hero-source-${opt.value}`}
                    aria-pressed={active}
                    onClick={() => setHeroSource(opt.value)}
                    className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-[14px] px-3.5 py-2.5 text-left transition-all cursor-pointer"
                    style={{
                      backgroundColor: active
                        ? 'var(--active-pill-bg)'
                        : 'var(--surface-2)',
                      border: active
                        ? '1px solid var(--label)'
                        : '1px solid var(--hairline)',
                    }}
                  >
                    <div className="min-w-0">
                      <p
                        className="text-[13.5px] font-semibold"
                        style={{ color: 'var(--label)' }}
                      >
                        {opt.label}
                      </p>
                      <p
                        className="text-[11.5px]"
                        style={{ color: 'var(--label-2)' }}
                      >
                        {opt.description}
                      </p>
                    </div>
                    <span
                      className="h-4 w-4 shrink-0 rounded-full"
                      style={{
                        backgroundColor: active
                          ? 'var(--cta-primary-bg)'
                          : 'transparent',
                        border: active
                          ? '4px solid var(--bg)'
                          : '1.5px solid var(--hairline-strong)',
                        boxShadow: active
                          ? '0 0 0 1.5px var(--cta-primary-bg)'
                          : undefined,
                      }}
                    />
                  </button>
                );
              })}
            </div>
          </section>

          {/* 2. Modular Reorderable Rails */}
          <section className="space-y-2.5">
            <h3
              className="text-[11px] font-semibold uppercase tracking-[0.06em]"
              style={{ color: 'var(--label-3)' }}
            >
              Rails &amp; Order
            </h3>
            <div className="space-y-1.5">
              {layout.rails.map((rail, idx) => {
                const meta = HOME_RAIL_META[rail.id];
                return (
                  <div
                    key={rail.id}
                    data-testid={`customize-rail-${rail.id}`}
                    className="flex min-h-[48px] items-center justify-between gap-2 rounded-[14px] px-3 py-2"
                    style={{
                      backgroundColor: 'var(--surface-2)',
                      border: '1px solid var(--hairline)',
                      opacity: rail.enabled ? 1 : 0.62,
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <p
                        className="truncate text-[13px] font-semibold"
                        style={{ color: 'var(--label)' }}
                      >
                        {meta.title}
                      </p>
                      <p
                        className="truncate text-[11px]"
                        style={{ color: 'var(--label-2)' }}
                      >
                        {meta.description}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        aria-label={`Move ${meta.title} up`}
                        onClick={() => moveRail(idx, -1)}
                        className="tv-btn-icon-glass flex h-8 w-8 items-center justify-center disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === layout.rails.length - 1}
                        aria-label={`Move ${meta.title} down`}
                        onClick={() => moveRail(idx, 1)}
                        className="tv-btn-icon-glass flex h-8 w-8 items-center justify-center disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={rail.enabled}
                        aria-label={`Toggle ${meta.title}`}
                        data-testid={`customize-rail-toggle-${rail.id}`}
                        onClick={() => toggleRail(rail.id)}
                        className="ml-1 flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 transition-colors cursor-pointer"
                        style={{
                          backgroundColor: rail.enabled
                            ? 'var(--cta-primary-bg)'
                            : 'var(--surface-3)',
                        }}
                      >
                        <span
                          className="h-6 w-6 rounded-full transition-transform"
                          style={{
                            backgroundColor: rail.enabled
                              ? 'var(--cta-primary-fg)'
                              : 'var(--label-2)',
                            transform: rail.enabled
                              ? 'translateX(20px)'
                              : 'translateX(0)',
                          }}
                        />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 3. Quick View Toggles & Per-Rail Cap */}
          <section className="space-y-3">
            <h3
              className="text-[11px] font-semibold uppercase tracking-[0.06em]"
              style={{ color: 'var(--label-3)' }}
            >
              Display Options
            </h3>

            <div
              className="flex min-h-[48px] items-center justify-between gap-3 rounded-[14px] px-3.5 py-2.5"
              style={{
                backgroundColor: 'var(--surface-2)',
                border: '1px solid var(--hairline)',
              }}
            >
              <div>
                <p
                  className="text-[13px] font-semibold"
                  style={{ color: 'var(--label)' }}
                >
                  Auto-hide sparse rails
                </p>
                <p className="text-[11px]" style={{ color: 'var(--label-2)' }}>
                  Hide rails with fewer than 2 entries
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={layout.autoHideSparseRails}
                data-testid="toggle-auto-hide-sparse"
                onClick={() =>
                  onChange({
                    ...layout,
                    autoHideSparseRails: !layout.autoHideSparseRails,
                  })
                }
                className="flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 transition-colors cursor-pointer"
                style={{
                  backgroundColor: layout.autoHideSparseRails
                    ? 'var(--cta-primary-bg)'
                    : 'var(--surface-3)',
                }}
              >
                <span
                  className="h-6 w-6 rounded-full transition-transform"
                  style={{
                    backgroundColor: layout.autoHideSparseRails
                      ? 'var(--cta-primary-fg)'
                      : 'var(--label-2)',
                    transform: layout.autoHideSparseRails
                      ? 'translateX(20px)'
                      : 'translateX(0)',
                  }}
                />
              </button>
            </div>

            <div
              className="flex min-h-[48px] items-center justify-between gap-3 rounded-[14px] px-3.5 py-2.5"
              style={{
                backgroundColor: 'var(--surface-2)',
                border: '1px solid var(--hairline)',
              }}
            >
              <div>
                <p
                  className="text-[13px] font-semibold"
                  style={{ color: 'var(--label)' }}
                >
                  Card progress bars
                </p>
                <p className="text-[11px]" style={{ color: 'var(--label-2)' }}>
                  Show thin progress strip on Home cards
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={layout.showCardProgress}
                data-testid="toggle-card-progress"
                onClick={() =>
                  onChange({
                    ...layout,
                    showCardProgress: !layout.showCardProgress,
                  })
                }
                className="flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 transition-colors cursor-pointer"
                style={{
                  backgroundColor: layout.showCardProgress
                    ? 'var(--cta-primary-bg)'
                    : 'var(--surface-3)',
                }}
              >
                <span
                  className="h-6 w-6 rounded-full transition-transform"
                  style={{
                    backgroundColor: layout.showCardProgress
                      ? 'var(--cta-primary-fg)'
                      : 'var(--label-2)',
                    transform: layout.showCardProgress
                      ? 'translateX(20px)'
                      : 'translateX(0)',
                  }}
                />
              </button>
            </div>

            <div
              className="flex min-h-[48px] items-center justify-between gap-3 rounded-[14px] px-3.5 py-2.5"
              style={{
                backgroundColor: 'var(--surface-2)',
                border: '1px solid var(--hairline)',
              }}
            >
              <div>
                <p
                  className="text-[13px] font-semibold"
                  style={{ color: 'var(--label)' }}
                >
                  Items per rail
                </p>
                <p className="text-[11px]" style={{ color: 'var(--label-2)' }}>
                  Maximum cards shown per shelf
                </p>
              </div>
              <div
                className="inline-flex items-center rounded-full p-0.5"
                style={{ backgroundColor: 'var(--seg-track)' }}
              >
                {([6, 10, 15] as const).map((cap) => {
                  const active = layout.railItemCap === cap;
                  return (
                    <button
                      key={cap}
                      type="button"
                      data-testid={`rail-cap-${cap}`}
                      onClick={() => setCap(cap)}
                      className="tabular-nums h-7 min-w-[36px] rounded-full px-2.5 text-[12px] font-semibold cursor-pointer transition-all"
                      style={{
                        backgroundColor: active
                          ? 'var(--seg-thumb)'
                          : 'transparent',
                        color: active
                          ? 'var(--seg-thumb-fg)'
                          : 'var(--seg-inactive-fg)',
                        boxShadow: active ? 'var(--seg-thumb-shadow)' : 'none',
                      }}
                    >
                      {cap}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-between gap-2 px-5 py-4"
          style={{ borderTop: '1px solid var(--hairline)' }}
        >
          <button
            type="button"
            data-testid="home-customize-reset"
            onClick={() => onChange(DEFAULT_HOME_LAYOUT)}
            className="tv-btn-glass inline-flex h-10 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset to Default</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="tv-btn-primary h-10 rounded-full px-5 text-[13px] font-semibold cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
