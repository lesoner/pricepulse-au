import type { Theme } from '../hooks/useDeals';
import { formatRelativeTime } from '../utils/format';

export interface HeaderProps {
  dealCount: number;
  lastUpdated: string | null;
  theme: Theme;
  onToggleTheme: () => void;
}

/** Minimalist sticky top bar with brand title, feed status pill, and theme toggle. */
export function Header({
  dealCount,
  lastUpdated,
  theme,
  onToggleTheme,
}: HeaderProps) {
  const isDark = theme === 'dark';
  const dealLabel = dealCount === 1 ? '1 deal' : `${dealCount} deals`;
  const updatedText = lastUpdated ? `Updated ${formatRelativeTime(lastUpdated)}` : null;

  return (
    <header className="site-header">
      <div className="header-inner">
        <div className="header-brand">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none">
              <path
                d="M3 13h4l2.5-6 4 10 2.5-4H21"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <h1 className="brand-title">PricePulse AU</h1>
        </div>

        <div className="header-actions">
          <div className="status-pill" aria-live="polite">
            <span className="status-dot" aria-hidden="true" />
            <span>{dealLabel}</span>
            {updatedText ? (
              <>
                <span className="status-sep" aria-hidden="true">
                  /
                </span>
                <span className="status-updated">{updatedText}</span>
              </>
            ) : null}
          </div>

          <button
            type="button"
            className="theme-toggle"
            onClick={onToggleTheme}
            aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
            title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {isDark ? (
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="4" stroke="currentColor" strokeWidth="1.9" />
                <path
                  d="M12 2v2.5M12 19.5V22M4.93 4.93l1.77 1.77M17.3 17.3l1.77 1.77M2 12h2.5M19.5 12H22M4.93 19.07l1.77-1.77M17.3 6.7l1.77-1.77"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true">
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
