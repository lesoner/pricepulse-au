import type { CategoryId, StoreOffer } from '../../../shared/types.js';
import { isPriceSane, scoreTitleMatch } from '../core/matcher.js';
import type {
  AdapterOptions,
  NormalizedProduct,
  RawProduct,
  RetailerAdapter,
} from './types.js';

const MOBILECITI_BASE_URL = 'https://www.mobileciti.com.au';
const SEARCHANISE_ENDPOINT = 'https://searchserverapi1.com/getresults';
const SEARCHANISE_API_KEY = '1g0D4j2w1a';

const DEFAULT_MAX_PER_CATEGORY = 40;
const DEALS_PAGE_SIZE = 60;
const DEALS_START_INDICES = [0, 60, 120] as const;
const MAX_COMPARISON_HITS = 8;
const DEFAULT_TIMEOUT_MS = 10_000;
const FAILURE_TRIP_THRESHOLD = 5;

const GIFT_VOUCHER_PATTERN = /\b(gift\s*vouchers?|gift\s*cards?|e-?gift)\b/i;
const ACCESSORY_CATEGORY_PATTERN =
  /\b(cases?\s*&\s*covers?|phone\s+cases?|tablet\s+cases?|screen\s+protectors?|watch\s+bands?|watch\s+straps?|cables?\s*&\s*chargers?|chargers?\s*&\s*cables?|power\s+banks?|memory\s+cards?|adapters?)\b/i;
const ACCESSORY_TITLE_PATTERN =
  /\b(silicone\s+case|protective\s+case|leather\s+case|clear\s+case|folio\s+case|wallet\s+case|phone\s+case|tablet\s+case|screen\s+protector|tempered\s+glass|watch\s+band|watch\s+strap|usb-?c\s+cable|lightning\s+cable|charging\s+cable|wall\s+charger|car\s+charger|power\s+bank|memory\s+card|sd\s+card|microsd)\b/i;

interface MobilecitiItem {
  product_id?: unknown;
  product_code?: unknown;
  title?: unknown;
  brand?: unknown;
  manufacturer?: unknown;
  price?: unknown;
  list_price?: unknown;
  link?: unknown;
  image_link?: unknown;
  quantity?: unknown;
  categories?: unknown;
}

interface MobilecitiResponse {
  totalItems?: unknown;
  items?: MobilecitiItem[];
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

function parseQuantityInStock(value: unknown): boolean {
  if (value === undefined || value === null || value === '') {
    return false;
  }
  const num = Number(value);
  return Number.isFinite(num) && num > 0;
}

function extractCategoriesText(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
      .filter(Boolean)
      .join(' | ');
  }
  if (typeof value === 'string') {
    return value.trim();
  }
  return '';
}

function mapCategory(title: string, categoriesText: string): CategoryId | null {
  const combined = `${categoriesText} ${title}`.trim();
  if (GIFT_VOUCHER_PATTERN.test(combined)) {
    return null;
  }
  if (ACCESSORY_CATEGORY_PATTERN.test(categoriesText) || ACCESSORY_TITLE_PATTERN.test(title)) {
    return null;
  }

  // Match category metadata first where unambiguous, then fall back to title keywords.
  const source = categoriesText || title;
  const check = (pattern: RegExp) => pattern.test(source) || pattern.test(title);

  if (
    check(
      /\b(smartwatch|smart\s*watch|apple\s+watch|galaxy\s+watch|pixel\s+watch|garmin|fitbit|wearables?|fitness\s+tracker)\b/i,
    )
  ) {
    return 'smartwatches';
  }
  if (check(/\b(tablets?|ipad|galaxy\s+tab|surface\s+go)\b/i)) {
    return 'tablets';
  }
  if (
    check(
      /\b(headphones?|earbuds?|earphones?|airpods|galaxy\s+buds|headsets?|in-ear|over-ear|true\s+wireless)\b/i,
    )
  ) {
    return 'headphones';
  }
  if (
    check(
      /\b(mobile\s+phones?|smartphones?|phones?|iphone|galaxy\s+s\d+|galaxy\s+z\s+|galaxy\s+a\d+|pixel\s+\d+|nothing\s+phone|redmi|poco)\b/i,
    )
  ) {
    return 'phones';
  }
  if (
    check(
      /\b(speakers?|soundbars?|audio|bluetooth\s+speaker|smart\s+speaker|turntables?|amplifiers?|home\s+theatre)\b/i,
    )
  ) {
    return 'audio';
  }
  if (check(/\b(monitors?|gaming\s+monitor|ultrawide)\b/i)) {
    return 'monitors';
  }
  if (check(/\b(keyboards?|mice|mouse)\b/i)) {
    return 'keyboards-mice';
  }
  if (check(/\b(televisions?|smart\s+tv|oled\s+tv|qled\s+tv|4k\s+tv|uhd\s+tv|tvs)\b/i)) {
    return 'tvs';
  }
  if (
    check(/\b(cameras?|mirrorless|dslr|drones?|action\s+cam|gopro|osmo|insta360|camcorder)\b/i)
  ) {
    return 'cameras';
  }
  if (
    check(
      /\b(laptops?|notebooks?|macbook|desktops?|chromebooks?|imac|mac\s+mini|computers?)\b/i,
    )
  ) {
    return 'computers';
  }

  return null;
}

function buildAbsoluteUrl(rawUrl: string): string {
  if (/^https?:\/\//i.test(rawUrl)) {
    return rawUrl;
  }
  return `${MOBILECITI_BASE_URL}/${rawUrl.replace(/^\/+/, '')}`;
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
    controller.abort(new Error(`Mobileciti request timed out after ${timeoutMs}ms`));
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
 * Retailer catalogue and comparison adapter backed by Mobileciti's Searchanise API.
 */
export class MobilecitiAdapter implements RetailerAdapter {
  readonly id = 'mobileciti' as const;
  readonly name = 'Mobileciti';
  readonly supportsCatalogue = true;
  readonly supportsComparison = true;

  private consecutiveFailures = 0;
  private circuitOpen = false;

  get isCircuitOpen(): boolean {
    return this.circuitOpen;
  }

  buildSearchUrl(query: string): string {
    return `${MOBILECITI_BASE_URL}/catalogsearch/result/?q=${encodeURIComponent(query)}`;
  }

  async fetchDeals(
    categories: CategoryId[],
    options?: AdapterOptions,
  ): Promise<RawProduct[]> {
    const maxPerCategory = options?.maxPerCategory ?? DEFAULT_MAX_PER_CATEGORY;
    if (categories.length === 0 || maxPerCategory <= 0 || options?.signal?.aborted) {
      return [];
    }

    const requestedCategories = new Set<CategoryId>(categories);
    const categoryCounts = new Map<CategoryId, number>();
    const seenSkus = new Set<string>();
    const results: RawProduct[] = [];
    const { signal, cleanup } = createRequestSignal(options);

    const allCategoriesFull = () =>
      categories.every((cat) => (categoryCounts.get(cat) ?? 0) >= maxPerCategory);

    try {
      for (const startIndex of DEALS_START_INDICES) {
        if (signal.aborted || allCategoriesFull()) break;

        const url =
          `${SEARCHANISE_ENDPOINT}?api_key=${SEARCHANISE_API_KEY}&output=json` +
          `&restrictBy[quantity]=1|&sortBy=max_discount&sortOrder=desc` +
          `&maxResults=${DEALS_PAGE_SIZE}&startIndex=${startIndex}`;

        const response = await this.querySearchanise(url, signal);
        const items = response.items ?? [];
        if (items.length === 0) break;

        for (const item of items) {
          const raw = this.toRawProduct(item, requestedCategories);
          if (!raw) continue;
          if (seenSkus.has(raw.retailerSku)) continue;

          const count = categoryCounts.get(raw.category) ?? 0;
          if (count >= maxPerCategory) continue;

          seenSkus.add(raw.retailerSku);
          categoryCounts.set(raw.category, count + 1);
          results.push(raw);

          if (allCategoriesFull()) {
            break;
          }
        }

        const totalItems =
          typeof response.totalItems === 'number'
            ? response.totalItems
            : Number.POSITIVE_INFINITY;
        if (allCategoriesFull() || startIndex + items.length >= totalItems) {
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
          `${SEARCHANISE_ENDPOINT}?api_key=${SEARCHANISE_API_KEY}&output=json` +
          `&restrictBy[quantity]=1|&maxResults=${MAX_COMPARISON_HITS}&q=${encodeURIComponent(query)}`;

        const response = await this.querySearchanise(url, signal);
        this.consecutiveFailures = 0;

        const items = (response.items ?? []).slice(0, MAX_COMPARISON_HITS);
        const best = this.pickBestOffer(product, items, checkedAt);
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

  private toRawProduct(
    item: MobilecitiItem,
    requestedCategories: Set<CategoryId>,
  ): RawProduct | null {
    const title = nonEmptyString(item.title);
    const rawLink = nonEmptyString(item.link);
    const productCode = nonEmptyString(item.product_code);
    const productId = nonEmptyString(item.product_id);
    const retailerSku = productCode ?? productId;
    const price = parsePrice(item.price);
    const wasPrice = parsePrice(item.list_price);
    const inStock = parseQuantityInStock(item.quantity);

    if (
      !title ||
      !rawLink ||
      !retailerSku ||
      price === null ||
      wasPrice === null ||
      wasPrice <= price ||
      !inStock
    ) {
      return null;
    }

    const categoriesText = extractCategoriesText(item.categories);
    const category = mapCategory(title, categoriesText);
    if (!category || !requestedCategories.has(category)) {
      return null;
    }

    const brand =
      nonEmptyString(item.brand) ?? nonEmptyString(item.manufacturer) ?? undefined;
    const imageUrl = nonEmptyString(item.image_link);

    return {
      retailerId: this.id,
      retailerSku,
      title,
      ...(brand ? { brand } : {}),
      modelCode: productCode,
      category,
      price,
      wasPrice,
      url: buildAbsoluteUrl(rawLink),
      imageUrl,
      inStock,
    };
  }

  private pickBestOffer(
    product: NormalizedProduct,
    items: MobilecitiItem[],
    checkedAt: string,
  ): StoreOffer | null {
    const candidates: ScoredCandidate[] = [];

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const title = nonEmptyString(item.title);
      const rawLink = nonEmptyString(item.link);
      const price = parsePrice(item.price);

      if (!title || !rawLink || price === null) {
        continue;
      }

      if (!isPriceSane(price, product.spinePrice)) {
        continue;
      }

      const productCode = nonEmptyString(item.product_code);
      const match = scoreTitleMatch(product, title, productCode);
      if (!match.matched || match.confidence === 'none') {
        continue;
      }

      const wasPrice = parsePrice(item.list_price);
      const inStock = parseQuantityInStock(item.quantity);

      candidates.push({
        offer: {
          retailerId: this.id,
          retailerName: this.name,
          price,
          ...(wasPrice !== null && wasPrice > price ? { wasPrice } : {}),
          url: buildAbsoluteUrl(rawLink),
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

  private async querySearchanise(url: string, signal: AbortSignal): Promise<MobilecitiResponse> {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
      signal,
    });

    if (!response.ok) {
      throw new Error(`Mobileciti Searchanise HTTP ${response.status}`);
    }

    return (await response.json()) as MobilecitiResponse;
  }
}
