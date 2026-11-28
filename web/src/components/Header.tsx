import type { DealsFeed } from '../../../shared/types';
import type { Theme } from '../hooks/useDeals';
import type { DealSyncState } from '../hooks/useDealSync';
import { formatRelativeTime } from '../utils/format';
import { RefreshMenu } from './RefreshMenu';

export interface HeaderProps {
  dealCount: number;
  totalCount: number;
  lastUpdated: string | null;
  query: string;
  onQueryChange: (value: string) => void;
  theme: Theme;
  onToggleTheme: () => void;
  refreshing: boolean;
  refreshError: string | null;
  onReloadFeed: () => Promise<DealsFeed | null>;
  sync: DealSyncState;
}

/** Sticky top bar with brand identity, integrated desktop search, live feed status, and theme toggle. */
export function Header({
  dealCount,
  totalCount,
  lastUpdated,
  query,
  onQueryChange,
  theme,
  onToggleTheme,
  refreshing,
  refreshError,
  onReloadFeed,
  sync,
}: HeaderProps) {
  const isDark = theme === 'dark';
  const countLabel =
    dealCount === totalCount || totalCount === 0
      ? `${dealCount.toLocaleString('en-AU')} deals`
      : `${dealCount.toLocaleString('en-AU')} / ${totalCount.toLocaleString('en-AU')}`;
  const updatedText = lastUpdated ? formatRelativeTime(lastUpdated) : null;

  return (
    <header className="site-header">
      <div className="header-inner">
        <div className="header-brand">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
              <path
                d="M3 13h4l2.5-6 4 10 2.5-4H21"
                stroke="currentColor"
                strokeWidth="2.3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <div className="brand-text">
            <h1 className="brand-title">PricePulse AU</h1>
            <span className="brand-tag">TECH DEALS</span>
          </div>
        </div>

        <div className="header-search-wrap">
          <span className="search-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none">
              <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" />
              <path
                d="m20 20-3.5-3.5"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </span>
          <input
            type="search"
            className="search-input"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Search product, brand, or model code..."
            aria-label="Search deals by product title, brand, or model code"
          />
          {query.length > 0 ? (
            <button
              type="button"
              className="search-clear"
              onClick={() => onQueryChange('')}
              aria-label="Clear search"
              title="Clear search"
            >
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" aria-hidden="true">
                <path
                  d="M18 6 6 18M6 6l12 12"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          ) : null}
        </div>

        <div className="header-actions">
          <div className="status-pill" aria-live="polite">
            <span className="status-dot" aria-hidden="true" />
            <span className="status-count">{countLabel}</span>
            {updatedText ? (
              <>
                <span className="status-sep" aria-hidden="true">
                  ·
                </span>
                <span className="status-updated">{updatedText}</span>
              </>
            ) : null}
          </div>

          <RefreshMenu
            lastUpdated={lastUpdated}
            refreshing={refreshing}
            refreshError={refreshError}
            onReloadFeed={onReloadFeed}
            sync={sync}
          />

          <button
            type="button"
            className="theme-toggle"
            onClick={onToggleTheme}
            aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
            title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {isDark ? (
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="4" stroke="currentColor" strokeWidth="1.9" />
                <path
                  d="M12 2v2.5M12 19.5V22M4.93 4.93l1.77 1.77M17.3 17.3l1.77 1.77M2 12h2.5M19.5 12H22M4.93 19.07l1.77-1.77M17.3 6.7l1.77-1.77"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" aria-hidden="true">
                <path
                  d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
