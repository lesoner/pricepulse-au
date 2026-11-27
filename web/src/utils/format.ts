import {
  CATEGORIES,
  RETAILERS,
  type CategoryId,
  type RetailerId,
} from '../../../shared/types';

const wholeAudFormatter = new Intl.NumberFormat('en-AU', {
  style: 'currency',
  currency: 'AUD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const centsAudFormatter = new Intl.NumberFormat('en-AU', {
  style: 'currency',
  currency: 'AUD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const retailerMap = new Map(RETAILERS.map((r) => [r.id, r]));
const categoryMap = new Map(CATEGORIES.map((c) => [c.id, c.label]));

/** Formats an AUD amount as $299 for whole dollars or $299.95 when cents exist. */
export function formatAUD(amount: number): string {
  if (!Number.isFinite(amount)) {
    return '$0';
  }
  const rounded = Math.round(amount * 100) / 100;
  const hasCents = Math.round(rounded * 100) % 100 !== 0;
  return hasCents
    ? centsAudFormatter.format(rounded)
    : wholeAudFormatter.format(rounded);
}

/** Formats an ISO timestamp into a concise AU relative or short date string. */
export function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return 'Unknown';
  }

  const now = new Date();
  const diffMs = now.getTime() - date.getTime();

  if (diffMs >= 0 && diffMs < 60_000) {
    return 'Just now';
  }

  if (diffMs >= 60_000 && diffMs < 3_600_000) {
    return `${Math.floor(diffMs / 60_000)}m ago`;
  }

  if (diffMs >= 3_600_000 && diffMs < 6 * 3_600_000) {
    return `${Math.floor(diffMs / 3_600_000)}h ago`;
  }

  if (date.toDateString() === now.toDateString()) {
    const time = date
      .toLocaleTimeString('en-AU', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      })
      .replace(/\b(am|pm)\b/i, (m) => m.toUpperCase());
    return `Today ${time}`;
  }

  return date.toLocaleDateString('en-AU', {
    day: 'numeric',
    month: 'short',
  });
}

/** Returns the hex brand colour for a retailer ID. */
export function getRetailerColor(id: RetailerId): string {
  return retailerMap.get(id)?.color ?? '#94A3B8';
}

/** Returns the display name for a retailer ID. */
export function getRetailerLabel(id: RetailerId): string {
  return retailerMap.get(id)?.label ?? id;
}

/** Returns the display label for a category ID. */
export function getCategoryLabel(id: CategoryId): string {
  return categoryMap.get(id) ?? id;
}
