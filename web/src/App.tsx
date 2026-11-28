import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DealItem } from '../../shared/types';
import { DealCard } from './components/DealCard';
import { DetailDrawer } from './components/DetailDrawer';
import {
  DEFAULT_FILTER_STATE,
  FeedToolbar,
  FilterDrawer,
  FilterSidebar,
  filterAndSortDeals,
  type FilterState,
  type ViewMode,
} from './components/FilterBar';
import { Header } from './components/Header';
import { useDeals, useProductHistory, useTheme } from './hooks/useDeals';
import { useDealSync } from './hooks/useDealSync';
import './styles/app.css';

const PAGE_SIZE = 48;
const VIEW_MODE_STORAGE_KEY = 'pricepulse-view-mode';

function readStoredViewMode(): ViewMode {
  try {
    const stored = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    if (stored === 'grid' || stored === 'list') {
      return stored;
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return 'grid';
}

export default function App() {
  const { feed, loading, refreshing, error, refreshError, reload } = useDeals();
  const { theme, toggleTheme } = useTheme();
  const handleManualReload = useCallback(
    () => reload({ bustCache: true, silent: false }),
    [reload]
  );
  const sync = useDealSync({
    currentGeneratedAt: feed?.generatedAt ?? null,
    onReloadFeed: handleManualReload,
  });
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTER_STATE);
  const [viewMode, setViewMode] = useState<ViewMode>(() => readStoredViewMode());
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);
  const [selectedDeal, setSelectedDeal] = useState<DealItem | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, viewMode);
    } catch {
      // Ignore storage access errors.
    }
  }, [viewMode]);

  const { history, loading: historyLoading } = useProductHistory(
    selectedDeal?.id ?? null
  );

  const filteredDeals = useMemo(() => {
    if (!feed) return [];
    return filterAndSortDeals(feed.deals, filters);
  }, [feed, filters]);

  const visibleDeals = useMemo(
    () => filteredDeals.slice(0, visibleCount),
    [filteredDeals, visibleCount]
  );

  const handleFiltersChange = (next: FilterState) => {
    setFilters(next);
    setVisibleCount(PAGE_SIZE);
  };

  return (
    <div className="app-shell">
      <Header
        dealCount={filteredDeals.length}
        totalCount={feed?.deals.length ?? 0}
        lastUpdated={feed?.generatedAt ?? null}
        query={filters.query}
        onQueryChange={(query) => handleFiltersChange({ ...filters, query })}
        theme={theme}
        onToggleTheme={toggleTheme}
        refreshing={refreshing}
        refreshError={refreshError}
        onReloadFeed={handleManualReload}
        sync={sync}
      />

      <div className="app-layout">
        <aside className="desktop-filter-rail" aria-label="Filter deals">
          <FilterSidebar
            filters={filters}
            onChange={handleFiltersChange}
            resultCount={filteredDeals.length}
          />
        </aside>

        <main className="app-main">
          <FeedToolbar
            filters={filters}
            onChange={handleFiltersChange}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            onOpenFilterDrawer={() => setFilterDrawerOpen(true)}
          />

          {loading && (
            <div className="feed-state" role="status">
              Loading current Australian electronics deals...
            </div>
          )}

          {!loading && error && (
            <div className="feed-state" role="alert">
              <p>Could not load deals feed ({error}).</p>
              <button
                type="button"
                className="reset-btn"
                onClick={() => void handleManualReload()}
              >
                Retry
              </button>
            </div>
          )}

          {!loading && !error && feed && filteredDeals.length === 0 && (
            <div className="feed-state">
              <p>No deals match the current filters.</p>
              <button
                type="button"
                className="reset-btn"
                onClick={() => handleFiltersChange(DEFAULT_FILTER_STATE)}
              >
                Reset filters
              </button>
            </div>
          )}

          {!loading && !error && filteredDeals.length > 0 && (
            <>
              <section
                className={viewMode === 'list' ? 'deals-list' : 'deals-grid'}
                aria-label="Discounted electronics"
              >
                {visibleDeals.map((deal) => (
                  <DealCard
                    key={deal.id}
                    deal={deal}
                    viewMode={viewMode}
                    onSelect={setSelectedDeal}
                  />
                ))}
              </section>

              {visibleCount < filteredDeals.length && (
                <div className="pagination-bar">
                  <p className="pagination-status">
                    Showing {visibleCount.toLocaleString('en-AU')} of{' '}
                    {filteredDeals.length.toLocaleString('en-AU')} deals
                  </p>
                  <button
                    type="button"
                    className="load-more-btn"
                    onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
                  >
                    Load more deals
                  </button>
                </div>
              )}
            </>
          )}
        </main>
      </div>

      <FilterDrawer
        open={filterDrawerOpen}
        filters={filters}
        onChange={handleFiltersChange}
        resultCount={filteredDeals.length}
        onClose={() => setFilterDrawerOpen(false)}
      />

      <DetailDrawer
        deal={selectedDeal}
        history={history}
        historyLoading={historyLoading}
        onClose={() => setSelectedDeal(null)}
      />
    </div>
  );
}
