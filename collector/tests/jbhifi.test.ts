import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATEGORIES } from '../../shared/types.js';
import { CATEGORY_FILTERS, JbHiFiAdapter } from '../src/adapters/jbhifi.js';
import type { NormalizedProduct } from '../src/adapters/types.js';

function makeProduct(overrides: Partial<NormalizedProduct> = {}): NormalizedProduct {
  return {
    id: 'sony-wh1000xm5',
    title: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones',
    brand: 'Sony',
    modelCode: 'WH-1000XM5',
    category: 'headphones',
    spineRetailerId: 'goodguys',
    spinePrice: 449,
    rrp: 649,
    url: 'https://www.thegoodguys.com.au/sony-wh-1000xm5',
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

describe('JbHiFiAdapter', () => {
  it('exposes expected metadata, covers all 10 categories, and encodes search URLs', () => {
    const adapter = new JbHiFiAdapter();
    expect(adapter.id).toBe('jbhifi');
    expect(adapter.name).toBe('JB Hi-Fi');
    expect(adapter.supportsCatalogue).toBe(true);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('Sony WH-1000XM5')).toBe(
      'https://www.jbhifi.com.au/search?query=Sony%20WH-1000XM5',
    );

    for (const category of CATEGORIES) {
      expect(CATEGORY_FILTERS[category.id]?.length).toBeGreaterThan(0);
    }
  });

  it('fetchDeals filters to genuinely discounted items, deduplicates by SKU, and caps per category', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockAlgoliaResponse([
        {
          objectID: '892000',
          sku: '892000',
          title: 'LG 77" OLED EVO AI C6 4K Smart TV',
          vendor: 'LG',
          price: 3591,
          compare_at_price: 5495,
          handle: 'lg-77-oled-evo-ai-c6-4k-smart-tv',
          product_image: 'https://cdn.shopify.com/lg-c6.jpg',
          pricing: {
            displayPriceInc: 3591,
            displayWasPrice: true,
            wasPrice: 5495,
          },
          product: {
            model: 'OLED77C6PSA',
            brand: 'LG',
          },
          availability: {
            canBuyOnline: true,
            overallStatus: 'InStock',
          },
        },
        {
          objectID: '892000-dup',
          sku: '892000',
          title: 'LG 77" OLED EVO AI C6 4K Smart TV Duplicate',
          vendor: 'LG',
          price: 3591,
          compare_at_price: 5495,
          handle: 'lg-77-oled-evo-ai-c6-4k-smart-tv',
          pricing: { wasPrice: 5495 },
        },
        {
          objectID: '892001',
          sku: '892001',
          title: 'Sony Full Price 4K TV',
          vendor: 'SONY',
          price: 1995,
          compare_at_price: 1995,
          handle: 'sony-full-price-tv',
          pricing: { wasPrice: 1995, displayWasPrice: false },
        },
        {
          objectID: '896047',
          title: 'TCL 65" P7LS QLED 4K UHD Google TV',
          vendor: 'TCL',
          price: 844,
          compare_at_price: 995,
          handle: 'tcl-65-p7ls-qled-4k-tv',
          product_image: 'https://cdn.shopify.com/tcl-p7ls.jpg',
          product: {
            model: '65P7LS',
            brand: 'TCL',
          },
          availability: {
            canBuyOnline: false,
            overallStatus: 'NoLongerAvailable',
          },
        },
        {
          objectID: '895868',
          sku: '895868',
          title: 'FFalcon 55" U65A 4K LED Google TV Beyond Cap',
          vendor: 'FFALCON',
          price: 449,
          compare_at_price: 499,
          handle: 'ffalcon-55-u65a',
          pricing: { wasPrice: 499 },
        },
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new JbHiFiAdapter();
    const deals = await adapter.fetchDeals(['tvs'], { maxPerCategory: 2 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toMatchObject({
      'X-Algolia-Application-Id': 'VTVKM5URPX',
      'X-Algolia-API-Key': '1d989f0839a992bbece9099e1b091f07',
      'Content-Type': 'application/json',
    });
    const body = JSON.parse(init.body as string);
    expect(body.filters).toContain('onPromotion:true AND compare_at_price > 0');

    expect(deals).toHaveLength(2);
    expect(deals[0]).toEqual({
      retailerId: 'jbhifi',
      retailerSku: '892000',
      title: 'LG 77" OLED EVO AI C6 4K Smart TV',
      brand: 'LG',
      modelCode: 'OLED77C6PSA',
      category: 'tvs',
      price: 3591,
      wasPrice: 5495,
      url: 'https://www.jbhifi.com.au/products/lg-77-oled-evo-ai-c6-4k-smart-tv',
      imageUrl: 'https://cdn.shopify.com/lg-c6.jpg',
      inStock: true,
    });
    expect(deals[1]).toMatchObject({
      retailerSku: '896047',
      wasPrice: 995,
      inStock: false,
    });
  });

  it('findMatch prefers exact-model, enforces isPriceSane, and skips accessories', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockAlgoliaResponse([
        {
          title: 'Sony WH-1000XM5 Replacement Case',
          price: 39,
          handle: 'sony-wh-1000xm5-case',
          product: { model: 'CASE-XM5' },
        },
        {
          title: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones (Black)',
          price: 429,
          compare_at_price: 649,
          handle: 'sony-wh-1000xm5-black',
          pricing: { wasPrice: 649, displayWasPrice: true },
          product: { model: 'WH1000XM5B', brand: 'SONY' },
          availability: { canBuyOnline: true, overallStatus: 'InStock' },
        },
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new JbHiFiAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.query).toBe('WH-1000XM5');
    expect(body.hitsPerPage).toBe(8);
    expect(offer).toMatchObject({
      retailerId: 'jbhifi',
      retailerName: 'JB Hi-Fi',
      price: 429,
      wasPrice: 649,
      url: 'https://www.jbhifi.com.au/products/sony-wh-1000xm5-black',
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
            title: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones (Silver)',
            price: 419,
            handle: 'sony-wh-1000xm5-silver',
            product: { model: 'WH1000XM5S', brand: 'SONY' },
            availability: { canBuyOnline: true, overallStatus: 'InStock' },
          },
        ]),
      );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new JbHiFiAdapter();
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

  it('findMatch returns clean search fallback on HTTP error or aborted signal', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('Server Error', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new JbHiFiAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(offer).toMatchObject({
      retailerId: 'jbhifi',
      retailerName: 'JB Hi-Fi',
      price: null,
      url: 'https://www.jbhifi.com.au/search?query=WH-1000XM5',
      isSearchFallback: true,
      matchConfidence: 'fallback',
    });

    const controller = new AbortController();
    controller.abort();
    const abortedOffer = await adapter.findMatch(makeProduct({ modelCode: null }), {
      signal: controller.signal,
    });
    expect(abortedOffer).toMatchObject({
      retailerId: 'jbhifi',
      price: null,
      url: 'https://www.jbhifi.com.au/search?query=Sony%20Sony%20WH-1000XM5%20Wireless%20Noise%20Cancelling%20Headphones',
      isSearchFallback: true,
      matchConfidence: 'fallback',
    });
  });
});
