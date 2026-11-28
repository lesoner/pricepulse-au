import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LenovoAuAdapter,
  encodeLenovoDlpParams,
  extractPageFilterIdsFromHtml,
} from '../src/adapters/lenovo.js';
import { LenovoOutletAuAdapter } from '../src/adapters/lenovoOutlet.js';
import { SamsungAuAdapter } from '../src/adapters/samsung.js';
import type { NormalizedProduct } from '../src/adapters/types.js';

function makeProduct(overrides: Partial<NormalizedProduct> = {}): NormalizedProduct {
  return {
    id: 'test-product',
    title: 'Test Product',
    brand: 'Samsung',
    modelCode: 'QA65S90DAWXXY',
    category: 'tvs',
    spineRetailerId: 'jbhifi',
    spinePrice: 2795,
    rrp: 3995,
    url: 'https://www.jbhifi.com.au/products/test-product',
    imageUrl: null,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('SamsungAuAdapter', () => {
  it('exposes metadata and builds search URLs', () => {
    const adapter = new SamsungAuAdapter();
    expect(adapter.id).toBe('samsung');
    expect(adapter.name).toBe('Samsung AU');
    expect(adapter.supportsCatalogue).toBe(true);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('QA65S90DAWXXY')).toBe(
      'https://www.samsung.com/au/search/?searchvalue=QA65S90DAWXXY',
    );
  });

  it('fetches discounted deals, normalises fields, and caches all priced models for zero-HTTP findMatch', async () => {
    const tvPayload = {
      resultData: {
        productList: [
          {
            fmyMarketingName: '65" S90D OLED 4K Smart TV',
            modelList: [
              {
                modelCode: 'QA65S90DAWXXY',
                displayName: 'Samsung 65" S90D OLED 4K Smart TV',
                price: 3995,
                promotionPrice: 2695,
                pdpUrl: '/au/tvs/oled-tv/s90d-65-inch-oled-4k-smart-tv-qa65s90dawxxy/',
                thumbUrl: '//images.samsung.com/is/image/samsung/p6pim/au/qa65s90dawxxy.png',
                stockStatusText: 'In Stock',
              },
              {
                modelCode: 'QA77S90DAWXXY',
                displayName: 'Samsung 77" S90D OLED 4K Smart TV',
                price: 5995,
                promotionPrice: 0,
                pdpUrl: '/au/tvs/oled-tv/s90d-77-inch-oled-4k-smart-tv-qa77s90dawxxy/',
                thumbUrl: '//images.samsung.com/is/image/samsung/p6pim/au/qa77s90dawxxy.png',
                stockStatusText: 'Out of Stock',
              },
            ],
          },
        ],
      },
    };

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('type=04010000')) {
        return new Response(JSON.stringify(tvPayload), { status: 200 });
      }
      return new Response(JSON.stringify({ resultData: { productList: [] } }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new SamsungAuAdapter();
    const deals = await adapter.fetchDeals(['tvs']);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        'https://searchapi.samsung.com/v6/front/b2c/product/finder/global?type=04010000&siteCode=au',
      ),
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          Origin: 'https://www.samsung.com',
          Referer: 'https://www.samsung.com/au/',
        }),
      }),
    );

    // Only the discounted 65" model is emitted as a RawProduct deal.
    expect(deals).toHaveLength(1);
    expect(deals[0]).toEqual({
      retailerId: 'samsung',
      retailerSku: 'QA65S90DAWXXY',
      title: 'Samsung 65" S90D OLED 4K Smart TV',
      brand: 'Samsung',
      modelCode: 'QA65S90DAWXXY',
      category: 'tvs',
      price: 2695,
      wasPrice: 3995,
      url: 'https://www.samsung.com/au/tvs/oled-tv/s90d-65-inch-oled-4k-smart-tv-qa65s90dawxxy/',
      imageUrl: 'https://images.samsung.com/is/image/samsung/p6pim/au/qa65s90dawxxy.png',
      inStock: true,
    });

    // findMatch resolves both discounted and non-discounted models with zero HTTP requests.
    const promoMatch = await adapter.findMatch(
      makeProduct({ modelCode: 'QA65S90DAWXXY', spinePrice: 2895 }),
    );
    expect(promoMatch).toMatchObject({
      retailerId: 'samsung',
      retailerName: 'Samsung AU',
      price: 2695,
      wasPrice: 3995,
      url: 'https://www.samsung.com/au/tvs/oled-tv/s90d-65-inch-oled-4k-smart-tv-qa65s90dawxxy/',
      isSearchFallback: false,
      inStock: true,
      matchConfidence: 'exact-model',
    });

    const fullPriceMatch = await adapter.findMatch(
      makeProduct({ modelCode: 'QA77S90DAWXXY', spinePrice: 5495 }),
    );
    expect(fullPriceMatch).toMatchObject({
      retailerId: 'samsung',
      price: 5995,
      isSearchFallback: false,
      inStock: false,
      matchConfidence: 'exact-model',
    });
    expect(fullPriceMatch.wasPrice).toBeUndefined();

    // Price sanity guard rejects absurdly mismatched reference prices.
    const insanePriceMatch = await adapter.findMatch(
      makeProduct({ modelCode: 'QA65S90DAWXXY', spinePrice: 400 }),
    );
    expect(insanePriceMatch.isSearchFallback).toBe(true);
    expect(insanePriceMatch.price).toBeNull();

    // Unknown model returns search fallback.
    const missingMatch = await adapter.findMatch(
      makeProduct({ modelCode: 'SM-UNKNOWN99', spinePrice: 999 }),
    );
    expect(missingMatch).toMatchObject({
      retailerId: 'samsung',
      price: null,
      isSearchFallback: true,
      url: 'https://www.samsung.com/au/search/?searchvalue=SM-UNKNOWN99',
      matchConfidence: 'fallback',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('handles HTTP 403 gracefully and trips circuit breaker after 3 consecutive failures', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('Forbidden', { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new SamsungAuAdapter();
    // tvs (2 codes) + phones (1 code) + monitors (1 code) = 4 total endpoints
    const deals = await adapter.fetchDeals(['tvs', 'phones', 'monitors']);

    expect(deals).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('LenovoAuAdapter', () => {
  it('exposes metadata and builds search URLs', () => {
    const adapter = new LenovoAuAdapter();
    expect(adapter.id).toBe('lenovo');
    expect(adapter.name).toBe('Lenovo AU');
    expect(adapter.supportsCatalogue).toBe(true);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('21KC001MAU')).toBe(
      'https://www.lenovo.com/au/en/search?text=21KC001MAU',
    );
  });

  it('parses webPrice/finalPrice deals using double-encoded params and serves zero-HTTP findMatch', async () => {
    const pageOnePayload = {
      data: [
        {
          products: [
            {
              productCode: '21KC001MAU',
              productName: 'ThinkPad X1 Carbon Gen 12',
              webPrice: 3499,
              finalPrice: 2499,
              url: '/p/laptops/thinkpad/thinkpadx1/thinkpad-x1-carbon-gen-12/21kc001mau',
              media: {
                thumbnail: {
                  imageAddress: '//p1-ofp.static.pub/medias/x1-carbon.png',
                },
              },
            },
            {
              productCode: '83D2000AAU',
              productName: 'IdeaPad Slim 5 16"',
              webPrice: 1299,
              finalPrice: 1299,
              url: '/p/laptops/ideapad/ideapad-5/83d2000aau',
              media: {
                thumbnail: {
                  imageAddress: '//p1-ofp.static.pub/medias/ideapad-5.png',
                },
              },
            },
          ],
        },
      ],
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(pageOnePayload), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new LenovoAuAdapter();
    const deals = await adapter.fetchDeals(['computers']);

    const expectedDoubleParams = encodeLenovoDlpParams(
      '69b88492-a33d-4b25-a3b5-76b80c82c3dd',
      1,
      true,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `https://openapi.lenovo.com/au/en/ofp/search/dlp/product/query/get/_tsc?pageFilterId=69b88492-a33d-4b25-a3b5-76b80c82c3dd&loyalty=false&params=${expectedDoubleParams}`,
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          Referer: 'https://www.lenovo.com/au/en/',
          Origin: 'https://www.lenovo.com',
        }),
      }),
    );

    expect(deals).toHaveLength(1);
    expect(deals[0]).toEqual({
      retailerId: 'lenovo',
      retailerSku: '21KC001MAU',
      title: 'ThinkPad X1 Carbon Gen 12',
      brand: 'Lenovo',
      modelCode: '21KC001MAU',
      category: 'computers',
      price: 2499,
      wasPrice: 3499,
      url: 'https://www.lenovo.com/au/en/p/laptops/thinkpad/thinkpadx1/thinkpad-x1-carbon-gen-12/21kc001mau',
      imageUrl: 'https://p1-ofp.static.pub/medias/x1-carbon.png',
      inStock: true,
    });

    // Zero-HTTP findMatch hits cache for both discounted and non-discounted models.
    const discountedMatch = await adapter.findMatch(
      makeProduct({
        brand: 'Lenovo',
        title: 'Lenovo ThinkPad X1 Carbon Gen 12',
        modelCode: '21KC-001MAU',
        category: 'computers',
        spinePrice: 2699,
      }),
    );
    expect(discountedMatch).toMatchObject({
      retailerId: 'lenovo',
      retailerName: 'Lenovo AU',
      price: 2499,
      wasPrice: 3499,
      isSearchFallback: false,
      matchConfidence: 'exact-model',
    });

    const fullPriceMatch = await adapter.findMatch(
      makeProduct({
        brand: 'Lenovo',
        title: 'Lenovo IdeaPad Slim 5',
        modelCode: '83D2000AAU',
        category: 'computers',
        spinePrice: 1199,
      }),
    );
    expect(fullPriceMatch).toMatchObject({
      retailerId: 'lenovo',
      price: 1299,
      isSearchFallback: false,
      matchConfidence: 'exact-model',
    });

    const miss = await adapter.findMatch(
      makeProduct({
        brand: 'Lenovo',
        modelCode: 'NONEXISTENT1',
        category: 'computers',
        spinePrice: 1500,
      }),
    );
    expect(miss).toMatchObject({
      retailerId: 'lenovo',
      price: null,
      isSearchFallback: true,
      url: 'https://www.lenovo.com/au/en/search?text=NONEXISTENT1',
      matchConfidence: 'fallback',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('handles Akamai 403 and HTML challenge blocks gracefully without throwing', async () => {
    const htmlBlock = '<!doctype html><html><body>Access Denied</body></html>';
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(htmlBlock, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new LenovoAuAdapter();
    const htmlResult = await adapter.fetchDeals(['computers']);
    expect(htmlResult).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const fetch403Mock = vi.fn().mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
    vi.stubGlobal('fetch', fetch403Mock);

    const blockedResult = await adapter.fetchDeals(['monitors']);
    expect(blockedResult).toEqual([]);
    expect(fetch403Mock).toHaveBeenCalledTimes(1);
  });

  it('extracts pageFilterId UUIDs from HTML and dynamically recovers when a hardcoded campaign UUID returns 0 items', async () => {
    const sampleHtml = `
      <script>window.__DATA__ = {"pageFilterId":"AAAAAAAA-1111-2222-3333-444444444444"};</script>
      <div data-page-filter-id="bbbbbbbb-1111-2222-3333-444444444444"></div>
      <a href="/api?pageFilterId=aaaaaaaa-1111-2222-3333-444444444444">dup</a>
    `;
    expect(extractPageFilterIdsFromHtml(sampleHtml)).toEqual([
      'aaaaaaaa-1111-2222-3333-444444444444',
      'bbbbbbbb-1111-2222-3333-444444444444',
    ]);

    const rotatedPayload = {
      data: [
        {
          products: [
            {
              productCode: '21NEW001AU',
              productName: 'ThinkPad T14 Gen 5',
              webPrice: 2799,
              finalPrice: 1999,
              url: '/p/laptops/thinkpad/t14-gen-5/21new001au',
            },
          ],
        },
      ],
    };

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('pageFilterId=69b88492-a33d-4b25-a3b5-76b80c82c3dd')) {
        // Hardcoded campaign ID expired -> returns empty list
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url === 'https://www.lenovo.com/au/en/d/deals/laptops/') {
        return new Response(
          '<script>{"pageFilterId":"11111111-2222-3333-4444-555555555555"}</script>',
          { status: 200 },
        );
      }
      if (url === 'https://www.lenovo.com/au/en/d/deals/') {
        return new Response('Forbidden', { status: 403 });
      }
      if (
        url.includes('pageFilterId=11111111-2222-3333-4444-555555555555') &&
        url.includes(encodeLenovoDlpParams('11111111-2222-3333-4444-555555555555', 1, true))
      ) {
        return new Response(JSON.stringify(rotatedPayload), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new LenovoAuAdapter();
    const deals = await adapter.fetchDeals(['computers']);

    expect(deals).toHaveLength(1);
    expect(deals[0]).toMatchObject({
      retailerId: 'lenovo',
      modelCode: '21NEW001AU',
      price: 1999,
      wasPrice: 2799,
    });
  });
});

describe('LenovoOutletAuAdapter', () => {
  it('exposes metadata and builds search URLs', () => {
    const adapter = new LenovoOutletAuAdapter();
    expect(adapter.id).toBe('lenovo-outlet');
    expect(adapter.name).toBe('Lenovo Outlet AU');
    expect(adapter.supportsCatalogue).toBe(true);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('ThinkPad X1')).toBe(
      'https://www.lenovo.com/au/outlet/en/laptops/?q=ThinkPad%20X1',
    );
  });

  it('parses outlet items, prefixes [Outlet] on titles, and supports zero-HTTP findMatch', async () => {
    const laptopsPayload = {
      data: [
        {
          products: [
            {
              productCode: '21HMX001AU',
              productName: 'ThinkPad X13 Gen 4 13.3" Laptop',
              webPrice: 2899,
              finalPrice: 1499,
              url: '/p/laptops/thinkpad/thinkpadx/21hmx001au',
              media: {
                thumbnail: {
                  imageAddress: '//p1-ofp.static.pub/medias/x13-outlet.png',
                },
              },
            },
            {
              productCode: '21F8R002AU',
              productName: 'Refurbished ThinkPad T14s Gen 4',
              webPrice: 2599,
              finalPrice: 1399,
              url: '/au/outlet/en/p/laptops/thinkpad/21f8r002au',
              media: {
                thumbnail: {
                  imageAddress: 'https://p1-ofp.static.pub/medias/t14s-refurb.png',
                },
              },
            },
          ],
        },
      ],
    };

    const expectedLaptopsPage1 = encodeLenovoDlpParams(
      'bc28bd39-77a5-4246-a506-78f998df8473',
      1,
      true,
    );
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (
        url.includes('pageFilterId=bc28bd39-77a5-4246-a506-78f998df8473') &&
        url.includes(`params=${expectedLaptopsPage1}`)
      ) {
        return new Response(JSON.stringify(laptopsPayload), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new LenovoOutletAuAdapter();
    const deals = await adapter.fetchDeals(['computers']);

    expect(deals).toHaveLength(2);
    expect(deals[0]).toEqual({
      retailerId: 'lenovo-outlet',
      retailerSku: '21HMX001AU',
      title: '[Outlet] ThinkPad X13 Gen 4 13.3" Laptop',
      brand: 'Lenovo',
      modelCode: '21HMX001AU',
      category: 'computers',
      price: 1499,
      wasPrice: 2899,
      url: 'https://www.lenovo.com/au/outlet/en/p/laptops/thinkpad/thinkpadx/21hmx001au',
      imageUrl: 'https://p1-ofp.static.pub/medias/x13-outlet.png',
      inStock: true,
    });
    // Does not double-tag titles already mentioning Refurbished or Outlet.
    expect(deals[1].title).toBe('Refurbished ThinkPad T14s Gen 4');
    expect(deals[1].url).toBe('https://www.lenovo.com/au/outlet/en/p/laptops/thinkpad/21f8r002au');

    const callCountAfterFetch = fetchMock.mock.calls.length;

    const match = await adapter.findMatch(
      makeProduct({
        brand: 'Lenovo',
        modelCode: '21HMX001AU',
        category: 'computers',
        spinePrice: 1899,
      }),
    );
    expect(match).toMatchObject({
      retailerId: 'lenovo-outlet',
      retailerName: 'Lenovo Outlet AU',
      price: 1499,
      wasPrice: 2899,
      isSearchFallback: false,
      matchConfidence: 'exact-model',
    });
    expect(fetchMock).toHaveBeenCalledTimes(callCountAfterFetch);
  });

  it('handles HTTP 403 gracefully without crashing', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('Forbidden', { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new LenovoOutletAuAdapter();
    const deals = await adapter.fetchDeals(['computers']);

    expect(deals).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
