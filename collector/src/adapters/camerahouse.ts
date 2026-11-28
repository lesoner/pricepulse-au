import type { CategoryId, StoreOffer } from '../../../shared/types.js';
import { isPriceSane, scoreTitleMatch } from '../core/matcher.js';
import type {
  AdapterOptions,
  NormalizedProduct,
  RawProduct,
  RetailerAdapter,
} from './types.js';

const CAMERAHOUSE_BASE_URL = 'https://www.camerahouse.com.au';
const SEARCHSPRING_ENDPOINT = 'https://v35wwc.a.searchspring.io/api/search/search.json';
const SEARCHSPRING_SITE_ID = 'v35wwc';

const DEFAULT_MAX_PER_CATEGORY = 40;
const DEALS_RESULTS_PER_PAGE = 60;
const MAX_DEALS_PAGES = 3;
const MAX_COMPARISON_HITS = 8;
const DEFAULT_TIMEOUT_MS = 10_000;
const FAILURE_TRIP_THRESHOLD = 5;

const PURE_ACCESSORY_PATTERN =
  /\b(camera\s+bags?|camera\s+cases?|camera\s+straps?|sling\s+bags?|shoulder\s+bags?|backpacks?|holsters?|pouches|pouch|protective\s+cases?|silicone\s+cases?|carrying\s+cases?|waterproof\s+cases?|lens\s+caps?|body\s+caps?|lens\s+hoods?|lens\s+filters?|uv\s+filters?|nd\s+filters?|cpl\s+filters?|polari[sz]ing\s+filters?|filter\s+kits?|screen\s+protectors?|tempered\s+glass|cleaning\s+kits?|lens\s+cloths?|air\s+blowers?|sensor\s+swabs?|memory\s+cards?|sd\s+cards?|sdhc|sdxc|microsd|cfexpress|xqd|card\s+readers?|batteries|battery|chargers?|charging\s+hubs?|ac\s+adapters?|power\s+adapters?|usb\s+cables?|hdmi\s+cables?|tether\s+cables?|tripods?|monopods?|ball\s+heads?|quick\s+release\s+plates?|l-brackets?|hand\s+straps?|neck\s+straps?|wrist\s+straps?|suction\s+cups?|chest\s+mounts?|head\s+straps?|selfie\s+sticks?|extension\s+poles?|rain\s+covers?|eyecups?|hot\s+shoe\s+covers?|shutter\s+releases?|film\s+packs?|instant\s+film|photo\s+paper)\b/i;

interface CameraHouseHit {
  uid?: unknown;
  sku?: unknown;
  name?: unknown;
  brand?: unknown;
  price?: unknown;
  msrp?: unknown;
  url?: unknown;
  imageUrl?: unknown;
  thumbnailImageUrl?: unknown;
  ss_in_stock?: unknown;
}

interface CameraHouseResponse {
  pagination?: {
    totalPages?: unknown;
    currentPage?: unknown;
  };
  results?: CameraHouseHit[];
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

function parsePrice(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value.replace(/[^0-9.-]/g, ''));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function isInStockValue(value: unknown): boolean {
  if (value === 0 || value === false) return false;
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === '0' || trimmed === 'false') return false;
  }
  return true;
}

function isPureAccessory(title: string): boolean {
  return PURE_ACCESSORY_PATTERN.test(title);
}

function buildAbsoluteUrl(rawUrl: string): string {
  if (/^https?:\/\//i.test(rawUrl)) {
    return rawUrl;
  }
  return `${CAMERAHOUSE_BASE_URL}/${rawUrl.replace(/^\/+/, '')}`;
}

function buildShortTitleQuery(title: string): string {
  return title
    .trim()
    .split(/\s+/)
    .filter((token) => /[a-z0-9]/i.test(token))
    .slice(0, 6)
    .join(' ');
}

function buildBrandTitleQuery(product: NormalizedProduct): string {
  const shortTitle = buildShortTitleQuery(product.title);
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
    controller.abort(new Error(`Camera House request timed out after ${timeoutMs}ms`));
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
 * Retailer catalogue and comparison adapter backed by Camera House's Searchspring index.
 */
export class CameraHouseAdapter implements RetailerAdapter {
  readonly id = 'camerahouse' as const;
  readonly name = 'Camera House';
  readonly supportsCatalogue = true;
  readonly supportsComparison = true;

  private consecutiveFailures = 0;
  private circuitOpen = false;

  get isCircuitOpen(): boolean {
    return this.circuitOpen;
  }

  buildSearchUrl(query: string): string {
    return `${CAMERAHOUSE_BASE_URL}/search?q=${encodeURIComponent(query)}`;
  }

  async fetchDeals(
    categories: CategoryId[],
    options?: AdapterOptions,
  ): Promise<RawProduct[]> {
    const maxPerCategory = options?.maxPerCategory ?? DEFAULT_MAX_PER_CATEGORY;
    if (!categories.includes('cameras') || maxPerCategory <= 0 || options?.signal?.aborted) {
      return [];
    }

    const { signal, cleanup } = createRequestSignal(options);
    const seenSkus = new Set<string>();
    const results: RawProduct[] = [];

    try {
      for (let page = 1; page <= MAX_DEALS_PAGES; page += 1) {
        if (signal.aborted) break;

        const url =
          `${SEARCHSPRING_ENDPOINT}?siteId=${SEARCHSPRING_SITE_ID}&resultsFormat=native` +
          `&resultsPerPage=${DEALS_RESULTS_PER_PAGE}&page=${page}` +
          `&filter.ss_filter_sale=Show%20Only%20Sale%20Items&filter.ss_in_stock=1`;

        const response = await this.querySearchspring(url, signal);
        const hits = response.results ?? [];
        if (hits.length === 0) break;

        for (const hit of hits) {
          const raw = this.toRawProduct(hit);
          if (!raw) continue;
          if (seenSkus.has(raw.retailerSku)) continue;

          seenSkus.add(raw.retailerSku);
          results.push(raw);

          if (results.length >= maxPerCategory) {
            break;
          }
        }

        const totalPages =
          typeof response.pagination?.totalPages === 'number'
            ? response.pagination.totalPages
            : MAX_DEALS_PAGES;
        if (results.length >= maxPerCategory || page >= totalPages) {
          break;
        }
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

    if (this.circuitOpen || options?.signal?.aborted) {
      return fallbackOffer;
    }

    const queries = buildComparisonQueries(product);
    if (queries.length === 0) {
      return fallbackOffer;
    }

    const { signal, cleanup } = createRequestSignal(options);

    try {
      for (const query of queries) {
        const url =
          `${SEARCHSPRING_ENDPOINT}?siteId=${SEARCHSPRING_SITE_ID}&resultsFormat=native` +
          `&q=${encodeURIComponent(query)}&resultsPerPage=${MAX_COMPARISON_HITS}`;

        const response = await this.querySearchspring(url, signal);
        this.consecutiveFailures = 0;

        const hits = (response.results ?? []).slice(0, MAX_COMPARISON_HITS);
        const best = this.pickBestOffer(product, hits, checkedAt);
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

  private toRawProduct(hit: CameraHouseHit): RawProduct | null {
    if (!isInStockValue(hit.ss_in_stock)) {
      return null;
    }

    const title = nonEmptyString(hit.name);
    const rawUrl = nonEmptyString(hit.url);
    const sku = nonEmptyString(hit.sku);
    const uid = nonEmptyString(hit.uid);
    const retailerSku = sku ?? uid;
    const price = parsePrice(hit.price);
    const wasPrice = parsePrice(hit.msrp);

    if (!title || !rawUrl || !retailerSku || price === null || wasPrice === null || wasPrice <= price) {
      return null;
    }

    if (isPureAccessory(title)) {
      return null;
    }

    const brand = nonEmptyString(hit.brand) ?? undefined;
    const imageUrl = nonEmptyString(hit.imageUrl) ?? nonEmptyString(hit.thumbnailImageUrl);

    return {
      retailerId: this.id,
      retailerSku,
      title,
      ...(brand ? { brand } : {}),
      modelCode: sku,
      category: 'cameras',
      price,
      wasPrice,
      url: buildAbsoluteUrl(rawUrl),
      imageUrl,
      inStock: true,
    };
  }

  private pickBestOffer(
    product: NormalizedProduct,
    hits: CameraHouseHit[],
    checkedAt: string,
  ): StoreOffer | null {
    const candidates: ScoredCandidate[] = [];

    for (let index = 0; index < hits.length; index += 1) {
      const hit = hits[index];
      const title = nonEmptyString(hit.name);
      const rawUrl = nonEmptyString(hit.url);
      const price = parsePrice(hit.price);

      if (!title || !rawUrl || price === null) {
        continue;
      }

      if (!isPriceSane(price, product.spinePrice)) {
        continue;
      }

      const sku = nonEmptyString(hit.sku);
      const match = scoreTitleMatch(product, title, sku);
      if (!match.matched || match.confidence === 'none') {
        continue;
      }

      const wasPrice = parsePrice(hit.msrp);
      const inStock = isInStockValue(hit.ss_in_stock);

      candidates.push({
        offer: {
          retailerId: this.id,
          retailerName: this.name,
          price,
          ...(wasPrice !== null && wasPrice > price ? { wasPrice } : {}),
          url: buildAbsoluteUrl(rawUrl),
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

  private async querySearchspring(url: string, signal: AbortSignal): Promise<CameraHouseResponse> {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
      signal,
    });

    if (!response.ok) {
      throw new Error(`Camera House Searchspring HTTP ${response.status}`);
    }

    return (await response.json()) as CameraHouseResponse;
  }
}
