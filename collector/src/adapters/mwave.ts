import type { CategoryId, StoreOffer } from '../../../shared/types.js';
import { isPriceSane, scoreTitleMatch } from '../core/matcher.js';
import type {
  AdapterOptions,
  NormalizedProduct,
  RawProduct,
  RetailerAdapter,
} from './types.js';

const MWAVE_BASE_URL = 'https://www.mwave.com.au';
const MWAVE_GRAPHQL_URL = 'https://www.mwave.com.au/api/2025-01/graphql.json';
const MWAVE_STOREFRONT_TOKEN = 'aca259b1028942204ed8e0ce93b82c39';

const DEFAULT_MAX_PER_CATEGORY = 40;
const CATALOGUE_PAGE_SIZE = 50;
const MAX_COMPARISON_HITS = 8;
const DEFAULT_TIMEOUT_MS = 10_000;
const CIRCUIT_BREAKER_THRESHOLD = 5;

const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const CATEGORY_SEARCH_QUERIES: Record<CategoryId, string> = {
  computers: 'laptop OR notebook',
  monitors: 'monitor',
  'keyboards-mice': 'keyboard OR mouse',
  headphones: 'headphone OR headset',
  audio: 'speaker OR soundbar',
  tablets: 'tablet OR ipad',
  phones: 'smartphone OR iphone',
  cameras: 'camera OR gopro',
  smartwatches: 'smartwatch OR "smart watch" OR "apple watch"',
  tvs: 'television OR "smart tv" OR "oled tv"',
};

const FETCH_DEALS_QUERY = `
query MwaveCategoryDeals($query: String!, $first: Int!) {
  products(first: $first, query: $query) {
    edges {
      node {
        id
        title
        vendor
        handle
        onlineStoreUrl
        availableForSale
        featuredImage {
          url
        }
        variants(first: 5) {
          edges {
            node {
              id
              sku
              availableForSale
              price {
                amount
              }
              compareAtPrice {
                amount
              }
            }
          }
        }
      }
    }
  }
}
`.trim();

const SEARCH_PRODUCTS_QUERY = `
query MwaveSearchProducts($q: String!, $first: Int!) {
  search(query: $q, first: $first, types: PRODUCT) {
    edges {
      node {
        ... on Product {
          id
          title
          vendor
          handle
          onlineStoreUrl
          availableForSale
          variants(first: 5) {
            edges {
              node {
                id
                sku
                availableForSale
                price {
                  amount
                }
                compareAtPrice {
                  amount
                }
              }
            }
          }
        }
      }
    }
  }
}
`.trim();

interface MoneyAmount {
  amount?: unknown;
}

interface ShopifyVariant {
  id?: unknown;
  sku?: unknown;
  availableForSale?: unknown;
  price?: MoneyAmount | null;
  compareAtPrice?: MoneyAmount | null;
}

interface ShopifyConnection<T> {
  edges?: Array<{ node?: T | null } | null>;
  nodes?: Array<T | null>;
}

interface ShopifyProduct {
  id?: unknown;
  title?: unknown;
  vendor?: unknown;
  handle?: unknown;
  onlineStoreUrl?: unknown;
  availableForSale?: unknown;
  featuredImage?: {
    url?: unknown;
  } | null;
  variants?: ShopifyConnection<ShopifyVariant>;
}

interface ShopifyGraphQLResponse {
  data?: {
    products?: ShopifyConnection<ShopifyProduct>;
    search?: ShopifyConnection<ShopifyProduct>;
  };
  errors?: Array<{ message?: unknown }>;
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

function extractConnectionNodes<T>(connection?: ShopifyConnection<T>): T[] {
  if (!connection) return [];
  if (Array.isArray(connection.edges)) {
    const nodes: T[] = [];
    for (const edge of connection.edges) {
      if (edge?.node) {
        nodes.push(edge.node);
      }
    }
    return nodes;
  }
  if (Array.isArray(connection.nodes)) {
    return connection.nodes.filter((node): node is T => node != null);
  }
  return [];
}

function buildProductUrl(
  onlineStoreUrl: unknown,
  handle: unknown,
): string | null {
  const direct = nonEmptyString(onlineStoreUrl);
  if (direct) {
    return direct;
  }
  const slug = nonEmptyString(handle);
  if (!slug) {
    return null;
  }
  return `${MWAVE_BASE_URL}/products/${slug.replace(/^\/+/, '')}`;
}

function isVariantAvailable(
  product: ShopifyProduct,
  variant: ShopifyVariant,
): boolean {
  if (product.availableForSale === false) {
    return false;
  }
  if (typeof variant.availableForSale === 'boolean') {
    return variant.availableForSale;
  }
  return product.availableForSale === true;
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
    controller.abort(new Error(`Mwave request timed out after ${timeoutMs}ms`));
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
 * Retailer catalogue and comparison adapter backed by Mwave's Shopify Storefront GraphQL API.
 */
export class MwaveAdapter implements RetailerAdapter {
  readonly id = 'mwave' as const;
  readonly name = 'Mwave';
  readonly supportsCatalogue = true;
  readonly supportsComparison = true;

  private consecutiveFailures = 0;

  buildSearchUrl(query: string): string {
    return `${MWAVE_BASE_URL}/search?q=${encodeURIComponent(query)}`;
  }

  async fetchDeals(
    categories: CategoryId[],
    options?: AdapterOptions,
  ): Promise<RawProduct[]> {
    const maxPerCategory = options?.maxPerCategory ?? DEFAULT_MAX_PER_CATEGORY;
    if (
      categories.length === 0 ||
      maxPerCategory <= 0 ||
      options?.signal?.aborted ||
      this.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD
    ) {
      return [];
    }

    const { signal, cleanup } = createRequestSignal(options);
    const seenSkus = new Set<string>();
    const results: RawProduct[] = [];

    try {
      for (const category of categories) {
        if (signal.aborted) break;

        const searchQuery = CATEGORY_SEARCH_QUERIES[category];
        if (!searchQuery) continue;

        const response = await this.queryStorefront(
          FETCH_DEALS_QUERY,
          { query: searchQuery, first: CATALOGUE_PAGE_SIZE },
          signal,
          options?.signal,
        );

        const products = extractConnectionNodes(response.data?.products);
        const categoryItems: RawProduct[] = [];

        for (const product of products) {
          const raw = this.toRawProduct(product, category);
          if (!raw) continue;
          if (seenSkus.has(raw.retailerSku)) continue;

          seenSkus.add(raw.retailerSku);
          categoryItems.push(raw);

          if (categoryItems.length >= maxPerCategory) {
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
        const response = await this.queryStorefront(
          SEARCH_PRODUCTS_QUERY,
          { q: query, first: MAX_COMPARISON_HITS },
          signal,
          options?.signal,
        );

        const hits = extractConnectionNodes(response.data?.search).slice(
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

  private toRawProduct(
    product: ShopifyProduct,
    category: CategoryId,
  ): RawProduct | null {
    const title = nonEmptyString(product.title);
    const productId = nonEmptyString(product.id);
    const url = buildProductUrl(product.onlineStoreUrl, product.handle);

    if (!title || !url) {
      return null;
    }

    const variants = extractConnectionNodes(product.variants);
    let chosenVariant: ShopifyVariant | null = null;
    let chosenPrice = 0;
    let chosenWasPrice = 0;

    for (const variant of variants) {
      if (!isVariantAvailable(product, variant)) {
        continue;
      }

      const price = parsePrice(variant.price?.amount);
      const compareAt = parsePrice(variant.compareAtPrice?.amount);
      if (price === null || compareAt === null || compareAt <= price) {
        continue;
      }

      if (!chosenVariant || price < chosenPrice) {
        chosenVariant = variant;
        chosenPrice = price;
        chosenWasPrice = compareAt;
      }
    }

    if (!chosenVariant) {
      return null;
    }

    const sku = nonEmptyString(chosenVariant.sku);
    const retailerSku = sku ?? productId;
    if (!retailerSku) {
      return null;
    }

    const brand = nonEmptyString(product.vendor) ?? undefined;
    const imageUrl = nonEmptyString(product.featuredImage?.url);

    return {
      retailerId: this.id,
      retailerSku,
      title,
      ...(brand ? { brand } : {}),
      modelCode: sku,
      category,
      price: chosenPrice,
      wasPrice: chosenWasPrice,
      url,
      imageUrl,
      inStock: true,
    };
  }

  private pickBestOffer(
    product: NormalizedProduct,
    hits: ShopifyProduct[],
    checkedAt: string,
  ): StoreOffer | null {
    const candidates: ScoredCandidate[] = [];

    for (let index = 0; index < hits.length; index += 1) {
      const hit = hits[index];
      const title = nonEmptyString(hit.title);
      const url = buildProductUrl(hit.onlineStoreUrl, hit.handle);
      if (!title || !url) {
        continue;
      }

      const variants = extractConnectionNodes(hit.variants);
      for (const variant of variants) {
        const price = parsePrice(variant.price?.amount);
        if (price === null || !isPriceSane(price, product.spinePrice)) {
          continue;
        }

        const sku = nonEmptyString(variant.sku);
        const match = scoreTitleMatch(product, title, sku);
        if (!match.matched || match.confidence === 'none') {
          continue;
        }

        const wasPrice = parsePrice(variant.compareAtPrice?.amount);
        const inStock =
          hit.availableForSale !== false && variant.availableForSale !== false;

        candidates.push({
          offer: {
            retailerId: this.id,
            retailerName: this.name,
            price,
            ...(wasPrice !== null && wasPrice > price ? { wasPrice } : {}),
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

  private async queryStorefront(
    query: string,
    variables: Record<string, unknown>,
    signal: AbortSignal,
    externalSignal?: AbortSignal,
  ): Promise<ShopifyGraphQLResponse> {
    if (this.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
      throw new Error('Mwave circuit breaker open');
    }

    try {
      const response = await fetch(MWAVE_GRAPHQL_URL, {
        method: 'POST',
        headers: {
          'X-Shopify-Storefront-Access-Token': MWAVE_STOREFRONT_TOKEN,
          'Content-Type': 'application/json',
          'User-Agent': CHROME_USER_AGENT,
        },
        body: JSON.stringify({ query, variables }),
        signal,
      });

      if (!response.ok) {
        throw new Error(`Mwave Storefront API HTTP ${response.status}`);
      }

      this.consecutiveFailures = 0;
      return (await response.json()) as ShopifyGraphQLResponse;
    } catch (error) {
      if (!externalSignal?.aborted) {
        this.consecutiveFailures += 1;
      }
      throw error;
    }
  }
}
