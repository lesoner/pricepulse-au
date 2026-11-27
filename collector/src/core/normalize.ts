import type { NormalizedProduct, RawProduct } from '../adapters/types.js';
import { buildProductId, extractModelCode } from './modelCode.js';

const KNOWN_BRANDS: readonly string[] = [
  'Audio-Technica',
  'Bang & Olufsen',
  'Bowers & Wilkins',
  'Western Digital',
  'TP-Link',
  'Alienware',
  'SteelSeries',
  'Sennheiser',
  'PlayStation',
  'Microsoft',
  'Fujifilm',
  'Kingston',
  'Logitech',
  'Motorola',
  'Nintendo',
  'Panasonic',
  'ViewSonic',
  'Insta360',
  'Keychron',
  'Gigabyte',
  'SanDisk',
  'Seagate',
  'Samsung',
  'Crucial',
  'Netgear',
  'Hisense',
  'Philips',
  'Corsair',
  'OnePlus',
  'Nothing',
  'Amazfit',
  'Marshall',
  'Yamaha',
  'Klipsch',
  'Ubiquiti',
  'Elgato',
  'Garmin',
  'Fitbit',
  'Google',
  'Huawei',
  'Lenovo',
  'Realme',
  'Xiaomi',
  'Belkin',
  'HyperX',
  'Kindle',
  'Sonos',
  'Apple',
  'Beats',
  'Canon',
  'Denon',
  'Epson',
  'GoPro',
  'Nikon',
  'Razer',
  'Shure',
  'Wacom',
  'Anker',
  'Eero',
  'Kobo',
  'Oppo',
  'Polk',
  'Rode',
  'Sony',
  'Xbox',
  'Acer',
  'ASUS',
  'BenQ',
  'Bose',
  'Dell',
  'Valve',
  'AOC',
  'DJI',
  'JBL',
  'MSI',
  'TCL',
  'HP',
  'LG',
  'WD',
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function inferBrand(rawBrand: string | undefined, title: string): string {
  const trimmed = rawBrand?.trim();
  if (trimmed) return trimmed;

  let earliestIndex = Infinity;
  let matchedBrand: string | null = null;

  for (const brand of KNOWN_BRANDS) {
    const regex = new RegExp(`\\b${escapeRegex(brand)}\\b`, 'i');
    const match = regex.exec(title);
    if (match && match.index < earliestIndex) {
      earliestIndex = match.index;
      matchedBrand = brand;
    }
  }

  return matchedBrand ?? 'Unknown';
}

/**
 * Normalises a raw catalogue product into a spine product, rejecting items not genuinely on sale.
 */
export function normalizeRawProduct(raw: RawProduct): NormalizedProduct | null {
  const title = raw.title?.trim();
  if (!title) return null;

  if (
    raw.wasPrice == null ||
    !Number.isFinite(raw.price) ||
    !Number.isFinite(raw.wasPrice) ||
    raw.price <= 0 ||
    raw.wasPrice <= raw.price
  ) {
    return null;
  }

  const brand = inferBrand(raw.brand, title);
  const modelCode = extractModelCode(title, raw.modelCode);
  const id = buildProductId(brand, modelCode, raw.retailerSku);

  return {
    id,
    title,
    brand,
    modelCode,
    category: raw.category,
    spineRetailerId: raw.retailerId,
    spinePrice: raw.price,
    rrp: raw.wasPrice,
    url: raw.url,
    imageUrl: raw.imageUrl,
    ...(raw.inStock !== undefined ? { inStock: raw.inStock } : {}),
  };
}
