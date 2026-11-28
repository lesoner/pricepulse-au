import { afterEach, describe, expect, it, vi } from 'vitest';
import { AmazonAuAdapter, buildPaApiSignedHeaders } from '../src/adapters/amazon.js';
import {
  CommissionFactoryFeedStore,
  parseDelimitedFeed,
  parseFeedUrlsEnv,
} from '../src/adapters/commissionFactory.js';
import { BingLeeAdapter } from '../src/adapters/searchFallbacks.js';
import type { NormalizedProduct } from '../src/adapters/types.js';

function makeProduct(overrides: Partial<NormalizedProduct> = {}): NormalizedProduct {
  return {
    id: 'sony-wh1000xm5',
    title: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones',
    brand: 'Sony',
    modelCode: 'WH1000XM5',
    category: 'headphones',
    spineRetailerId: 'jbhifi',
    spinePrice: 449,
    rrp: 649,
    url: 'https://www.jbhifi.com.au/products/sony-wh1000xm5',
    imageUrl: null,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AmazonAuAdapter (PA-API 5.0)', () => {
  it('generates valid AWS SigV4 headers for Australia PA-API 5.0', () => {
    const headers = buildPaApiSignedHeaders(
      '{"Keywords":"WH1000XM5"}',
      {
        accessKey: 'AKIAEXAMPLE',
        secretKey: 'secret-example-key',
        partnerTag: 'pricepulse-22',
      },
      new Date('2026-11-28T00:00:00.000Z'),
    );

    expect(headers.Host).toBe('webservices.amazon.com.au');
    expect(headers['X-Amz-Date']).toBe('20261128T000000Z');
    expect(headers['X-Amz-Target']).toBe(
      'com.amazon.paapi5.v1.ProductAdvertisingAPIv1.SearchItems',
    );
    expect(headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/20261128\/us-west-2\/ProductAdvertisingAPI\/aws4_request, SignedHeaders=content-encoding;content-type;host;x-amz-date;x-amz-target, Signature=[0-9a-f]{64}$/,
    );
  });

  it('uses PA-API 5.0 SearchItems when credentials are supplied and trips breaker on 429', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          SearchResult: {
            Items: [
              {
                ASIN: 'B09XS7JWHH',
                DetailPageURL: 'https://www.amazon.com.au/dp/B09XS7JWHH?tag=pricepulse-22',
                ItemInfo: {
                  Title: { DisplayValue: 'Sony WH-1000XM5 Wireless Headphones Black' },
                  ManufactureInfo: {
                    ItemPartNumber: { DisplayValue: 'WH-1000XM5' },
                  },
                },
                Offers: {
                  Listings: [
                    {
                      Price: { Amount: 429 },
                      SavingBasis: { Amount: 649 },
                      Availability: { Type: 'Now' },
                    },
                  ],
                },
              },
            ],
          },
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new AmazonAuAdapter({
      accessKey: 'AKIAEXAMPLE',
      secretKey: 'secret-example-key',
      partnerTag: 'pricepulse-22',
    });

    expect(adapter.isPaApiEnabled).toBe(true);
    expect(adapter.buildSearchUrl('WH1000XM5')).toBe(
      'https://www.amazon.com.au/s?k=WH1000XM5&tag=pricepulse-22',
    );

    const offer = await adapter.findMatch(makeProduct());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://webservices.amazon.com.au/paapi5/searchitems');
    expect(offer).toMatchObject({
      retailerId: 'amazon',
      price: 429,
      wasPrice: 649,
      url: 'https://www.amazon.com.au/dp/B09XS7JWHH?tag=pricepulse-22',
      isSearchFallback: false,
      inStock: true,
      matchConfidence: 'exact-model',
    });

    // 429 opens the circuit breaker so subsequent requests skip HTTP completely
    fetchMock.mockResolvedValueOnce(new Response('Too Many Requests', { status: 429 }));
    const throttled = await adapter.findMatch(makeProduct());
    expect(throttled.isSearchFallback).toBe(true);
    expect(throttled.price).toBeNull();

    const afterBreaker = await adapter.findMatch(makeProduct());
    expect(afterBreaker.isSearchFallback).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('CommissionFactoryFeedStore', () => {
  it('parses JSON and key=value feed URL maps and delimited CSV feeds', () => {
    expect(
      parseFeedUrlsEnv(
        '{"harveynorman":"https://example.com/hn.json","binglee":"https://example.com/bl.csv"}',
      ),
    ).toEqual({
      harveynorman: 'https://example.com/hn.json',
      binglee: 'https://example.com/bl.csv',
    });

    expect(
      parseFeedUrlsEnv('harveynorman=https://example.com/hn.csv,hp=https://example.com/hp.json'),
    ).toEqual({
      harveynorman: 'https://example.com/hn.csv',
      hp: 'https://example.com/hp.json',
    });

    const rows = parseDelimitedFeed(
      'SKU,Name,Brand,Price,WasPrice,Url\nWH1000XM5,"Sony WH-1000XM5, Black",Sony,439,649,https://www.binglee.com.au/sony-xm5',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].Name).toBe('Sony WH-1000XM5, Black');
  });

  it('preloads JSON and CSV feeds and resolves exact-model and title-brand offers with price sanity', async () => {
    const csvFeed = [
      'SKU,Name,Brand,SalePrice,RetailPrice,Deeplink,InStock',
      'WH1000XM5B,Sony WH-1000XM5 Wireless Noise Cancelling Headphones,Sony,435,649,https://t.cfjump.com/binglee-xm5,true',
      'CHEAPCASE,Sony WH-1000XM5 Replacement Ear Pad,Sony,19,29,https://t.cfjump.com/binglee-pad,true',
    ].join('\n');

    const jsonFeed = {
      Items: [
        {
          Sku: 'WH1000XM5',
          Name: 'Sony WH-1000XM5 Wireless Headphones',
          Brand: 'Sony',
          Price: 448,
          RetailPrice: 649,
          Url: 'https://t.cfjump.com/hn-xm5',
          InStock: true,
        },
      ],
    };

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === 'https://feeds.example.com/binglee.csv') {
        return new Response(csvFeed, { status: 200 });
      }
      if (url === 'https://feeds.example.com/hn.json') {
        return new Response(JSON.stringify(jsonFeed), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = new CommissionFactoryFeedStore({
      feedUrls: {
        binglee: 'https://feeds.example.com/binglee.csv',
        harveynorman: 'https://feeds.example.com/hn.json',
      },
    });

    expect(store.isConfigured()).toBe(true);
    const counts = await store.preload();
    expect(counts).toEqual({ binglee: 2, harveynorman: 1 });

    const hnOffer = store.findMatch('harveynorman', 'Harvey Norman', makeProduct());
    expect(hnOffer).toMatchObject({
      retailerId: 'harveynorman',
      price: 448,
      wasPrice: 649,
      url: 'https://t.cfjump.com/hn-xm5',
      isSearchFallback: false,
      matchConfidence: 'exact-model',
    });

    // Title-brand fallback match on Bing Lee (SKU had trailing B, so title-brand catches it, while $19 ear pad fails price sanity)
    const blOffer = store.findMatch('binglee', 'Bing Lee', makeProduct());
    expect(blOffer).toMatchObject({
      retailerId: 'binglee',
      price: 435,
      wasPrice: 649,
      url: 'https://t.cfjump.com/binglee-xm5',
      isSearchFallback: false,
    });
  });

  it('discovers merchant feeds via Commission Factory API key when provided', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/V1/Affiliate/DataFeeds?apiKey=cf-test-key')) {
        return new Response(
          JSON.stringify([
            { Id: 99, MerchantName: 'Bing Lee Australia' },
            { Id: 100, MerchantName: 'Unrelated Fashion Store' },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/V1/Affiliate/DataFeeds/99?apiKey=cf-test-key')) {
        return new Response(
          JSON.stringify({
            Items: [
              {
                Sku: 'WH1000XM5',
                Name: 'Sony WH-1000XM5 Wireless Headphones',
                Brand: 'Sony',
                Price: 439,
                RetailPrice: 649,
                Url: 'https://t.cfjump.com/binglee-api-xm5',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = new CommissionFactoryFeedStore({ apiKey: 'cf-test-key', feedUrls: {} });
    const counts = await store.preload();
    expect(counts).toEqual({ binglee: 1 });

    const match = store.findMatch('binglee', 'Bing Lee', makeProduct());
    expect(match?.price).toBe(439);
    expect(match?.url).toBe('https://t.cfjump.com/binglee-api-xm5');
  });
});

describe('BingLeeAdapter', () => {
  it('exposes metadata and builds search URLs', async () => {
    const adapter = new BingLeeAdapter();
    expect(adapter.id).toBe('binglee');
    expect(adapter.name).toBe('Bing Lee');
    expect(adapter.buildSearchUrl('OLED65C4PSA')).toBe(
      'https://www.binglee.com.au/search?q=OLED65C4PSA',
    );
    const offer = await adapter.findMatch(makeProduct());
    expect(offer.isSearchFallback).toBe(true);
    expect(offer.price).toBeNull();
  });
});
