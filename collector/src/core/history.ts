import type {
  HistoryPoint,
  ProductHistory,
  RetailerId,
  StoreOffer,
} from '../../../shared/types.js';

const MS_PER_DAY = 86_400_000;

const sydneyFormatter = new Intl.DateTimeFormat('en-AU', {
  timeZone: 'Australia/Sydney',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Formats a Date as YYYY-MM-DD in the Australia/Sydney timezone.
 */
export function getSydneyDateString(date: Date = new Date()): string {
  const parts = sydneyFormatter.formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;

  if (!year || !month || !day) {
    throw new Error('Failed to format Australia/Sydney date string');
  }

  return `${year}-${month}-${day}`;
}

function parseUtcDayMs(dateStr: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Upserts today's price snapshot into product history, trims entries older than
 * maxDays, and sorts points chronologically ascending.
 */
export function mergeHistory(
  existing: ProductHistory | null,
  deal: {
    id: string;
    title: string;
    rrp: number;
    offers: StoreOffer[];
    bestPrice: number;
  },
  todayDate: string,
  maxDays = 365,
): ProductHistory {
  const prices: Partial<Record<RetailerId, number>> = {};
  for (const offer of deal.offers) {
    if (offer.price !== null && Number.isFinite(offer.price) && !offer.isSearchFallback) {
      const prev = prices[offer.retailerId];
      if (prev === undefined || offer.price < prev) {
        prices[offer.retailerId] = offer.price;
      }
    }
  }

  const todayPoint: HistoryPoint = {
    date: todayDate,
    prices,
    bestPrice: deal.bestPrice,
    rrp: deal.rrp,
  };

  const byDate = new Map<string, HistoryPoint>();
  for (const point of existing?.points ?? []) {
    byDate.set(point.date, point);
  }
  byDate.set(todayDate, todayPoint);

  const todayMs = parseUtcDayMs(todayDate);
  const retained: HistoryPoint[] = [];

  for (const point of byDate.values()) {
    if (todayMs === null) {
      retained.push(point);
      continue;
    }

    const pointMs = parseUtcDayMs(point.date);
    if (pointMs === null) continue;

    const ageDays = (todayMs - pointMs) / MS_PER_DAY;
    if (ageDays <= maxDays) {
      retained.push(point);
    }
  }

  retained.sort((a, b) => a.date.localeCompare(b.date));

  return {
    id: existing?.id ?? deal.id,
    title: deal.title,
    rrp: deal.rrp,
    points: retained,
  };
}

/**
 * Computes summary price-history statistics and current consecutive on-sale streak.
 */
export function computeHistoryStats(
  history: ProductHistory,
  currentBest: number,
  rrp: number,
): {
  trackedLow: number;
  trackedAvg: number;
  dropVsAvgPercent: number;
  daysOnSale: number;
  firstSeenOnSale: string;
} {
  const points = [...history.points].sort((a, b) => a.date.localeCompare(b.date));
  const isCurrentlyOnSale = currentBest < rrp;

  if (points.length === 0) {
    return {
      trackedLow: currentBest,
      trackedAvg: Math.round(currentBest),
      dropVsAvgPercent: 0,
      daysOnSale: isCurrentlyOnSale ? 1 : 0,
      firstSeenOnSale: getSydneyDateString(),
    };
  }

  let trackedLow = Infinity;
  let totalBest = 0;
  let onSaleCount = 0;

  for (const point of points) {
    if (point.bestPrice < trackedLow) {
      trackedLow = point.bestPrice;
    }
    totalBest += point.bestPrice;

    const pointRrp = point.rrp ?? rrp;
    if (point.bestPrice < pointRrp) {
      onSaleCount += 1;
    }
  }

  const trackedAvg = Math.round(totalBest / points.length);
  const dropVsAvgPercent =
    trackedAvg > 0 ? Math.round(((trackedAvg - currentBest) / trackedAvg) * 100) : 0;
  const daysOnSale = isCurrentlyOnSale ? Math.max(1, onSaleCount) : onSaleCount;

  // Walk backwards from the most recent point to find the start of the
  // current consecutive on-sale streak.
  let firstSeenOnSale = getSydneyDateString();
  for (let i = points.length - 1; i >= 0; i -= 1) {
    const point = points[i];
    const pointRrp = point.rrp ?? rrp;
    if (point.bestPrice < pointRrp) {
      firstSeenOnSale = point.date;
    } else {
      break;
    }
  }

  return {
    trackedLow,
    trackedAvg,
    dropVsAvgPercent,
    daysOnSale,
    firstSeenOnSale,
  };
}
