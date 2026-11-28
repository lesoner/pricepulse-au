import { useEffect, useRef, useState } from 'react';
import {
  CATEGORIES,
  RETAILERS,
  type CategoryId,
  type DealItem,
  type ProductHistory,
  type StoreOffer,
} from '../../../shared/types';
import { ComparisonTable } from './ComparisonTable';
import { isOutletDeal } from './FilterBar';
import { PriceChart } from './PriceChart';
import '../styles/drawer.css';

export interface DetailDrawerProps {
  deal: DealItem | null;
  history: ProductHistory | null;
  historyLoading: boolean;
  onClose: () => void;
}

const CATEGORY_LABEL_MAP: Record<CategoryId, string> = CATEGORIES.reduce(
  (acc, c) => {
    acc[c.id] = c.label;
    return acc;
  },
  {} as Record<CategoryId, string>
);

function formatAud(amount: number): string {
  const isWhole = Math.abs(amount - Math.round(amount)) < 0.005;
  return new Intl.NumberFormat('en-AU', {
    style: 'currency',
    currency: 'AUD',
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  }).format(amount);
}

function findPrimaryOffer(deal: DealItem): StoreOffer | null {
  const bestMatch = deal.offers.find(
    (o) => !o.isSearchFallback && o.retailerId === deal.bestRetailerId
  );
  if (bestMatch) return bestMatch;

  const verified = deal.offers
    .filter((o) => !o.isSearchFallback && o.price !== null)
    .sort((a, b) => (a.price as number) - (b.price as number));
  if (verified.length > 0) return verified[0];

  const fallbackMatch = deal.offers.find((o) => o.retailerId === deal.bestRetailerId);
  return fallbackMatch ?? deal.offers[0] ?? null;
}

export function DetailDrawer({
  deal,
  history,
  historyLoading,
  onClose,
}: DetailDrawerProps) {
  const [imgError, setImgError] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const isOpen = deal !== null;

  // Lock body scroll while open without losing underlying feed scroll position
  useEffect(() => {
    if (!isOpen) return;

    const scrollY = window.scrollY;
    const prev = {
      overflow: document.body.style.overflow,
      position: document.body.style.position,
      top: document.body.style.top,
      left: document.body.style.left,
      right: document.body.style.right,
      width: document.body.style.width,
    };

    document.body.style.overflow = 'hidden';
    document.body.style.position = 'fixed';
    document.body.style.top = `-${scrollY}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.width = '100%';

    return () => {
      document.body.style.overflow = prev.overflow;
      document.body.style.position = prev.position;
      document.body.style.top = prev.top;
      document.body.style.left = prev.left;
      document.body.style.right = prev.right;
      document.body.style.width = prev.width;
      window.scrollTo(0, scrollY);
    };
  }, [isOpen]);

  // Close on Escape key
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  // Reset image fallback and internal scroll when switching products
  useEffect(() => {
    setImgError(false);
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
    if (deal && closeBtnRef.current) {
      closeBtnRef.current.focus({ preventScroll: true });
    }
  }, [deal?.id]);

  if (!deal) {
    return null;
  }

  const categoryLabel = CATEGORY_LABEL_MAP[deal.category] ?? deal.category;
  const primaryOffer = findPrimaryOffer(deal);
  const bestStoreLabel =
    primaryOffer?.retailerName ??
    RETAILERS.find((r) => r.id === deal.bestRetailerId)?.label ??
    'store';

  const daysLabel = deal.daysOnSale === 1 ? '1 day' : `${deal.daysOnSale} days`;

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="drawer-product-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <aside className="drawer-panel">
        <div className="drawer-topbar">
          <div className="drawer-topbar-meta">
            {deal.brand && <span className="drawer-brand-pill">{deal.brand}</span>}
            <span className="drawer-category-pill">{categoryLabel}</span>
            {isOutletDeal(deal) && (
              <span className="drawer-outlet-pill">Outlet</span>
            )}
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            className="drawer-close-btn"
            onClick={onClose}
            aria-label="Close product details"
          >
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path
                d="M5 5l10 10M15 5L5 15"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>

        <div className="drawer-body" ref={bodyRef}>
          {/* Product Header */}
          <header className="drawer-product-header">
            <div className="drawer-image-box">
              {deal.imageUrl && !imgError ? (
                <img
                  src={deal.imageUrl}
                  alt={deal.title}
                  onError={() => setImgError(true)}
                />
              ) : (
                <div className="drawer-image-fallback" aria-label="No product image available">
                  <svg
                    width="32"
                    height="32"
                    viewBox="0 0 24 24"
                    fill="none"
                    aria-hidden="true"
                  >
                    <rect
                      x="3"
                      y="4"
                      width="18"
                      height="16"
                      rx="2"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    />
                    <path
                      d="M3 16l5-5 4 4 3-3 6 6"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <circle cx="8.5" cy="8.5" r="1.25" fill="currentColor" />
                  </svg>
                </div>
              )}
            </div>

            <div className="drawer-header-info">
              <h2 id="drawer-product-title" className="drawer-title">
                {deal.title}
              </h2>

              <div className="drawer-model-row">
                {deal.modelCode && (
                  <code className="drawer-model-code">{deal.modelCode}</code>
                )}
                {deal.savingsPercent > 0 && (
                  <span className="drawer-savings-badge">
                    Save {Math.round(deal.savingsPercent)}% ({formatAud(deal.savingsDollars)})
                  </span>
                )}
              </div>

              {primaryOffer && (
                <a
                  href={primaryOffer.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="drawer-primary-cta"
                >
                  <span>
                    View at {bestStoreLabel} — {formatAud(deal.bestPrice)}
                  </span>
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M6 3.5H3.5A1.5 1.5 0 0 0 2 5v7.5A1.5 1.5 0 0 0 3.5 14H11a1.5 1.5 0 0 0 1.5-1.5V10M9.5 2H14m0 0v4.5M14 2L7.5 8.5"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </a>
              )}
            </div>
          </header>

          {/* 5-Stat Summary Strip */}
          <section className="drawer-stats-strip" aria-label="Price summary">
            <div className="drawer-stat-card">
              <span className="drawer-stat-label">Current Best</span>
              <span className="drawer-stat-value drawer-stat-value--best">
                {formatAud(deal.bestPrice)}
              </span>
            </div>

            <div className="drawer-stat-card">
              <span className="drawer-stat-label">RRP</span>
              <span className="drawer-stat-value">{formatAud(deal.rrp)}</span>
            </div>

            <div className="drawer-stat-card">
              <span className="drawer-stat-label">Tracked Low</span>
              <span
                className={`drawer-stat-value${
                  deal.bestPrice <= deal.trackedLow ? ' drawer-stat-value--low' : ''
                }`}
              >
                {formatAud(deal.trackedLow)}
              </span>
            </div>

            <div className="drawer-stat-card">
              <span className="drawer-stat-label">Tracked Avg</span>
              <span className="drawer-stat-value">{formatAud(deal.trackedAvg)}</span>
            </div>

            <div className="drawer-stat-card">
              <span className="drawer-stat-label">Days on Sale</span>
              <span className="drawer-stat-value">{daysLabel}</span>
            </div>
          </section>

          {/* Store Comparison */}
          <section className="drawer-section" aria-labelledby="drawer-comparison-heading">
            <h3 id="drawer-comparison-heading" className="drawer-section-title">
              Store Comparison
            </h3>
            <ComparisonTable offers={deal.offers} bestPrice={deal.bestPrice} />
          </section>

          {/* Price Trend */}
          <section className="drawer-section" aria-labelledby="drawer-trend-heading">
            <h3 id="drawer-trend-heading" className="drawer-section-title">
              Price Trend
            </h3>
            <PriceChart history={history} loading={historyLoading} deal={deal} />
          </section>
        </div>
      </aside>
    </div>
  );
}

export default DetailDrawer;
