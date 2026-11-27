import type { CategoryId, StoreOffer } from '../../../shared/types.js';
import { isPriceSane, scoreTitleMatch } from '../core/matcher.js';
import type {
  AdapterOptions,
  NormalizedProduct,
  RawProduct,
  RetailerAdapter,
} from './types.js';

const JBHIFI_BASE_URL = 'https://www.jbhifi.com.au';
const ALGOLIA_ENDPOINT =
  'https://vtvkm5urpx-dsn.algolia.net/1/indexes/shopify_products_families/query';
const ALGOLIA_APP_ID = 'VTVKM5URPX';
const ALGOLIA_API_KEY = '1d989f0839a992bbece9099e1b091f07';
const BASE_FILTER =
  'price > 0 AND product_published = 1 AND availability.displayProduct = 1 AND isMarketplace = 0';

const DEFAULT_MAX_PER_CATEGORY = 150;
const MAX_PAGES_PER_CATEGORY = 10;
const MAX_COMPARISON_HITS = 8;
const DEFAULT_TIMEOUT_MS = 10_000;

// Algolia does not support nested parentheses in filters; keep each entry in flat CNF.
export const CATEGORY_FILTERS: Record<CategoryId, string> = {
  tvs: 'product_type:"VISUAL" AND (category_hierarchy:"TVs LED" OR category_hierarchy:"TVs OLED")',
  computers:
    'product_type:"COMPUTERS" AND (category_hierarchy:"Laptops" OR category_hierarchy:"Desktops")',
  monitors: 'product_type:"COMPUTERS" AND category_hierarchy:"Monitors"',
  phones: 'product_type:"COMMUNICATIONS" AND category_hierarchy:"Outright phones"',
  tablets: 'product_type:"COMPUTERS" AND category_hierarchy:"Tablets"',
  headphones:
    '(product_type:"AUDIO" OR product_type:"GAMES HARDWARE") AND (category_hierarchy:"Headphones" OR category_hierarchy:"Gaming headsets") AND NOT category_hierarchy:"Headphone accessories"',
  audio:
    'product_type:"AUDIO" AND (category_hierarchy:"Speakers" OR category_hierarchy:"Soundbars" OR category_hierarchy:"Turntables" OR category_hierarchy:"Receivers" OR category_hierarchy:"Amplifiers") AND NOT category_hierarchy:"Speaker stands & accessories"',
  'keyboards-mice':
    '(product_type:"IT" OR product_type:"GAMES HARDWARE") AND (category_hierarchy:"Keyboards & mice" OR category_hierarchy:"Gaming keyboards" OR category_hierarchy:"Gaming mice") AND NOT category_hierarchy:"Gaming mouse pads"',
  cameras:
    'product_type:"CAMERAS" AND (category_hierarchy:"Mirrorless cameras" OR category_hierarchy:"Compact cameras" OR category_hierarchy:"Action video cameras" OR category_hierarchy:"Instant cameras" OR category_hierarchy:"Point & shoot cameras" OR category_hierarchy:"DSLR cameras" OR category_hierarchy:"Video cameras" OR category_hierarchy:"Drones")',
  smartwatches:
    'product_type:"Wearables & Outdoor" AND (category_hierarchy:"Smart watches" OR category_hierarchy:"Sports watches" OR category_hierarchy:"Activity trackers")',
};

interface JbHiFiAlgoliaHit {
  objectID?: unknown;
  sku?: unknown;
  title?: unknown;
  vendor?: unknown;
  price?: unknown;
  compare_at_price?: unknown;
  handle?: unknown;
  product_image?: unknown;
  pricing?: {
    displayPriceInc?: unknown;
    wasPrice?: unknown;
    displayWasPrice?: unknown;
  };
  product?: {
    model?: unknown;
    brand?: unknown;
  };
  availability?: {
    canBuyOnline?: unknown;
    overallStatus?: unknown;
  };
}

interface JbHiFiAlgoliaResponse {
  hits?: JbHiFiAlgoliaHit[];
  nbPages?: number;
}

interface ScoredCandidate {
  offer: StoreOffer;
  confidenceRank: number;
  inStock: boolean;
  price: number;
  index: number;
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
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function buildProductUrl(handle: string): string {
  if (/^https?:\/\//i.test(handle)) {
    return handle;
  }
  return `${JBHIFI_BASE_URL}/products/${handle.replace(/^\/+/, '')}`;
}

function isHitInStock(hit: JbHiFiAlgoliaHit): boolean {
  const status = nonEmptyString(hit.availability?.overallStatus)?.toLowerCase();
  if (status === 'nolongeravailable' || status === 'outofstock') {
    return false;
  }
  if (status) {
    return true;
  }
  return hit.availability?.canBuyOnline !== false;
}

function buildComparisonQueries(product: NormalizedProduct): string[] {
  const queries: string[] = [];
  const seen = new Set<string>();

  const add = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      queries.push(trimmed);
    }
  };

  if (product.modelCode) {
    add(product.modelCode);
  }

  const brand =
    product.brand && product.brand.toLowerCase() !== 'unknown' ? product.brand.trim() : '';
  const titleQuery = [brand, product.title.trim()].filter(Boolean).join(' ');
  add(titleQuery);

  return queries;
}

function buildFallbackQuery(product: NormalizedProduct): string {
  const model = product.modelCode?.trim();
  if (model) return model;
  const brand =
    product.brand && product.brand.toLowerCase() !== 'unknown' ? product.brand.trim() : '';
  return [brand, product.title.trim()].filter(Boolean).join(' ');
}

function createRequestSignal(options?: AdapterOptions): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => {
    controller.abort(new Error(`JB Hi-Fi request timed out after ${timeoutMs}ms`));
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
 * Retailer catalogue and comparison adapter backed by JB Hi-Fi's Algolia index.
 */
export class JbHiFiAdapter implements RetailerAdapter {
  readonly id = 'jbhifi' as const;
  readonly name = 'JB Hi-Fi';
  readonly supportsCatalogue = true;
  readonly supportsComparison = true;

  buildSearchUrl(query: string): string {
    return `${JBHIFI_BASE_URL}/search?query=${encodeURIComponent(query)}`;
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

    try {
      for (const category of categories) {
        if (signal.aborted) break;

        const categoryFilter = CATEGORY_FILTERS[category];
        if (!categoryFilter) continue;

        const filters = `${BASE_FILTER} AND onPromotion:true AND compare_at_price > 0 AND ${categoryFilter}`;
        const hitsPerPage = Math.min(Math.max(maxPerCategory * 2, 40), 100);
        const categoryItems: RawProduct[] = [];

        for (let page = 0; page < MAX_PAGES_PER_CATEGORY; page += 1) {
          const response = await this.queryAlgolia(
            { filters, hitsPerPage, page },
            signal,
          );
          const hits = response.hits ?? [];
          if (hits.length === 0) break;

          for (const hit of hits) {
            const raw = this.toRawProduct(hit, category);
            if (!raw) continue;
            if (seenSkus.has(raw.retailerSku)) continue;

            seenSkus.add(raw.retailerSku);
            categoryItems.push(raw);

            if (categoryItems.length >= maxPerCategory) {
              break;
            }
          }

          const totalPages = typeof response.nbPages === 'number' ? response.nbPages : 1;
          if (categoryItems.length >= maxPerCategory || page + 1 >= totalPages) {
            break;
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
    options?: AdapterOptions,
  ): Promise<StoreOffer> {
    const checkedAt = new Date().toISOString();
    const fallbackOffer: StoreOffer = {
      retailerId: this.id,
      retailerName: this.name,
      price: null,
      url: this.buildSearchUrl(buildFallbackQuery(product)),
      isSearchFallback: true,
      lastChecked: checkedAt,
      matchConfidence: 'fallback',
    };

    if (options?.signal?.aborted) {
      return fallbackOffer;
    }

    const queries = buildComparisonQueries(product);
    if (queries.length === 0) {
      return fallbackOffer;
    }

    const { signal, cleanup } = createRequestSignal(options);

    try {
      for (const query of queries) {
        const response = await this.queryAlgolia(
          {
            query,
            filters: BASE_FILTER,
            hitsPerPage: MAX_COMPARISON_HITS,
          },
          signal,
        );

        const hits = (response.hits ?? []).slice(0, MAX_COMPARISON_HITS);
        const best = this.pickBestOffer(product, hits, checkedAt);
        if (best) {
          return best;
        }
      }

      return fallbackOffer;
    } catch {
      return fallbackOffer;
    } finally {
      cleanup();
    }
  }

  private toRawProduct(hit: JbHiFiAlgoliaHit, category: CategoryId): RawProduct | null {
    const title = nonEmptyString(hit.title);
    const handle = nonEmptyString(hit.handle);
    const sku = nonEmptyString(hit.sku) ?? nonEmptyString(hit.objectID);
    const price = parsePrice(hit.price) ?? parsePrice(hit.pricing?.displayPriceInc);
    const wasPrice = parsePrice(hit.pricing?.wasPrice) ?? parsePrice(hit.compare_at_price);

    if (!title || !handle || !sku || price === null || wasPrice === null || wasPrice <= price) {
      return null;
    }

    const brand =
      nonEmptyString(hit.product?.brand) ?? nonEmptyString(hit.vendor) ?? undefined;
    const modelCode = nonEmptyString(hit.product?.model);
    const imageUrl = nonEmptyString(hit.product_image);

    return {
      retailerId: this.id,
      retailerSku: sku,
      title,
      ...(brand ? { brand } : {}),
      modelCode,
      category,
      price,
      wasPrice,
      url: buildProductUrl(handle),
      imageUrl,
      inStock: isHitInStock(hit),
    };
  }

  private pickBestOffer(
    product: NormalizedProduct,
    hits: JbHiFiAlgoliaHit[],
    checkedAt: string,
  ): StoreOffer | null {
    const candidates: ScoredCandidate[] = [];

    for (let index = 0; index < hits.length; index += 1) {
      const hit = hits[index];
      const title = nonEmptyString(hit.title);
      const handle = nonEmptyString(hit.handle);
      const price = parsePrice(hit.price) ?? parsePrice(hit.pricing?.displayPriceInc);

      if (!title || !handle || price === null) {
        continue;
      }

      if (!isPriceSane(price, product.spinePrice)) {
        continue;
      }

      const modelNumber = nonEmptyString(hit.product?.model);
      const match = scoreTitleMatch(product, title, modelNumber);
      if (!match.matched || match.confidence === 'none') {
        continue;
      }

      const wasPrice = parsePrice(hit.pricing?.wasPrice) ?? parsePrice(hit.compare_at_price);
      const inStock = isHitInStock(hit);

      candidates.push({
        offer: {
          retailerId: this.id,
          retailerName: this.name,
          price,
          ...(wasPrice !== null && wasPrice > price ? { wasPrice } : {}),
          url: buildProductUrl(handle),
          isSearchFallback: false,
          inStock,
          lastChecked: checkedAt,
          matchConfidence: match.confidence,
        },
        confidenceRank: match.confidence === 'exact-model' ? 2 : 1,
        inStock,
        price,
        index,
      });
    }

    if (candidates.length === 0) {
      return null;
    }

    candidates.sort((a, b) => {
      if (a.confidenceRank !== b.confidenceRank) {
        return b.confidenceRank - a.confidenceRank;
      }
      if (a.inStock !== b.inStock) {
        return a.inStock ? -1 : 1;
      }
      if (a.price !== b.price) {
        return a.price - b.price;
      }
      return a.index - b.index;
    });

    return candidates[0].offer;
  }

  private async queryAlgolia(
    payload: {
      query?: string;
      filters: string;
      hitsPerPage: number;
      page?: number;
    },
    signal: AbortSignal,
  ): Promise<JbHiFiAlgoliaResponse> {
    const response = await fetch(ALGOLIA_ENDPOINT, {
      method: 'POST',
      headers: {
        'X-Algolia-Application-Id': ALGOLIA_APP_ID,
        'X-Algolia-API-Key': ALGOLIA_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok) {
      throw new Error(`JB Hi-Fi Algolia HTTP ${response.status}`);
    }

    return (await response.json()) as JbHiFiAlgoliaResponse;
  }
}
