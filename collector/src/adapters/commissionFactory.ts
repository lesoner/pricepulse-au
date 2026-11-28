import type { RetailerId, StoreOffer } from '../../../shared/types.js';
import { isPriceSane, scoreTitleMatch } from '../core/matcher.js';
import { extractModelCode, normalizeModelKey } from '../core/modelCode.js';
import type { AdapterOptions, NormalizedProduct } from './types.js';

const CF_API_BASE = 'https://api.commissionfactory.com/V1/Affiliate/DataFeeds';
const DEFAULT_TIMEOUT_MS = 25_000;

export type AffiliateRetailerId = Extract<
  RetailerId,
  'harveynorman' | 'binglee' | 'hp' | 'dell'
>;

const MERCHANT_NAME_TO_RETAILER: ReadonlyArray<{
  retailerId: AffiliateRetailerId;
  pattern: RegExp;
}> = [
  { retailerId: 'harveynorman', pattern: /harvey\s*norman/i },
  { retailerId: 'binglee', pattern: /bing\s*lee/i },
  { retailerId: 'hp', pattern: /\bhp\b|hewlett/i },
  { retailerId: 'dell', pattern: /\bdell\b|alienware/i },
];

export interface CommissionFactoryConfig {
  apiKey?: string;
  feedUrls?: Partial<Record<AffiliateRetailerId, string>>;
}

interface IndexedFeedItem {
  title: string;
  brand: string;
  modelKey: string;
  price: number;
  wasPrice: number | null;
  url: string;
  inStock: boolean;
}

interface RetailerFeedIndex {
  byModelKey: Map<string, IndexedFeedItem>;
  byBrand: Map<string, IndexedFeedItem[]>;
  totalItems: number;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parsePrice(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(/[^0-9.]/g, '');
    if (!cleaned) return null;
    const parsed = Number.parseFloat(cleaned);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function parseInStock(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value > 0;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (!lower) return true;
    if (['false', '0', 'no', 'out of stock', 'outofstock', 'unavailable'].includes(lower)) {
      return false;
    }
    return true;
  }
  return true;
}

function isAffiliateRetailerId(value: string): value is AffiliateRetailerId {
  return value === 'harveynorman' || value === 'binglee' || value === 'hp' || value === 'dell';
}

/**
 * Parses `COMMISSION_FACTORY_FEED_URLS` from either a JSON object
 * (`{"harveynorman":"https://...","binglee":"https://..."}`) or
 * comma-separated pairs (`harveynorman=https://...,binglee=https://...`).
 */
export function parseFeedUrlsEnv(raw: string | undefined): Partial<Record<AffiliateRetailerId, string>> {
  if (!raw) return {};
  const trimmed = raw.trim();
  if (!trimmed) return {};

  const result: Partial<Record<AffiliateRetailerId, string>> = {};

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      for (const [key, value] of Object.entries(parsed)) {
        const id = key.trim().toLowerCase();
        const url = nonEmptyString(value);
        if (isAffiliateRetailerId(id) && url && /^https?:\/\//i.test(url)) {
          result[id] = url;
        }
      }
      return result;
    } catch {
      return {};
    }
  }

  for (const part of trimmed.split(',')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const id = part.slice(0, eqIndex).trim().toLowerCase();
    const url = part.slice(eqIndex + 1).trim();
    if (isAffiliateRetailerId(id) && /^https?:\/\//i.test(url)) {
      result[id] = url;
    }
  }

  return result;
}

/**
 * Parses a single RFC-4180 CSV or TSV line, preserving quoted delimiters.
 */
function parseDelimitedLine(line: string, delimiter: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }

  fields.push(current.trim());
  return fields;
}

/**
 * Parses a CSV or TSV affiliate feed into generic key-value records.
 */
export function parseDelimitedFeed(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];

  const headerLine = lines[0].replace(/^\uFEFF/, '');
  const delimiter = headerLine.includes('\t') ? '\t' : ',';
  const headers = parseDelimitedLine(headerLine, delimiter).map((h) => h.trim());
  const rows: Record<string, string>[] = [];

  for (let i = 1; i < lines.length; i += 1) {
    const values = parseDelimitedLine(lines[i], delimiter);
    const row: Record<string, string> = {};
    for (let j = 0; j < headers.length; j += 1) {
      const key = headers[j];
      if (key) {
        row[key] = values[j] ?? '';
      }
    }
    rows.push(row);
  }

  return rows;
}

function getField(record: Record<string, unknown>, candidates: readonly string[]): unknown {
  for (const candidate of candidates) {
    if (record[candidate] !== undefined && record[candidate] !== null && record[candidate] !== '') {
      return record[candidate];
    }
  }
  const lowerMap = new Map<string, unknown>();
  for (const [k, v] of Object.entries(record)) {
    lowerMap.set(k.toLowerCase().replace(/[^a-z0-9]/g, ''), v);
  }
  for (const candidate of candidates) {
    const normalized = candidate.toLowerCase().replace(/[^a-z0-9]/g, '');
    const value = lowerMap.get(normalized);
    if (value !== undefined && value !== null && value !== '') {
      return value;
    }
  }
  return undefined;
}

function normalizeFeedRecord(record: Record<string, unknown>): IndexedFeedItem | null {
  const title = nonEmptyString(getField(record, ['Name', 'Title', 'ProductName', 'product_name']));
  const url = nonEmptyString(
    getField(record, ['Url', 'URL', 'Deeplink', 'ProductUrl', 'Link', 'TrackingUrl']),
  );
  if (!title || !url || !/^https?:\/\//i.test(url)) return null;

  const salePrice = parsePrice(getField(record, ['SalePrice', 'PromoPrice', 'SpecialPrice']));
  const regularPrice = parsePrice(getField(record, ['Price', 'CurrentPrice']));
  const retailPrice = parsePrice(getField(record, ['RetailPrice', 'WasPrice', 'RRP', 'ListPrice']));

  const price =
    salePrice !== null && regularPrice !== null
      ? Math.min(salePrice, regularPrice)
      : (salePrice ?? regularPrice);
  if (price === null) return null;

  const candidateWas = Math.max(regularPrice ?? 0, retailPrice ?? 0);
  const wasPrice = candidateWas > price ? candidateWas : null;

  const rawSku = nonEmptyString(getField(record, ['Sku', 'SKU', 'Code', 'MPN', 'Model', 'ModelCode']));
  const brand =
    nonEmptyString(getField(record, ['Brand', 'Manufacturer', 'Vendor'])) ?? 'Unknown';
  const extractedModel = rawSku ? extractModelCode(rawSku) ?? rawSku : extractModelCode(title);
  const modelKey = extractedModel ? normalizeModelKey(extractedModel) : '';
  const inStock = parseInStock(getField(record, ['InStock', 'Stock', 'Availability']));

  return {
    title,
    brand,
    modelKey,
    price,
    wasPrice,
    url,
    inStock,
  };
}

function extractRecordsFromPayload(text: string): Record<string, unknown>[] {
  const trimmed = text.trimStart();
  if (!trimmed) return [];

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
      }
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        const list = obj.Items ?? obj.items ?? obj.Products ?? obj.products ?? obj.data;
        if (Array.isArray(list)) {
          return list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
        }
      }
    } catch {
      return [];
    }
  }

  return parseDelimitedFeed(text);
}

/**
 * Secret-gated Commission Factory affiliate feed store.
 *
 * Preloads product feeds once per collector run (via `COMMISSION_FACTORY_FEED_URLS`
 * and/or `COMMISSION_FACTORY_API_KEY`) into an in-memory index so comparison lookups
 * for Harvey Norman, Bing Lee, HP AU, and Dell AU require zero per-product HTTP calls.
 */
export class CommissionFactoryFeedStore {
  private readonly apiKey: string;
  private readonly feedUrls: Partial<Record<AffiliateRetailerId, string>>;
  private readonly indexes = new Map<AffiliateRetailerId, RetailerFeedIndex>();

  constructor(config?: CommissionFactoryConfig) {
    this.apiKey = (config?.apiKey ?? process.env.COMMISSION_FACTORY_API_KEY ?? '').trim();
    this.feedUrls =
      config?.feedUrls ?? parseFeedUrlsEnv(process.env.COMMISSION_FACTORY_FEED_URLS);
  }

  isConfigured(): boolean {
    return this.apiKey.length > 0 || Object.keys(this.feedUrls).length > 0;
  }

  getIndexedCount(retailerId: AffiliateRetailerId): number {
    return this.indexes.get(retailerId)?.totalItems ?? 0;
  }

  async preload(options?: AdapterOptions): Promise<Partial<Record<AffiliateRetailerId, number>>> {
    if (!this.isConfigured() || options?.signal?.aborted) {
      return {};
    }

    const resolvedUrls: Partial<Record<AffiliateRetailerId, string>> = { ...this.feedUrls };

    if (this.apiKey) {
      const discovered = await this.discoverFeedsFromApi(options);
      for (const [id, url] of Object.entries(discovered) as Array<[AffiliateRetailerId, string]>) {
        if (!resolvedUrls[id]) {
          resolvedUrls[id] = url;
        }
      }
    }

    const counts: Partial<Record<AffiliateRetailerId, number>> = {};

    await Promise.all(
      (Object.entries(resolvedUrls) as Array<[AffiliateRetailerId, string]>).map(
        async ([retailerId, url]) => {
          const count = await this.loadFeedForRetailer(retailerId, url, options);
          if (count > 0) {
            counts[retailerId] = count;
          }
        },
      ),
    );

    return counts;
  }

  findMatch(
    retailerId: AffiliateRetailerId,
    retailerName: string,
    product: NormalizedProduct,
  ): StoreOffer | null {
    const index = this.indexes.get(retailerId);
    if (!index || index.totalItems === 0) return null;

    const checkedAt = new Date().toISOString();

    // 1. Exact model-code lookup (O(1))
    if (product.modelCode) {
      const modelKey = normalizeModelKey(product.modelCode);
      if (modelKey.length >= 4) {
        const hit = index.byModelKey.get(modelKey);
        if (hit && isPriceSane(hit.price, product.spinePrice)) {
          return {
            retailerId,
            retailerName,
            price: hit.price,
            ...(hit.wasPrice !== null ? { wasPrice: hit.wasPrice } : {}),
            url: hit.url,
            isSearchFallback: false,
            inStock: hit.inStock,
            lastChecked: checkedAt,
            matchConfidence: 'exact-model',
          };
        }
      }
    }

    // 2. Brand-scoped title match fallback
    const brandKey = product.brand.trim().toLowerCase();
    const candidates = brandKey ? (index.byBrand.get(brandKey) ?? []) : [];
    let bestItem: IndexedFeedItem | null = null;
    let bestConfidence: 'exact-model' | 'title-brand' | null = null;

    for (const item of candidates) {
      if (!isPriceSane(item.price, product.spinePrice)) continue;
      const match = scoreTitleMatch(product, item.title);
      if (!match.matched || match.confidence === 'none') continue;

      if (
        !bestItem ||
        (match.confidence === 'exact-model' && bestConfidence !== 'exact-model') ||
        (match.confidence === bestConfidence && item.price < bestItem.price)
      ) {
        bestItem = item;
        bestConfidence = match.confidence;
      }
    }

    if (!bestItem || !bestConfidence) return null;

    return {
      retailerId,
      retailerName,
      price: bestItem.price,
      ...(bestItem.wasPrice !== null ? { wasPrice: bestItem.wasPrice } : {}),
      url: bestItem.url,
      isSearchFallback: false,
      inStock: bestItem.inStock,
      lastChecked: checkedAt,
      matchConfidence: bestConfidence,
    };
  }

  private async fetchText(url: string, options?: AdapterOptions): Promise<string | null> {
    const controller = new AbortController();
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json, text/csv, text/plain, */*' },
        signal: controller.signal,
      });
      if (!response.ok) return null;
      return await response.text();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onAbort);
    }
  }

  private async discoverFeedsFromApi(
    options?: AdapterOptions,
  ): Promise<Partial<Record<AffiliateRetailerId, string>>> {
    const listUrl = `${CF_API_BASE}?apiKey=${encodeURIComponent(this.apiKey)}`;
    const text = await this.fetchText(listUrl, options);
    if (!text) return {};

    let feeds: unknown[];
    try {
      const parsed = JSON.parse(text) as unknown;
      feeds = Array.isArray(parsed) ? parsed : [];
    } catch {
      return {};
    }

    const discovered: Partial<Record<AffiliateRetailerId, string>> = {};
    for (const entry of feeds) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const label = [obj.MerchantName, obj.Name, obj.Merchant]
        .filter((v): v is string => typeof v === 'string')
        .join(' ');
      if (!label) continue;

      const matched = MERCHANT_NAME_TO_RETAILER.find((m) => m.pattern.test(label));
      if (!matched || discovered[matched.retailerId]) continue;

      const directUrl = nonEmptyString(obj.Url ?? obj.FeedUrl ?? obj.DownloadUrl);
      const id = obj.Id ?? obj.id;
      if (directUrl && /^https?:\/\//i.test(directUrl)) {
        discovered[matched.retailerId] = directUrl;
      } else if (typeof id === 'number' || typeof id === 'string') {
        discovered[matched.retailerId] =
          `${CF_API_BASE}/${encodeURIComponent(String(id))}?apiKey=${encodeURIComponent(this.apiKey)}`;
      }
    }

    return discovered;
  }

  private async loadFeedForRetailer(
    retailerId: AffiliateRetailerId,
    url: string,
    options?: AdapterOptions,
  ): Promise<number> {
    const text = await this.fetchText(url, options);
    if (!text) return 0;

    const records = extractRecordsFromPayload(text);
    const index: RetailerFeedIndex = {
      byModelKey: new Map(),
      byBrand: new Map(),
      totalItems: 0,
    };

    for (const record of records) {
      const item = normalizeFeedRecord(record);
      if (!item) continue;

      index.totalItems += 1;
      if (item.modelKey.length >= 4) {
        const existing = index.byModelKey.get(item.modelKey);
        if (!existing || item.price < existing.price) {
          index.byModelKey.set(item.modelKey, item);
        }
      }

      const brandKey = item.brand.trim().toLowerCase();
      if (brandKey && brandKey !== 'unknown') {
        const bucket = index.byBrand.get(brandKey);
        if (bucket) {
          bucket.push(item);
        } else {
          index.byBrand.set(brandKey, [item]);
        }
      }
    }

    if (index.totalItems > 0) {
      this.indexes.set(retailerId, index);
    }

    return index.totalItems;
  }
}
