import type { CategoryId, RetailerId, StoreOffer } from '../../../shared/types.js';
import { isPriceSane } from '../core/matcher.js';
import { normalizeModelKey } from '../core/modelCode.js';
import type {
  AdapterOptions,
  NormalizedProduct,
  RawProduct,
  RetailerAdapter,
} from './types.js';

const LENOVO_ORIGIN = 'https://www.lenovo.com';
const LENOVO_AU_BASE_URL = 'https://www.lenovo.com/au/en';
const LENOVO_DLP_ENDPOINT =
  'https://openapi.lenovo.com/au/en/ofp/search/dlp/product/query/get/_tsc';
const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const DEFAULT_MAX_PER_CATEGORY = 150;
const DEFAULT_TIMEOUT_MS = 10_000;
const DISCOVERY_TIMEOUT_MS = 4_000;
const PAGE_SIZE = 20;

const PAGE_FILTER_ID_PATTERNS: readonly RegExp[] = [
  /["']?pageFilterId["']?\s*[:=]\s*["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["']?/gi,
  /data-page-filter-id\s*=\s*["']([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["']/gi,
  /pageFilterId(?:%22|%27)?(?:%3A|%3D)(?:%22|%27)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi,
];

/**
 * Extracts unique lowercase Lenovo `pageFilterId` UUIDs from a deals/outlet HTML page.
 */
export function extractPageFilterIdsFromHtml(html: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();

  for (const pattern of PAGE_FILTER_ID_PATTERNS) {
    pattern.lastIndex = 0;
    let match = pattern.exec(html);
    while (match !== null) {
      const uuid = match[1]?.toLowerCase();
      if (uuid && !seen.has(uuid)) {
        seen.add(uuid);
        found.push(uuid);
      }
      match = pattern.exec(html);
    }
  }

  return found;
}

/**
 * Best-effort discovery of current Lenovo `pageFilterId` UUIDs from landing page HTML.
 * Silently ignores Akamai 403s, timeouts, or network errors so DLP fallback still runs.
 */
export async function discoverLenovoFilterIds(
  urls: readonly string[],
  referer: string,
  outerSignal: AbortSignal,
): Promise<string[]> {
  const discovered: string[] = [];
  const seen = new Set<string>();

  for (const url of urls) {
    if (outerSignal.aborted) break;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
    const onOuterAbort = () => controller.abort();
    outerSignal.addEventListener('abort', onOuterAbort, { once: true });

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Referer: referer,
          'User-Agent': CHROME_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-AU,en;q=0.9',
        },
        signal: controller.signal,
      });

      if (!response.ok) continue;
      const html = await response.text();
      for (const uuid of extractPageFilterIdsFromHtml(html)) {
        if (!seen.has(uuid)) {
          seen.add(uuid);
          discovered.push(uuid);
        }
      }
    } catch {
      // Ignore HTML fetch failures; caller retains hardcoded fallback IDs.
    } finally {
      clearTimeout(timer);
      outerSignal.removeEventListener('abort', onOuterAbort);
    }
  }

  return discovered;
}

export interface LenovoCategoryFilter {
  filterIds: readonly string[];
  maxPages: number;
  discoveryUrls?: readonly string[];
}

export const LENOVO_CATEGORY_FILTERS: Partial<Record<CategoryId, LenovoCategoryFilter>> = {
  computers: {
    filterIds: ['69b88492-a33d-4b25-a3b5-76b80c82c3dd'],
    maxPages: 3,
    discoveryUrls: [
      'https://www.lenovo.com/au/en/d/deals/laptops/',
      'https://www.lenovo.com/au/en/d/deals/',
    ],
  },
  monitors: {
    filterIds: ['392ff79f-3370-467f-b5ad-9e21a3abed32'],
    maxPages: 2,
    discoveryUrls: ['https://www.lenovo.com/au/en/d/deals/monitors/'],
  },
};

export interface LenovoDlpProduct {
  productCode?: unknown;
  productName?: unknown;
  webPrice?: unknown;
  finalPrice?: unknown;
  url?: unknown;
  inStock?: unknown;
  salesStatus?: unknown;
  media?: {
    thumbnail?: {
      imageAddress?: unknown;
    };
  };
}

interface LenovoDlpGroup {
  products?: LenovoDlpProduct[];
}

interface LenovoDlpResponse {
  data?:
    | LenovoDlpGroup[]
    | LenovoDlpProduct[]
    | {
        products?: LenovoDlpProduct[];
        data?: LenovoDlpProduct[] | LenovoDlpGroup[];
      };
  products?: LenovoDlpProduct[];
}

export interface LenovoDlpCatalogConfig {
  retailerId: RetailerId;
  retailerName: string;
  apiEndpoint: string;
  referer: string;
  relativeUrlBase: string;
  categoryFilters: Partial<Record<CategoryId, LenovoCategoryFilter>>;
  catalogByModelKey: Map<string, StoreOffer>;
  buildSearchUrl: (query: string) => string;
  formatTitle?: (rawTitle: string) => string;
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
    const cleaned = value.replace(/[$,\s]/g, '');
    if (!cleaned) return null;
    const parsed = Number.parseFloat(cleaned);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

/**
 * Encodes Lenovo DLP query params (double-encoded by default as required by Lenovo's API).
 */
export function encodeLenovoDlpParams(
  pageFilterId: string,
  page: number,
  doubleEncode = true,
): string {
  const json = JSON.stringify({
    pageFilterId,
    page: String(page),
    pageSize: PAGE_SIZE,
  });
  const singleEncoded = encodeURIComponent(json);
  return doubleEncode ? encodeURIComponent(singleEncoded) : singleEncoded;
}

function resolveLenovoUrl(
  rawUrl: string | null,
  relativeUrlBase: string,
  fallbackUrl: string,
): string {
  if (!rawUrl) return fallbackUrl;
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
  if (rawUrl.startsWith('/au/')) return `${LENOVO_ORIGIN}${rawUrl}`;
  if (rawUrl.startsWith('/')) return `${relativeUrlBase}${rawUrl}`;
  return `${relativeUrlBase}/${rawUrl}`;
}

function resolveLenovoImageUrl(rawAddress: string | null): string | null {
  if (!rawAddress) return null;
  if (rawAddress.startsWith('//')) return `https:${rawAddress}`;
  if (rawAddress.startsWith('/')) return `${LENOVO_ORIGIN}${rawAddress}`;
  if (/^https?:\/\//i.test(rawAddress)) return rawAddress;
  return null;
}

function extractLenovoProducts(payload: LenovoDlpResponse): LenovoDlpProduct[] {
  const items: LenovoDlpProduct[] = [];

  const collectFromList = (list: unknown[]) => {
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const maybeGroup = entry as LenovoDlpGroup;
      if (Array.isArray(maybeGroup.products)) {
        items.push(...maybeGroup.products);
      } else {
        items.push(entry as LenovoDlpProduct);
      }
    }
  };

  if (Array.isArray(payload.data)) {
    collectFromList(payload.data);
  } else if (payload.data && typeof payload.data === 'object') {
    if (Array.isArray(payload.data.data)) {
      collectFromList(payload.data.data);
    }
    if (Array.isArray(payload.data.products)) {
      items.push(...payload.data.products);
    }
  }

  if (Array.isArray(payload.products)) {
    items.push(...payload.products);
  }

  return items;
}

function createRequestSignal(
  retailerName: string,
  options?: AdapterOptions,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => {
    controller.abort(new Error(`${retailerName} request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const externalSignal = options?.signal;
  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

async function requestLenovoPage(
  config: LenovoDlpCatalogConfig,
  pageFilterId: string,
  page: number,
  doubleEncode: boolean,
  signal: AbortSignal,
): Promise<{ ok: boolean; status: number; data: LenovoDlpResponse | null }> {
  const encodedParams = encodeLenovoDlpParams(pageFilterId, page, doubleEncode);
  const url = `${config.apiEndpoint}?pageFilterId=${encodeURIComponent(pageFilterId)}&loyalty=false&params=${encodedParams}`;

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Referer: config.referer,
        Origin: LENOVO_ORIGIN,
        'User-Agent': CHROME_USER_AGENT,
        Accept: 'application/json, text/plain, */*',
      },
      signal,
    });

    if (!response.ok) {
      return { ok: false, status: response.status, data: null };
    }

    const text = await response.text();
    if (!text || text.trimStart().startsWith('<')) {
      return { ok: false, status: response.status, data: null };
    }

    const parsed = JSON.parse(text) as LenovoDlpResponse;
    return { ok: true, status: response.status, data: parsed };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

function cacheLenovoOffer(
  catalog: Map<string, StoreOffer>,
  modelKey: string,
  offer: StoreOffer,
): void {
  const existing = catalog.get(modelKey);
  if (!existing) {
    catalog.set(modelKey, offer);
    return;
  }
  const existingInStock = existing.inStock !== false;
  const nextInStock = offer.inStock !== false;
  if (nextInStock && !existingInStock) {
    catalog.set(modelKey, offer);
    return;
  }
  if (
    nextInStock === existingInStock &&
    offer.price !== null &&
    existing.price !== null &&
    offer.price < existing.price
  ) {
    catalog.set(modelKey, offer);
  }
}

export async function fetchLenovoDlpDeals(
  config: LenovoDlpCatalogConfig,
  categories: CategoryId[],
  options?: AdapterOptions,
): Promise<RawProduct[]> {
  const maxPerCategory = options?.maxPerCategory ?? DEFAULT_MAX_PER_CATEGORY;
  if (categories.length === 0 || maxPerCategory <= 0 || options?.signal?.aborted) {
    return [];
  }

  const { signal, cleanup } = createRequestSignal(config.retailerName, options);
  const seenSkus = new Set<string>();
  const results: RawProduct[] = [];
  let blocked = false;

  try {
    for (const category of categories) {
      if (signal.aborted || blocked) break;

      const mapping = config.categoryFilters[category];
      if (!mapping || mapping.filterIds.length === 0) continue;

      const categoryItems: RawProduct[] = [];
      let rawProductsSeen = 0;

      const queryFilterIds = async (filterIds: readonly string[]) => {
        for (const filterId of filterIds) {
          if (signal.aborted || blocked || categoryItems.length >= maxPerCategory) break;

          for (let page = 1; page <= mapping.maxPages; page += 1) {
            if (signal.aborted || blocked || categoryItems.length >= maxPerCategory) break;

            let pageResult = await requestLenovoPage(config, filterId, page, true, signal);
            if (!pageResult.ok && pageResult.status === 400) {
              pageResult = await requestLenovoPage(config, filterId, page, false, signal);
            }

            if (!pageResult.ok || !pageResult.data) {
              // Stop cleanly on Akamai 403/HTML blocks or network failures.
              blocked = true;
              break;
            }

            const products = extractLenovoProducts(pageResult.data);
            if (products.length === 0) break;
            rawProductsSeen += products.length;

            const checkedAt = new Date().toISOString();

            for (const item of products) {
              const productCode = nonEmptyString(item.productCode);
              const rawTitle = nonEmptyString(item.productName);
              if (!productCode || !rawTitle) continue;

              const webPrice = parsePrice(item.webPrice);
              const finalPrice = parsePrice(item.finalPrice);
              const currentPrice = finalPrice ?? webPrice;
              if (currentPrice === null) continue;

              const title = config.formatTitle ? config.formatTitle(rawTitle) : rawTitle;
              const url = resolveLenovoUrl(
                nonEmptyString(item.url),
                config.relativeUrlBase,
                config.buildSearchUrl(productCode),
              );
              const imageUrl = resolveLenovoImageUrl(
                nonEmptyString(item.media?.thumbnail?.imageAddress),
              );
              const inStock =
                item.inStock !== false &&
                String(item.salesStatus ?? '').toUpperCase() !== 'OUT_OF_STOCK';
              const isDiscounted =
                webPrice !== null && finalPrice !== null && webPrice > finalPrice;

              const modelKey = normalizeModelKey(productCode);
              if (modelKey) {
                cacheLenovoOffer(config.catalogByModelKey, modelKey, {
                  retailerId: config.retailerId,
                  retailerName: config.retailerName,
                  price: currentPrice,
                  ...(isDiscounted ? { wasPrice: webPrice } : {}),
                  url,
                  isSearchFallback: false,
                  inStock,
                  lastChecked: checkedAt,
                  matchConfidence: 'exact-model',
                });
              }

              if (finalPrice === null || webPrice === null || webPrice <= finalPrice) continue;
              if (categoryItems.length >= maxPerCategory) continue;
              if (seenSkus.has(productCode)) continue;

              seenSkus.add(productCode);
              categoryItems.push({
                retailerId: config.retailerId,
                retailerSku: productCode,
                title,
                brand: 'Lenovo',
                modelCode: productCode,
                category,
                price: finalPrice,
                wasPrice: webPrice,
                url,
                imageUrl,
                inStock,
              });
            }
          }
        }
      };

      await queryFilterIds(mapping.filterIds);

      // If known campaign UUIDs returned 0 products (campaign rotated), discover fresh IDs from HTML.
      if (
        !blocked &&
        !signal.aborted &&
        rawProductsSeen === 0 &&
        mapping.discoveryUrls &&
        mapping.discoveryUrls.length > 0
      ) {
        const triedIds = new Set(mapping.filterIds.map((id) => id.toLowerCase()));
        const discoveredIds = (
          await discoverLenovoFilterIds(mapping.discoveryUrls, config.referer, signal)
        ).filter((id) => !triedIds.has(id));

        if (discoveredIds.length > 0) {
          await queryFilterIds(discoveredIds);
        }
      }

      results.push(...categoryItems);
    }

    return results;
  } finally {
    cleanup();
  }
}

export function lookupLenovoCachedOffer(
  config: Pick<
    LenovoDlpCatalogConfig,
    'retailerId' | 'retailerName' | 'catalogByModelKey' | 'buildSearchUrl'
  >,
  product: NormalizedProduct,
): StoreOffer {
  const checkedAt = new Date().toISOString();
  const fallbackOffer: StoreOffer = {
    retailerId: config.retailerId,
    retailerName: config.retailerName,
    price: null,
    url: config.buildSearchUrl(product.modelCode || product.title),
    isSearchFallback: true,
    lastChecked: checkedAt,
    matchConfidence: 'fallback',
  };

  if (!product.modelCode) {
    return fallbackOffer;
  }

  const modelKey = normalizeModelKey(product.modelCode);
  if (!modelKey) {
    return fallbackOffer;
  }

  const brand = product.brand.trim().toLowerCase();
  const isKnownNonLenovo = brand.length > 0 && brand !== 'unknown' && brand !== 'lenovo';
  if (isKnownNonLenovo && modelKey.length < 7) {
    return fallbackOffer;
  }

  const cached = config.catalogByModelKey.get(modelKey);
  if (!cached || cached.price === null) {
    return fallbackOffer;
  }

  if (!isPriceSane(cached.price, product.spinePrice)) {
    return fallbackOffer;
  }

  return {
    ...cached,
    lastChecked: checkedAt,
  };
}

/**
 * Direct Lenovo AU manufacturer store adapter backed by Lenovo's DLP query API.
 */
export class LenovoAuAdapter implements RetailerAdapter {
  readonly id = 'lenovo' as const;
  readonly name = 'Lenovo AU';
  readonly supportsCatalogue = true;
  readonly supportsComparison = true;

  private readonly catalogByModelKey = new Map<string, StoreOffer>();

  buildSearchUrl(query: string): string {
    return `${LENOVO_AU_BASE_URL}/search?text=${encodeURIComponent(query)}`;
  }

  async fetchDeals(
    categories: CategoryId[],
    options?: AdapterOptions,
  ): Promise<RawProduct[]> {
    return fetchLenovoDlpDeals(this.getConfig(), categories, options);
  }

  async findMatch(
    product: NormalizedProduct,
    _options?: AdapterOptions,
  ): Promise<StoreOffer> {
    return lookupLenovoCachedOffer(this.getConfig(), product);
  }

  private getConfig(): LenovoDlpCatalogConfig {
    return {
      retailerId: this.id,
      retailerName: this.name,
      apiEndpoint: LENOVO_DLP_ENDPOINT,
      referer: `${LENOVO_AU_BASE_URL}/`,
      relativeUrlBase: LENOVO_AU_BASE_URL,
      categoryFilters: LENOVO_CATEGORY_FILTERS,
      catalogByModelKey: this.catalogByModelKey,
      buildSearchUrl: (query) => this.buildSearchUrl(query),
    };
  }
}
