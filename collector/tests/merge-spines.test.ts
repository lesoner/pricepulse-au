import { describe, expect, it } from 'vitest';
import { DellAuAdapter, HpAuAdapter, UmartAdapter } from '../src/adapters/searchFallbacks.js';
import type { NormalizedProduct, RawProduct } from '../src/adapters/types.js';
import { mergeSpineBatches, type SpineBatch } from '../src/core/mergeSpines.js';

const NOW_ISO = '2026-11-28T00:00:00.000Z';

function makeRaw(overrides: Partial<RawProduct> & Pick<RawProduct, 'retailerId' | 'retailerSku' | 'title' | 'price'>): RawProduct {
  return {
    category: 'headphones',
    wasPrice: overrides.price + 100,
    url: `https://example.com/${overrides.retailerSku}`,
    imageUrl: null,
    ...overrides,
  };
}

function makeNormalized(overrides: Partial<NormalizedProduct> = {}): NormalizedProduct {
  return {
    id: 'lenovo-83d4001hau',
    title: 'Lenovo IdeaPad Pro 5 16" Laptop',
    brand: 'Lenovo',
    modelCode: '83D4001HAU',
    category: 'computers',
    spineRetailerId: 'jbhifi',
    spinePrice: 1499,
    rrp: 1999,
    url: 'https://www.jbhifi.com.au/products/lenovo-ideapad-pro-5',
    imageUrl: null,
    ...overrides,
  };
}

describe('mergeSpineBatches', () => {
  it('merges overlapping JB Hi-Fi and The Good Guys products by exact id, keeping lower spinePrice and higher rrp', () => {
    const batches: SpineBatch[] = [
      {
        retailerId: 'jbhifi',
        retailerName: 'JB Hi-Fi',
        rawProducts: [
          makeRaw({
            retailerId: 'jbhifi',
            retailerSku: 'SHARED-AIRPODS-MAX',
            title: 'Apple AirPods Max Wireless Headphones',
            brand: 'Apple',
            modelCode: null,
            price: 799,
            wasPrice: 899,
            url: 'https://www.jbhifi.com.au/products/airpods-max',
            imageUrl: null,
          }),
        ],
      },
      {
        retailerId: 'goodguys',
        retailerName: 'The Good Guys',
        rawProducts: [
          makeRaw({
            retailerId: 'goodguys',
            retailerSku: 'SHARED-AIRPODS-MAX',
            title: 'Apple AirPods Max Wireless Headphones',
            brand: 'Apple',
            modelCode: null,
            price: 749,
            wasPrice: 949,
            url: 'https://www.thegoodguys.com.au/airpods-max',
            imageUrl: 'https://cdn.thegoodguys.com.au/airpods-max.jpg',
          }),
        ],
      },
    ];

    const result = mergeSpineBatches(batches, NOW_ISO);

    expect(result.products).toHaveLength(1);
    const merged = result.products[0];
    expect(merged.id).toBe('apple-shared-airpods-max');
    expect(merged.spinePrice).toBe(749);
    expect(merged.rrp).toBe(949);
    expect(merged.imageUrl).toBe('https://cdn.thegoodguys.com.au/airpods-max.jpg');

    const offers = result.offersByProductId.get(merged.id);
    expect(offers).toHaveLength(2);
    expect(offers).toEqual([
      {
        retailerId: 'jbhifi',
        retailerName: 'JB Hi-Fi',
        price: 799,
        wasPrice: 899,
        url: 'https://www.jbhifi.com.au/products/airpods-max',
        isSearchFallback: false,
        inStock: true,
        lastChecked: NOW_ISO,
        matchConfidence: 'spine',
      },
      {
        retailerId: 'goodguys',
        retailerName: 'The Good Guys',
        price: 749,
        wasPrice: 949,
        url: 'https://www.thegoodguys.com.au/airpods-max',
        isSearchFallback: false,
        inStock: true,
        lastChecked: NOW_ISO,
        matchConfidence: 'spine',
      },
    ]);

    expect(result.uniqueAddedByRetailer).toEqual({ jbhifi: 1 });
    expect(result.mergedMatchesByRetailer).toEqual({ goodguys: 1 });
  });

  it('merges overlapping products by brand and modelCode when retailerSku differs', () => {
    const batches: SpineBatch[] = [
      {
        retailerId: 'jbhifi',
        retailerName: 'JB Hi-Fi',
        rawProducts: [
          makeRaw({
            retailerId: 'jbhifi',
            retailerSku: 'JB-712345',
            title: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones',
            brand: 'Sony',
            modelCode: 'WH-1000XM5',
            price: 429,
            wasPrice: 549,
            url: 'https://www.jbhifi.com.au/products/sony-wh-1000xm5',
          }),
        ],
      },
      {
        retailerId: 'goodguys',
        retailerName: 'The Good Guys',
        rawProducts: [
          makeRaw({
            retailerId: 'goodguys',
            retailerSku: 'TGG-998877',
            title: 'Sony Over-Ear Headphones WH1000XM5 Black',
            brand: 'Sony',
            modelCode: 'WH1000XM5',
            price: 449,
            wasPrice: 599,
            url: 'https://www.thegoodguys.com.au/sony-wh1000xm5',
          }),
        ],
      },
    ];

    const result = mergeSpineBatches(batches, NOW_ISO);

    expect(result.products).toHaveLength(1);
    const merged = result.products[0];
    expect(merged.id).toBe('sony-wh1000xm5');
    expect(merged.spinePrice).toBe(429);
    expect(merged.rrp).toBe(599);

    const offers = result.offersByProductId.get(merged.id);
    expect(offers).toHaveLength(2);
    expect(offers?.map((offer) => [offer.retailerId, offer.price, offer.matchConfidence])).toEqual([
      ['jbhifi', 429, 'spine'],
      ['goodguys', 449, 'spine'],
    ]);
    expect(result.mergedMatchesByRetailer).toEqual({ goodguys: 1 });
  });

  it('rejects bogus merges when candidate prices fail isPriceSane (>60% below or >2.5x above)', () => {
    const batches: SpineBatch[] = [
      {
        retailerId: 'jbhifi',
        retailerName: 'JB Hi-Fi',
        rawProducts: [
          makeRaw({
            retailerId: 'jbhifi',
            retailerSku: 'JB-WATCH7',
            title: 'Samsung Galaxy Watch7 44mm SM-L300',
            brand: 'Samsung',
            modelCode: 'SM-L300',
            category: 'smartwatches',
            price: 400,
            wasPrice: 549,
          }),
        ],
      },
      {
        retailerId: 'goodguys',
        retailerName: 'The Good Guys',
        rawProducts: [
          makeRaw({
            retailerId: 'goodguys',
            retailerSku: 'TGG-TOO-LOW',
            title: 'Samsung Watch Accessory SM-L300',
            brand: 'Samsung',
            modelCode: 'SM-L300',
            category: 'smartwatches',
            // 150 < 400 * 0.4 (160) -> >60% below reference
            price: 150,
            wasPrice: 249,
          }),
          makeRaw({
            retailerId: 'goodguys',
            retailerSku: 'TGG-TOO-HIGH',
            title: 'Samsung Galaxy Watch Bundle SM-L300',
            brand: 'Samsung',
            modelCode: 'SM-L300',
            category: 'smartwatches',
            // 1050 > 400 * 2.5 (1000) -> >2.5x above reference
            price: 1050,
            wasPrice: 1299,
          }),
        ],
      },
    ];

    const result = mergeSpineBatches(batches, NOW_ISO);

    expect(result.products).toHaveLength(1);
    const product = result.products[0];
    expect(product.spinePrice).toBe(400);
    expect(product.rrp).toBe(549);

    const offers = result.offersByProductId.get(product.id);
    expect(offers).toHaveLength(1);
    expect(offers?.[0].retailerId).toBe('jbhifi');
    expect(result.uniqueAddedByRetailer).toEqual({ jbhifi: 1 });
    expect(result.mergedMatchesByRetailer).toEqual({});
  });

  it('preserves unique products from secondary spines such as The Good Guys and Samsung AU', () => {
    const batches: SpineBatch[] = [
      {
        retailerId: 'jbhifi',
        retailerName: 'JB Hi-Fi',
        rawProducts: [
          makeRaw({
            retailerId: 'jbhifi',
            retailerSku: 'JB-OLED65C4',
            title: 'LG 65" C4 4K OLED evo TV OLED65C4PSA',
            brand: 'LG',
            modelCode: 'OLED65C4PSA',
            category: 'tvs',
            price: 2795,
            wasPrice: 3995,
          }),
        ],
      },
      {
        retailerId: 'goodguys',
        retailerName: 'The Good Guys',
        rawProducts: [
          makeRaw({
            retailerId: 'goodguys',
            retailerSku: 'TGG-55U7NAU',
            title: 'Hisense 55" U7N Mini-LED 4K TV 55U7NAU',
            brand: 'Hisense',
            modelCode: '55U7NAU',
            category: 'tvs',
            price: 995,
            wasPrice: 1495,
          }),
        ],
      },
      {
        retailerId: 'samsung',
        retailerName: 'Samsung AU',
        rawProducts: [
          makeRaw({
            retailerId: 'samsung',
            retailerSku: 'SM-S928B',
            title: 'Samsung Galaxy S24 Ultra 256GB SM-S928B',
            brand: 'Samsung',
            modelCode: 'SM-S928B',
            category: 'phones',
            price: 1799,
            wasPrice: 2199,
          }),
        ],
      },
    ];

    const result = mergeSpineBatches(batches, NOW_ISO);

    expect(result.products).toHaveLength(3);
    expect(result.uniqueAddedByRetailer).toEqual({
      jbhifi: 1,
      goodguys: 1,
      samsung: 1,
    });
    expect(result.mergedMatchesByRetailer).toEqual({});

    expect(result.products.map((p) => p.spineRetailerId)).toEqual([
      'jbhifi',
      'goodguys',
      'samsung',
    ]);

    for (const product of result.products) {
      const offers = result.offersByProductId.get(product.id);
      expect(offers).toHaveLength(1);
      expect(offers?.[0].retailerId).toBe(product.spineRetailerId);
      expect(offers?.[0].matchConfidence).toBe('spine');
      expect(offers?.[0].isSearchFallback).toBe(false);
    }
  });
});

describe('search-link fallback adapters', () => {
  const productWithModel = makeNormalized({
    title: 'ASUS ROG Zephyrus G16 16" OLED Laptop',
    modelCode: 'GU605MV-QR056W',
  });

  const productWithoutModel = makeNormalized({
    id: 'logitech-mx-keys-combo',
    title: 'Logitech MX Master 3S & Keys Combo',
    brand: 'Logitech',
    modelCode: null,
  });

  it('UmartAdapter returns search fallback offer with properly encoded URL', async () => {
    const adapter = new UmartAdapter();
    expect(adapter.id).toBe('umart');
    expect(adapter.name).toBe('Umart');
    expect(adapter.supportsCatalogue).toBe(false);
    expect(adapter.supportsComparison).toBe(true);

    const modelOffer = await adapter.findMatch(productWithModel);
    expect(modelOffer).toMatchObject({
      retailerId: 'umart',
      retailerName: 'Umart',
      price: null,
      isSearchFallback: true,
      matchConfidence: 'fallback',
      url: 'https://www.umart.com.au/search.php?keywords=GU605MV-QR056W',
    });
    expect(Number.isNaN(Date.parse(modelOffer.lastChecked))).toBe(false);

    const titleOffer = await adapter.findMatch(productWithoutModel);
    expect(titleOffer.url).toBe(
      'https://www.umart.com.au/search.php?keywords=Logitech%20MX%20Master%203S%20%26%20Keys%20Combo',
    );
  });

  it('HpAuAdapter returns search fallback offer with properly encoded URL', async () => {
    const adapter = new HpAuAdapter();
    expect(adapter.id).toBe('hp');
    expect(adapter.name).toBe('HP AU');
    expect(adapter.supportsCatalogue).toBe(false);
    expect(adapter.supportsComparison).toBe(true);

    const modelOffer = await adapter.findMatch(productWithModel);
    expect(modelOffer).toMatchObject({
      retailerId: 'hp',
      retailerName: 'HP AU',
      price: null,
      isSearchFallback: true,
      matchConfidence: 'fallback',
      url: 'https://www.hp.com/au-en/shop/catalogsearch/result/?q=GU605MV-QR056W',
    });
    expect(Number.isNaN(Date.parse(modelOffer.lastChecked))).toBe(false);

    const titleOffer = await adapter.findMatch(productWithoutModel);
    expect(titleOffer.url).toBe(
      'https://www.hp.com/au-en/shop/catalogsearch/result/?q=Logitech%20MX%20Master%203S%20%26%20Keys%20Combo',
    );
  });

  it('DellAuAdapter returns search fallback offer with properly encoded URL', async () => {
    const adapter = new DellAuAdapter();
    expect(adapter.id).toBe('dell');
    expect(adapter.name).toBe('Dell AU');
    expect(adapter.supportsCatalogue).toBe(false);
    expect(adapter.supportsComparison).toBe(true);

    const modelOffer = await adapter.findMatch(productWithModel);
    expect(modelOffer).toMatchObject({
      retailerId: 'dell',
      retailerName: 'Dell AU',
      price: null,
      isSearchFallback: true,
      matchConfidence: 'fallback',
      url: 'https://www.dell.com/en-au/search/GU605MV-QR056W',
    });
    expect(Number.isNaN(Date.parse(modelOffer.lastChecked))).toBe(false);

    const titleOffer = await adapter.findMatch(productWithoutModel);
    expect(titleOffer.url).toBe(
      'https://www.dell.com/en-au/search/Logitech%20MX%20Master%203S%20%26%20Keys%20Combo',
    );
  });
});
