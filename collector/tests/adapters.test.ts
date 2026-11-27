import { afterEach, describe, expect, it, vi } from 'vitest';
import { AmazonAuAdapter } from '../src/adapters/amazon.js';
import { HarveyNormanAdapter } from '../src/adapters/harveynorman.js';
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

function buildAmazonResultsHtml(cards: string[]): string {
  return `<!doctype html><html><body><div class="s-main-slot">${cards.join('\n')}</div></body></html>`;
}

function makeAmazonCard(options: {
  asin?: string;
  adHolder?: boolean;
  href: string;
  title: string;
  price?: string;
  wasPrice?: string;
}): string {
  const classes = options.adHolder ? 's-result-item AdHolder' : 's-result-item';
  const asinAttr = options.asin !== undefined ? `data-asin="${options.asin}"` : '';
  const priceHtml = options.price
    ? `<span class="a-price"><span class="a-offscreen">${options.price}</span></span>`
    : '';
  const wasPriceHtml = options.wasPrice
    ? `<span class="a-price a-text-price"><span class="a-offscreen">${options.wasPrice}</span></span>`
    : '';

  return `
    <div data-component-type="s-search-result" ${asinAttr} class="${classes}">
      <div data-cy="title-recipe">
        <a href="${options.href}"><h2><span>${options.title}</span></h2></a>
      </div>
      <div data-cy="price-recipe">
        ${priceHtml}
        ${wasPriceHtml}
      </div>
    </div>
  `;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('HarveyNormanAdapter', () => {
  it('exposes metadata and builds search URLs', () => {
    const adapter = new HarveyNormanAdapter();
    expect(adapter.id).toBe('harveynorman');
    expect(adapter.name).toBe('Harvey Norman');
    expect(adapter.supportsCatalogue).toBe(false);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('WH-1000XM5')).toBe(
      'https://www.harveynorman.com.au/catalogsearch/result/?q=WH-1000XM5',
    );
  });

  it('immediately returns a clean search-fallback StoreOffer using modelCode or title', async () => {
    const adapter = new HarveyNormanAdapter();

    const withModel = await adapter.findMatch(makeProduct());
    expect(withModel).toMatchObject({
      retailerId: 'harveynorman',
      retailerName: 'Harvey Norman',
      price: null,
      url: 'https://www.harveynorman.com.au/catalogsearch/result/?q=WH-1000XM5',
      isSearchFallback: true,
      matchConfidence: 'fallback',
    });

    const withoutModel = await adapter.findMatch(makeProduct({ modelCode: null }));
    expect(withoutModel.url).toBe(
      'https://www.harveynorman.com.au/catalogsearch/result/?q=Sony%20WH-1000XM5%20Wireless%20Noise%20Cancelling%20Headphones',
    );
    expect(withoutModel.isSearchFallback).toBe(true);
    expect(withoutModel.price).toBeNull();
  });
});

describe('AmazonAuAdapter', () => {
  it('exposes metadata and builds search URLs', () => {
    const adapter = new AmazonAuAdapter();
    expect(adapter.id).toBe('amazon');
    expect(adapter.name).toBe('Amazon AU');
    expect(adapter.supportsCatalogue).toBe(false);
    expect(adapter.supportsComparison).toBe(true);
    expect(adapter.buildSearchUrl('Sony WH-1000XM5')).toBe(
      'https://www.amazon.com.au/s?k=Sony%20WH-1000XM5',
    );
  });

  it('parses organic results, ignores sponsored/ad/insane-price items, and returns cheapest valid match', async () => {
    const html = buildAmazonResultsHtml([
      // AdHolder sponsored item - must be ignored even if cheaper
      makeAmazonCard({
        asin: 'B0SPONS001',
        adHolder: true,
        href: '/Sony-WH-1000XM5/dp/B0SPONS001/ref=sr_1_1',
        title: 'Sony WH-1000XM5 Headphones',
        price: '$350.00',
      }),
      // /sspa/click sponsored link without AdHolder - must be ignored
      makeAmazonCard({
        asin: 'B0SSPA0002',
        href: '/sspa/click?url=%2Fdp%2FB0SSPA0002',
        title: 'Sony WH-1000XM5 Headphones',
        price: '$360.00',
      }),
      // Insane accessory price (< 0.4x spinePrice) - must be ignored
      makeAmazonCard({
        asin: 'B0EARPAD03',
        href: '/WH-1000XM5-Earpads/dp/B0EARPAD03/ref=sr_1_3',
        title: 'Sony WH-1000XM5 Replacement Earpads',
        price: '$29.00',
      }),
      // Empty data-asin - must be ignored
      makeAmazonCard({
        asin: '',
        href: '/Sony-WH-1000XM5/dp/B0EMPTY004/ref=sr_1_4',
        title: 'Sony WH-1000XM5 Headphones',
        price: '$310.00',
      }),
      // Valid organic match #1
      makeAmazonCard({
        asin: 'B09ZFDYKP3',
        href: '/Sony-WH-1000XM5-Silver/dp/B09ZFDYKP3/ref=sr_1_5',
        title: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones Silver',
        price: '$395.00',
        wasPrice: '$548.00',
      }),
      // Valid organic match #2 (cheaper)
      makeAmazonCard({
        asin: 'B09ZFD9CBB',
        href: '/Sony-WH-1000XM5-Black/dp/B09ZFD9CBB/ref=sr_1_6?qid=123',
        title: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones Black',
        price: '$375.25',
        wasPrice: '$548.00',
      }),
    ]);

    const fetchMock = vi.fn().mockResolvedValue(new Response(html, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new AmazonAuAdapter();
    const offer = await adapter.findMatch(makeProduct());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://www.amazon.com.au/s?k=WH-1000XM5',
      expect.objectContaining({
        headers: expect.objectContaining({
          'Accept-Language': 'en-AU,en;q=0.9',
        }),
      }),
    );

    expect(offer).toMatchObject({
      retailerId: 'amazon',
      retailerName: 'Amazon AU',
      price: 375.25,
      wasPrice: 548,
      url: 'https://www.amazon.com.au/Sony-WH-1000XM5-Black/dp/B09ZFD9CBB',
      isSearchFallback: false,
      inStock: true,
      matchConfidence: 'exact-model',
    });
  });

  it('uses brand + first 6 words of title when modelCode is null', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(buildAmazonResultsHtml([]), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new AmazonAuAdapter();
    const product = makeProduct({
      brand: 'Apple',
      title: 'Apple iPad Air 11-inch M2 128GB Wi-Fi Space Grey Extra Words',
      modelCode: null,
    });

    const offer = await adapter.findMatch(product);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://www.amazon.com.au/s?k=Apple%20Apple%20iPad%20Air%2011-inch%20M2%20128GB',
      expect.anything(),
    );
    expect(offer.isSearchFallback).toBe(true);
    expect(offer.price).toBeNull();
    expect(offer.matchConfidence).toBe('fallback');
  });

  it('trips circuit breaker on HTTP 503/429 and skips subsequent requests', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new AmazonAuAdapter();
    const first = await adapter.findMatch(makeProduct());
    const second = await adapter.findMatch(makeProduct({ modelCode: 'G502X' }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.isSearchFallback).toBe(true);
    expect(first.price).toBeNull();
    expect(second.isSearchFallback).toBe(true);
    expect(second.url).toBe('https://www.amazon.com.au/s?k=G502X');
  });

  it('trips circuit breaker when HTML contains CAPTCHA markers', async () => {
    const captchaHtml =
      '<html><head><title>Robot Check</title></head><body><form action="/errors/validateCaptcha"></form></body></html>';
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(captchaHtml, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new AmazonAuAdapter();
    const first = await adapter.findMatch(makeProduct());
    const second = await adapter.findMatch(makeProduct({ modelCode: 'S90D' }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.isSearchFallback).toBe(true);
    expect(second.isSearchFallback).toBe(true);
  });

  it('enforces a polite ~500ms delay between consecutive requests', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(new Response(buildAmazonResultsHtml([]), { status: 200 })),
    );
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new AmazonAuAdapter();
    await adapter.findMatch(makeProduct());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const secondPromise = adapter.findMatch(makeProduct({ modelCode: 'G502X' }));
    await vi.advanceTimersByTimeAsync(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(100);
    await secondPromise;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
