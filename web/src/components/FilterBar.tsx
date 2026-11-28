import { useEffect } from 'react';
import {
  CATEGORIES,
  RETAILERS,
  STORE_GROUPS,
  type CategoryId,
  type DealItem,
  type RetailerId,
  type StoreGroup,
} from '../../../shared/types';

export type SortOption =
  | 'discount-pct'
  | 'discount-dollars'
  | 'price-asc'
  | 'price-desc'
  | 'newest'
  | 'drop-vs-avg';

export type ViewMode = 'grid' | 'list';

export interface FilterState {
  query: string;
  category: CategoryId | 'all';
  storeGroup: StoreGroup | 'all';
  retailer: RetailerId | 'all';
  retailerMode: 'available' | 'cheapest';
  minDiscount: number;
  maxPrice: number | null;
  onlyTrackedLow: boolean;
  onlyMultiStore: boolean;
  onlyOutlet: boolean;
  sort: SortOption;
}

export const DEFAULT_FILTER_STATE: FilterState = {
  query: '',
  category: 'all',
  storeGroup: 'all',
  retailer: 'all',
  retailerMode: 'available',
  minDiscount: 0,
  maxPrice: null,
  onlyTrackedLow: false,
  onlyMultiStore: false,
  onlyOutlet: false,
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
  { value: 'drop-vs-avg', label: 'Drop vs avg' },
];

const RETAILER_GROUP_MAP = new Map<RetailerId, StoreGroup>(
  RETAILERS.map((r) => [r.id, r.group])
);

function parseDateSafe(iso: string): number {
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? 0 : ts;
}

/** True when a deal originates from an outlet catalogue or carries an [Outlet] tag. */
export function isOutletDeal(deal: DealItem): boolean {
  if (deal.bestRetailerId === 'lenovo-outlet') return true;
  if (/\[outlet\]/i.test(deal.title)) return true;
  return deal.offers.some(
    (o) => o.retailerId === 'lenovo-outlet' && !o.isSearchFallback && o.price !== null
  );
}

/** Counts verified priced store offers (excluding search-link fallbacks). */
export function getVerifiedOfferCount(deal: DealItem): number {
  return deal.offers.filter((o) => !o.isSearchFallback && o.price !== null).length;
}

/** Counts active sidebar filters for the mobile/tablet Filters badge. */
export function countActiveSidebarFilters(filters: FilterState): number {
  let count = 0;
  if (filters.category !== 'all') count += 1;
  if (filters.storeGroup !== 'all') count += 1;
  if (filters.retailer !== 'all') count += 1;
  if (filters.minDiscount > 0) count += 1;
  if (filters.maxPrice !== null) count += 1;
  if (filters.onlyTrackedLow) count += 1;
  if (filters.onlyMultiStore) count += 1;
  if (filters.onlyOutlet) count += 1;
  return count;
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

    if (state.storeGroup !== 'all') {
      if (state.retailerMode === 'cheapest') {
        if (RETAILER_GROUP_MAP.get(deal.bestRetailerId) !== state.storeGroup) {
          return false;
        }
      } else {
        const hasGroupOffer = deal.offers.some(
          (offer) =>
            RETAILER_GROUP_MAP.get(offer.retailerId) === state.storeGroup &&
            offer.price !== null &&
            offer.inStock !== false
        );
        if (!hasGroupOffer) {
          return false;
        }
      }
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

    if (state.onlyTrackedLow && deal.bestPrice > deal.trackedLow) {
      return false;
    }

    if (state.onlyMultiStore && getVerifiedOfferCount(deal) < 2) {
      return false;
    }

    if (state.onlyOutlet && !isOutletDeal(deal)) {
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

export interface FilterSidebarProps {
  filters: FilterState;
  onChange: (next: FilterState) => void;
  resultCount: number;
  isDrawer?: boolean;
  onCloseDrawer?: () => void;
}

/** Secondary filter controls rendered in the sticky desktop rail and mobile/tablet filter drawer. */
export function FilterSidebar({
  filters,
  onChange,
  resultCount,
  isDrawer = false,
  onCloseDrawer,
}: FilterSidebarProps) {
  const activeCount = countActiveSidebarFilters(filters);

  const update = (patch: Partial<FilterState>) => {
    onChange({ ...filters, ...patch });
  };

  const handleStoreGroupChange = (nextGroup: StoreGroup | 'all') => {
    const nextRetailer =
      filters.retailer !== 'all' &&
      nextGroup !== 'all' &&
      RETAILER_GROUP_MAP.get(filters.retailer) !== nextGroup
        ? 'all'
        : filters.retailer;
    update({ storeGroup: nextGroup, retailer: nextRetailer });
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

  const visibleRetailers =
    filters.storeGroup === 'all'
      ? RETAILERS
      : RETAILERS.filter((r) => r.group === filters.storeGroup);

  const idPrefix = isDrawer ? 'drawer-filter' : 'rail-filter';

  return (
    <div className="filter-panel-content">
      <div className="filter-panel-header">
        <div className="filter-panel-title-wrap">
          <h2 className="filter-panel-title">Filters</h2>
          {activeCount > 0 ? (
            <span className="filter-count-badge">{activeCount}</span>
          ) : null}
        </div>
        <div className="filter-panel-actions">
          {activeCount > 0 ? (
            <button
              type="button"
              className="filter-clear-link"
              onClick={() =>
                onChange({
                  ...DEFAULT_FILTER_STATE,
                  query: filters.query,
                  sort: filters.sort,
                })
              }
            >
              Reset
            </button>
          ) : null}
          {isDrawer && onCloseDrawer ? (
            <button
              type="button"
              className="filter-drawer-close"
              onClick={onCloseDrawer}
              aria-label="Close filters"
            >
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path
                  d="M5 5l10 10M15 5L5 15"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          ) : null}
        </div>
      </div>

      {/* Categories */}
      <div className="filter-section">
        <span className="filter-label">Category</span>
        <div className="sidebar-category-grid" role="group" aria-label="Categories">
          <button
            type="button"
            className={`sidebar-category-btn ${filters.category === 'all' ? 'is-active' : ''}`}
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
                className={`sidebar-category-btn ${active ? 'is-active' : ''}`}
                aria-pressed={active}
                onClick={() => update({ category: cat.id })}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Store Type */}
      <div className="filter-section">
        <span className="filter-label">Store Type</span>
        <div className="store-group-stack" role="group" aria-label="Store type">
          <button
            type="button"
            className={`store-group-btn ${filters.storeGroup === 'all' ? 'is-active' : ''}`}
            aria-pressed={filters.storeGroup === 'all'}
            onClick={() => handleStoreGroupChange('all')}
          >
            All Retailers
          </button>
          {STORE_GROUPS.map((group) => {
            const active = filters.storeGroup === group.id;
            return (
              <button
                key={group.id}
                type="button"
                className={`store-group-btn ${active ? 'is-active' : ''}`}
                aria-pressed={active}
                onClick={() => handleStoreGroupChange(group.id)}
              >
                {group.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Specific Store + Match Mode */}
      <div className="filter-section">
        <label className="filter-label" htmlFor={`${idPrefix}-retailer`}>
          Retailer
        </label>
        <select
          id={`${idPrefix}-retailer`}
          className="filter-select"
          value={filters.retailer}
          onChange={(e) =>
            update({ retailer: e.target.value as RetailerId | 'all' })
          }
        >
          <option value="all">
            {filters.storeGroup === 'all' ? 'All 19 stores' : 'All in group'}
          </option>
          {visibleRetailers.map((r) => (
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

      {/* Min Discount */}
      <div className="filter-section">
        <span className="filter-label">Min Discount</span>
        <div className="discount-grid" role="group" aria-label="Minimum discount">
          {DISCOUNT_OPTIONS.map((opt) => {
            const active = filters.minDiscount === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                className={`discount-chip ${active ? 'is-active' : ''}`}
                aria-pressed={active}
                onClick={() => update({ minDiscount: opt.value })}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Max Price */}
      <div className="filter-section">
        <label className="filter-label" htmlFor={`${idPrefix}-max-price`}>
          Max Price (AUD)
        </label>
        <div className="price-input-wrap">
          <span className="price-prefix" aria-hidden="true">
            $
          </span>
          <input
            id={`${idPrefix}-max-price`}
            type="number"
            min={0}
            step={50}
            inputMode="numeric"
            className="filter-input-price"
            value={filters.maxPrice ?? ''}
            onChange={(e) => handleMaxPriceChange(e.target.value)}
            placeholder="Any"
          />
        </div>
      </div>

      {/* Quick Signals */}
      <div className="filter-section">
        <span className="filter-label">Deal Signals</span>
        <div className="signal-toggle-list">
          <label className="signal-check">
            <input
              type="checkbox"
              checked={filters.onlyTrackedLow}
              onChange={(e) => update({ onlyTrackedLow: e.target.checked })}
            />
            <span>At tracked low</span>
          </label>
          <label className="signal-check">
            <input
              type="checkbox"
              checked={filters.onlyMultiStore}
              onChange={(e) => update({ onlyMultiStore: e.target.checked })}
            />
            <span>Multi-store compared (2+)</span>
          </label>
          <label className="signal-check">
            <input
              type="checkbox"
              checked={filters.onlyOutlet}
              onChange={(e) => update({ onlyOutlet: e.target.checked })}
            />
            <span>Outlet deals only</span>
          </label>
        </div>
      </div>

      {isDrawer && onCloseDrawer ? (
        <button
          type="button"
          className="filter-drawer-apply"
          onClick={onCloseDrawer}
        >
          Show {resultCount.toLocaleString('en-AU')} deals
        </button>
      ) : null}
    </div>
  );
}

export interface FilterDrawerProps {
  open: boolean;
  filters: FilterState;
  onChange: (next: FilterState) => void;
  resultCount: number;
  onClose: () => void;
}

/** Slide-over filter drawer for phone and tablet viewports. */
export function FilterDrawer({
  open,
  filters,
  onChange,
  resultCount,
  onClose,
}: FilterDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="filter-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Filter deals"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="filter-drawer-panel">
        <FilterSidebar
          filters={filters}
          onChange={onChange}
          resultCount={resultCount}
          isDrawer
          onCloseDrawer={onClose}
        />
      </aside>
    </div>
  );
}

export interface FeedToolbarProps {
  filters: FilterState;
  onChange: (next: FilterState) => void;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  onOpenFilterDrawer: () => void;
}

/** Mobile search bar, category strip, one-tap intent pills, sort control, and Grid/List toggle. */
export function FeedToolbar({
  filters,
  onChange,
  viewMode,
  onViewModeChange,
  onOpenFilterDrawer,
}: FeedToolbarProps) {
  const activeSidebarCount = countActiveSidebarFilters(filters);

  const update = (patch: Partial<FilterState>) => {
    onChange({ ...filters, ...patch });
  };

  return (
    <section className="feed-toolbar" aria-label="Browse and sort deals">
      {/* Mobile-only search input (hidden on >= 768px where search lives in Header) */}
      <div className="mobile-search-wrap">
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
          value={filters.query}
          onChange={(e) => update({ query: e.target.value })}
          placeholder="Search product, brand, or model code..."
          aria-label="Search deals"
        />
        {filters.query.length > 0 ? (
          <button
            type="button"
            className="search-clear"
            onClick={() => update({ query: '' })}
            aria-label="Clear search"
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

      {/* Action row: Mobile Filter button + quick intent pills + Sort + Grid/List */}
      <div className="toolbar-action-row">
        <div className="toolbar-left">
          <button
            type="button"
            className={`filter-trigger-btn ${activeSidebarCount > 0 ? 'has-active' : ''}`}
            onClick={onOpenFilterDrawer}
          >
            <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path
                d="M3 5h14M6 10h8M8.5 15h3"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
            <span>Filters</span>
            {activeSidebarCount > 0 ? (
              <span className="filter-count-badge">{activeSidebarCount}</span>
            ) : null}
          </button>

          <div className="quick-pills" role="group" aria-label="Quick filters">
            <button
              type="button"
              className={`quick-pill ${filters.onlyTrackedLow ? 'is-active' : ''}`}
              aria-pressed={filters.onlyTrackedLow}
              onClick={() => update({ onlyTrackedLow: !filters.onlyTrackedLow })}
            >
              Tracked Low
            </button>
            <button
              type="button"
              className={`quick-pill ${filters.onlyMultiStore ? 'is-active' : ''}`}
              aria-pressed={filters.onlyMultiStore}
              onClick={() => update({ onlyMultiStore: !filters.onlyMultiStore })}
            >
              Multi-Store
            </button>
            <button
              type="button"
              className={`quick-pill quick-pill--outlet ${filters.onlyOutlet ? 'is-active' : ''}`}
              aria-pressed={filters.onlyOutlet}
              onClick={() => update({ onlyOutlet: !filters.onlyOutlet })}
            >
              Outlet
            </button>
          </div>
        </div>

        <div className="toolbar-right">
          <label className="sr-only" htmlFor="toolbar-sort">
            Sort deals
          </label>
          <select
            id="toolbar-sort"
            className="filter-select toolbar-sort-select"
            value={filters.sort}
            onChange={(e) => update({ sort: e.target.value as SortOption })}
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <div className="view-toggle" role="group" aria-label="Layout view">
            <button
              type="button"
              className={`view-toggle-btn ${viewMode === 'grid' ? 'is-active' : ''}`}
              aria-pressed={viewMode === 'grid'}
              aria-label="Grid view"
              title="Grid view"
              onClick={() => onViewModeChange('grid')}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect x="1.5" y="1.5" width="5.2" height="5.2" rx="1" stroke="currentColor" strokeWidth="1.4" />
                <rect x="9.3" y="1.5" width="5.2" height="5.2" rx="1" stroke="currentColor" strokeWidth="1.4" />
                <rect x="1.5" y="9.3" width="5.2" height="5.2" rx="1" stroke="currentColor" strokeWidth="1.4" />
                <rect x="9.3" y="9.3" width="5.2" height="5.2" rx="1" stroke="currentColor" strokeWidth="1.4" />
              </svg>
            </button>
            <button
              type="button"
              className={`view-toggle-btn ${viewMode === 'list' ? 'is-active' : ''}`}
              aria-pressed={viewMode === 'list'}
              aria-label="Compact list view"
              title="Compact list view"
              onClick={() => onViewModeChange('list')}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M2 3.5h12M2 8h12M2 12.5h12"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
