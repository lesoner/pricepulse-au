/// <reference types="vite/client" />
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DealsFeed, ProductHistory } from '../../../shared/types';

export type Theme = 'dark' | 'light';

const THEME_STORAGE_KEY = 'pricepulse-theme';
const FOCUS_REFRESH_INTERVAL_MS = 10 * 60_000;

function readStoredTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') {
      return stored;
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return 'dark';
}

/** Fetches the deals feed JSON, optionally bypassing browser and CDN caches. */
export async function fetchDealsFeed(
  bustCache: boolean,
  signal?: AbortSignal
): Promise<DealsFeed> {
  const suffix = bustCache ? `?t=${Date.now()}` : '';
  const url = `${import.meta.env.BASE_URL}data/deals.json${suffix}`;
  const res = await fetch(url, {
    cache: bustCache ? 'no-store' : 'no-cache',
    signal,
  });
  if (!res.ok) {
    throw new Error(`Failed to load deals (${res.status})`);
  }
  return (await res.json()) as DealsFeed;
}

export interface ReloadOptions {
  bustCache?: boolean;
  silent?: boolean;
}

/** Fetches the deals feed with non-blocking manual refresh and focus auto-check. */
export function useDeals(): {
  feed: DealsFeed | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  refreshError: string | null;
  reload: (options?: ReloadOptions) => Promise<DealsFeed | null>;
} {
  const [feed, setFeed] = useState<DealsFeed | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const feedRef = useRef<DealsFeed | null>(null);
  const lastCheckedRef = useRef<number>(0);
  const activeControllerRef = useRef<AbortController | null>(null);

  const loadFeed = useCallback(
    async (options: ReloadOptions = {}): Promise<DealsFeed | null> => {
      const { bustCache = true, silent = false } = options;

      activeControllerRef.current?.abort();
      const controller = new AbortController();
      activeControllerRef.current = controller;

      const hasExistingFeed = feedRef.current !== null;
      if (hasExistingFeed) {
        if (!silent) {
          setRefreshing(true);
          setRefreshError(null);
        }
      } else {
        setLoading(true);
        setError(null);
      }

      try {
        const data = await fetchDealsFeed(bustCache, controller.signal);
        lastCheckedRef.current = Date.now();

        // Avoid redundant re-renders on silent focus checks when data hasn't changed.
        if (!silent || feedRef.current?.generatedAt !== data.generatedAt) {
          feedRef.current = data;
          setFeed(data);
        }

        setLoading(false);
        setRefreshing(false);
        setError(null);
        setRefreshError(null);
        return data;
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return null;
        }
        const message =
          err instanceof Error ? err.message : 'Unable to load deals feed.';

        if (hasExistingFeed) {
          if (!silent) {
            setRefreshError(message);
          }
          setRefreshing(false);
        } else {
          setError(message);
          setLoading(false);
        }
        return null;
      }
    },
    []
  );

  useEffect(() => {
    void loadFeed({ bustCache: false, silent: false });
    return () => {
      activeControllerRef.current?.abort();
    };
  }, [loadFeed]);

  // Silently check for newly published deals when returning to an open PWA tab.
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastCheckedRef.current < FOCUS_REFRESH_INTERVAL_MS) return;
      void loadFeed({ bustCache: true, silent: true });
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [loadFeed]);

  return { feed, loading, refreshing, error, refreshError, reload: loadFeed };
}

/** Fetches 365-day price history for a selected product. */
export function useProductHistory(dealId: string | null): {
  history: ProductHistory | null;
  loading: boolean;
  error: string | null;
} {
  const [history, setHistory] = useState<ProductHistory | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!dealId) {
      setHistory(null);
      setLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    const url = `${import.meta.env.BASE_URL}data/history/${encodeURIComponent(dealId)}.json`;

    setLoading(true);
    setError(null);
    setHistory(null);

    fetch(url, { cache: 'no-cache', signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Failed to load price history (${res.status})`);
        }
        return (await res.json()) as ProductHistory;
      })
      .then((data) => {
        setHistory(data);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        const message =
          err instanceof Error ? err.message : 'Unable to load price history.';
        setError(message);
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [dealId]);

  return { history, loading, error };
}

/** Persists and applies the active dark/light theme on document.documentElement. */
export function useTheme(): {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
} {
  const [theme, setThemeState] = useState<Theme>(() => readStoredTheme());

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'light' ? '#F4F5F7' : '#090B10');
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage access errors in restricted environments.
    }
  }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  return { theme, setTheme, toggleTheme };
}
