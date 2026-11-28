import { afterEach, describe, expect, it, vi } from 'vitest';
import { CameraHouseAdapter } from '../src/adapters/camerahouse.js';
import { MobilecitiAdapter } from '../src/adapters/mobileciti.js';
import { TedsAdapter } from '../src/adapters/teds.js';
import type { NormalizedProduct } from '../src/adapters/types.js';

function makeProduct(overrides: Partial<NormalizedProduct> = {}): NormalizedProduct {
  return {
    id: 'sony-ilce7m4',
    title: 'Sony Alpha A7 IV Mirrorless Camera Body',
    brand: 'Sony',
    modelCode: 'ILCE7M4',
    category: 'cameras',
    spineRetailerId: 'jbhifi',
    spinePrice: 3299,
    rrp: 3999,
    url: 'https://www.jbhifi.com.au/products/sony-alpha-a7-iv',
    imageUrl: null,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('CameraHouseAdapter', () => {
  it('exposes expected metadata and encodes search URLs', () => {
    const adapter = new CameraHouseAdapter();
    expect(adapter.id).toBe('camerahouse');
    expect(adapter.name).toBe('Camera House');
    expect(adapter.supportsCatalogue).toBe(true);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('Sony ILCE7M4')).toBe(
      'https://www.camerahouse.com.au/search?q=Sony%20ILCE7M4',
    );
  });

  it('fetchDeals skips non-camera categories without issuing requests', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new CameraHouseAdapter();
    const deals = await adapter.fetchDeals(['tvs', 'phones']);

    expect(deals).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetchDeals filters discounts, stock, pure accessories, prefixes relative URLs, and caps per category', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        pagination: { currentPage: 1, totalPages: 1 },
        results: [
          {
            uid: 'uid-1',
            sku: 'ILCE7M4B',
            name: 'Sony Alpha A7 IV Mirrorless Camera Body',
            brand: 'Sony',
            price: '3199.00',
            msrp: '3999.00',
            url: '/sony-alpha-a7-iv-body',
            thumbnailImageUrl: 'https://cdn.camerahouse.com.au/a7iv-thumb.jpg',
            ss_in_stock: '1',
          },
          {
            uid: 'uid-2',
            sku: 'BAG-100',
            name: 'Lowepro ProTactic Camera Backpack',
            brand: 'Lowepro',
            price: '199.00',
            msrp: '299.00',
            url: '/lowepro-backpack',
            ss_in_stock: '1',
          },
          {
            uid: 'uid-3',
            sku: 'FULL-1',
            name: 'Canon EOS R6 Mark II Mirrorless Camera',
            brand: 'Canon',
            price: '3499.00',
            msrp: '3499.00',
            url: '/canon-r6-ii',
            ss_in_stock: '1',
          },
          {
            uid: 'uid-4',
            sku: 'OOS-1',
            name: 'Nikon Z6 III Mirrorless Camera',
            brand: 'Nikon',
            price: '3399.00',
            msrp: '4299.00',
            url: '/nikon-z6-iii',
            ss_in_stock: '0',
          },
          {
            uid: 'uid-5',
            name: 'DJI Mini 4 Pro Drone Fly More Combo',
            brand: 'DJI',
            price: 1299,
            msrp: 1699,
            url: 'https://www.camerahouse.com.au/dji-mini-4-pro',
            imageUrl: 'https://cdn.camerahouse.com.au/mini4.jpg',
            ss_in_stock: '1',
          },
          {
            uid: 'uid-6',
            sku: 'CAP-1',
            name: 'Fujifilm X-T5 Mirrorless Camera',
            brand: 'Fujifilm',
            price: '2399.00',
            msrp: '2899.00',
            url: '/fujifilm-xt5',
            ss_in_stock: '1',
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new CameraHouseAdapter();
    const deals = await adapter.fetchDeals(['cameras'], { maxPerCategory: 2 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestedUrl = String(fetchMock.mock.calls[0]?.[0]);
    expect(requestedUrl).toContain('v35wwc.a.searchspring.io/api/search/search.json');
    expect(requestedUrl).toContain('filter.ss_filter_sale=Show%20Only%20Sale%20Items');
    expect(requestedUrl).toContain('filter.ss_in_stock=1');

    expect(deals).toHaveLength(2);
    expect(deals[0]).toEqual({
      retailerId: 'camerahouse',
      retailerSku: 'ILCE7M4B',
      title: 'Sony Alpha A7 IV Mirrorless Camera Body',
      brand: 'Sony',
      modelCode: 'ILCE7M4B',
      category: 'cameras',
      price: 3199,
      wasPrice: 3999,
      url: 'https://www.camerahouse.com.au/sony-alpha-a7-iv-body',
      imageUrl: 'https://cdn.camerahouse.com.au/a7iv-thumb.jpg',
      inStock: true,
    });
    expect(deals[1]).toEqual({
      retailerId: 'camerahouse',
      retailerSku: 'uid-5',
      title: 'DJI Mini 4 Pro Drone Fly More Combo',
      brand: 'DJI',
      modelCode: null,
      category: 'cameras',
      price: 1299,
      wasPrice: 1699,
      url: 'https://www.camerahouse.com.au/dji-mini-4-pro',
      imageUrl: 'https://cdn.camerahouse.com.au/mini4.jpg',
      inStock: true,
    });
  });

  it('findMatch matches exact model, rejects insane prices, and falls back on error with circuit breaker', async () => {
    const fetchMock = vi
      .fn()
      // Exact-model match query (rejects insane price, picks valid match)
      .mockResolvedValueOnce(
        jsonResponse({
          results: [
            {
              sku: 'ILCE7M4',
              name: 'Sony Alpha A7 IV Mirrorless Camera Body',
              price: '99.00', // < 0.4 * 3299 -> rejected by isPriceSane
              url: '/insane-price-a7iv',
              ss_in_stock: '1',
            },
            {
              sku: 'ILCE7M4',
              name: 'Sony Alpha A7 IV Mirrorless Camera Body',
              price: '3149.00',
              msrp: '3999.00',
              url: '/sony-a7-iv-body',
              ss_in_stock: '1',
            },
          ],
        }),
      )
      // Title-brand fallback: modelCode query returns empty, brand+title returns match
      .mockResolvedValueOnce(jsonResponse({ results: [] }))
      .mockResolvedValueOnce(
        jsonResponse({
          results: [
            {
              sku: 'ALT-SKU',
              name: 'Sony Alpha A7 IV Mirrorless Camera Body AU',
              price: '3249.00',
              url: '/sony-a7-iv-au',
              ss_in_stock: '1',
            },
          ],
        }),
      );

    vi.stubGlobal('fetch', fetchMock);
    const adapter = new CameraHouseAdapter();

    const exact = await adapter.findMatch(makeProduct());
    expect(exact).toMatchObject({
      retailerId: 'camerahouse',
      retailerName: 'Camera House',
      price: 3149,
      wasPrice: 3999,
      url: 'https://www.camerahouse.com.au/sony-a7-iv-body',
      isSearchFallback: false,
      inStock: true,
      matchConfidence: 'exact-model',
    });

    const titleMatch = await adapter.findMatch(
      makeProduct({ modelCode: 'ZZZ-NOTFOUND' }),
    );
    expect(titleMatch).toMatchObject({
      price: 3249,
      isSearchFallback: false,
      matchConfidence: 'title-brand',
    });

    // Trigger 5 consecutive errors to trip circuit breaker
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(jsonResponse({}, 503));

    for (let i = 0; i < 5; i += 1) {
      const fallback = await adapter.findMatch(makeProduct());
      expect(fallback.isSearchFallback).toBe(true);
      expect(fallback.price).toBeNull();
      expect(fallback.matchConfidence).toBe('fallback');
    }
    expect(adapter.isCircuitOpen).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(5);

    // 6th call should short-circuit without calling fetch
    const tripped = await adapter.findMatch(makeProduct());
    expect(tripped.isSearchFallback).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});

describe('TedsAdapter', () => {
  it('exposes expected metadata and encodes search URLs', () => {
    const adapter = new TedsAdapter();
    expect(adapter.id).toBe('teds');
    expect(adapter.name).toBe("Ted's Cameras");
    expect(adapter.supportsCatalogue).toBe(true);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('Canon EOS R50')).toBe(
      'https://www.teds.com.au/search?q=Canon%20EOS%20R50',
    );
  });

  it('fetchDeals skips non-camera categories without issuing requests', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new TedsAdapter();
    expect(await adapter.fetchDeals(['headphones', 'monitors'])).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetchDeals queries Shopify Storefront GraphQL, filters discounted available variants, and caps at maxPerCategory', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        data: {
          collection: {
            products: {
              edges: [
                {
                  node: {
                    id: 'gid://shopify/Product/1',
                    title: 'Canon EOS R50 Mirrorless Camera Body',
                    handle: 'canon-eos-r50-body',
                    vendor: 'Canon',
                    availableForSale: true,
                    featuredImage: { url: 'https://cdn.shopify.com/r50.jpg' },
                    variants: {
                      edges: [
                        {
                          node: {
                            id: 'gid://shopify/ProductVariant/11',
                            sku: 'EOSR50BODY',
                            availableForSale: true,
                            price: { amount: '949.00' },
                            compareAtPrice: { amount: '1199.00' },
                          },
                        },
                      ],
                    },
                  },
                },
                {
                  node: {
                    id: 'gid://shopify/Product/2',
                    title: 'Full Price Camera',
                    handle: 'full-price-cam',
                    vendor: 'Sony',
                    availableForSale: true,
                    variants: {
                      edges: [
                        {
                          node: {
                            id: 'gid://shopify/ProductVariant/22',
                            sku: 'FULLCAM',
                            availableForSale: true,
                            price: { amount: '1500.00' },
                            compareAtPrice: { amount: '1500.00' },
                          },
                        },
                      ],
                    },
                  },
                },
                {
                  node: {
                    id: 'gid://shopify/Product/3',
                    title: 'Sold Out Discounted Camera',
                    handle: 'sold-out-cam',
                    vendor: 'Nikon',
                    availableForSale: true,
                    variants: {
                      edges: [
                        {
                          node: {
                            id: 'gid://shopify/ProductVariant/33',
                            sku: 'OOSCAM',
                            availableForSale: false,
                            price: { amount: '999.00' },
                            compareAtPrice: { amount: '1499.00' },
                          },
                        },
                      ],
                    },
                  },
                },
              ],
            },
          },
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new TedsAdapter();
    const deals = await adapter.fetchDeals(['cameras'], { maxPerCategory: 1 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://www.teds.com.au/api/2025-01/graphql.json');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      'X-Shopify-Storefront-Access-Token': 'a90568d7431f57149dc39b595ad57953',
    });

    expect(deals).toEqual([
      {
        retailerId: 'teds',
        retailerSku: 'EOSR50BODY',
        title: 'Canon EOS R50 Mirrorless Camera Body',
        brand: 'Canon',
        modelCode: 'EOSR50BODY',
        category: 'cameras',
        price: 949,
        wasPrice: 1199,
        url: 'https://www.teds.com.au/products/canon-eos-r50-body',
        imageUrl: 'https://cdn.shopify.com/r50.jpg',
        inStock: true,
      },
    ]);
  });

  it('findMatch scores Storefront search hits, rejects insane prices, and trips circuit breaker after 5 errors', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            search: {
              edges: [
                {
                  node: {
                    id: 'gid://shopify/Product/10',
                    title: 'Sony Alpha A7 IV Mirrorless Camera Body',
                    handle: 'sony-a7-iv-insane',
                    vendor: 'Sony',
                    availableForSale: true,
                    variants: {
                      edges: [
                        {
                          node: {
                            sku: 'ILCE7M4',
                            availableForSale: true,
                            price: { amount: '120.00' }, // rejected by isPriceSane
                            compareAtPrice: null,
                          },
                        },
                      ],
                    },
                  },
                },
                {
                  node: {
                    id: 'gid://shopify/Product/11',
                    title: 'Sony Alpha A7 IV Mirrorless Camera Body',
                    handle: 'sony-a7-iv',
                    vendor: 'Sony',
                    availableForSale: true,
                    variants: {
                      edges: [
                        {
                          node: {
                            sku: 'ILCE7M4',
                            availableForSale: true,
                            price: { amount: '3189.00' },
                            compareAtPrice: { amount: '3899.00' },
                          },
                        },
                      ],
                    },
                  },
                },
              ],
            },
          },
        }),
      );

    vi.stubGlobal('fetch', fetchMock);
    const adapter = new TedsAdapter();

    const offer = await adapter.findMatch(makeProduct());
    expect(offer).toMatchObject({
      retailerId: 'teds',
      retailerName: "Ted's Cameras",
      price: 3189,
      wasPrice: 3899,
      url: 'https://www.teds.com.au/products/sony-a7-iv',
      isSearchFallback: false,
      inStock: true,
      matchConfidence: 'exact-model',
    });

    fetchMock.mockReset();
    fetchMock.mockRejectedValue(new Error('Network error'));

    for (let i = 0; i < 5; i += 1) {
      const fallback = await adapter.findMatch(makeProduct());
      expect(fallback.isSearchFallback).toBe(true);
      expect(fallback.price).toBeNull();
    }
    expect(adapter.isCircuitOpen).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(5);

    await adapter.findMatch(makeProduct());
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});

describe('MobilecitiAdapter', () => {
  it('exposes expected metadata and encodes search URLs', () => {
    const adapter = new MobilecitiAdapter();
    expect(adapter.id).toBe('mobileciti');
    expect(adapter.name).toBe('Mobileciti');
    expect(adapter.supportsCatalogue).toBe(true);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('SM-S928BZKCATS')).toBe(
      'https://www.mobileciti.com.au/catalogsearch/result/?q=SM-S928BZKCATS',
    );
  });

  it('fetchDeals filters invalid prices, non-discounts, gift vouchers, and unrequested categories', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          totalItems: 5,
          items: [
            {
              product_id: '101',
              product_code: 'SM-S928BZK',
              title: 'Samsung Galaxy S24 Ultra 256GB Titanium Black',
              brand: 'Samsung',
              price: '1699.00',
              list_price: '2199.00',
              link: 'https://www.mobileciti.com.au/samsung-galaxy-s24-ultra',
              image_link: 'https://www.mobileciti.com.au/media/s24u.jpg',
              quantity: '5',
              categories: ['Mobile Phones', 'Samsung'],
            },
            {
              product_id: '102',
              product_code: 'GIFT-100',
              title: 'Mobileciti $100 Gift Voucher',
              price: '90.00',
              list_price: '100.00',
              link: 'https://www.mobileciti.com.au/gift-voucher',
              quantity: '10',
              categories: ['Gift Vouchers'],
            },
            {
              product_id: '103',
              product_code: 'NO-DISC',
              title: 'Apple iPhone 16 128GB',
              price: '1399.00',
              list_price: '1399.00',
              link: 'https://www.mobileciti.com.au/iphone-16',
              quantity: '3',
              categories: ['Mobile Phones'],
            },
            {
              product_id: '104',
              product_code: 'WH1000XM5B',
              title: 'Sony WH-1000XM5 Wireless Headphones',
              price: '429.00',
              list_price: '649.00',
              link: 'https://www.mobileciti.com.au/sony-wh1000xm5',
              quantity: '4',
              categories: ['Headphones'],
            },
            {
              product_id: '105',
              product_code: 'OOS-TAB',
              title: 'Apple iPad Air 11 M2 128GB',
              price: '899.00',
              list_price: '999.00',
              link: 'https://www.mobileciti.com.au/ipad-air',
              quantity: '0',
              categories: ['Tablets'],
            },
          ],
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new MobilecitiAdapter();
    // Request only 'phones' — headphones, gift vouchers, full-price, and OOS must be filtered out
    const deals = await adapter.fetchDeals(['phones'], { maxPerCategory: 10 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestedUrl = String(fetchMock.mock.calls[0]?.[0]);
    expect(requestedUrl).toContain('searchserverapi1.com/getresults');
    expect(requestedUrl).toContain('api_key=1g0D4j2w1a');
    expect(requestedUrl).toContain('sortBy=max_discount');
    expect(requestedUrl).toContain('restrictBy[quantity]=1|');

    expect(deals).toEqual([
      {
        retailerId: 'mobileciti',
        retailerSku: 'SM-S928BZK',
        title: 'Samsung Galaxy S24 Ultra 256GB Titanium Black',
        brand: 'Samsung',
        modelCode: 'SM-S928BZK',
        category: 'phones',
        price: 1699,
        wasPrice: 2199,
        url: 'https://www.mobileciti.com.au/samsung-galaxy-s24-ultra',
        imageUrl: 'https://www.mobileciti.com.au/media/s24u.jpg',
        inStock: true,
      },
    ]);
  });

  it('findMatch matches exact model, rejects insane prices, and opens circuit breaker after 5 failures', async () => {
    const phoneProduct = makeProduct({
      id: 'samsung-sms928bzk',
      title: 'Samsung Galaxy S24 Ultra 256GB Titanium Black',
      brand: 'Samsung',
      modelCode: 'SM-S928BZK',
      category: 'phones',
      spinePrice: 1799,
      rrp: 2199,
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            {
              product_id: '201',
              product_code: 'SM-S928BZK',
              title: 'Samsung Galaxy S24 Ultra 256GB Titanium Black',
              price: '49.00', // < 0.4 * 1799 -> rejected by isPriceSane
              list_price: '2199.00',
              link: 'https://www.mobileciti.com.au/insane',
              quantity: '2',
            },
            {
              product_id: '202',
              product_code: 'SM-S928BZK',
              title: 'Samsung Galaxy S24 Ultra 256GB Titanium Black',
              price: '1699.00',
              list_price: '2199.00',
              link: 'https://www.mobileciti.com.au/samsung-galaxy-s24-ultra',
              quantity: '3',
            },
          ],
        }),
      );

    vi.stubGlobal('fetch', fetchMock);
    const adapter = new MobilecitiAdapter();

    const offer = await adapter.findMatch(phoneProduct);
    expect(offer).toMatchObject({
      retailerId: 'mobileciti',
      retailerName: 'Mobileciti',
      price: 1699,
      wasPrice: 2199,
      url: 'https://www.mobileciti.com.au/samsung-galaxy-s24-ultra',
      isSearchFallback: false,
      inStock: true,
      matchConfidence: 'exact-model',
    });

    fetchMock.mockReset();
    fetchMock.mockResolvedValue(jsonResponse({}, 500));

    for (let i = 0; i < 5; i += 1) {
      const fallback = await adapter.findMatch(phoneProduct);
      expect(fallback.isSearchFallback).toBe(true);
      expect(fallback.price).toBeNull();
    }
    expect(adapter.isCircuitOpen).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(5);

    await adapter.findMatch(phoneProduct);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});
