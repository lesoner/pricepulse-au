/// <reference types="vite/client" />
import { useCallback, useEffect, useState } from 'react';
import type { DealsFeed, ProductHistory } from '../../../shared/types';

export type Theme = 'dark' | 'light';

const THEME_STORAGE_KEY = 'pricepulse-theme';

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

/** Fetches the daily deals feed from public/data/deals.json. */
export function useDeals(): {
  feed: DealsFeed | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
} {
  const [feed, setFeed] = useState<DealsFeed | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState<number>(0);

  const reload = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const url = `${import.meta.env.BASE_URL}data/deals.json`;

    setLoading(true);
    setError(null);

    fetch(url, { cache: 'no-cache', signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Failed to load deals (${res.status})`);
        }
        return (await res.json()) as DealsFeed;
      })
      .then((data) => {
        setFeed(data);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        const message =
          err instanceof Error ? err.message : 'Unable to load deals feed.';
        setError(message);
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [reloadTick]);

  return { feed, loading, error, reload };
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
