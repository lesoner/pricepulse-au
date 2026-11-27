import { afterEach, describe, expect, it, vi } from 'vitest';
import { BigWAdapter } from '../src/adapters/bigw.js';
import { CentreComAdapter } from '../src/adapters/centrecom.js';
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

function mockJsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('BigWAdapter', () => {
  it('exposes expected metadata and builds encoded search URLs', () => {
    const adapter = new BigWAdapter();
    expect(adapter.id).toBe('bigw');
    expect(adapter.name).toBe('Big W');
    expect(adapter.supportsCatalogue).toBe(false);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('Sony WH-1000XM5')).toBe(
      'https://www.bigw.com.au/search?text=Sony%20WH-1000XM5',
    );
  });

  it('sends expected search request, matches exact model, converts cents, and builds slugged URL', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        organic: {
          results: [
            {
              information: {
                name: 'Sony WH-1000XM5 Wireless Noise-Cancelling Headphones - Black',
                brand: 'Sony',
              },
              prices: {
                NSW: {
                  price: { cents: 39900 },
                  wasPrice: { cents: 54900 },
                },
              },
              identifiers: {
                mpn: 'WH-1000XM5',
                articleId: '990012345',
              },
              stock: true,
            },
          ],
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new BigWAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.bigw.com.au/search/v1/search');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      Accept: 'application/json',
    });
    expect(JSON.parse(init.body as string)).toEqual({
      format: '1',
      clientId: 'web',
      page: 0,
      perPage: 8,
      sort: 'relevance',
      text: 'Sony WH-1000XM5',
      state: 'NSW',
      include: {
        facets: false,
        suggestions: false,
        productAttributes: [
          'attributes.listingStatus',
          'information.name',
          'information.brand',
          'information.variants.code',
          'prices.NSW',
          'identifiers',
        ],
      },
    });

    expect(offer).toMatchObject({
      retailerId: 'bigw',
      retailerName: 'Big W',
      price: 399,
      wasPrice: 549,
      url: 'https://www.bigw.com.au/product/sony-wh-1000xm5-wireless-noise-cancelling-headphones-black/p/990012345',
      isSearchFallback: false,
      inStock: true,
      matchConfidence: 'exact-model',
    });
  });

  it('uses NAT price fallback, omits non-higher wasPrice, and marks out-of-stock when stock is false', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        organic: {
          results: [
            {
              information: { name: 'Sony WH-1000XM5 Headphones Silver' },
              prices: {
                NAT: { price: { cents: 42900 } },
                NSW: { rrp: { cents: 42900 } },
              },
              identifiers: { mpn: 'WH1000XM5S', articleId: '112233' },
              stock: false,
            },
          ],
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new BigWAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(offer.isSearchFallback).toBe(false);
    expect(offer.price).toBe(429);
    expect(offer.wasPrice).toBeUndefined();
    expect(offer.inStock).toBe(false);
  });

  it('rejects candidates failing price sanity guard and falls back to search link', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          organic: {
            results: [
              {
                information: { name: 'Sony WH-1000XM5 Headphones' },
                prices: { NSW: { price: { cents: 2900 } } },
                identifiers: { mpn: 'WH-1000XM5', articleId: '555' },
                stock: true,
              },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(mockJsonResponse({ organic: { results: [] } }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new BigWAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondQuery = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string).text;
    expect(secondQuery).toBe('Sony WH-1000XM5 Wireless Noise Cancelling Headphones');
    expect(offer).toMatchObject({
      retailerId: 'bigw',
      retailerName: 'Big W',
      price: null,
      url: 'https://www.bigw.com.au/search?text=Sony%20WH-1000XM5',
      isSearchFallback: true,
      matchConfidence: 'fallback',
    });
  });

  it('falls back to concise 6-word title query when brand + model query yields no passing hits', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          organic: {
            results: [
              {
                information: { name: 'Sony WH-1000XM5 Replacement Earpads' },
                prices: { NSW: { price: { cents: 2500 } } },
                identifiers: { mpn: 'EP-XM5', articleId: '777' },
                stock: true,
              },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        mockJsonResponse({
          organic: {
            results: [
              {
                information: { name: 'Apple iPad Air 11-inch M2 128GB Wi-Fi' },
                prices: { NSW: { price: { cents: 89900 }, rrp: { cents: 99900 } } },
                identifiers: { articleId: '888' },
                stock: true,
              },
            ],
          },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new BigWAdapter();
    const offer = await adapter.findMatch(
      makeProduct({
        title: 'Apple iPad Air 11-inch M2 128GB Wi-Fi',
        brand: 'Apple',
        modelCode: 'MUWC3X/A',
        spinePrice: 949,
        rrp: 999,
      }),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const queries = fetchMock.mock.calls.map(
      ([, init]) => JSON.parse((init as RequestInit).body as string).text,
    );
    expect(queries).toEqual([
      'Apple MUWC3X/A',
      'Apple iPad Air 11-inch M2 128GB',
    ]);
    expect(offer).toMatchObject({
      price: 899,
      wasPrice: 999,
      isSearchFallback: false,
      matchConfidence: 'title-brand',
    });
  });

  it('returns search-link fallback on HTTP error', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(mockJsonResponse({}, 500));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new BigWAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(offer.isSearchFallback).toBe(true);
    expect(offer.price).toBeNull();
    expect(offer.matchConfidence).toBe('fallback');
  });
});

describe('CentreComAdapter', () => {
  it('exposes expected metadata and builds encoded search URLs', () => {
    const adapter = new CentreComAdapter();
    expect(adapter.id).toBe('centrecom');
    expect(adapter.name).toBe('Centre Com');
    expect(adapter.supportsCatalogue).toBe(false);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('Logitech G502 X')).toBe(
      'https://www.centrecom.com.au/?q=Logitech%20G502%20X',
    );
  });

  it('sends Chrome User-Agent header, matches exact model, and parses AUD price and stock', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        p: [
          {
            name: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones - Black',
            price: 389,
            wasPrice: 549,
            seName: '/sony-wh-1000xm5-wireless-headphones-black',
            stockAvailablity: 'IN STOCK',
            stockQuantity: 4,
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new CentreComAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://computerparts.centrecom.com.au/api/search?cid=0ae1fd6a074947699fbe46df65ee5714&q=WH-1000XM5&ps=8',
    );
    expect(init.method).toBe('GET');
    expect(init.headers).toEqual(
      expect.objectContaining({
        'User-Agent': expect.stringContaining('Chrome/'),
        Accept: 'application/json',
      }),
    );

    expect(offer).toMatchObject({
      retailerId: 'centrecom',
      retailerName: 'Centre Com',
      price: 389,
      wasPrice: 549,
      url: 'https://www.centrecom.com.au/sony-wh-1000xm5-wireless-headphones-black',
      isSearchFallback: false,
      inStock: true,
      matchConfidence: 'exact-model',
    });
  });

  it('rejects insane price and falls back to concise brand + 5-word title query', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          p: [
            {
              name: 'Logitech G502 X Gaming Mouse',
              price: 25,
              wasPrice: 0,
              seName: 'logitech-g502-x-mouse',
              stockAvailablity: 'IN STOCK',
              stockQuantity: 10,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        mockJsonResponse({
          p: [
            {
              name: 'Logitech G502 X Wired Gaming Mouse Black',
              price: 99,
              wasPrice: 129,
              seName: 'logitech-g502-x-wired-gaming-mouse-black',
              stockAvailablity: 'OUT OF STOCK',
              stockQuantity: 0,
            },
          ],
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new CentreComAdapter();
    const offer = await adapter.findMatch(
      makeProduct({
        title: 'G502 X Wired Gaming Mouse Black',
        brand: 'Logitech',
        modelCode: '910-006136',
        spinePrice: 109,
        rrp: 149,
      }),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://computerparts.centrecom.com.au/api/search?cid=0ae1fd6a074947699fbe46df65ee5714&q=Logitech%20G502%20X%20Wired%20Gaming%20Mouse&ps=8',
    );
    expect(offer).toMatchObject({
      retailerId: 'centrecom',
      price: 99,
      wasPrice: 129,
      url: 'https://www.centrecom.com.au/logitech-g502-x-wired-gaming-mouse-black',
      isSearchFallback: false,
      inStock: false,
      matchConfidence: 'title-brand',
    });
  });

  it('returns search-link fallback when all candidates fail price sanity or request fails', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          p: [
            {
              name: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones',
              price: 1500,
              seName: 'sony-wh-1000xm5-overpriced',
              stockQuantity: 2,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(mockJsonResponse({}, 403));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new CentreComAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(offer).toMatchObject({
      retailerId: 'centrecom',
      retailerName: 'Centre Com',
      price: null,
      url: 'https://www.centrecom.com.au/?q=WH-1000XM5',
      isSearchFallback: true,
      matchConfidence: 'fallback',
    });
  });
});
