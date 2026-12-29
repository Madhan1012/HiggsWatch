import React, { useEffect, useState } from 'react';
import {
  LayoutGrid,
  Menu,
  MoreHorizontal,
  Plus,
  Search,
  SlidersHorizontal,
  WifiOff,
} from 'lucide-react';
import type { ResolvedTheme } from '../types/media';

interface TopBarProps {
  title: string;
  overlayHero: boolean;
  resolvedTheme: ResolvedTheme;
  scrollContainerRef: React.RefObject<HTMLElement | null>;
  showFilterToggle: boolean;
  filterActive: boolean;
  showSectionManager: boolean;
  showHomeCustomize?: boolean;
  serverOffline?: boolean;
  reconnecting?: boolean;
  onRetryConnect?: () => void;
  onOpenMobileMenu: () => void;
  onOpenSearch: () => void;
  onOpenAdd?: () => void;
  onOpenHomeCustomize?: () => void;
  onToggleFilter: () => void;
  onOpenSectionManager: () => void;
}

/**
 * Clean, Minimal Apple TV Top Utility Bar (Zero Duplicates)
 * - Left: View title (Home, Anime, Manga, Movies, Account & Settings).
 * - Right: Search ⌘K pill (ONLY place for Search) + contextual Columns & Filter icons on Category pages.
 * - + Add Entry and Account & Settings live exclusively in the pinned Sidebar footer.
 */
export function TopBar({
  title,
  overlayHero,
  resolvedTheme,
  scrollContainerRef,
  showFilterToggle,
  filterActive,
  showSectionManager,
  showHomeCustomize = false,
  serverOffline = false,
  reconnecting = false,
  onRetryConnect,
  onOpenMobileMenu,
  onOpenSearch,
  onOpenAdd,
  onOpenHomeCustomize,
  onToggleFilter,
  onOpenSectionManager,
}: TopBarProps) {
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const onScroll = () => {
      setScrolled(el.scrollTop > 18);
    };
    onScroll();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [scrollContainerRef, title]);

  const isDark = resolvedTheme === 'dark';
  const shouldOverlay = overlayHero && isDark;
  const isTransparentOverHero = shouldOverlay && !scrolled;

  const glassBtn = isTransparentOverHero ? 'tv-hero-btn-glass' : 'tv-btn-glass';

  return (
    <header
      data-testid="top-bar"
      data-scrolled={scrolled ? 'true' : 'false'}
      data-overlay={isTransparentOverHero ? 'true' : 'false'}
      className={`sticky top-0 z-30 shrink-0 transition-[background-color,border-color,color] duration-200 ${
        shouldOverlay ? '-mb-14' : ''
      } ${isTransparentOverHero ? 'tv-topbar-transparent' : 'tv-topbar'}`}
      style={{
        borderBottom: isTransparentOverHero
          ? 'none'
          : '1px solid var(--hairline)',
        paddingTop: 'env(safe-area-inset-top, 0px)',
      }}
    >
      <div className="flex h-14 min-h-[56px] items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        {/* Left: Mobile menu + View Title */}
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            className={`${glassBtn} flex h-9 w-9 shrink-0 items-center justify-center rounded-full lg:hidden cursor-pointer`}
          >
            <Menu className="h-4 w-4" />
          </button>

          <h1
            className="font-display truncate text-[21px] font-bold sm:text-[23px] transition-colors"
            style={{
              color: isTransparentOverHero ? '#FFFFFF' : 'var(--label)',
              textShadow: isTransparentOverHero
                ? '0 1px 12px rgba(0, 0, 0, 0.45)'
                : 'none',
            }}
          >
            {title}
          </h1>
        </div>

        {/* Right: Offline Pill (when Tailscale off) + Search ⌘K + contextual Category controls */}
        <div className="flex shrink-0 items-center gap-2">
          {serverOffline && onRetryConnect && (
            <button
              type="button"
              data-testid="topbar-offline-pill"
              onClick={onRetryConnect}
              disabled={reconnecting}
              aria-label="Server offline — tap to reconnect"
              title="Server offline — tap to retry connection"
              className={`${glassBtn} flex h-10 min-h-[40px] items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 sm:h-9 sm:min-h-0`}
            >
              <WifiOff className={`h-3.5 w-3.5 shrink-0 ${reconnecting ? 'animate-pulse' : ''}`} />
              <span>{reconnecting ? 'Connecting…' : 'Offline'}</span>
            </button>
          )}

          <button
            type="button"
            data-testid="topbar-search-btn"
            onClick={onOpenSearch}
            aria-label="Quick Search"
            title="Search (⌘K)"
            className={`${glassBtn} flex h-10 min-h-[40px] items-center gap-2 rounded-full px-3 text-[13px] font-medium cursor-pointer whitespace-nowrap shrink-0 sm:h-9 sm:min-h-0 sm:px-3.5`}
          >
            <Search className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden md:inline whitespace-nowrap">Search</span>
            <kbd
              className="hidden sm:inline-flex rounded px-1.5 py-0.5 font-mono text-[10px]"
              style={{
                backgroundColor: isTransparentOverHero
                  ? 'rgba(255, 255, 255, 0.14)'
                  : 'var(--seg-track)',
                color: isTransparentOverHero
                  ? 'rgba(255, 255, 255, 0.85)'
                  : 'var(--label-2)',
              }}
            >
              ⌘K
            </kbd>
          </button>

          {onOpenAdd && !serverOffline && (
            <button
              type="button"
              data-testid="topbar-add-btn"
              onClick={onOpenAdd}
              aria-label="Add Entry"
              title="Add Entry"
              className={`${
                isTransparentOverHero ? 'tv-hero-btn-primary' : 'tv-btn-primary'
              } flex h-10 min-h-[40px] items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold cursor-pointer whitespace-nowrap shrink-0 sm:h-9 sm:min-h-0 sm:px-3.5 lg:hidden`}
            >
              <Plus className="h-3.5 w-3.5 shrink-0" strokeWidth={2.5} />
              <span className="hidden sm:inline">Add</span>
            </button>
          )}

          {showHomeCustomize && onOpenHomeCustomize && (
            <button
              type="button"
              data-testid="topbar-customize-btn"
              onClick={onOpenHomeCustomize}
              aria-label="Customize Home"
              title="Customize Home layout"
              className={`${glassBtn} flex h-10 min-h-[40px] items-center gap-1.5 rounded-full px-3 text-[12.5px] font-semibold cursor-pointer whitespace-nowrap shrink-0 sm:h-9 sm:min-h-0`}
            >
              <LayoutGrid className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Customize</span>
            </button>
          )}

          {showSectionManager && (
            <button
              type="button"
              onClick={onOpenSectionManager}
              aria-label="Manage sections and columns"
              title="Manage sections and columns"
              className={`${glassBtn} hidden h-9 w-9 items-center justify-center rounded-full cursor-pointer shrink-0 lg:inline-flex`}
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
          )}

          {showFilterToggle && (
            <button
              type="button"
              onClick={onToggleFilter}
              aria-label="Toggle filters"
              aria-pressed={filterActive}
              title={filterActive ? 'Hide filters' : 'Show filters'}
              className={`${glassBtn} flex h-9 w-9 items-center justify-center rounded-full cursor-pointer shrink-0`}
              style={
                filterActive
                  ? isTransparentOverHero
                    ? {
                        backgroundColor: 'rgba(255, 255, 255, 0.24)',
                        borderColor: 'rgba(255, 255, 255, 0.45)',
                        color: '#FFFFFF',
                      }
                    : {
                        backgroundColor: 'var(--cta-primary-bg)',
                        borderColor: 'var(--cta-primary-bg)',
                        color: 'var(--cta-primary-fg)',
                      }
                  : undefined
              }
            >
              <SlidersHorizontal className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
