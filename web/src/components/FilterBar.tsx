import {
  CATEGORIES,
  RETAILERS,
  type CategoryId,
  type DealItem,
  type RetailerId,
} from '../../../shared/types';

export type SortOption =
  | 'discount-pct'
  | 'discount-dollars'
  | 'price-asc'
  | 'price-desc'
  | 'newest'
  | 'drop-vs-avg';

export interface FilterState {
  query: string;
  category: CategoryId | 'all';
  retailer: RetailerId | 'all';
  retailerMode: 'available' | 'cheapest';
  minDiscount: number;
  maxPrice: number | null;
  sort: SortOption;
}

export const DEFAULT_FILTER_STATE: FilterState = {
  query: '',
  category: 'all',
  retailer: 'all',
  retailerMode: 'available',
  minDiscount: 0,
  maxPrice: null,
  sort: 'discount-pct',
};

const DISCOUNT_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: 'Any' },
  { value: 10, label: '10%+' },
  { value: 20, label: '20%+' },
  { value: 30, label: '30%+' },
  { value: 40, label: '40%+' },
  { value: 50, label: '50%+' },
];

const SORT_OPTIONS: ReadonlyArray<{ value: SortOption; label: string }> = [
  { value: 'discount-pct', label: 'Biggest % off' },
  { value: 'discount-dollars', label: 'Biggest $ off' },
  { value: 'price-asc', label: 'Lowest price' },
  { value: 'price-desc', label: 'Highest price' },
  { value: 'newest', label: 'Newest sale' },
  { value: 'drop-vs-avg', label: 'Biggest drop vs avg' },
];

function parseDateSafe(iso: string): number {
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? 0 : ts;
}

/** Filters and sorts deals without mutating the source array. */
export function filterAndSortDeals(
  deals: DealItem[],
  state: FilterState
): DealItem[] {
  const tokens = state.query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const filtered = deals.filter((deal) => {
    if (state.category !== 'all' && deal.category !== state.category) {
      return false;
    }

    if (state.retailer !== 'all') {
      if (state.retailerMode === 'cheapest') {
        if (deal.bestRetailerId !== state.retailer) {
          return false;
        }
      } else {
        const hasOffer = deal.offers.some(
          (offer) =>
            offer.retailerId === state.retailer &&
            offer.price !== null &&
            offer.inStock !== false
        );
        if (!hasOffer) {
          return false;
        }
      }
    }

    if (state.minDiscount > 0 && deal.savingsPercent < state.minDiscount) {
      return false;
    }

    if (
      state.maxPrice !== null &&
      Number.isFinite(state.maxPrice) &&
      state.maxPrice > 0 &&
      deal.bestPrice > state.maxPrice
    ) {
      return false;
    }

    if (tokens.length > 0) {
      const searchable = `${deal.title} ${deal.brand} ${deal.modelCode ?? ''}`.toLowerCase();
      if (!tokens.every((token) => searchable.includes(token))) {
        return false;
      }
    }

    return true;
  });

  return [...filtered].sort((a, b) => {
    switch (state.sort) {
      case 'discount-pct':
        return (
          b.savingsPercent - a.savingsPercent ||
          b.savingsDollars - a.savingsDollars
        );
      case 'discount-dollars':
        return (
          b.savingsDollars - a.savingsDollars ||
          b.savingsPercent - a.savingsPercent
        );
      case 'price-asc':
        return (
          a.bestPrice - b.bestPrice ||
          b.savingsPercent - a.savingsPercent
        );
      case 'price-desc':
        return (
          b.bestPrice - a.bestPrice ||
          b.savingsPercent - a.savingsPercent
        );
      case 'newest': {
        const dateDiff =
          parseDateSafe(b.firstSeenOnSale) - parseDateSafe(a.firstSeenOnSale);
        if (dateDiff !== 0) {
          return dateDiff;
        }
        return (
          a.daysOnSale - b.daysOnSale ||
          b.savingsPercent - a.savingsPercent
        );
      }
      case 'drop-vs-avg':
        return (
          b.dropVsAvgPercent - a.dropVsAvgPercent ||
          b.savingsPercent - a.savingsPercent
        );
      default:
        return 0;
    }
  });
}

export interface FilterBarProps {
  filters: FilterState;
  onChange: (next: FilterState) => void;
}

/** Search, category chips, store/discount/price filters, and sort controls. */
export function FilterBar({ filters, onChange }: FilterBarProps) {
  const hasActiveFilter =
    filters.query.trim().length > 0 ||
    filters.category !== 'all' ||
    filters.retailer !== 'all' ||
    filters.minDiscount > 0 ||
    filters.maxPrice !== null ||
    filters.sort !== DEFAULT_FILTER_STATE.sort;

  const update = (patch: Partial<FilterState>) => {
    onChange({ ...filters, ...patch });
  };

  const handleMaxPriceChange = (raw: string) => {
    if (raw.trim() === '') {
      update({ maxPrice: null });
      return;
    }
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      update({ maxPrice: parsed });
    }
  };

  return (
    <section className="filter-bar" aria-label="Filter and sort deals">
      <div className="search-wrap">
        <span className="search-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none">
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
          value={filters.query}
          onChange={(e) => update({ query: e.target.value })}
          placeholder="Search product, brand, or model code..."
          aria-label="Search deals by product title, brand, or model code"
        />
        {filters.query.length > 0 ? (
          <button
            type="button"
            className="search-clear"
            onClick={() => update({ query: '' })}
            aria-label="Clear search"
            title="Clear search"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden="true">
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

      <div className="category-strip" role="group" aria-label="Categories">
        <button
          type="button"
          className={`category-chip ${filters.category === 'all' ? 'is-active' : ''}`}
          aria-pressed={filters.category === 'all'}
          onClick={() => update({ category: 'all' })}
        >
          All
        </button>
        {CATEGORIES.map((cat) => {
          const active = filters.category === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              className={`category-chip ${active ? 'is-active' : ''}`}
              aria-pressed={active}
              onClick={() => update({ category: cat.id })}
            >
              {cat.label}
            </button>
          );
        })}
      </div>

      <div className="filter-controls">
        <div className="filter-group filter-group-store">
          <label className="filter-label" htmlFor="filter-retailer">
            Store
          </label>
          <div className="store-filter-pair">
            <select
              id="filter-retailer"
              className="filter-select"
              value={filters.retailer}
              onChange={(e) =>
                update({ retailer: e.target.value as RetailerId | 'all' })
              }
            >
              <option value="all">All stores</option>
              {RETAILERS.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>

            <div className="mode-toggle" role="group" aria-label="Store match mode">
              <button
                type="button"
                className={`mode-btn ${filters.retailerMode === 'available' ? 'is-active' : ''}`}
                aria-pressed={filters.retailerMode === 'available'}
                onClick={() => update({ retailerMode: 'available' })}
              >
                Available at
              </button>
              <button
                type="button"
                className={`mode-btn ${filters.retailerMode === 'cheapest' ? 'is-active' : ''}`}
                aria-pressed={filters.retailerMode === 'cheapest'}
                onClick={() => update({ retailerMode: 'cheapest' })}
              >
                Cheapest at
              </button>
            </div>
          </div>
        </div>

        <div className="filter-group">
          <label className="filter-label" htmlFor="filter-discount">
            Min discount
          </label>
          <select
            id="filter-discount"
            className="filter-select"
            value={filters.minDiscount}
            onChange={(e) => update({ minDiscount: Number(e.target.value) })}
          >
            {DISCOUNT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="filter-group">
          <label className="filter-label" htmlFor="filter-max-price">
            Max price
          </label>
          <div className="price-input-wrap">
            <span className="price-prefix" aria-hidden="true">
              $
            </span>
            <input
              id="filter-max-price"
              type="number"
              min={0}
              step={10}
              inputMode="numeric"
              className="filter-input-price"
              value={filters.maxPrice ?? ''}
              onChange={(e) => handleMaxPriceChange(e.target.value)}
              placeholder="Any"
            />
          </div>
        </div>

        <div className="filter-group filter-group-sort">
          <label className="filter-label" htmlFor="filter-sort">
            Sort
          </label>
          <select
            id="filter-sort"
            className="filter-select"
            value={filters.sort}
            onChange={(e) => update({ sort: e.target.value as SortOption })}
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {hasActiveFilter ? (
          <button
            type="button"
            className="reset-btn"
            onClick={() => onChange(DEFAULT_FILTER_STATE)}
          >
            Reset
          </button>
        ) : null}
      </div>
    </section>
  );
}
