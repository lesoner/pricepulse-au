import type { StoreOffer } from '../../../shared/types.js';
import { isPriceSane, scoreTitleMatch } from '../core/matcher.js';
import type { AdapterOptions, NormalizedProduct, RetailerAdapter } from './types.js';

const OFFICEWORKS_BASE_URL = 'https://www.officeworks.com.au';
const ALGOLIA_ENDPOINT =
  'https://K535CAAWVE-dsn.algolia.net/1/indexes/prod-product-wc-bestmatch-personal/query';
const ALGOLIA_APP_ID = 'K535CAAWVE';
const ALGOLIA_API_KEY = '8a831febe0110932cfa06ff0e2024b4f';
const MAX_HITS = 8;
const DEFAULT_TIMEOUT_MS = 10_000;

interface AlgoliaHit {
  name?: unknown;
  price?: unknown;
  manufacturerPartNumber?: unknown;
  seoPath?: unknown;
  availState?: unknown;
}

interface AlgoliaResponse {
  hits?: AlgoliaHit[];
}

interface ScoredCandidate {
  offer: StoreOffer;
  confidenceRank: number;
  inStock: boolean;
  price: number;
  index: number;
}

function buildShortTitleQuery(title: string): string {
  const words = title
    .trim()
    .split(/\s+/)
    .filter((token) => /[a-z0-9]/i.test(token));
  return words.slice(0, 6).join(' ');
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

  if (product.modelCode) {
    addQuery(product.modelCode);
    if (product.brand && product.brand.toLowerCase() !== 'unknown') {
      addQuery(`${product.brand} ${product.modelCode}`);
    }
  }

  addQuery(buildShortTitleQuery(product.title));
  return queries;
}

function buildFallbackQuery(product: NormalizedProduct): string {
  const model = product.modelCode?.trim();
  const brand = product.brand?.trim();
  if (model) {
    if (brand && brand.toLowerCase() !== 'unknown') {
      return `${brand} ${model}`;
    }
    return model;
  }
  return buildShortTitleQuery(product.title) || product.title.trim();
}

function buildOfferUrl(seoPath: string): string {
  if (/^https?:\/\//i.test(seoPath)) {
    return seoPath;
  }
  const normalizedPath = seoPath.startsWith('/') ? seoPath : `/${seoPath}`;
  return `${OFFICEWORKS_BASE_URL}${normalizedPath}`;
}

function createRequestSignal(options?: AdapterOptions): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => {
    controller.abort(new Error(`Officeworks request timed out after ${timeoutMs}ms`));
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
 * Retailer comparison adapter backed by Officeworks' public Algolia search index.
 */
export class OfficeworksAdapter implements RetailerAdapter {
  readonly id = 'officeworks' as const;
  readonly name = 'Officeworks';
  readonly supportsCatalogue = false;
  readonly supportsComparison = true;

  buildSearchUrl(query: string): string {
    return `${OFFICEWORKS_BASE_URL}/shop/officeworks/search?q=${encodeURIComponent(query)}`;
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

    const queries = buildCandidateQueries(product);
    if (queries.length === 0) {
      return fallbackOffer;
    }

    const { signal, cleanup } = createRequestSignal(options);

    try {
      let hits: AlgoliaHit[] = [];

      for (const query of queries) {
        const queryHits = await this.queryAlgolia(query, signal);
        if (queryHits.length > 0) {
          hits = queryHits.slice(0, MAX_HITS);
          break;
        }
      }

      if (hits.length === 0) {
        return fallbackOffer;
      }

      const candidates: ScoredCandidate[] = [];

      for (let index = 0; index < hits.length; index += 1) {
        const hit = hits[index];
        const name = typeof hit.name === 'string' ? hit.name.trim() : '';
        const rawPrice = typeof hit.price === 'number' ? hit.price : Number.NaN;
        const seoPath = typeof hit.seoPath === 'string' ? hit.seoPath.trim() : '';
        const mpn =
          typeof hit.manufacturerPartNumber === 'string'
            ? hit.manufacturerPartNumber.trim()
            : undefined;

        if (!name || !seoPath || !Number.isFinite(rawPrice) || rawPrice <= 0) {
          continue;
        }

        const priceAud = Number((rawPrice / 100).toFixed(2));
        if (!isPriceSane(priceAud, product.spinePrice)) {
          continue;
        }

        const match = scoreTitleMatch(product, name, mpn);
        if (!match.matched || match.confidence === 'none') {
          continue;
        }

        // Officeworks signals out-of-stock across all states with an empty availState array.
        const inStock = !(Array.isArray(hit.availState) && hit.availState.length === 0);

        candidates.push({
          offer: {
            retailerId: this.id,
            retailerName: this.name,
            price: priceAud,
            url: buildOfferUrl(seoPath),
            isSearchFallback: false,
            inStock,
            lastChecked: checkedAt,
            matchConfidence: match.confidence,
          },
          confidenceRank: match.confidence === 'exact-model' ? 2 : 1,
          inStock,
          price: priceAud,
          index,
        });
      }

      if (candidates.length === 0) {
        return fallbackOffer;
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
    } catch {
      return fallbackOffer;
    } finally {
      cleanup();
    }
  }

  private async queryAlgolia(query: string, signal: AbortSignal): Promise<AlgoliaHit[]> {
    const response = await fetch(ALGOLIA_ENDPOINT, {
      method: 'POST',
      headers: {
        'X-Algolia-Application-Id': ALGOLIA_APP_ID,
        'X-Algolia-API-Key': ALGOLIA_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query,
        hitsPerPage: MAX_HITS,
      }),
      signal,
    });

    if (!response.ok) {
      throw new Error(`Officeworks Algolia request failed with HTTP ${response.status}`);
    }

    const payload = (await response.json()) as AlgoliaResponse;
    return Array.isArray(payload.hits) ? payload.hits : [];
  }
}
