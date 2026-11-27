import { useMemo, useState } from 'react';
import type { DealItem } from '../../shared/types';
import { DealCard } from './components/DealCard';
import { DetailDrawer } from './components/DetailDrawer';
import {
  DEFAULT_FILTER_STATE,
  FilterBar,
  filterAndSortDeals,
  type FilterState,
} from './components/FilterBar';
import { Header } from './components/Header';
import { useDeals, useProductHistory, useTheme } from './hooks/useDeals';
import './styles/app.css';

const PAGE_SIZE = 48;

export default function App() {
  const { feed, loading, error, reload } = useDeals();
  const { theme, toggleTheme } = useTheme();
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTER_STATE);
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);
  const [selectedDeal, setSelectedDeal] = useState<DealItem | null>(null);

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
        lastUpdated={feed?.generatedAt ?? null}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

      <main className="app-main">
        <FilterBar filters={filters} onChange={handleFiltersChange} />

        {loading && (
          <div className="feed-state" role="status">
            Loading current Australian electronics deals...
          </div>
        )}

        {!loading && error && (
          <div className="feed-state" role="alert">
            <p>Could not load deals feed ({error}).</p>
            <button type="button" className="reset-btn" onClick={reload}>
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
            <section className="deals-grid" aria-label="Discounted electronics">
              {visibleDeals.map((deal) => (
                <DealCard
                  key={deal.id}
                  deal={deal}
                  onSelect={setSelectedDeal}
                />
              ))}
            </section>

            {visibleCount < filteredDeals.length && (
              <div className="pagination-bar">
                <p className="pagination-status">
                  Showing {visibleCount} of {filteredDeals.length} deals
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

      <DetailDrawer
        deal={selectedDeal}
        history={history}
        historyLoading={historyLoading}
        onClose={() => setSelectedDeal(null)}
      />
    </div>
  );
}
