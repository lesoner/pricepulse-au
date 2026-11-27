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

export default function App() {
  const { feed, loading, error, reload } = useDeals();
  const { theme, toggleTheme } = useTheme();
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTER_STATE);
  const [selectedDeal, setSelectedDeal] = useState<DealItem | null>(null);

  const { history, loading: historyLoading } = useProductHistory(
    selectedDeal?.id ?? null
  );

  const filteredDeals = useMemo(() => {
    if (!feed) return [];
    return filterAndSortDeals(feed.deals, filters);
  }, [feed, filters]);

  return (
    <div className="app-shell">
      <Header
        dealCount={filteredDeals.length}
        lastUpdated={feed?.generatedAt ?? null}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

      <main className="app-main">
        <FilterBar filters={filters} onChange={setFilters} />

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
              onClick={() => setFilters(DEFAULT_FILTER_STATE)}
            >
              Reset filters
            </button>
          </div>
        )}

        {!loading && !error && filteredDeals.length > 0 && (
          <section className="deals-grid" aria-label="Discounted electronics">
            {filteredDeals.map((deal) => (
              <DealCard
                key={deal.id}
                deal={deal}
                onSelect={setSelectedDeal}
              />
            ))}
          </section>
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
