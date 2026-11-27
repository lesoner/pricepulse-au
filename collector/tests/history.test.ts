import { describe, it, expect } from 'vitest';
import {
  computeHistoryStats,
  getSydneyDateString,
  mergeHistory,
} from '../src/core/history.js';
import type { ProductHistory, StoreOffer } from '../../shared/types.js';

function makeOffer(
  retailerId: StoreOffer['retailerId'],
  retailerName: string,
  price: number | null,
  isSearchFallback = false,
): StoreOffer {
  return {
    retailerId,
    retailerName,
    price,
    url: `https://example.com/${retailerId}`,
    isSearchFallback,
    lastChecked: '2026-11-28T06:00:00Z',
    matchConfidence: isSearchFallback ? 'fallback' : 'exact-model',
  };
}

describe('getSydneyDateString', () => {
  it('formats UTC timestamps in Australia/Sydney YYYY-MM-DD', () => {
    // 2026-11-27 20:00 UTC is 2026-11-28 07:00 AEDT (UTC+11)
    const utcEvening = new Date('2026-11-27T20:00:00Z');
    expect(getSydneyDateString(utcEvening)).toBe('2026-11-28');

    // 2026-06-15 12:00 UTC is 2026-06-15 22:00 AEST (UTC+10)
    const winterMidday = new Date('2026-06-15T12:00:00Z');
    expect(getSydneyDateString(winterMidday)).toBe('2026-06-15');
  });
});

describe('mergeHistory', () => {
  it('creates initial Day 1 history with verified non-null offers', () => {
    const merged = mergeHistory(
      null,
      {
        id: 'sony-wh1000xm5',
        title: 'Sony WH-1000XM5',
        rrp: 649,
        bestPrice: 429,
        offers: [
          makeOffer('jbhifi', 'JB Hi-Fi', 449),
          makeOffer('goodguys', 'The Good Guys', 429),
          makeOffer('harveynorman', 'Harvey Norman', null, true),
        ],
      },
      '2026-11-28',
    );

    expect(merged).toEqual({
      id: 'sony-wh1000xm5',
      title: 'Sony WH-1000XM5',
      rrp: 649,
      points: [
        {
          date: '2026-11-28',
          prices: { jbhifi: 449, goodguys: 429 },
          bestPrice: 429,
          rrp: 649,
        },
      ],
    });
  });

  it('upserts same-day snapshots, trims points older than maxDays, and sorts ascending', () => {
    const existing: ProductHistory = {
      id: 'sony-wh1000xm5',
      title: 'Sony WH-1000XM5',
      rrp: 649,
      points: [
        { date: '2025-11-20', prices: { jbhifi: 599 }, bestPrice: 599, rrp: 649 },
        { date: '2026-11-28', prices: { jbhifi: 459 }, bestPrice: 459, rrp: 649 },
        { date: '2026-11-26', prices: { jbhifi: 499 }, bestPrice: 499, rrp: 649 },
      ],
    };

    const merged = mergeHistory(
      existing,
      {
        id: 'sony-wh1000xm5',
        title: 'Sony WH-1000XM5 Updated',
        rrp: 649,
        bestPrice: 429,
        offers: [makeOffer('goodguys', 'The Good Guys', 429)],
      },
      '2026-11-28',
      365,
    );

    expect(merged.title).toBe('Sony WH-1000XM5 Updated');
    expect(merged.points.map((p) => p.date)).toEqual(['2026-11-26', '2026-11-28']);
    expect(merged.points[1].bestPrice).toBe(429);
    expect(merged.points[1].prices).toEqual({ goodguys: 429 });
  });
});

describe('computeHistoryStats', () => {
  it('computes trackedLow, trackedAvg, dropVsAvgPercent, daysOnSale, and streak start', () => {
    const history: ProductHistory = {
      id: 'sony-wh1000xm5',
      title: 'Sony WH-1000XM5',
      rrp: 600,
      points: [
        { date: '2026-11-20', prices: { jbhifi: 450 }, bestPrice: 450, rrp: 600 },
        { date: '2026-11-21', prices: { jbhifi: 600 }, bestPrice: 600, rrp: 600 },
        { date: '2026-11-22', prices: { jbhifi: 500 }, bestPrice: 500, rrp: 600 },
        { date: '2026-11-23', prices: { jbhifi: 400 }, bestPrice: 400, rrp: 600 },
      ],
    };

    // Average of [450, 600, 500, 400] = 487.5 -> 488
    // Drop vs avg: (488 - 400) / 488 = 18.03% -> 18
    // On-sale points: Nov 20, Nov 22, Nov 23 -> 3
    // Current consecutive streak: Nov 22 -> Nov 23 -> firstSeenOnSale = 2026-11-22
    const stats = computeHistoryStats(history, 400, 600);
    expect(stats).toEqual({
      trackedLow: 400,
      trackedAvg: 488,
      dropVsAvgPercent: 18,
      daysOnSale: 3,
      firstSeenOnSale: '2026-11-22',
    });
  });

  it('handles Day 1 single-point history cleanly', () => {
    const history: ProductHistory = {
      id: 'lg-oled65c4psa',
      title: 'LG C4 65',
      rrp: 3299,
      points: [
        { date: '2026-11-28', prices: { jbhifi: 2499 }, bestPrice: 2499, rrp: 3299 },
      ],
    };

    expect(computeHistoryStats(history, 2499, 3299)).toEqual({
      trackedLow: 2499,
      trackedAvg: 2499,
      dropVsAvgPercent: 0,
      daysOnSale: 1,
      firstSeenOnSale: '2026-11-28',
    });
  });
});
