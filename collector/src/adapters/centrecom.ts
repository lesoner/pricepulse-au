import type { StoreOffer } from '../../../shared/types.js';
import { isPriceSane, scoreTitleMatch } from '../core/matcher.js';
import type { AdapterOptions, NormalizedProduct, RetailerAdapter } from './types.js';

const CENTRECOM_BASE_URL = 'https://www.centrecom.com.au';
const CENTRECOM_SEARCH_API = 'https://computerparts.centrecom.com.au/api/search';
const CENTRECOM_CID = '0ae1fd6a074947699fbe46df65ee5714';
const MAX_HITS = 8;
const DEFAULT_TIMEOUT_MS = 10_000;

const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface CentreComItem {
  name?: unknown;
  price?: unknown;
  wasPrice?: unknown;
  seName?: unknown;
  stockAvailablity?: unknown;
  stockQuantity?: unknown;
}

interface CentreComSearchResponse {
  p?: CentreComItem[];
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

function buildBrandTitleQuery(product: NormalizedProduct): string {
  const firstFiveWords = product.title
    .trim()
    .split(/\s+/)
    .filter((token) => /[a-z0-9]/i.test(token))
    .slice(0, 5)
    .join(' ');

  const brand =
    product.brand && product.brand.toLowerCase() !== 'unknown' ? product.brand.trim() : '';

  if (!brand) {
    return firstFiveWords;
  }
  if (!firstFiveWords) {
    return brand;
  }
  if (firstFiveWords.toLowerCase().startsWith(brand.toLowerCase())) {
    return firstFiveWords;
  }
  return `${brand} ${firstFiveWords}`;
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

  addQuery(product.modelCode);
  addQuery(buildBrandTitleQuery(product));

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
    controller.abort(new Error(`Centre Com request timed out after ${timeoutMs}ms`));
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
 * Retailer comparison adapter backed by Centre Com's public search API.
 */
export class CentreComAdapter implements RetailerAdapter {
  readonly id = 'centrecom' as const;
  readonly name = 'Centre Com';
  readonly supportsCatalogue = false;
  readonly supportsComparison = true;

  buildSearchUrl(query: string): string {
    return `${CENTRECOM_BASE_URL}/?q=${encodeURIComponent(query)}`;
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
      for (const query of queries) {
        const items = await this.querySearch(query, signal);
        const best = this.pickBestOffer(product, items.slice(0, MAX_HITS), checkedAt);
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
    items: CentreComItem[],
    checkedAt: string,
  ): StoreOffer | null {
    const candidates: ScoredCandidate[] = [];

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const title = nonEmptyString(item.name);
      const seName = nonEmptyString(item.seName);
      const price = Number(item.price);

      if (!title || !seName || !Number.isFinite(price) || price <= 0) {
        continue;
      }

      if (!isPriceSane(price, product.spinePrice)) {
        continue;
      }

      const match = scoreTitleMatch(product, title);
      if (!match.matched || match.confidence === 'none') {
        continue;
      }

      const rawWasPrice = Number(item.wasPrice);
      const wasPrice =
        Number.isFinite(rawWasPrice) && rawWasPrice > price ? rawWasPrice : null;
      const inStock =
        String(item.stockAvailablity ?? '').toUpperCase().includes('IN STOCK') ||
        Number(item.stockQuantity ?? 0) > 0;
      const url = `${CENTRECOM_BASE_URL}/${seName.replace(/^\/+/, '')}`;

      candidates.push({
        offer: {
          retailerId: this.id,
          retailerName: this.name,
          price,
          ...(wasPrice !== null ? { wasPrice } : {}),
          url,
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

  private async querySearch(query: string, signal: AbortSignal): Promise<CentreComItem[]> {
    const url = `${CENTRECOM_SEARCH_API}?cid=${CENTRECOM_CID}&q=${encodeURIComponent(query)}&ps=${MAX_HITS}`;
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': CHROME_USER_AGENT,
        Accept: 'application/json',
      },
      signal,
    });

    if (!response.ok) {
      throw new Error(`Centre Com search request failed with HTTP ${response.status}`);
    }

    const payload = (await response.json()) as CentreComSearchResponse;
    return Array.isArray(payload.p) ? payload.p : [];
  }
}
