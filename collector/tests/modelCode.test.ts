import { describe, it, expect } from 'vitest';
import {
  buildProductId,
  extractModelCode,
  normalizeModelKey,
} from '../src/core/modelCode.js';
import { normalizeRawProduct } from '../src/core/normalize.js';
import type { RawProduct } from '../src/adapters/types.js';

describe('normalizeModelKey', () => {
  it('strips non-alphanumeric characters and uppercases', () => {
    expect(normalizeModelKey('wh-1000xm5')).toBe('WH1000XM5');
    expect(normalizeModelKey('MX Master 3S')).toBe('MXMASTER3S');
    expect(normalizeModelKey('sm-s928b')).toBe('SMS928B');
    expect(normalizeModelKey('QC-ULTRA')).toBe('QCULTRA');
  });
});

describe('extractModelCode', () => {
  it('normalises explicit model codes while preserving readable uppercase', () => {
    expect(extractModelCode('Sony Headphones', ' wh-1000xm5 ')).toBe('WH-1000XM5');
    expect(extractModelCode('Logitech Mouse', 'mx  master 3s')).toBe('MX MASTER 3S');
  });

  it('falls back to title extraction when explicit model is null, blank, or N/A', () => {
    expect(extractModelCode('Sony WH-1000XM5 Wireless Headphones', null)).toBe('WH-1000XM5');
    expect(extractModelCode('Sony WH1000XM5 Wireless Headphones', '   ')).toBe('WH1000XM5');
    expect(extractModelCode('Logitech G502X Gaming Mouse', 'N/A')).toBe('G502X');
  });

  it('extracts common electronics model numbers from titles', () => {
    expect(extractModelCode('LG 65" C4 4K OLED Evo AI Smart TV OLED65C4PSA')).toBe('OLED65C4PSA');
    expect(extractModelCode('Samsung 65" S90D OLED 4K Smart TV (QA65S90DAWXXY)')).toBe('QA65S90DAWXXY');
    expect(extractModelCode('Logitech MX Master 3S Wireless Mouse Graphite')).toBe('MX MASTER 3S');
    expect(extractModelCode('Apple AirPods Max A2836 Silver')).toBe('A2836');
    expect(extractModelCode('Sony WF-1000XM5 True Wireless Earbuds')).toBe('WF-1000XM5');
    expect(extractModelCode('Bose QuietComfort Ultra Headphones QC-ULTRA')).toBe('QC-ULTRA');
    expect(extractModelCode('ASUS Dual GeForce RTX4070 12GB OC')).toBe('RTX4070');
    expect(extractModelCode('Samsung Odyssey OLED G8 32" Monitor LS32DG802SEXXY')).toBe('LS32DG802SEXXY');
    expect(extractModelCode('Sony Alpha 7 IV Mirrorless Camera ILCE7M4')).toBe('ILCE7M4');
    expect(extractModelCode('Samsung Galaxy S24 Ultra 512GB SM-S928B')).toBe('SM-S928B');
  });

  it('rejects false positives like years, capacities, screen sizes, specs, and generic words', () => {
    expect(extractModelCode('LG 65" 4K OLED Smart TV 2024')).toBeNull();
    expect(extractModelCode('Samsung 27IN 120HZ QLED Gaming Monitor 2025')).toBeNull();
    expect(extractModelCode('Apple MacBook Air 16GB 512GB 2026 WIFI 5G')).toBeNull();
    expect(extractModelCode('Generic 8K USB HDMI Soundbar 1TB 256GB 2.1CH')).toBeNull();
  });
});

describe('buildProductId', () => {
  it('builds deterministic lowercase filename-safe slugs', () => {
    expect(buildProductId('Sony', 'WH-1000XM5', 'SKU123')).toBe('sony-wh1000xm5');
    expect(buildProductId('Sony', 'WH1000XM5', 'SKU999')).toBe('sony-wh1000xm5');
    expect(buildProductId('LG', null, 'JB-65C4_AU')).toBe('lg-jb-65c4-au');
  });

  it('caps IDs at 80 characters without trailing hyphens', () => {
    const longSku = 'a'.repeat(100);
    const id = buildProductId('Samsung Electronics Australia', null, longSku);
    expect(id.length).toBeLessThanOrEqual(80);
    expect(id.endsWith('-')).toBe(false);
    expect(/^[a-z0-9-]+$/.test(id)).toBe(true);
  });
});

describe('normalizeRawProduct', () => {
  const baseRaw: RawProduct = {
    retailerId: 'jbhifi',
    retailerSku: '667890',
    title: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones (Black)',
    category: 'headphones',
    price: 449,
    wasPrice: 649,
    url: 'https://www.jbhifi.com.au/products/sony-wh-1000xm5',
    imageUrl: 'https://www.jbhifi.com.au/images/wh1000xm5.jpg',
    inStock: true,
  };

  it('rejects items not genuinely on sale', () => {
    expect(normalizeRawProduct({ ...baseRaw, wasPrice: null })).toBeNull();
    expect(normalizeRawProduct({ ...baseRaw, wasPrice: 449 })).toBeNull();
    expect(normalizeRawProduct({ ...baseRaw, wasPrice: 399 })).toBeNull();
    expect(normalizeRawProduct({ ...baseRaw, price: 0 })).toBeNull();
    expect(normalizeRawProduct({ ...baseRaw, price: -10 })).toBeNull();
  });

  it('infers brand from title when raw.brand is absent and extracts model + id', () => {
    const normalized = normalizeRawProduct(baseRaw);
    expect(normalized).not.toBeNull();
    expect(normalized?.brand).toBe('Sony');
    expect(normalized?.modelCode).toBe('WH-1000XM5');
    expect(normalized?.id).toBe('sony-wh1000xm5');
    expect(normalized?.spinePrice).toBe(449);
    expect(normalized?.rrp).toBe(649);
  });

  it('prefers explicit raw.brand and picks the earliest known brand in title', () => {
    const explicit = normalizeRawProduct({ ...baseRaw, brand: 'Sony AU' });
    expect(explicit?.brand).toBe('Sony AU');

    const multiBrand = normalizeRawProduct({
      ...baseRaw,
      title: 'Logitech Combo Touch Keyboard for Apple iPad Pro',
      retailerSku: 'LOGI-123',
    });
    expect(multiBrand?.brand).toBe('Logitech');
  });
});
