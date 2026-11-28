import { useEffect, useRef, useState } from 'react';
import type { DealsFeed } from '../../../shared/types';
import {
  ACTIONS_WORKFLOW_URL,
  GITHUB_PAT_CREATE_URL,
  type DealSyncState,
} from '../hooks/useDealSync';
import { formatRelativeTime } from '../utils/format';

export interface RefreshMenuProps {
  lastUpdated: string | null;
  refreshing: boolean;
  refreshError: string | null;
  onReloadFeed: () => Promise<DealsFeed | null>;
  sync: DealSyncState;
}

/** Header refresh button and popover for cache-busted feed reload and on-demand scraping. */
export function RefreshMenu({
  lastUpdated,
  refreshing,
  refreshError,
  onReloadFeed,
  sync,
}: RefreshMenuProps) {
  const [open, setOpen] = useState(false);
  const [showTokenForm, setShowTokenForm] = useState(false);
  const [tokenDraft, setTokenDraft] = useState('');
  const [reloadNotice, setReloadNotice] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const isBusy = refreshing || sync.isRunning;

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleReloadClick = async () => {
    setReloadNotice(null);
    const prevTimestamp = lastUpdated;
    const nextFeed = await onReloadFeed();
    if (!nextFeed) return;
    if (prevTimestamp && nextFeed.generatedAt === prevTimestamp) {
      setReloadNotice('Already on the latest published feed.');
    } else {
      setReloadNotice('Loaded newer deals.');
    }
  };

  const handleTokenSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!tokenDraft.trim()) return;
    sync.saveToken(tokenDraft);
    setTokenDraft('');
    setShowTokenForm(false);
  };

  return (
    <div className="refresh-menu-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`refresh-trigger${isBusy ? ' is-busy' : ''}`}
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Refresh deals"
        title={isBusy ? 'Refreshing deals...' : 'Refresh deals'}
      >
        <svg
          className="refresh-icon"
          viewBox="0 0 24 24"
          width="17"
          height="17"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M21 12a9 9 0 1 1-2.64-6.36L21 8"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M21 3v5h-5"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        {sync.isRunning ? <span className="refresh-busy-dot" aria-hidden="true" /> : null}
      </button>

      {open ? (
        <div
          className="refresh-popover"
          role="dialog"
          aria-label="Refresh deals"
        >
          <div className="refresh-section">
            <div className="refresh-section-header">
              <span className="refresh-section-title">Published Feed</span>
              <span className="refresh-timestamp">
                {lastUpdated ? formatRelativeTime(lastUpdated) : 'Not loaded'}
              </span>
            </div>
            <p className="refresh-hint">
              Auto-updates 3x daily (6am, 12pm, 6pm AEST).
            </p>
            <button
              type="button"
              className="refresh-action-btn"
              onClick={() => void handleReloadClick()}
              disabled={refreshing}
            >
              {refreshing ? 'Checking for updates...' : 'Reload latest feed'}
            </button>
            {reloadNotice ? (
              <p className="refresh-feedback" role="status">
                {reloadNotice}
              </p>
            ) : null}
            {refreshError ? (
              <p className="refresh-feedback is-error" role="alert">
                {refreshError}
              </p>
            ) : null}
          </div>

          <div className="refresh-divider" />

          <div className="refresh-section">
            <div className="refresh-section-header">
              <span className="refresh-section-title">Fresh Retailer Scrape</span>
              <span className="refresh-meta">~2.5 min</span>
            </div>

            {sync.hasToken ? (
              <>
                <button
                  type="button"
                  className="refresh-action-btn is-primary"
                  onClick={() => void sync.triggerScrape()}
                  disabled={sync.isRunning}
                >
                  {sync.isRunning ? 'Scrape in progress...' : 'Run fresh scrape now'}
                </button>

                {sync.message ? (
                  <div
                    className={`refresh-sync-status${
                      sync.phase === 'error'
                        ? ' is-error'
                        : sync.phase === 'done'
                          ? ' is-done'
                          : ''
                    }`}
                    role="status"
                  >
                    <p>{sync.message}</p>
                    <div className="refresh-sync-links">
                      {sync.runUrl ? (
                        <a
                          href={sync.runUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="refresh-link"
                        >
                          View GitHub run
                        </a>
                      ) : null}
                      {sync.isRunning ? (
                        <button
                          type="button"
                          className="refresh-text-btn"
                          onClick={sync.cancel}
                        >
                          Stop watching
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                <div className="refresh-token-actions">
                  <button
                    type="button"
                    className="refresh-text-btn"
                    onClick={() => setShowTokenForm((prev) => !prev)}
                  >
                    {showTokenForm ? 'Hide token setup' : 'Update token'}
                  </button>
                  <button
                    type="button"
                    className="refresh-text-btn"
                    onClick={sync.clearToken}
                    disabled={sync.isRunning}
                  >
                    Clear token
                  </button>
                </div>
              </>
            ) : (
              <>
                <a
                  href={ACTIONS_WORKFLOW_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="refresh-action-btn"
                >
                  Open GitHub Actions
                </a>
                <button
                  type="button"
                  className="refresh-text-btn"
                  onClick={() => setShowTokenForm((prev) => !prev)}
                >
                  {showTokenForm
                    ? 'Hide 1-tap scrape setup'
                    : 'Set up 1-tap scrape (GitHub token)'}
                </button>
              </>
            )}

            {showTokenForm ? (
              <form className="refresh-token-form" onSubmit={handleTokenSubmit}>
                <p className="refresh-hint">
                  Create a fine-grained PAT for <code>lesoner/pricepulse-au</code>{' '}
                  with <strong>Actions: Read and write</strong> only. Stored in
                  this browser only.{' '}
                  <a
                    href={GITHUB_PAT_CREATE_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="refresh-link"
                  >
                    Create token
                  </a>
                </p>
                <div className="refresh-token-row">
                  <input
                    type="password"
                    className="refresh-token-input"
                    value={tokenDraft}
                    onChange={(e) => setTokenDraft(e.target.value)}
                    placeholder="github_pat_..."
                    aria-label="GitHub fine-grained personal access token"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    type="submit"
                    className="refresh-token-save"
                    disabled={!tokenDraft.trim()}
                  >
                    Save
                  </button>
                </div>
              </form>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
