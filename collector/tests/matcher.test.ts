import { describe, it, expect } from 'vitest';
import {
  isPriceSane,
  scoreTitleMatch,
  sortOffers,
} from '../src/core/matcher.js';
import type { NormalizedProduct } from '../src/adapters/types.js';
import type { StoreOffer } from '../../shared/types.js';

function makeSpine(overrides: Partial<NormalizedProduct> = {}): NormalizedProduct {
  return {
    id: 'sony-wh1000xm5',
    title: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones',
    brand: 'Sony',
    modelCode: 'WH-1000XM5',
    category: 'headphones',
    spineRetailerId: 'jbhifi',
    spinePrice: 449,
    rrp: 649,
    url: 'https://www.jbhifi.com.au/products/sony-wh-1000xm5',
    imageUrl: null,
    ...overrides,
  };
}

describe('isPriceSane', () => {
  it('accepts prices within 0.4x to 2.5x of reference price', () => {
    expect(isPriceSane(449, 449)).toBe(true);
    expect(isPriceSane(200, 500)).toBe(true); // exact 0.4 boundary
    expect(isPriceSane(1250, 500)).toBe(true); // exact 2.5 boundary
  });

  it('rejects prices >60% below or >2.5x above reference price', () => {
    expect(isPriceSane(29, 449)).toBe(false); // case/earpads
    expect(isPriceSane(199, 500)).toBe(false); // < 0.4 * 500
    expect(isPriceSane(1251, 500)).toBe(false); // > 2.5 * 500
    expect(isPriceSane(0, 500)).toBe(false);
    expect(isPriceSane(-50, 500)).toBe(false);
    expect(isPriceSane(Number.NaN, 500)).toBe(false);
  });
});

describe('scoreTitleMatch', () => {
  it('matches exact-model when normalised model keys match', () => {
    const spine = makeSpine();
    expect(
      scoreTitleMatch(spine, 'Sony WH1000XM5 Noise Cancelling Over-Ear Headphones', 'WH1000XM5'),
    ).toEqual({ matched: true, confidence: 'exact-model' });

    expect(
      scoreTitleMatch(spine, 'Sony Over-Ear Headphones', 'wh-1000xm5'),
    ).toEqual({ matched: true, confidence: 'exact-model' });
  });

  it('matches exact-model when candidate title contains spine normalised model key', () => {
    const spine = makeSpine({
      brand: 'Logitech',
      title: 'Logitech G502X Lightspeed Gaming Mouse',
      modelCode: 'G502X',
    });
    expect(
      scoreTitleMatch(spine, 'Logitech G502 X Plus Lightspeed Wireless Mouse'),
    ).toEqual({ matched: true, confidence: 'exact-model' });
  });

  it('matches title-brand when brand matches and meaningful token overlap >= 0.65', () => {
    const spine = makeSpine({
      brand: 'Apple',
      title: 'Apple iPad Air 11-inch M2 128GB Wi-Fi',
      modelCode: null,
    });
    expect(
      scoreTitleMatch(spine, 'Apple iPad Air 11-inch M2 128GB Wi-Fi Space Grey'),
    ).toEqual({ matched: true, confidence: 'title-brand' });
  });

  it('rejects different brand or low token overlap', () => {
    const spine = makeSpine({
      brand: 'Apple',
      title: 'Apple MacBook Air 13-inch M3 256GB',
      modelCode: null,
    });
    expect(
      scoreTitleMatch(spine, 'Apple MacBook Pro 14-inch M3 Pro 512GB'),
    ).toEqual({ matched: false, confidence: 'none' });
    expect(
      scoreTitleMatch(spine, 'Lenovo IdeaPad 13-inch 256GB'),
    ).toEqual({ matched: false, confidence: 'none' });
  });

  it('rejects accessory keywords unless they also appear in spine title', () => {
    const spine = makeSpine({
      brand: 'Apple',
      title: 'Apple AirPods Pro 2nd Gen',
      modelCode: null,
    });

    expect(
      scoreTitleMatch(spine, 'Apple AirPods Pro 2nd Gen Silicone Case Cover'),
    ).toEqual({ matched: false, confidence: 'none' });

    expect(
      scoreTitleMatch(spine, 'Apple AirPods Pro 2nd Gen Replacement Earpads'),
    ).toEqual({ matched: false, confidence: 'none' });

    const spineWithCase = makeSpine({
      brand: 'Apple',
      title: 'Apple AirPods Pro 2nd Gen with Charging Case',
      modelCode: null,
    });
    expect(
      scoreTitleMatch(spineWithCase, 'Apple AirPods Pro 2nd Gen MagSafe Charging Case'),
    ).toEqual({ matched: true, confidence: 'title-brand' });
  });

  it('rejects cross-brand short model collisions and mismatched product lines', () => {
    const budsSpine = makeSpine({
      brand: 'SAMSUNG',
      title: 'Samsung Galaxy Buds4 Pro (Black)',
      modelCode: 'BUDS4',
    });
    expect(
      scoreTitleMatch(budsSpine, 'OnePlus Buds 4 Wireless Earbuds Noise Cancellation'),
    ).toEqual({ matched: false, confidence: 'none' });

    const djiSpine = makeSpine({
      brand: 'DJI',
      title: 'DJI Osmo Pocket 4 Standard Combo',
      modelCode: 'CP.OS.00000545.05',
    });
    expect(
      scoreTitleMatch(djiSpine, 'DJI Osmo Action 4 Standard Camera Combo'),
    ).toEqual({ matched: false, confidence: 'none' });
  });
});

describe('sortOffers', () => {
  const checked = '2026-11-28T06:00:00Z';

  it('sorts verified priced offers cheapest-first, then fallbacks alphabetically', () => {
    const offers: StoreOffer[] = [
      {
        retailerId: 'harveynorman',
        retailerName: 'Harvey Norman',
        price: null,
        url: 'https://www.harveynorman.com.au/search?q=wh1000xm5',
        isSearchFallback: true,
        lastChecked: checked,
        matchConfidence: 'fallback',
      },
      {
        retailerId: 'jbhifi',
        retailerName: 'JB Hi-Fi',
        price: 449,
        wasPrice: 649,
        url: 'https://www.jbhifi.com.au/sony',
        isSearchFallback: false,
        lastChecked: checked,
        matchConfidence: 'spine',
      },
      {
        retailerId: 'amazon',
        retailerName: 'Amazon AU',
        price: null,
        url: 'https://www.amazon.com.au/s?k=wh1000xm5',
        isSearchFallback: true,
        lastChecked: checked,
        matchConfidence: 'fallback',
      },
      {
        retailerId: 'goodguys',
        retailerName: 'The Good Guys',
        price: 429,
        url: 'https://www.thegoodguys.com.au/sony',
        isSearchFallback: false,
        lastChecked: checked,
        matchConfidence: 'exact-model',
      },
    ];

    const sorted = sortOffers(offers);
    expect(sorted.map((o) => o.retailerId)).toEqual([
      'goodguys',
      'jbhifi',
      'amazon',
      'harveynorman',
    ]);
  });
});
