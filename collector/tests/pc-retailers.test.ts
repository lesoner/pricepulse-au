import { afterEach, describe, expect, it, vi } from 'vitest';
import { MwaveAdapter } from '../src/adapters/mwave.js';
import { PcCaseGearAdapter } from '../src/adapters/pccasegear.js';
import { PleAdapter } from '../src/adapters/ple.js';
import type { NormalizedProduct } from '../src/adapters/types.js';

function makeProduct(overrides: Partial<NormalizedProduct> = {}): NormalizedProduct {
  return {
    id: 'lg-27gs95qe-b',
    title: 'LG UltraGear 27GS95QE-B 27" OLED Gaming Monitor',
    brand: 'LG',
    modelCode: '27GS95QE-B',
    category: 'monitors',
    spineRetailerId: 'jbhifi',
    spinePrice: 1199,
    rrp: 1599,
    url: 'https://www.jbhifi.com.au/products/lg-ultragear-27gs95qe-b',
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

describe('PleAdapter', () => {
  it('exposes expected metadata and encodes search URLs', () => {
    const adapter = new PleAdapter();
    expect(adapter.id).toBe('ple');
    expect(adapter.name).toBe('PLE Computers');
    expect(adapter.supportsCatalogue).toBe(true);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('LG 27GS95QE-B')).toBe(
      'https://www.ple.com.au/Search/LG%2027GS95QE-B',
    );
  });

  it('fetchDeals filters discounted items, maps categories, excludes pure PC components, and paginates', async () => {
    const fillerMonitors = Array.from({ length: 60 }, (_, index) => ({
      InventoryItemId: 2000 + index,
      ItemCode: `MON-${index}`,
      ItemDescription: `Dell UltraSharp Monitor ${index}`,
      ManufacturerModel: `U2723-${index}`,
      CustomerPriceIncTax: 500,
      RetailPriceIncTax: 550,
      RRPPriceIncTax: 500, // Not discounted, keeps pagination realistic without filling cap
      ItemUrl: `/Products/MON-${index}`,
      PrimaryImageId: 10 + index,
      InStock: true,
      Categories: [{ CategoryName: 'Monitors' }],
    }));

    const pageOne = [
      {
        InventoryItemId: 101,
        ItemCode: 'PLE-MON-1',
        ItemDescription: 'LG UltraGear 27GS95QE-B 27" OLED Gaming Monitor',
        ManufacturerModel: '27GS95QE-B',
        ManufacturerName: 'LG',
        CustomerPriceIncTax: null,
        RetailPriceIncTax: 1149,
        RRPPriceIncTax: 1599,
        ItemUrl: '/Products/101/lg-ultragear-27gs95qe-b',
        PrimaryImageId: 555,
        InStock: true,
        Categories: [{ CategoryName: 'Gaming Monitors' }],
      },
      {
        InventoryItemId: 102,
        ItemCode: 'PLE-CPU-1',
        ItemDescription: 'AMD Ryzen 7 7800X3D Processor',
        ManufacturerModel: '100-100000910WOF',
        CustomerPriceIncTax: 599,
        RRPPriceIncTax: 729,
        ItemUrl: '/Products/102/ryzen-7-7800x3d',
        PrimaryImageId: 556,
        InStock: true,
        Categories: [{ CategoryName: 'CPUs / Processors' }],
      },
      {
        InventoryItemId: 103,
        ItemCode: 'PLE-PSU-1',
        ItemDescription: 'Corsair RM850e 850W Power Supply',
        ManufacturerModel: 'CP-9020263-AU',
        CustomerPriceIncTax: 159,
        RRPPriceIncTax: 199,
        ItemUrl: '/Products/103/corsair-rm850e',
        InStock: true,
        Categories: ['Power Supplies'],
      },
      ...fillerMonitors.slice(0, 57),
    ];

    const pageTwo = [
      {
        InventoryItemId: 104,
        ItemCode: '',
        ItemDescription: 'Logitech G Pro X Superlight 2 Wireless Gaming Mouse',
        ManufacturerModel: '910-006631',
        CustomerPriceIncTax: 219,
        RetailPriceIncTax: 249,
        RRPPriceIncTax: 299,
        ItemUrl: 'https://www.ple.com.au/Products/104/logitech-g-pro-x-superlight-2',
        PrimaryImageId: 0,
        InStock: false,
        Categories: ['Gaming Mice'],
      },
      {
        InventoryItemId: 105,
        ItemCode: 'PLE-MON-2',
        ItemDescription: 'ASUS ROG Swift PG27AQDM Monitor',
        ManufacturerModel: 'PG27AQDM',
        CustomerPriceIncTax: 1099,
        RRPPriceIncTax: 1499,
        ItemUrl: '/Products/105/pg27aqdm',
        PrimaryImageId: 777,
        InStock: true,
        Categories: ['Monitors'],
      },
    ];

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ Items: pageOne }))
      .mockResolvedValueOnce(jsonResponse({ Items: pageTwo }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PleAdapter();
    const deals = await adapter.fetchDeals(['monitors', 'keyboards-mice'], {
      maxPerCategory: 1,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    const secondBody = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string);
    expect(firstBody).toEqual({
      OnlyWebsiteSpotlight: true,
      Skip: 0,
      MaximumNumberOfItems: 60,
      ReturnCategories: true,
    });
    expect(secondBody.Skip).toBe(60);

    expect(deals).toHaveLength(2);
    expect(deals[0]).toEqual({
      retailerId: 'ple',
      retailerSku: 'PLE-MON-1',
      title: 'LG UltraGear 27GS95QE-B 27" OLED Gaming Monitor',
      brand: 'LG',
      modelCode: '27GS95QE-B',
      category: 'monitors',
      price: 1149,
      wasPrice: 1599,
      url: 'https://www.ple.com.au/Products/101/lg-ultragear-27gs95qe-b',
      imageUrl: 'https://plecom.imgix.net/iil-555-101.jpg',
      inStock: true,
    });
    expect(deals[1]).toEqual({
      retailerId: 'ple',
      retailerSku: '104',
      title: 'Logitech G Pro X Superlight 2 Wireless Gaming Mouse',
      modelCode: '910-006631',
      category: 'keyboards-mice',
      price: 219,
      wasPrice: 299,
      url: 'https://www.ple.com.au/Products/104/logitech-g-pro-x-superlight-2',
      imageUrl: null,
      inStock: false,
    });
  });

  it('findMatch returns exact-model match via ManufacturerModel', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        Items: [
          {
            InventoryItemId: 501,
            ItemCode: '659001',
            ItemDescription: 'LG 27GS95QE-B UltraGear 27" OLED Gaming Monitor',
            ManufacturerModel: '27GS95QE-B',
            CustomerPriceIncTax: 1149,
            RRPPriceIncTax: 1599,
            ItemUrl: '/Products/659001/lg-27gs95qe-b',
            InStock: true,
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PleAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body).toEqual({
      SearchString: '27GS95QE-B',
      Skip: 0,
      MaximumNumberOfItems: 8,
    });
    expect(offer).toMatchObject({
      retailerId: 'ple',
      retailerName: 'PLE Computers',
      price: 1149,
      wasPrice: 1599,
      url: 'https://www.ple.com.au/Products/659001/lg-27gs95qe-b',
      isSearchFallback: false,
      inStock: true,
      matchConfidence: 'exact-model',
    });
  });

  it('findMatch opens circuit breaker after 5 consecutive failures and resets on HTTP 200', async () => {
    const fetchMock = vi
      .fn()
      // 4 failures then 1 HTTP 200 -> should reset counter
      .mockResolvedValueOnce(new Response('Error', { status: 500 }))
      .mockResolvedValueOnce(new Response('Error', { status: 500 }))
      .mockResolvedValueOnce(new Response('Error', { status: 500 }))
      .mockResolvedValueOnce(new Response('Error', { status: 500 }))
      .mockResolvedValueOnce(jsonResponse({ Items: [] }))
      .mockResolvedValueOnce(jsonResponse({ Items: [] }))
      // Now 5 consecutive failures -> opens circuit breaker
      .mockResolvedValueOnce(new Response('Error', { status: 502 }))
      .mockResolvedValueOnce(new Response('Error', { status: 502 }))
      .mockResolvedValueOnce(new Response('Error', { status: 502 }))
      .mockResolvedValueOnce(new Response('Error', { status: 502 }))
      .mockResolvedValueOnce(new Response('Error', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PleAdapter();
    const product = makeProduct();

    for (let i = 0; i < 4; i += 1) {
      const offer = await adapter.findMatch(product);
      expect(offer.isSearchFallback).toBe(true);
    }

    // 5th call hits HTTP 200 (2 queries with empty Items), resetting consecutiveFailures to 0.
    const emptyOffer = await adapter.findMatch(product);
    expect(emptyOffer.isSearchFallback).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(6);

    // 5 consecutive failures now trip the circuit breaker.
    for (let i = 0; i < 5; i += 1) {
      const offer = await adapter.findMatch(product);
      expect(offer.isSearchFallback).toBe(true);
    }
    expect(fetchMock).toHaveBeenCalledTimes(11);

    // 6th call after 5 consecutive failures must short-circuit without calling fetch.
    const trippedOffer = await adapter.findMatch(product);
    expect(trippedOffer).toMatchObject({
      retailerId: 'ple',
      price: null,
      isSearchFallback: true,
      matchConfidence: 'fallback',
    });
    expect(fetchMock).toHaveBeenCalledTimes(11);
  });
});

describe('MwaveAdapter', () => {
  it('exposes expected metadata and encodes search URLs', () => {
    const adapter = new MwaveAdapter();
    expect(adapter.id).toBe('mwave');
    expect(adapter.name).toBe('Mwave');
    expect(adapter.supportsCatalogue).toBe(true);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('Sony WH-1000XM5')).toBe(
      'https://www.mwave.com.au/search?q=Sony%20WH-1000XM5',
    );
  });

  it('fetchDeals filters to availableForSale items with compareAtPrice > price', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        data: {
          products: {
            edges: [
              {
                node: {
                  id: 'gid://shopify/Product/1',
                  title: 'LG UltraGear 27GS95QE-B 27" OLED Gaming Monitor',
                  vendor: 'LG',
                  handle: 'lg-ultragear-27gs95qe-b',
                  onlineStoreUrl: null,
                  availableForSale: true,
                  featuredImage: { url: 'https://cdn.mwave.com.au/lg.jpg' },
                  variants: {
                    edges: [
                      {
                        node: {
                          id: 'gid://shopify/ProductVariant/11',
                          sku: '27GS95QE-B',
                          availableForSale: true,
                          price: { amount: '1129.00' },
                          compareAtPrice: { amount: '1599.00' },
                        },
                      },
                    ],
                  },
                },
              },
              {
                node: {
                  id: 'gid://shopify/Product/2',
                  title: 'Full Price Monitor',
                  vendor: 'Dell',
                  handle: 'dell-full-price',
                  availableForSale: true,
                  variants: {
                    edges: [
                      {
                        node: {
                          sku: 'DELL-1',
                          availableForSale: true,
                          price: { amount: '599.00' },
                          compareAtPrice: { amount: '599.00' },
                        },
                      },
                    ],
                  },
                },
              },
              {
                node: {
                  id: 'gid://shopify/Product/3',
                  title: 'Out Of Stock Discounted Monitor',
                  vendor: 'ASUS',
                  handle: 'asus-oos',
                  availableForSale: false,
                  variants: {
                    edges: [
                      {
                        node: {
                          sku: 'ASUS-OOS',
                          availableForSale: false,
                          price: { amount: '799.00' },
                          compareAtPrice: { amount: '999.00' },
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

    const adapter = new MwaveAdapter();
    const deals = await adapter.fetchDeals(['monitors']);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://www.mwave.com.au/api/2025-01/graphql.json');
    expect((init as RequestInit).headers).toMatchObject({
      'X-Shopify-Storefront-Access-Token': 'aca259b1028942204ed8e0ce93b82c39',
      'Content-Type': 'application/json',
    });

    expect(deals).toEqual([
      {
        retailerId: 'mwave',
        retailerSku: '27GS95QE-B',
        title: 'LG UltraGear 27GS95QE-B 27" OLED Gaming Monitor',
        brand: 'LG',
        modelCode: '27GS95QE-B',
        category: 'monitors',
        price: 1129,
        wasPrice: 1599,
        url: 'https://www.mwave.com.au/products/lg-ultragear-27gs95qe-b',
        imageUrl: 'https://cdn.mwave.com.au/lg.jpg',
        inStock: true,
      },
    ]);
  });

  it('findMatch matches via Storefront search and falls back on error', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            search: {
              edges: [
                {
                  node: {
                    id: 'gid://shopify/Product/1',
                    title: 'LG UltraGear 27" OLED Gaming Monitor',
                    vendor: 'LG',
                    handle: 'lg-27gs95qe-b',
                    onlineStoreUrl: 'https://www.mwave.com.au/product/lg-27gs95qe-b',
                    availableForSale: true,
                    variants: {
                      edges: [
                        {
                          node: {
                            sku: '27GS95QE-B',
                            availableForSale: true,
                            price: { amount: '1129.00' },
                            compareAtPrice: { amount: '1599.00' },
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
      )
      .mockRejectedValueOnce(new Error('Network down'));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new MwaveAdapter();
    const offer = await adapter.findMatch(makeProduct());
    expect(offer).toMatchObject({
      retailerId: 'mwave',
      retailerName: 'Mwave',
      price: 1129,
      wasPrice: 1599,
      url: 'https://www.mwave.com.au/product/lg-27gs95qe-b',
      isSearchFallback: false,
      inStock: true,
      matchConfidence: 'exact-model',
    });

    const fallback = await adapter.findMatch(makeProduct());
    expect(fallback).toMatchObject({
      retailerId: 'mwave',
      retailerName: 'Mwave',
      price: null,
      url: 'https://www.mwave.com.au/search?q=27GS95QE-B',
      isSearchFallback: true,
      matchConfidence: 'fallback',
    });
  });
});

describe('PcCaseGearAdapter', () => {
  it('exposes expected metadata and encodes search URLs', () => {
    const adapter = new PcCaseGearAdapter();
    expect(adapter.id).toBe('pccasegear');
    expect(adapter.name).toBe('PCCaseGear');
    expect(adapter.supportsCatalogue).toBe(false);
    expect(adapter.supportsComparison).toBe(true);
    expect('fetchDeals' in adapter).toBe(false);
    expect(adapter.buildSearchUrl('LG 27GS95QE-B')).toBe(
      'https://www.pccasegear.com/search?query=LG%2027GS95QE-B',
    );
  });

  it('findMatch matches exact model via products_model and prefixes relative Product_URL', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        hits: [
          {
            products_name: 'LG UltraGear 27in OLED 240Hz Gaming Monitor',
            products_price: 1179,
            products_model: '27GS95QE-B',
            Product_URL: 'products/61234/lg-ultragear-27in-oled-gaming-monitor',
            indicator: { filter: 'In Stock', label: 'In Stock' },
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PcCaseGearAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://hpd3dbj2io-dsn.algolia.net/1/indexes/pccg_products/query');
    expect((init as RequestInit).headers).toMatchObject({
      'X-Algolia-Application-Id': 'HPD3DBJ2IO',
      'X-Algolia-API-Key': '9559cf1a6c7521a30ba0832ec6c38499',
    });
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      query: '27GS95QE-B',
      hitsPerPage: 8,
    });

    expect(offer).toMatchObject({
      retailerId: 'pccasegear',
      retailerName: 'PCCaseGear',
      price: 1179,
      url: 'https://www.pccasegear.com/products/61234/lg-ultragear-27in-oled-gaming-monitor',
      isSearchFallback: false,
      inStock: true,
      matchConfidence: 'exact-model',
    });
  });

  it('findMatch rejects hits failing isPriceSane and returns fallback on network error', async () => {
    const fetchMock = vi
      .fn()
      // Model query returns an absurdly cheap price (>60% below spinePrice 1199)
      .mockResolvedValueOnce(
        jsonResponse({
          hits: [
            {
              products_name: 'LG UltraGear 27GS95QE-B Monitor',
              products_price: 99,
              products_model: '27GS95QE-B',
              Product_URL: '/products/999/cheap-hit',
              indicator: { label: 'In Stock' },
            },
          ],
        }),
      )
      // Fallback brand+short-title query returns empty
      .mockResolvedValueOnce(jsonResponse({ hits: [] }))
      // Next call rejects with a network error
      .mockRejectedValueOnce(new Error('ECONNRESET'));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PcCaseGearAdapter();
    const insaneOffer = await adapter.findMatch(makeProduct());
    expect(insaneOffer).toMatchObject({
      retailerId: 'pccasegear',
      price: null,
      isSearchFallback: true,
      matchConfidence: 'fallback',
    });

    const networkErrorOffer = await adapter.findMatch(makeProduct());
    expect(networkErrorOffer).toMatchObject({
      retailerId: 'pccasegear',
      price: null,
      url: 'https://www.pccasegear.com/search?query=27GS95QE-B',
      isSearchFallback: true,
      matchConfidence: 'fallback',
    });
  });

  it('preloadCatalog indexes models in bulk and serves zero-HTTP findMatch lookups', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        hits: [
          {
            products_name: 'LG UltraGear 27in OLED 240Hz Gaming Monitor',
            products_price: 1179,
            products_model: '27GS95QE-B',
            Product_URL: '/products/61234/lg-ultragear-27in-oled',
            indicator: { filter: 'In stock', label: 'In stock' },
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PcCaseGearAdapter();
    const indexed = await adapter.preloadCatalog();
    expect(indexed).toBe(1);

    const callsAfterPreload = fetchMock.mock.calls.length;
    const offer = await adapter.findMatch(makeProduct());
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterPreload);
    expect(offer).toMatchObject({
      retailerId: 'pccasegear',
      price: 1179,
      url: 'https://www.pccasegear.com/products/61234/lg-ultragear-27in-oled',
      isSearchFallback: false,
      inStock: true,
      matchConfidence: 'exact-model',
    });
  });
});
