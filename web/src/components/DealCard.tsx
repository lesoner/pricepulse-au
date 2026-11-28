import { useEffect, useState } from 'react';
import type { DealItem } from '../../../shared/types';
import {
  formatAUD,
  getCategoryLabel,
  getRetailerColor,
  getRetailerLabel,
} from '../utils/format';
import {
  getVerifiedOfferCount,
  isOutletDeal,
  type ViewMode,
} from './FilterBar';

export interface DealCardProps {
  deal: DealItem;
  viewMode: ViewMode;
  onSelect: (deal: DealItem) => void;
}

/** High-contrast scannable deal card supporting Grid and Compact List modes. */
export function DealCard({ deal, viewMode, onSelect }: DealCardProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [deal.imageUrl]);

  const showImage = Boolean(deal.imageUrl) && !imgFailed;
  const isHotDrop = deal.savingsPercent >= 30 || deal.dropVsAvgPercent >= 15;
  const isOutlet = isOutletDeal(deal);
  const isAtLow = deal.bestPrice <= deal.trackedLow && deal.trackedLow > 0;
  const discountPct = Math.round(deal.savingsPercent);
  const verifiedCount = Math.max(getVerifiedOfferCount(deal), 1);
  const storeCountLabel =
    verifiedCount === 1 ? '1 store' : `${verifiedCount} stores`;
  const retailerLabel = getRetailerLabel(deal.bestRetailerId);
  const retailerColor = getRetailerColor(deal.bestRetailerId);

  if (viewMode === 'list') {
    return (
      <button
        type="button"
        className="deal-row"
        onClick={() => onSelect(deal)}
        aria-label={`${deal.title}, ${formatAUD(deal.bestPrice)} at ${retailerLabel}, ${discountPct}% off`}
      >
        <div className="deal-row-media">
          {showImage ? (
            <img
              src={deal.imageUrl!}
              alt={deal.title}
              className="deal-image"
              loading="lazy"
              onError={() => setImgFailed(true)}
            />
          ) : (
            <div className="deal-image-placeholder" aria-hidden="true">
              <svg viewBox="0 0 48 48" width="28" height="28" fill="none">
                <rect x="7" y="11" width="34" height="24" rx="3" stroke="currentColor" strokeWidth="2.2" />
                <path d="M18 39h12M24 35v4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
              </svg>
            </div>
          )}
        </div>

        <div className="deal-row-main">
          <div className="deal-eyebrow">
            <span>{deal.brand || 'Electronics'}</span>
            <span className="deal-eyebrow-sep" aria-hidden="true">
              /
            </span>
            <span>{getCategoryLabel(deal.category)}</span>
            {isOutlet ? <span className="deal-tag deal-tag--outlet">Outlet</span> : null}
            {isAtLow ? <span className="deal-tag deal-tag--low">Low</span> : null}
          </div>

          <h2 className="deal-title">{deal.title}</h2>

          <div className="deal-row-meta">
            {deal.modelCode ? (
              <span className="deal-model">{deal.modelCode}</span>
            ) : null}
            <span className="store-pill">
              <span
                className="store-dot"
                style={{ backgroundColor: retailerColor }}
                aria-hidden="true"
              />
              <span className="store-name">{retailerLabel}</span>
            </span>
            <span className={`store-count ${verifiedCount > 1 ? 'is-multi' : ''}`}>
              {storeCountLabel}
            </span>
          </div>
        </div>

        <div className="deal-row-pricing">
          <div className="deal-row-price-top">
            <span className={`deal-badge-inline ${isHotDrop ? 'is-hot' : ''}`}>
              -{discountPct}%
            </span>
            <span className="deal-price">{formatAUD(deal.bestPrice)}</span>
          </div>
          <div className="deal-row-price-sub">
            {deal.rrp > deal.bestPrice ? (
              <span className="deal-rrp">{formatAUD(deal.rrp)}</span>
            ) : null}
            {deal.savingsDollars > 0 ? (
              <span className="deal-savings">
                Save {formatAUD(deal.savingsDollars)}
              </span>
            ) : null}
          </div>
        </div>
      </button>
    );
  }

  return (
    <button
      type="button"
      className="deal-card"
      onClick={() => onSelect(deal)}
      aria-label={`${deal.title}, ${formatAUD(deal.bestPrice)} at ${retailerLabel}, ${discountPct}% off`}
    >
      <div className="deal-card-media-wrap">
        <div className="deal-card-media">
          <span
            className={`deal-badge ${isHotDrop ? 'is-hot' : ''}`}
            aria-label={`${discountPct}% off`}
          >
            -{discountPct}%
          </span>

          <div className="deal-badge-right">
            {isOutlet ? (
              <span className="deal-tag deal-tag--outlet">Outlet</span>
            ) : null}
            {isAtLow && !isOutlet ? (
              <span className="deal-tag deal-tag--low">Tracked Low</span>
            ) : null}
          </div>

          {showImage ? (
            <img
              src={deal.imageUrl!}
              alt={deal.title}
              className="deal-image"
              loading="lazy"
              onError={() => setImgFailed(true)}
            />
          ) : (
            <div className="deal-image-placeholder" aria-hidden="true">
              <svg viewBox="0 0 48 48" width="42" height="42" fill="none">
                <rect
                  x="7"
                  y="11"
                  width="34"
                  height="24"
                  rx="3"
                  stroke="currentColor"
                  strokeWidth="2"
                />
                <path
                  d="M18 39h12M24 35v4"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
                <path
                  d="M13 28l7-7 6 5 5-4 4 6"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          )}
        </div>
      </div>

      <div className="deal-card-body">
        <div className="deal-eyebrow">
          <span>{deal.brand || 'Electronics'}</span>
          <span className="deal-eyebrow-sep" aria-hidden="true">
            /
          </span>
          <span>{getCategoryLabel(deal.category)}</span>
        </div>

        <h2 className="deal-title">{deal.title}</h2>

        {deal.modelCode ? (
          <span className="deal-model">{deal.modelCode}</span>
        ) : null}

        <div className="deal-price-row">
          <span className="deal-price">{formatAUD(deal.bestPrice)}</span>
          {deal.rrp > deal.bestPrice ? (
            <span className="deal-rrp">{formatAUD(deal.rrp)}</span>
          ) : null}
          {deal.savingsDollars > 0 ? (
            <span className="deal-savings">
              -{formatAUD(deal.savingsDollars)}
            </span>
          ) : null}
        </div>

        <div className="deal-footer">
          <span className="store-pill">
            <span
              className="store-dot"
              style={{ backgroundColor: retailerColor }}
              aria-hidden="true"
            />
            <span className="store-name">{retailerLabel}</span>
          </span>
          <span className={`store-count ${verifiedCount > 1 ? 'is-multi' : ''}`}>
            {storeCountLabel}
          </span>
        </div>
      </div>
    </button>
  );
}
