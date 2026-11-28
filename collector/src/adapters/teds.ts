import type { CategoryId, StoreOffer } from '../../../shared/types.js';
import { isPriceSane, scoreTitleMatch } from '../core/matcher.js';
import type {
  AdapterOptions,
  NormalizedProduct,
  RawProduct,
  RetailerAdapter,
} from './types.js';

const TEDS_BASE_URL = 'https://www.teds.com.au';
const TEDS_GRAPHQL_ENDPOINT = 'https://www.teds.com.au/api/2025-01/graphql.json';
const TEDS_STOREFRONT_TOKEN = 'a90568d7431f57149dc39b595ad57953';

const DEALS_COLLECTION_HANDLES = ['clearance', 'digital-cameras', 'cameras'] as const;
const DEALS_PAGE_SIZE = 60;
const MAX_COMPARISON_HITS = 8;
const DEFAULT_MAX_PER_CATEGORY = 40;
const DEFAULT_TIMEOUT_MS = 10_000;
const FAILURE_TRIP_THRESHOLD = 5;

const COLLECTION_DEALS_QUERY = `
  query CollectionDeals($handle: String!, $first: Int!) {
    collection(handle: $handle) {
      products(first: $first) {
        edges {
          node {
            id
            title
            handle
            vendor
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
  }
`;

const BEST_SELLING_DEALS_QUERY = `
  query BestSellingDeals($first: Int!) {
    products(first: $first, sortKey: BEST_SELLING) {
      edges {
        node {
          id
          title
          handle
          vendor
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
`;

const SEARCH_PRODUCTS_QUERY = `
  query SearchProducts($q: String!, $first: Int!) {
    search(query: $q, first: $first, types: PRODUCT) {
      edges {
        node {
          ... on Product {
            id
            title
            handle
            vendor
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
  }
`;

interface ShopifyMoney {
  amount?: unknown;
}

interface ShopifyVariantNode {
  id?: unknown;
  sku?: unknown;
  availableForSale?: unknown;
  price?: ShopifyMoney | null;
  compareAtPrice?: ShopifyMoney | null;
}

interface ShopifyProductNode {
  id?: unknown;
  title?: unknown;
  handle?: unknown;
  vendor?: unknown;
  availableForSale?: unknown;
  featuredImage?: {
    url?: unknown;
  } | null;
  variants?: {
    edges?: Array<{ node?: ShopifyVariantNode }>;
    nodes?: ShopifyVariantNode[];
  };
}

interface ShopifyGraphQLResponse<TData> {
  data?: TData;
  errors?: Array<{ message?: string }>;
}

interface CollectionDealsData {
  collection?: {
    products?: {
      edges?: Array<{ node?: ShopifyProductNode }>;
    };
  } | null;
}

interface BestSellingDealsData {
  products?: {
    edges?: Array<{ node?: ShopifyProductNode }>;
  };
}

interface SearchProductsData {
  search?: {
    edges?: Array<{ node?: ShopifyProductNode }>;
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

function extractVariants(product: ShopifyProductNode): ShopifyVariantNode[] {
  if (product.variants?.edges) {
    return product.variants.edges
      .map((edge) => edge.node)
      .filter((node): node is ShopifyVariantNode => Boolean(node));
  }
  return product.variants?.nodes ?? [];
}

function buildProductUrl(handle: string): string {
  if (/^https?:\/\//i.test(handle)) {
    return handle;
  }
  return `${TEDS_BASE_URL}/products/${handle.replace(/^\/+/, '')}`;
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
    controller.abort(new Error(`Ted's Cameras request timed out after ${timeoutMs}ms`));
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
 * Retailer catalogue and comparison adapter backed by Ted's Cameras Shopify Storefront GraphQL API.
 */
export class TedsAdapter implements RetailerAdapter {
  readonly id = 'teds' as const;
  readonly name = "Ted's Cameras";
  readonly supportsCatalogue = true;
  readonly supportsComparison = true;

  private consecutiveFailures = 0;
  private circuitOpen = false;

  get isCircuitOpen(): boolean {
    return this.circuitOpen;
  }

  buildSearchUrl(query: string): string {
    return `${TEDS_BASE_URL}/search?q=${encodeURIComponent(query)}`;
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
    const seenKeys = new Set<string>();
    const results: RawProduct[] = [];

    const collectNodes = (nodes: ShopifyProductNode[]) => {
      for (const node of nodes) {
        const raw = this.toRawProduct(node);
        if (!raw) continue;
        if (seenKeys.has(raw.retailerSku)) continue;

        seenKeys.add(raw.retailerSku);
        results.push(raw);

        if (results.length >= maxPerCategory) {
          break;
        }
      }
    };

    try {
      for (const handle of DEALS_COLLECTION_HANDLES) {
        if (signal.aborted || results.length >= maxPerCategory) break;

        const data = await this.queryStorefront<CollectionDealsData>(
          COLLECTION_DEALS_QUERY,
          { handle, first: DEALS_PAGE_SIZE },
          signal,
        );
        const nodes = (data.collection?.products?.edges ?? [])
          .map((edge) => edge.node)
          .filter((node): node is ShopifyProductNode => Boolean(node));
        collectNodes(nodes);
      }

      if (!signal.aborted && results.length < maxPerCategory) {
        const data = await this.queryStorefront<BestSellingDealsData>(
          BEST_SELLING_DEALS_QUERY,
          { first: DEALS_PAGE_SIZE },
          signal,
        );
        const nodes = (data.products?.edges ?? [])
          .map((edge) => edge.node)
          .filter((node): node is ShopifyProductNode => Boolean(node));
        collectNodes(nodes);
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
        const data = await this.queryStorefront<SearchProductsData>(
          SEARCH_PRODUCTS_QUERY,
          { q: query, first: MAX_COMPARISON_HITS },
          signal,
        );
        this.consecutiveFailures = 0;

        const nodes = (data.search?.edges ?? [])
          .map((edge) => edge.node)
          .filter((node): node is ShopifyProductNode => Boolean(node))
          .slice(0, MAX_COMPARISON_HITS);

        const best = this.pickBestOffer(product, nodes, checkedAt);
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

  private toRawProduct(node: ShopifyProductNode): RawProduct | null {
    if (node.availableForSale === false) {
      return null;
    }

    const title = nonEmptyString(node.title);
    const handle = nonEmptyString(node.handle);
    if (!title || !handle) {
      return null;
    }

    const variants = extractVariants(node);
    let chosenVariant: ShopifyVariantNode | null = null;
    let chosenPrice: number | null = null;
    let chosenWasPrice: number | null = null;

    for (const variant of variants) {
      if (variant.availableForSale !== true) continue;
      const price = parsePrice(variant.price?.amount);
      const compareAtPrice = parsePrice(variant.compareAtPrice?.amount);
      if (price === null || compareAtPrice === null || compareAtPrice <= price) {
        continue;
      }
      chosenVariant = variant;
      chosenPrice = price;
      chosenWasPrice = compareAtPrice;
      break;
    }

    if (!chosenVariant || chosenPrice === null || chosenWasPrice === null) {
      return null;
    }

    const sku = nonEmptyString(chosenVariant.sku);
    const retailerSku = sku ?? nonEmptyString(chosenVariant.id) ?? nonEmptyString(node.id) ?? handle;
    const brand = nonEmptyString(node.vendor) ?? undefined;
    const imageUrl = nonEmptyString(node.featuredImage?.url);

    return {
      retailerId: this.id,
      retailerSku,
      title,
      ...(brand ? { brand } : {}),
      modelCode: sku,
      category: 'cameras',
      price: chosenPrice,
      wasPrice: chosenWasPrice,
      url: buildProductUrl(handle),
      imageUrl,
      inStock: true,
    };
  }

  private pickBestOffer(
    product: NormalizedProduct,
    nodes: ShopifyProductNode[],
    checkedAt: string,
  ): StoreOffer | null {
    const candidates: ScoredCandidate[] = [];

    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      const title = nonEmptyString(node.title);
      const handle = nonEmptyString(node.handle);
      if (!title || !handle) {
        continue;
      }

      const variants = extractVariants(node);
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
        const inStock = node.availableForSale !== false && variant.availableForSale !== false;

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

  private async queryStorefront<TData>(
    query: string,
    variables: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<TData> {
    const response = await fetch(TEDS_GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Storefront-Access-Token': TEDS_STOREFRONT_TOKEN,
      },
      body: JSON.stringify({ query, variables }),
      signal,
    });

    if (!response.ok) {
      throw new Error(`Ted's Cameras Storefront HTTP ${response.status}`);
    }

    const payload = (await response.json()) as ShopifyGraphQLResponse<TData>;
    if (payload.errors?.length && !payload.data) {
      throw new Error(payload.errors[0]?.message ?? "Ted's Cameras GraphQL error");
    }

    return (payload.data ?? {}) as TData;
  }
}
