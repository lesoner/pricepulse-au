import { RETAILERS, type RetailerId, type StoreOffer } from '../../../shared/types';

export interface ComparisonTableProps {
  offers: StoreOffer[];
  bestPrice: number;
}

const RETAILER_COLOR_MAP: Record<RetailerId, string> = RETAILERS.reduce(
  (acc, r) => {
    acc[r.id] = r.color;
    return acc;
  },
  {} as Record<RetailerId, string>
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

function formatLastChecked(isoString: string): string {
  const parsed = Date.parse(isoString);
  if (Number.isNaN(parsed)) {
    return 'Recently';
  }
  return new Intl.DateTimeFormat('en-AU', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(parsed));
}

export function ComparisonTable({ offers, bestPrice }: ComparisonTableProps) {
  if (offers.length === 0) {
    return (
      <div className="comparison-list">
        <div className="comparison-empty">No store offers available for this product.</div>
      </div>
    );
  }

  const sortedOffers = [...offers].sort((a, b) => {
    const aVerified = !a.isSearchFallback && a.price !== null;
    const bVerified = !b.isSearchFallback && b.price !== null;

    if (aVerified && bVerified) {
      return (a.price as number) - (b.price as number);
    }
    if (aVerified !== bVerified) {
      return aVerified ? -1 : 1;
    }
    return 0;
  });

  return (
    <div className="comparison-list" role="table" aria-label="Store price comparison">
      {sortedOffers.map((offer) => {
        const isFallback = offer.isSearchFallback || offer.price === null;
        const verifiedPrice = isFallback ? null : (offer.price as number);
        const diff = verifiedPrice !== null ? verifiedPrice - bestPrice : null;
        const isBest = diff !== null && diff <= 0.005;
        const dotColor = RETAILER_COLOR_MAP[offer.retailerId] ?? '#94A3B8';

        return (
          <div
            key={`${offer.retailerId}-${offer.isSearchFallback ? 'fallback' : 'direct'}`}
            className={`comparison-row${isBest ? ' comparison-row--best' : ''}`}
            role="row"
          >
            <div className="comparison-store" role="cell">
              <span
                className="comparison-store-dot"
                style={{ backgroundColor: dotColor }}
                aria-hidden="true"
              />
              <span className="comparison-store-name">{offer.retailerName}</span>
            </div>

            <div
              className={`comparison-price${isFallback ? ' comparison-price--muted' : ''}`}
              role="cell"
            >
              {verifiedPrice !== null ? formatAud(verifiedPrice) : 'Check store'}
            </div>

            <div role="cell">
              {isFallback ? (
                <span className="comparison-diff-pill comparison-diff-pill--fallback">
                  Search link
                </span>
              ) : isBest ? (
                <span className="comparison-diff-pill comparison-diff-pill--best">Best</span>
              ) : (
                <span className="comparison-diff-pill comparison-diff-pill--higher">
                  +{formatAud(diff as number)}
                </span>
              )}
            </div>

            <div className="comparison-checked" role="cell" title={offer.lastChecked}>
              {formatLastChecked(offer.lastChecked)}
            </div>

            <div role="cell">
              <a
                href={offer.url}
                target="_blank"
                rel="noopener noreferrer"
                className={`comparison-link${offer.isSearchFallback ? ' comparison-link--fallback' : ''}`}
              >
                <span>{offer.isSearchFallback ? 'Search' : 'View deal'}</span>
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M6 3.5H3.5A1.5 1.5 0 0 0 2 5v7.5A1.5 1.5 0 0 0 3.5 14H11a1.5 1.5 0 0 0 1.5-1.5V10M9.5 2H14m0 0v4.5M14 2L7.5 8.5"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </a>
            </div>
          </div>
        );
      })}
    </div>
  );
}
export default ComparisonTable;
