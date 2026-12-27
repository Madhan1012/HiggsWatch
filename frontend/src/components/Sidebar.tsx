import React from 'react';
import {
  BookOpen,
  Film,
  Home,
  Music,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Settings,
  Tv,
  X,
} from 'lucide-react';
import type { AppRoute, MainCategory } from '../types/media';

interface SidebarProps {
  route: AppRoute;
  collapsed: boolean;
  mobileOpen: boolean;
  musicEnabled?: boolean;
  counts: {
    home: number;
    anime: number;
    manga: number;
    movie: number;
  };
  onNavigate: (route: AppRoute) => void;
  onOpenAdd: () => void;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
}

/**
 * 1:1 macOS / iPadOS Apple TV Fixed Sidebar
 * - Locked to h-full shrink-0 flex flex-col overflow-hidden so it NEVER scrolls with main content.
 * - Top Header (h-14): HiggsWatch mark + top-pinned Collapse/Expand toggle.
 * - Main Navigation: ONLY 4 items (Home, Anime, Manga, Movies).
 * - Bottom Pinned Footer: + Add Entry primary monochrome button + Account & Settings.
 */
export function Sidebar({
  route,
  collapsed,
  mobileOpen,
  musicEnabled = false,
  counts,
  onNavigate,
  onOpenAdd,
  onToggleCollapse,
  onCloseMobile,
}: SidebarProps) {
  const isHomeActive = route.view === 'home';
  const isCatActive = (cat: MainCategory) =>
    route.view === 'category' && route.category === cat;
  const isMusicActive = route.view === 'music';
  const isSettingsActive = route.view === 'settings';

  const navItems: Array<{
    key: string;
    label: string;
    count?: number;
    active: boolean;
    icon: React.ReactNode;
    onClick: () => void;
  }> = [
    {
      key: 'home',
      label: 'Home',
      count: counts.home,
      active: isHomeActive,
      icon: <Home className="h-[17px] w-[17px]" strokeWidth={1.85} />,
      onClick: () => {
        onNavigate({ view: 'home' });
        onCloseMobile();
      },
    },
    {
      key: 'anime',
      label: 'Anime',
      count: counts.anime,
      active: isCatActive('anime'),
      icon: <Tv className="h-[17px] w-[17px]" strokeWidth={1.85} />,
      onClick: () => {
        onNavigate({ view: 'category', category: 'anime' });
        onCloseMobile();
      },
    },
    {
      key: 'manga',
      label: 'Manga',
      count: counts.manga,
      active: isCatActive('manga'),
      icon: <BookOpen className="h-[17px] w-[17px]" strokeWidth={1.85} />,
      onClick: () => {
        onNavigate({ view: 'category', category: 'manga' });
        onCloseMobile();
      },
    },
    {
      key: 'movie',
      label: 'Movies',
      count: counts.movie,
      active: isCatActive('movie'),
      icon: <Film className="h-[17px] w-[17px]" strokeWidth={1.85} />,
      onClick: () => {
        onNavigate({ view: 'category', category: 'movie' });
        onCloseMobile();
      },
    },
    ...(musicEnabled
      ? [
          {
            key: 'music',
            label: 'Music',
            active: isMusicActive,
            icon: <Music className="h-[17px] w-[17px]" strokeWidth={1.85} />,
            onClick: () => {
              onNavigate({ view: 'music' });
              onCloseMobile();
            },
          },
        ]
      : []),
  ];

  const renderContent = (isRail: boolean) => (
    <div
      data-testid="sidebar-inner"
      className="tv-sidebar-vibrancy flex h-full w-full flex-col overflow-hidden select-none"
      style={{
        borderRight: '1px solid var(--hairline)',
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
      }}
    >
      {/* Top Pinned h-14 Header Slot (Exact same Y in expanded & collapsed states) */}
      <div
        className={`flex h-14 shrink-0 items-center ${
          isRail ? 'justify-center px-2' : 'justify-between px-4'
        }`}
      >
        {isRail ? (
          <button
            type="button"
            data-testid="sidebar-toggle-btn"
            onClick={onToggleCollapse}
            aria-label="Expand sidebar"
            title="Expand Sidebar"
            className="tv-nav-item flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer"
            style={{ color: 'var(--label-2)' }}
          >
            <PanelLeftOpen className="h-[17px] w-[17px]" />
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => {
                onNavigate({ view: 'home' });
                onCloseMobile();
              }}
              aria-label="HiggsWatch Home"
              className="flex items-center gap-2.5 cursor-pointer group"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                className="h-[22px] w-[22px] shrink-0"
                style={{ color: 'var(--label)' }}
                aria-hidden="true"
              >
                <rect
                  x="2.25"
                  y="4.25"
                  width="19.5"
                  height="13.5"
                  rx="3.2"
                  stroke="currentColor"
                  strokeWidth="1.75"
                />
                <path
                  d="M10.1 8.45c0-.54.58-.88 1.05-.6l4.4 2.55c.47.27.47.93 0 1.2l-4.4 2.55c-.47.27-1.05-.06-1.05-.6v-5.1z"
                  fill="currentColor"
                />
                <path
                  d="M8.5 20.5h7"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                />
              </svg>
              <span
                className="font-display text-[17px] font-semibold tracking-tight whitespace-nowrap"
                style={{ color: 'var(--label)' }}
              >
                HiggsWatch
              </span>
            </button>

            <button
              type="button"
              data-testid="sidebar-toggle-btn"
              onClick={onToggleCollapse}
              aria-label="Collapse sidebar"
              title="Collapse Sidebar"
              className="tv-nav-item hidden h-8 w-8 items-center justify-center rounded-lg transition-colors lg:flex cursor-pointer"
              style={{ color: 'var(--label-2)' }}
            >
              <PanelLeftClose className="h-[17px] w-[17px]" />
            </button>

            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close sidebar"
              className="tv-nav-item flex h-8 w-8 items-center justify-center rounded-lg lg:hidden cursor-pointer"
              style={{ color: 'var(--label-2)' }}
            >
              <X className="h-4 w-4" />
            </button>
          </>
        )}
      </div>

      {/* Primary Apple TV Sidebar Nav (ONLY 4 items; inner scroll only if viewport is tiny) */}
      <nav
        aria-label="Primary navigation"
        className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2.5 pt-2"
      >
        {navItems.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={item.onClick}
            title={isRail ? item.label : undefined}
            aria-label={item.label}
            aria-current={item.active ? 'page' : undefined}
            className={`group flex w-full items-center rounded-[10px] transition-colors duration-150 cursor-pointer ${
              isRail ? 'h-10 justify-center' : 'justify-between px-3 py-2'
            } ${item.active ? '' : 'tv-nav-item'}`}
            style={{
              backgroundColor: item.active
                ? 'var(--sidebar-active-bg)'
                : undefined,
              color: item.active ? 'var(--label)' : 'var(--label-2)',
            }}
          >
            <span className="flex min-w-0 items-center gap-3">
              <span
                className="shrink-0 transition-colors"
                style={{
                  color: item.active
                    ? 'var(--sidebar-active-icon)'
                    : 'var(--label-2)',
                }}
              >
                {item.icon}
              </span>
              {!isRail && (
                <span
                  className={`truncate text-[14px] whitespace-nowrap ${
                    item.active ? 'font-semibold' : 'font-medium'
                  }`}
                >
                  {item.label}
                </span>
              )}
            </span>

            {!isRail && item.count !== undefined && (
              <span
                className="tabular-nums text-[12px]"
                style={{
                  color: item.active ? 'var(--label-2)' : 'var(--label-3)',
                }}
              >
                {item.count}
              </span>
            )}
          </button>
        ))}
      </nav>

      {/* Bottom Pinned Footer: + Add Entry + Account & Settings */}
      <div
        data-testid="sidebar-footer"
        className={`shrink-0 space-y-2 p-2.5 ${
          isRail ? 'flex flex-col items-center' : ''
        }`}
        style={{ borderTop: '1px solid var(--hairline)' }}
      >
        {/* Single Primary + Add Entry CTA (Monochrome White in Dark / #1D1D1F in Light) */}
        <button
          type="button"
          data-testid="sidebar-add-btn"
          onClick={() => {
            onOpenAdd();
            onCloseMobile();
          }}
          aria-label="Add Entry"
          title={isRail ? 'Add Entry' : undefined}
          className={`tv-btn-primary inline-flex items-center justify-center gap-2 font-semibold cursor-pointer ${
            isRail
              ? 'h-10 w-10 rounded-full'
              : 'h-10 w-full rounded-full px-4 text-[13.5px]'
          }`}
        >
          <Plus className="h-4 w-4 shrink-0" strokeWidth={2.4} />
          {!isRail && <span className="whitespace-nowrap">Add Entry</span>}
        </button>

        {/* Single Account & Settings Control */}
        <button
          type="button"
          data-testid="sidebar-settings-btn"
          onClick={() => {
            onNavigate({ view: 'settings' });
            onCloseMobile();
          }}
          aria-label="Account and Settings"
          title={isRail ? 'Account & Settings' : undefined}
          aria-current={isSettingsActive ? 'page' : undefined}
          className={`flex items-center gap-3 rounded-[10px] transition-colors cursor-pointer ${
            isRail ? 'h-10 w-10 justify-center' : 'w-full px-3 py-2'
          } ${isSettingsActive ? '' : 'tv-nav-item'}`}
          style={{
            backgroundColor: isSettingsActive
              ? 'var(--sidebar-active-bg)'
              : undefined,
            color: isSettingsActive ? 'var(--label)' : 'var(--label-2)',
          }}
        >
          <Settings
            className="h-[17px] w-[17px] shrink-0"
            strokeWidth={1.85}
            style={{
              color: isSettingsActive
                ? 'var(--sidebar-active-icon)'
                : 'var(--label-2)',
            }}
          />
          {!isRail && (
            <span
              className={`truncate text-[14px] whitespace-nowrap ${
                isSettingsActive ? 'font-semibold' : 'font-medium'
              }`}
            >
              Account & Settings
            </span>
          )}
        </button>
      </div>
    </div>
  );

  return (
    <>
      <aside
        data-testid="sidebar"
        className="hidden h-full shrink-0 flex-col overflow-hidden lg:flex transition-[width] duration-200 ease-out"
        style={{
          width: collapsed ? '68px' : '236px',
        }}
      >
        {renderContent(collapsed)}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <button
            type="button"
            aria-label="Close menu backdrop"
            onClick={onCloseMobile}
            className="animate-tv-fade fixed inset-0 backdrop-blur-[6px]"
            style={{ backgroundColor: 'var(--backdrop)' }}
          />
          <div className="animate-tv-slide-left relative z-10 h-full w-[252px] max-w-[82vw]">
            {renderContent(false)}
          </div>
        </div>
      )}
    </>
  );
}
