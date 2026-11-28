import type { StoreOffer } from '../../../shared/types.js';
import { isPriceSane, scoreTitleMatch } from '../core/matcher.js';
import type { AdapterOptions, NormalizedProduct, RetailerAdapter } from './types.js';

const BIGW_BASE_URL = 'https://www.bigw.com.au';
const BIGW_SEARCH_ENDPOINT = 'https://api.bigw.com.au/search/v1/search';
const MAX_HITS = 8;
const DEFAULT_TIMEOUT_MS = 10_000;
const FAILURE_TRIP_THRESHOLD = 5;

interface BigWPriceBlock {
  price?: { cents?: unknown };
  wasPrice?: { cents?: unknown };
  rrp?: { cents?: unknown };
}

interface BigWSearchItem {
  information?: {
    name?: unknown;
    brand?: unknown;
  };
  prices?: {
    NSW?: BigWPriceBlock;
    NAT?: BigWPriceBlock;
  };
  identifiers?: {
    mpn?: unknown;
    articleId?: unknown;
  };
  stock?: unknown;
}

interface BigWSearchResponse {
  organic?: {
    results?: BigWSearchItem[];
  };
}

interface ScoredCandidate {
  offer: StoreOffer;
  confidenceRank: number;
  inStock: boolean;
  price: number;
  index: number;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function centsToAud(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Number((value / 100).toFixed(2));
}

function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function buildShortTitleQuery(title: string): string {
  return title
    .trim()
    .split(/\s+/)
    .filter((token) => /[a-z0-9]/i.test(token))
    .slice(0, 6)
    .join(' ');
}

function buildBrandModelQuery(product: NormalizedProduct): string | null {
  const model = product.modelCode?.trim();
  if (!model) return null;
  const brand =
    product.brand && product.brand.toLowerCase() !== 'unknown' ? product.brand.trim() : '';
  return brand ? `${brand} ${model}` : model;
}

function buildCandidateQueries(product: NormalizedProduct): string[] {
  const queries: string[] = [];
  const seen = new Set<string>();

  const addQuery = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      queries.push(trimmed);
    }
  };

  addQuery(buildBrandModelQuery(product));
  addQuery(buildShortTitleQuery(product.title));

  return queries;
}

function buildFallbackQuery(product: NormalizedProduct): string {
  return buildBrandModelQuery(product) || buildShortTitleQuery(product.title) || product.title.trim();
}

function createRequestSignal(options?: AdapterOptions): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => {
    controller.abort(new Error(`Big W request timed out after ${timeoutMs}ms`));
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
 * Retailer comparison adapter backed by Big W's public search API.
 */
export class BigWAdapter implements RetailerAdapter {
  readonly id = 'bigw' as const;
  readonly name = 'Big W';
  readonly supportsCatalogue = false;
  readonly supportsComparison = true;

  private consecutiveFailures = 0;
  private circuitOpen = false;

  get isCircuitOpen(): boolean {
    return this.circuitOpen;
  }

  buildSearchUrl(query: string): string {
    return `${BIGW_BASE_URL}/search?text=${encodeURIComponent(query)}`;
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

    if (this.circuitOpen || options?.signal?.aborted) {
      return fallbackOffer;
    }

    const queries = buildCandidateQueries(product);
    if (queries.length === 0) {
      return fallbackOffer;
    }

    const { signal, cleanup } = createRequestSignal(options);

    try {
      for (const query of queries) {
        const items = await this.querySearch(query, signal);
        this.consecutiveFailures = 0;
        const best = this.pickBestOffer(product, items.slice(0, MAX_HITS), checkedAt);
        if (best) {
          return best;
        }
      }

      return fallbackOffer;
    } catch {
      this.consecutiveFailures += 1;
      if (this.consecutiveFailures >= FAILURE_TRIP_THRESHOLD) {
        this.circuitOpen = true;
      }
      return fallbackOffer;
    } finally {
      cleanup();
    }
  }

  private pickBestOffer(
    product: NormalizedProduct,
    items: BigWSearchItem[],
    checkedAt: string,
  ): StoreOffer | null {
    const candidates: ScoredCandidate[] = [];

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const title = nonEmptyString(item.information?.name);
      const articleId = nonEmptyString(item.identifiers?.articleId);
      const price = centsToAud(
        item.prices?.NSW?.price?.cents ?? item.prices?.NAT?.price?.cents,
      );

      if (!title || !articleId || price === null) {
        continue;
      }

      if (!isPriceSane(price, product.spinePrice)) {
        continue;
      }

      const model = nonEmptyString(item.identifiers?.mpn) ?? undefined;
      const match = scoreTitleMatch(product, title, model);
      if (!match.matched || match.confidence === 'none') {
        continue;
      }

      const rawWasPrice = centsToAud(
        item.prices?.NSW?.wasPrice?.cents ?? item.prices?.NSW?.rrp?.cents,
      );
      const wasPrice = rawWasPrice !== null && rawWasPrice > price ? rawWasPrice : null;
      const slug = slugifyTitle(title) || 'product';
      const inStock = item.stock !== false;

      candidates.push({
        offer: {
          retailerId: this.id,
          retailerName: this.name,
          price,
          ...(wasPrice !== null ? { wasPrice } : {}),
          url: `${BIGW_BASE_URL}/product/${slug}/p/${articleId}`,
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

  private async querySearch(query: string, signal: AbortSignal): Promise<BigWSearchItem[]> {
    const response = await fetch(BIGW_SEARCH_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        format: '1',
        clientId: 'web',
        page: 0,
        perPage: MAX_HITS,
        sort: 'relevance',
        text: query,
        state: 'NSW',
        include: {
          facets: false,
          suggestions: false,
          productAttributes: [
            'attributes.listingStatus',
            'information.name',
            'information.brand',
            'information.variants.code',
            'prices.NSW',
            'identifiers',
          ],
        },
      }),
      signal,
    });

    if (!response.ok) {
      throw new Error(`Big W search request failed with HTTP ${response.status}`);
    }

    const payload = (await response.json()) as BigWSearchResponse;
    return Array.isArray(payload.organic?.results) ? payload.organic.results : [];
  }
}
