import type { CategoryId, StoreOffer } from '../../../shared/types.js';
import { isPriceSane } from '../core/matcher.js';
import { normalizeModelKey } from '../core/modelCode.js';
import type {
  AdapterOptions,
  NormalizedProduct,
  RawProduct,
  RetailerAdapter,
} from './types.js';

const SAMSUNG_BASE_URL = 'https://www.samsung.com';
const SAMSUNG_FINDER_ENDPOINT =
  'https://searchapi.samsung.com/v6/front/b2c/product/finder/global';
const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const DEFAULT_MAX_PER_CATEGORY = 150;
const DEFAULT_TIMEOUT_MS = 10_000;
const PAGE_SIZE = 60;
const CIRCUIT_BREAKER_THRESHOLD = 3;

export const SAMSUNG_CATEGORY_TYPE_CODES: Partial<Record<CategoryId, readonly string[]>> = {
  phones: ['01010000'],
  tablets: ['01020000'],
  smartwatches: ['01030000'],
  headphones: ['01040000'],
  tvs: ['04010000', '04020000'],
  audio: ['05010000', '05020000'],
  monitors: ['07010000'],
};

interface SamsungModelEntry {
  modelCode?: unknown;
  displayName?: unknown;
  fmyMarketingName?: unknown;
  modelName?: unknown;
  price?: unknown;
  promotionPrice?: unknown;
  pdpUrl?: unknown;
  thumbUrl?: unknown;
  stockStatusText?: unknown;
}

interface SamsungProductEntry {
  fmyMarketingName?: unknown;
  modelList?: SamsungModelEntry[];
}

interface SamsungFinderResponse {
  response?: {
    resultData?: {
      productList?: SamsungProductEntry[];
    };
  };
  resultData?: {
    productList?: SamsungProductEntry[];
  };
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

function resolveSamsungUrl(pdpUrl: string | null, fallbackUrl: string): string {
  if (!pdpUrl) return fallbackUrl;
  if (/^https?:\/\//i.test(pdpUrl)) return pdpUrl;
  if (pdpUrl.startsWith('/')) return `${SAMSUNG_BASE_URL}${pdpUrl}`;
  return `${SAMSUNG_BASE_URL}/${pdpUrl}`;
}

function resolveSamsungImageUrl(thumbUrl: string | null): string | null {
  if (!thumbUrl) return null;
  if (thumbUrl.startsWith('//')) return `https:${thumbUrl}`;
  if (thumbUrl.startsWith('/')) return `${SAMSUNG_BASE_URL}${thumbUrl}`;
  if (/^https?:\/\//i.test(thumbUrl)) return thumbUrl;
  return null;
}

function createRequestSignal(options?: AdapterOptions): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => {
    controller.abort(new Error(`Samsung AU request timed out after ${timeoutMs}ms`));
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

/**
 * Direct Samsung AU manufacturer store adapter.
 *
 * `fetchDeals` populates an in-memory catalogue cache across all priced models
 * (both discounted and full-price) so `findMatch` can resolve direct Samsung
 * AU offers without issuing extra HTTP requests.
 */
export class SamsungAuAdapter implements RetailerAdapter {
  readonly id = 'samsung' as const;
  readonly name = 'Samsung AU';
  readonly supportsCatalogue = true;
  readonly supportsComparison = true;

  private readonly catalogByModelKey = new Map<string, StoreOffer>();

  buildSearchUrl(query: string): string {
    return `${SAMSUNG_BASE_URL}/au/search/?searchvalue=${encodeURIComponent(query)}`;
  }

  async fetchDeals(
    categories: CategoryId[],
    options?: AdapterOptions,
  ): Promise<RawProduct[]> {
    const maxPerCategory = options?.maxPerCategory ?? DEFAULT_MAX_PER_CATEGORY;
    if (categories.length === 0 || maxPerCategory <= 0 || options?.signal?.aborted) {
      return [];
    }

    const { signal, cleanup } = createRequestSignal(options);
    const seenSkus = new Set<string>();
    const results: RawProduct[] = [];
    let consecutiveBlocked = 0;
    let circuitTripped = false;

    try {
      for (const category of categories) {
        if (signal.aborted || circuitTripped) break;

        const typeCodes = SAMSUNG_CATEGORY_TYPE_CODES[category];
        if (!typeCodes || typeCodes.length === 0) continue;

        const categoryItems: RawProduct[] = [];

        for (const typeCode of typeCodes) {
          if (signal.aborted || circuitTripped) break;

          const payload = await this.fetchTypeCode(typeCode, signal);
          if (payload.blocked) {
            consecutiveBlocked += 1;
            if (consecutiveBlocked >= CIRCUIT_BREAKER_THRESHOLD) {
              circuitTripped = true;
            }
            continue;
          }

          if (!payload.data) {
            continue;
          }

          consecutiveBlocked = 0;
          const checkedAt = new Date().toISOString();
          const products =
            payload.data.response?.resultData?.productList ??
            payload.data.resultData?.productList ??
            [];

          for (const product of products) {
            const models = product.modelList ?? [];
            for (const model of models) {
              const modelCode = nonEmptyString(model.modelCode);
              if (!modelCode) continue;

              const rrp = parsePrice(model.price);
              const promoPrice = parsePrice(model.promotionPrice);
              const currentPrice = promoPrice ?? rrp;
              if (currentPrice === null) continue;

              const title =
                nonEmptyString(model.displayName) ??
                nonEmptyString(model.fmyMarketingName) ??
                nonEmptyString(model.modelName) ??
                nonEmptyString(product.fmyMarketingName) ??
                modelCode;
              const url = resolveSamsungUrl(
                nonEmptyString(model.pdpUrl),
                this.buildSearchUrl(modelCode),
              );
              const imageUrl = resolveSamsungImageUrl(nonEmptyString(model.thumbUrl));
              const inStock = !String(model.stockStatusText ?? '')
                .toLowerCase()
                .includes('out of stock');
              const isDiscounted = promoPrice !== null && rrp !== null && rrp > promoPrice;

              const modelKey = normalizeModelKey(modelCode);
              if (modelKey) {
                const offer: StoreOffer = {
                  retailerId: this.id,
                  retailerName: this.name,
                  price: currentPrice,
                  ...(isDiscounted ? { wasPrice: rrp } : {}),
                  url,
                  isSearchFallback: false,
                  inStock,
                  lastChecked: checkedAt,
                  matchConfidence: 'exact-model',
                };
                this.cacheOffer(modelKey, offer);
              }

              if (promoPrice === null || rrp === null || rrp <= promoPrice) continue;
              if (categoryItems.length >= maxPerCategory) continue;
              if (seenSkus.has(modelCode)) continue;

              seenSkus.add(modelCode);
              categoryItems.push({
                retailerId: this.id,
                retailerSku: modelCode,
                title,
                brand: 'Samsung',
                modelCode,
                category,
                price: promoPrice,
                wasPrice: rrp,
                url,
                imageUrl,
                inStock,
              });
            }
          }
        }

        results.push(...categoryItems);
      }

      return results;
    } finally {
      cleanup();
    }
  }

  async findMatch(
    product: NormalizedProduct,
    _options?: AdapterOptions,
  ): Promise<StoreOffer> {
    const checkedAt = new Date().toISOString();
    const fallbackOffer: StoreOffer = {
      retailerId: this.id,
      retailerName: this.name,
      price: null,
      url: this.buildSearchUrl(product.modelCode || product.title),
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
    const isKnownNonSamsung = brand.length > 0 && brand !== 'unknown' && brand !== 'samsung';
    if (isKnownNonSamsung && modelKey.length < 7) {
      return fallbackOffer;
    }

    const cached = this.catalogByModelKey.get(modelKey);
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

  private cacheOffer(modelKey: string, offer: StoreOffer): void {
    const existing = this.catalogByModelKey.get(modelKey);
    if (!existing) {
      this.catalogByModelKey.set(modelKey, offer);
      return;
    }
    const existingInStock = existing.inStock !== false;
    const nextInStock = offer.inStock !== false;
    if (nextInStock && !existingInStock) {
      this.catalogByModelKey.set(modelKey, offer);
      return;
    }
    if (
      nextInStock === existingInStock &&
      offer.price !== null &&
      existing.price !== null &&
      offer.price < existing.price
    ) {
      this.catalogByModelKey.set(modelKey, offer);
    }
  }

  private async fetchTypeCode(
    typeCode: string,
    signal: AbortSignal,
  ): Promise<{ data: SamsungFinderResponse | null; blocked: boolean }> {
    const params = new URLSearchParams({
      type: typeCode,
      siteCode: 'au',
      start: '1',
      num: String(PAGE_SIZE),
      sort: 'recommended',
      onlyFilterInfoYN: 'N',
      keySummaryYN: 'Y',
    });

    try {
      const response = await fetch(`${SAMSUNG_FINDER_ENDPOINT}?${params.toString()}`, {
        method: 'GET',
        headers: {
          Origin: SAMSUNG_BASE_URL,
          Referer: `${SAMSUNG_BASE_URL}/au/`,
          'User-Agent': CHROME_USER_AGENT,
          Accept: 'application/json, text/plain, */*',
        },
        signal,
      });

      if (response.status === 403 || response.status >= 500) {
        return { data: null, blocked: true };
      }

      if (!response.ok) {
        return { data: null, blocked: false };
      }

      const text = await response.text();
      if (!text || text.trimStart().startsWith('<')) {
        return { data: null, blocked: true };
      }

      return { data: JSON.parse(text) as SamsungFinderResponse, blocked: false };
    } catch {
      return { data: null, blocked: false };
    }
  }
}
