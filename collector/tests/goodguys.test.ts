import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATEGORY_COLLECTIONS, GoodGuysAdapter } from '../src/adapters/goodguys.js';
import type { NormalizedProduct } from '../src/adapters/types.js';
import { CATEGORIES } from '../../shared/types.js';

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

function mockAlgoliaResponse(hits: unknown[], nbPages = 1, status = 200) {
  return new Response(JSON.stringify({ hits, nbPages }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GoodGuysAdapter', () => {
  it('exposes expected metadata, covers all 10 categories, and encodes search URLs', () => {
    const adapter = new GoodGuysAdapter();
    expect(adapter.id).toBe('goodguys');
    expect(adapter.name).toBe('The Good Guys');
    expect(adapter.supportsCatalogue).toBe(true);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('Sony WH-1000XM5')).toBe(
      'https://www.thegoodguys.com.au/search?q=Sony%20WH-1000XM5',
    );

    for (const category of CATEGORIES) {
      expect(CATEGORY_COLLECTIONS[category.id]?.length).toBeGreaterThan(0);
    }
  });

  it('fetchDeals filters to genuinely discounted items, deduplicates by SKU, and caps per category', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockAlgoliaResponse([
        {
          objectID: '101',
          sku: '500101',
          title: 'Hisense 55" U7N Mini LED 4K TV',
          vendor: 'Hisense',
          price: 995,
          handle: 'hisense-55-u7n',
          product_image: 'https://cdn.shopify.com/u7n.png',
          meta: {
            tgg: {
              model_number: '55U7NAU',
              buyable: true,
              standard_price: { priceInc: '1495.0' },
            },
          },
        },
        {
          objectID: '101-dup',
          sku: '500101',
          title: 'Hisense 55" U7N Mini LED 4K TV Duplicate',
          vendor: 'Hisense',
          price: 995,
          handle: 'hisense-55-u7n',
          meta: { tgg: { standard_price: { priceInc: '1495.0' } } },
        },
        {
          objectID: '102',
          sku: '500102',
          title: 'Full Price TV',
          vendor: 'LG',
          price: 1299,
          handle: 'lg-full-price',
          meta: { tgg: { standard_price: { priceInc: 1299 } } },
        },
        {
          objectID: '103',
          title: 'Samsung 65" OLED 4K TV',
          vendor: 'Samsung',
          price: 2195,
          handle: 'samsung-65-s90d',
          product_image: 'https://cdn.shopify.com/s90d.png',
          meta: {
            tgg: {
              model_number: 'QA65S90DAWXXY',
              buyable: true,
              standard_price: { priceInc: 3299 },
            },
          },
        },
        {
          objectID: '104',
          sku: '500104',
          title: 'Extra Discounted TV Beyond Cap',
          vendor: 'TCL',
          price: 699,
          handle: 'tcl-beyond-cap',
          meta: { tgg: { standard_price: { priceInc: '999.0' } } },
        },
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new GoodGuysAdapter();
    const deals = await adapter.fetchDeals(['tvs'], { maxPerCategory: 2 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(deals).toHaveLength(2);
    expect(deals[0]).toEqual({
      retailerId: 'goodguys',
      retailerSku: '500101',
      title: 'Hisense 55" U7N Mini LED 4K TV',
      brand: 'Hisense',
      modelCode: '55U7NAU',
      category: 'tvs',
      price: 995,
      wasPrice: 1495,
      url: 'https://www.thegoodguys.com.au/hisense-55-u7n',
      imageUrl: 'https://cdn.shopify.com/u7n.png',
      inStock: true,
    });
    expect(deals[1].retailerSku).toBe('103');
  });

  it('findMatch prefers exact-model, enforces isPriceSane, and skips accessories', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockAlgoliaResponse([
        {
          title: 'Sony WH-1000XM5 Replacement Case',
          price: 39,
          handle: 'sony-wh-1000xm5-case',
          meta: { tgg: { model_number: 'CASE-XM5' } },
        },
        {
          title: 'Sony WH-1000XM5 Wireless Headphones Silver',
          price: 429,
          handle: 'sony-wh-1000xm5-silver',
          meta: {
            tgg: {
              model_number: 'WH1000XM5S',
              buyable: true,
              standard_price: { priceInc: '649.0' },
            },
          },
        },
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new GoodGuysAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.query).toBe('WH-1000XM5');
    expect(offer).toMatchObject({
      retailerId: 'goodguys',
      retailerName: 'The Good Guys',
      price: 429,
      wasPrice: 649,
      url: 'https://www.thegoodguys.com.au/sony-wh-1000xm5-silver',
      isSearchFallback: false,
      inStock: true,
      matchConfidence: 'exact-model',
    });
  });

  it('findMatch falls back to brand + title query when modelCode query finds no match', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockAlgoliaResponse([]))
      .mockResolvedValueOnce(
        mockAlgoliaResponse([
          {
            title: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones Black',
            price: 419,
            handle: 'sony-wh1000xm5-black',
            meta: { tgg: { model_number: 'WH1000XM5B', buyable: true } },
          },
        ]),
      );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new GoodGuysAdapter();
    const offer = await adapter.findMatch(makeProduct({ modelCode: 'YY2954' }));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const queries = fetchMock.mock.calls.map(
      ([, init]) => JSON.parse((init as RequestInit).body as string).query,
    );
    expect(queries).toEqual([
      'YY2954',
      'Sony Sony WH-1000XM5 Wireless Noise Cancelling Headphones',
    ]);
    expect(offer.isSearchFallback).toBe(false);
    expect(offer.price).toBe(419);
    expect(offer.matchConfidence).toBe('title-brand');
  });

  it('findMatch returns search fallback on HTTP error or when no candidate passes guards', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('Server Error', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new GoodGuysAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(offer).toMatchObject({
      retailerId: 'goodguys',
      retailerName: 'The Good Guys',
      price: null,
      url: 'https://www.thegoodguys.com.au/search?q=WH-1000XM5',
      isSearchFallback: true,
      matchConfidence: 'fallback',
    });
  });
});
