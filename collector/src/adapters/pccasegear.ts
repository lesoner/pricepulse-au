import type { StoreOffer } from '../../../shared/types.js';
import { isPriceSane, scoreTitleMatch } from '../core/matcher.js';
import { normalizeModelKey } from '../core/modelCode.js';
import type { AdapterOptions, NormalizedProduct, RetailerAdapter } from './types.js';

const PCCG_BASE_URL = 'https://www.pccasegear.com';
const ALGOLIA_ENDPOINT =
  'https://hpd3dbj2io-dsn.algolia.net/1/indexes/pccg_products/query';
const ALGOLIA_APP_ID = 'HPD3DBJ2IO';
const ALGOLIA_API_KEY = '9559cf1a6c7521a30ba0832ec6c38499';

const MAX_COMPARISON_HITS = 8;
const PRELOAD_HITS_PER_PAGE = 100;
const PRELOAD_FACETS: readonly string[] = [
  'categories.lvl0:On Sale!',
  'categories.lvl0:Monitors',
  'categories.lvl0:Keyboards',
  'categories.lvl0:Mice',
  'categories.lvl0:Headsets',
  'categories.lvl0:Audio',
  'categories.lvl0:Laptops',
  'categories.lvl0:Systems',
];
const DEFAULT_TIMEOUT_MS = 10_000;
const CIRCUIT_BREAKER_THRESHOLD = 5;

interface PcCaseGearAlgoliaHit {
  products_name?: unknown;
  title?: unknown;
  products_price?: unknown;
  products_model?: unknown;
  Product_URL?: unknown;
  indicator?: {
    filter?: unknown;
    label?: unknown;
  } | null;
}

interface PcCaseGearAlgoliaResponse {
  hits?: PcCaseGearAlgoliaHit[];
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

function buildProductUrl(productUrl: string): string {
  if (/^https?:\/\//i.test(productUrl)) {
    return productUrl;
  }
  return `${PCCG_BASE_URL}/${productUrl.replace(/^\/+/, '')}`;
}

function buildBrandTitleQuery(product: NormalizedProduct): string {
  const shortTitle = product.title
    .trim()
    .split(/\s+/)
    .filter((token) => /[a-z0-9]/i.test(token))
    .slice(0, 5)
    .join(' ');

  const brand =
    product.brand && product.brand.toLowerCase() !== 'unknown' ? product.brand.trim() : '';

  if (!brand) return shortTitle;
  if (!shortTitle) return brand;
  if (shortTitle.toLowerCase().startsWith(brand.toLowerCase())) {
    return shortTitle;
  }
  return `${brand} ${shortTitle}`;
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

  add(product.modelCode);
  add(buildBrandTitleQuery(product));
  return queries;
}

function buildFallbackQuery(product: NormalizedProduct): string {
  return product.modelCode?.trim() || buildBrandTitleQuery(product) || product.title.trim();
}

function createRequestSignal(options?: AdapterOptions): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => {
    controller.abort(new Error(`PCCaseGear request timed out after ${timeoutMs}ms`));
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
 * Retailer comparison adapter backed by PCCaseGear's Algolia product index.
 */
export class PcCaseGearAdapter implements RetailerAdapter {
  readonly id = 'pccasegear' as const;
  readonly name = 'PCCaseGear';
  readonly supportsCatalogue = false;
  readonly supportsComparison = true;

  private consecutiveFailures = 0;
  private readonly catalogByModelKey = new Map<string, StoreOffer>();
  private catalogPreloaded = false;

  buildSearchUrl(query: string): string {
    return `${PCCG_BASE_URL}/search?query=${encodeURIComponent(query)}`;
  }

  /**
   * Bulk-loads PCCaseGear's consumer tech categories into memory in ~10 requests
   * to stay well below Algolia's per-IP rate limit (429) during comparison.
   */
  async preloadCatalog(options?: AdapterOptions): Promise<number> {
    if (options?.signal?.aborted) {
      return 0;
    }

    const { signal, cleanup } = createRequestSignal({
      ...options,
      timeoutMs: options?.timeoutMs ?? 20_000,
    });
    const checkedAt = new Date().toISOString();

    try {
      for (const facetFilter of PRELOAD_FACETS) {
        if (signal.aborted || this.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
          break;
        }
        try {
          const response = await this.queryAlgolia(
            {
              query: '',
              hitsPerPage: PRELOAD_HITS_PER_PAGE,
              facetFilters: [facetFilter],
            },
            signal,
            options?.signal,
          );
          const hits = Array.isArray(response.hits) ? response.hits : [];
          for (const hit of hits) {
            this.indexHit(hit, checkedAt);
          }
        } catch {
          // Continue through remaining facets unless circuit breaker trips.
        }
      }
      this.catalogPreloaded = true;
      return this.catalogByModelKey.size;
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

    if (this.catalogPreloaded) {
      const modelKey = product.modelCode ? normalizeModelKey(product.modelCode) : '';
      if (!modelKey) return fallbackOffer;
      const cached = this.catalogByModelKey.get(modelKey);
      if (cached && cached.price !== null && isPriceSane(cached.price, product.spinePrice)) {
        return cached;
      }
      return fallbackOffer;
    }

    if (
      options?.signal?.aborted ||
      this.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD
    ) {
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
          { query, hitsPerPage: MAX_COMPARISON_HITS },
          signal,
          options?.signal,
        );

        const hits = (Array.isArray(response.hits) ? response.hits : []).slice(
          0,
          MAX_COMPARISON_HITS,
        );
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

  private pickBestOffer(
    product: NormalizedProduct,
    hits: PcCaseGearAlgoliaHit[],
    checkedAt: string,
  ): StoreOffer | null {
    const candidates: ScoredCandidate[] = [];

    for (let index = 0; index < hits.length; index += 1) {
      const hit = hits[index];
      const title = nonEmptyString(hit.products_name) ?? nonEmptyString(hit.title);
      const rawUrl = nonEmptyString(hit.Product_URL);
      const price = parsePrice(hit.products_price);

      if (!title || !rawUrl || price === null) {
        continue;
      }

      if (!isPriceSane(price, product.spinePrice)) {
        continue;
      }

      const model = nonEmptyString(hit.products_model);
      const match = scoreTitleMatch(product, title, model);
      if (!match.matched || match.confidence === 'none') {
        continue;
      }

      const inStock = String(
        hit.indicator?.filter ?? hit.indicator?.label ?? '',
      )
        .toLowerCase()
        .includes('in stock');

      candidates.push({
        offer: {
          retailerId: this.id,
          retailerName: this.name,
          price,
          url: buildProductUrl(rawUrl),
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

  private indexHit(hit: PcCaseGearAlgoliaHit, checkedAt: string): void {
    const model = nonEmptyString(hit.products_model);
    const rawUrl = nonEmptyString(hit.Product_URL);
    const price = parsePrice(hit.products_price);
    if (!model || !rawUrl || price === null) return;

    const modelKey = normalizeModelKey(model);
    if (modelKey.length < 4) return;

    const inStock = String(hit.indicator?.filter ?? hit.indicator?.label ?? '')
      .toLowerCase()
      .includes('in stock');
    const offer: StoreOffer = {
      retailerId: this.id,
      retailerName: this.name,
      price,
      url: buildProductUrl(rawUrl),
      isSearchFallback: false,
      inStock,
      lastChecked: checkedAt,
      matchConfidence: 'exact-model',
    };

    const existing = this.catalogByModelKey.get(modelKey);
    if (!existing || (existing.price !== null && price < existing.price)) {
      this.catalogByModelKey.set(modelKey, offer);
    }
  }

  private async queryAlgolia(
    payload: { query: string; hitsPerPage: number; facetFilters?: string[] },
    signal: AbortSignal,
    externalSignal?: AbortSignal,
  ): Promise<PcCaseGearAlgoliaResponse> {
    if (this.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
      throw new Error('PCCaseGear circuit breaker open');
    }

    try {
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
        throw new Error(`PCCaseGear Algolia HTTP ${response.status}`);
      }

      this.consecutiveFailures = 0;
      return (await response.json()) as PcCaseGearAlgoliaResponse;
    } catch (error) {
      if (!externalSignal?.aborted) {
        this.consecutiveFailures += 1;
      }
      throw error;
    }
  }
}
