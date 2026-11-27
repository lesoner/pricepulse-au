import { afterEach, describe, expect, it, vi } from 'vitest';
import { OfficeworksAdapter } from '../src/adapters/officeworks.js';
import type { NormalizedProduct } from '../src/adapters/types.js';

function makeProduct(overrides: Partial<NormalizedProduct> = {}): NormalizedProduct {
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

function mockAlgoliaResponse(hits: unknown[], status = 200) {
  return new Response(JSON.stringify({ hits }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('OfficeworksAdapter', () => {
  it('exposes expected metadata and builds encoded search URLs', () => {
    const adapter = new OfficeworksAdapter();
    expect(adapter.id).toBe('officeworks');
    expect(adapter.name).toBe('Officeworks');
    expect(adapter.supportsCatalogue).toBe(false);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('Sony WH-1000XM5')).toBe(
      'https://www.officeworks.com.au/shop/officeworks/search?q=Sony%20WH-1000XM5',
    );
  });

  it('converts cents to AUD, sets inStock from availState, and prefers exact-model over title-brand', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockAlgoliaResponse([
        {
          name: 'Sony WH-1000XM6 Wireless Noise Cancelling Headphones Black',
          price: 35000,
          manufacturerPartNumber: 'WH1000XM6B',
          seoPath: '/shop/officeworks/p/sony-wh-1000xm6',
          availState: ['NSW'],
        },
        {
          name: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones Silver',
          price: 39900,
          manufacturerPartNumber: 'WH1000XM5S',
          seoPath: '/shop/officeworks/p/sony-wh-1000xm5-silver',
          availState: [],
        },
        {
          name: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones Black',
          price: 39500,
          manufacturerPartNumber: 'WH1000XM5B',
          seoPath: '/shop/officeworks/p/sony-wh-1000xm5-black',
          availState: ['NSW', 'VIC'],
        },
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new OfficeworksAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(offer).toMatchObject({
      retailerId: 'officeworks',
      retailerName: 'Officeworks',
      price: 395,
      url: 'https://www.officeworks.com.au/shop/officeworks/p/sony-wh-1000xm5-black',
      isSearchFallback: false,
      inStock: true,
      matchConfidence: 'exact-model',
    });
  });

  it('falls back to brand + modelCode and short title query when earlier queries return 0 hits', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockAlgoliaResponse([]))
      .mockResolvedValueOnce(mockAlgoliaResponse([]))
      .mockResolvedValueOnce(
        mockAlgoliaResponse([
          {
            name: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones Black',
            price: 39500,
            manufacturerPartNumber: 'WH1000XM5B',
            seoPath: '/shop/officeworks/p/sony-wh-1000xm5-black',
            availState: ['NSW'],
          },
        ]),
      );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new OfficeworksAdapter();
    const offer = await adapter.findMatch(makeProduct({ modelCode: 'WH1000XM5' }));

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const queries = fetchMock.mock.calls.map(
      ([, init]) => JSON.parse((init as RequestInit).body as string).query,
    );
    expect(queries).toEqual([
      'WH1000XM5',
      'Sony WH1000XM5',
      'Sony WH-1000XM5 Wireless Noise Cancelling Headphones',
    ]);
    expect(offer.isSearchFallback).toBe(false);
    expect(offer.price).toBe(395);
  });

  it('marks inStock false when availState is empty array', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockAlgoliaResponse([
        {
          name: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones Black',
          price: 39500,
          manufacturerPartNumber: 'WH1000XM5B',
          seoPath: '/shop/officeworks/p/sony-wh-1000xm5-black',
          availState: [],
        },
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new OfficeworksAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(offer.isSearchFallback).toBe(false);
    expect(offer.inStock).toBe(false);
  });

  it('returns search-link fallback when price fails sanity guard or no hits match', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockAlgoliaResponse([
        {
          name: 'Sony WH-1000XM5 Carry Case',
          price: 2900,
          manufacturerPartNumber: 'CASE-XM5',
          seoPath: '/shop/officeworks/p/case',
          availState: ['NSW'],
        },
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new OfficeworksAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(offer).toMatchObject({
      retailerId: 'officeworks',
      retailerName: 'Officeworks',
      price: null,
      url: 'https://www.officeworks.com.au/shop/officeworks/search?q=Sony%20WH-1000XM5',
      isSearchFallback: true,
      matchConfidence: 'fallback',
    });
  });

  it('returns search-link fallback when Algolia request fails', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(mockAlgoliaResponse([], 503));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new OfficeworksAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(offer.isSearchFallback).toBe(true);
    expect(offer.price).toBeNull();
    expect(offer.matchConfidence).toBe('fallback');
  });
});
