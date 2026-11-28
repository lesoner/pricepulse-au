import type { CategoryId, StoreOffer } from '../../../shared/types.js';
import { isPriceSane, scoreTitleMatch } from '../core/matcher.js';
import type {
  AdapterOptions,
  NormalizedProduct,
  RawProduct,
  RetailerAdapter,
} from './types.js';

const PLE_BASE_URL = 'https://www.ple.com.au';
const PLE_API_URL = 'https://www.ple.com.au/api/getItemGrid';
const PLE_IMAGE_BASE = 'https://plecom.imgix.net';

const DEFAULT_MAX_PER_CATEGORY = 40;
const PAGE_SIZE = 60;
const MAX_PAGES = 4;
const MAX_COMPARISON_HITS = 8;
const DEFAULT_TIMEOUT_MS = 10_000;
const CIRCUIT_BREAKER_THRESHOLD = 5;

const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const EXCLUDED_CATEGORY_PATTERN =
  /\b(cpus?|processors?|motherboards?|mainboards?|graphics\s*cards?|video\s*cards?|power\s*supplies|psus?|pc\s*cases?|cases?\s*&\s*cooling|cooling|fans?|water\s*cooling|memory|ram|ssds?|hard\s*drives?|storage|optical\s*drives?|sound\s*cards?|network\s*cards?|networking|routers?|switches?|nas|ups|cables?|adapters?|chairs?|desks?|mouse\s*pads?|software|operating\s*systems?)\b/i;

const EXCLUDED_TITLE_PATTERN =
  /\b(motherboards?|graphics\s*cards?|video\s*cards?|power\s*suppl(?:y|ies)|\bpsu\b|pc\s*case|mid[- ]?tower|full[- ]?tower|cpu\s*cooler|aio\s*cooler|liquid\s*cooler|case\s*fan|thermal\s*paste|nvme\s*ssd|internal\s*ssd|hard\s*drive|\bhdd\b|memory\s*kit|ddr[45]|mouse\s*pads?|mousepad|desk\s*mat|gaming\s*chair|monitor\s*arm|monitor\s*stand|webcam|capture\s*card|cables?|extension|adapters?|splitters?|chargers?|sleeves?|carry\s*bags?|keycaps?|wrist\s*rest|screen\s*protector|earpads?|(?:wall|desk|monitor|tv)\s*mount|bracket)\b/i;

const COMPLETE_COMPUTER_PATTERN =
  /\b(laptops?|notebooks?|ultrabooks?|chromebooks?|macbooks?|desktop\s*pcs?|gaming\s*pcs?|prebuilt\s*pcs?|pre-built\s*pcs?|mini\s*pcs?|all-in-one|imac|mac\s*mini|mac\s*studio|workstations?|handheld\s*gaming\s*pc)\b/i;

const CATEGORY_RULES: ReadonlyArray<{ category: CategoryId; pattern: RegExp }> = [
  {
    category: 'tvs',
    pattern:
      /\b(oled\s*tv|qled\s*tv|smart\s*tv|4k\s*tv|uhd\s*tv|google\s*tv|android\s*tv|televisions?|tvs?)\b/i,
  },
  {
    category: 'monitors',
    pattern: /\b(monitors?|ultrawide)\b/i,
  },
  {
    category: 'keyboards-mice',
    pattern: /\b(keyboards?|gaming\s*mice|mice|mouse)\b/i,
  },
  {
    category: 'headphones',
    pattern: /\b(headphones?|headsets?|earphones?|earbuds?|in-ear\s*monitors?|airpods)\b/i,
  },
  {
    category: 'audio',
    pattern:
      /\b(speakers?|soundbars?|sound\s*bars?|subwoofers?|turntables?|amplifiers?|av\s*receivers?|portable\s*audio)\b/i,
  },
  {
    category: 'tablets',
    pattern: /\b(tablets?|ipads?|galaxy\s*tab|e-readers?|kindle|kobo)\b/i,
  },
  {
    category: 'phones',
    pattern: /\b(smartphones?|mobile\s*phones?|iphones?|galaxy\s*s\d+|galaxy\s*z\s*(?:flip|fold)|pixel\s*\d+)\b/i,
  },
  {
    category: 'cameras',
    pattern:
      /\b(mirrorless\s*cameras?|dslr|digital\s*cameras?|action\s*cameras?|gopro|camcorders?|compact\s*cameras?|cameras?)\b/i,
  },
  {
    category: 'smartwatches',
    pattern:
      /\b(smartwatches?|smart\s*watches?|apple\s*watch|galaxy\s*watch|garmin\s*watch|fitness\s*trackers?|activity\s*trackers?)\b/i,
  },
  {
    category: 'computers',
    pattern:
      /\b(laptops?|notebooks?|ultrabooks?|chromebooks?|macbooks?|desktops?|desktop\s*pcs?|gaming\s*pcs?|prebuilt\s*pcs?|pre-built\s*pcs?|mini\s*pcs?|all-in-one|imacs?|mac\s*mini|mac\s*studio|workstations?|systems)\b/i,
  },
];

interface PleCategoryEntry {
  CategoryName?: unknown;
  Name?: unknown;
  Description?: unknown;
  CategoryDescription?: unknown;
  Title?: unknown;
}

interface PleItem {
  InventoryItemId?: unknown;
  ItemCode?: unknown;
  ItemDescription?: unknown;
  ManufacturerModel?: unknown;
  ManufacturerName?: unknown;
  Brand?: unknown;
  CustomerPriceIncTax?: unknown;
  RetailPriceIncTax?: unknown;
  RRPPriceIncTax?: unknown;
  ItemUrl?: unknown;
  PrimaryImageId?: unknown;
  InStock?: unknown;
  Categories?: unknown;
}

interface PleGridResponse {
  Items?: PleItem[];
  data?: {
    Items?: PleItem[];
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

function parsePositiveId(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? String(value) : null;
  }
  return nonEmptyString(value);
}

function buildProductUrl(itemUrl: string): string {
  if (/^https?:\/\//i.test(itemUrl)) {
    return itemUrl;
  }
  const path = itemUrl.startsWith('/') ? itemUrl : `/${itemUrl}`;
  return `${PLE_BASE_URL}${path}`;
}

function buildImageUrl(primaryImageId: unknown, inventoryItemId: unknown): string | null {
  const imageId = parsePositiveId(primaryImageId);
  const itemId = parsePositiveId(inventoryItemId);
  if (!imageId || !itemId) {
    return null;
  }
  return `${PLE_IMAGE_BASE}/iil-${imageId}-${itemId}.jpg`;
}

function extractCategoriesText(categories: unknown): string {
  if (typeof categories === 'string') {
    return categories.trim();
  }
  if (!Array.isArray(categories)) {
    return '';
  }

  const parts: string[] = [];
  for (const entry of categories) {
    if (typeof entry === 'string') {
      const trimmed = entry.trim();
      if (trimmed) parts.push(trimmed);
    } else if (entry && typeof entry === 'object') {
      const obj = entry as PleCategoryEntry;
      const text =
        nonEmptyString(obj.CategoryName) ??
        nonEmptyString(obj.Name) ??
        nonEmptyString(obj.CategoryDescription) ??
        nonEmptyString(obj.Description) ??
        nonEmptyString(obj.Title);
      if (text) parts.push(text);
    }
  }
  return parts.join(' ');
}

function matchCategoryRules(text: string): CategoryId | null {
  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(text)) {
      return rule.category;
    }
  }
  return null;
}

function mapPleCategory(item: PleItem, title: string): CategoryId | null {
  const categoriesText = extractCategoriesText(item.Categories);
  const isCompleteComputerTitle = COMPLETE_COMPUTER_PATTERN.test(title);

  if (categoriesText && EXCLUDED_CATEGORY_PATTERN.test(categoriesText)) {
    return null;
  }
  if (!isCompleteComputerTitle && EXCLUDED_TITLE_PATTERN.test(title)) {
    return null;
  }

  if (categoriesText) {
    const fromCategory = matchCategoryRules(categoriesText);
    if (fromCategory) {
      return fromCategory;
    }
  }

  return matchCategoryRules(title);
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
    controller.abort(new Error(`PLE Computers request timed out after ${timeoutMs}ms`));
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
 * Retailer catalogue and comparison adapter backed by PLE Computers' item grid API.
 */
export class PleAdapter implements RetailerAdapter {
  readonly id = 'ple' as const;
  readonly name = 'PLE Computers';
  readonly supportsCatalogue = true;
  readonly supportsComparison = true;

  private consecutiveFailures = 0;

  buildSearchUrl(query: string): string {
    return `${PLE_BASE_URL}/Search/${encodeURIComponent(query)}`;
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

    const requestedCategories = new Set(categories);
    const countsByCategory = new Map<CategoryId, number>();
    const seenSkus = new Set<string>();
    const results: RawProduct[] = [];
    const { signal, cleanup } = createRequestSignal(options);

    try {
      for (let page = 0; page < MAX_PAGES; page += 1) {
        if (signal.aborted) break;

        const skip = page * PAGE_SIZE;
        const response = await this.queryItemGrid(
          {
            OnlyWebsiteSpotlight: true,
            Skip: skip,
            MaximumNumberOfItems: PAGE_SIZE,
            ReturnCategories: true,
          },
          signal,
          options?.signal,
        );

        const items = Array.isArray(response.Items) ? response.Items : [];
        if (items.length === 0) break;

        for (const item of items) {
          const raw = this.toRawProduct(item, requestedCategories);
          if (!raw) continue;
          if (seenSkus.has(raw.retailerSku)) continue;

          const currentCount = countsByCategory.get(raw.category) ?? 0;
          if (currentCount >= maxPerCategory) continue;

          seenSkus.add(raw.retailerSku);
          countsByCategory.set(raw.category, currentCount + 1);
          results.push(raw);
        }

        const allCategoriesFull = categories.every(
          (cat) => (countsByCategory.get(cat) ?? 0) >= maxPerCategory,
        );
        if (allCategoriesFull || items.length < PAGE_SIZE) {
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
        const response = await this.queryItemGrid(
          {
            SearchString: query,
            Skip: 0,
            MaximumNumberOfItems: MAX_COMPARISON_HITS,
          },
          signal,
          options?.signal,
        );

        const items = (Array.isArray(response.Items) ? response.Items : []).slice(
          0,
          MAX_COMPARISON_HITS,
        );
        const best = this.pickBestOffer(product, items, checkedAt);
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
    item: PleItem,
    requestedCategories: Set<CategoryId>,
  ): RawProduct | null {
    const title = nonEmptyString(item.ItemDescription);
    const itemUrl = nonEmptyString(item.ItemUrl);
    const sku =
      nonEmptyString(item.ItemCode) ?? parsePositiveId(item.InventoryItemId);
    const price =
      parsePrice(item.CustomerPriceIncTax) ?? parsePrice(item.RetailPriceIncTax);
    const wasPrice = parsePrice(item.RRPPriceIncTax);

    if (
      !title ||
      !itemUrl ||
      !sku ||
      price === null ||
      wasPrice === null ||
      wasPrice <= price
    ) {
      return null;
    }

    const category = mapPleCategory(item, title);
    if (!category || !requestedCategories.has(category)) {
      return null;
    }

    const brand =
      nonEmptyString(item.ManufacturerName) ?? nonEmptyString(item.Brand) ?? undefined;
    const modelCode = nonEmptyString(item.ManufacturerModel);

    return {
      retailerId: this.id,
      retailerSku: sku,
      title,
      ...(brand ? { brand } : {}),
      modelCode,
      category,
      price,
      wasPrice,
      url: buildProductUrl(itemUrl),
      imageUrl: buildImageUrl(item.PrimaryImageId, item.InventoryItemId),
      inStock: Boolean(item.InStock),
    };
  }

  private pickBestOffer(
    product: NormalizedProduct,
    items: PleItem[],
    checkedAt: string,
  ): StoreOffer | null {
    const candidates: ScoredCandidate[] = [];

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const title = nonEmptyString(item.ItemDescription);
      const itemUrl = nonEmptyString(item.ItemUrl);
      const price =
        parsePrice(item.CustomerPriceIncTax) ?? parsePrice(item.RetailPriceIncTax);

      if (!title || !itemUrl || price === null) {
        continue;
      }

      if (!isPriceSane(price, product.spinePrice)) {
        continue;
      }

      const model = nonEmptyString(item.ManufacturerModel);
      const match = scoreTitleMatch(product, title, model);
      if (!match.matched || match.confidence === 'none') {
        continue;
      }

      const wasPrice = parsePrice(item.RRPPriceIncTax);
      const inStock = Boolean(item.InStock);

      candidates.push({
        offer: {
          retailerId: this.id,
          retailerName: this.name,
          price,
          ...(wasPrice !== null && wasPrice > price ? { wasPrice } : {}),
          url: buildProductUrl(itemUrl),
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

  private async queryItemGrid(
    payload: Record<string, unknown>,
    signal: AbortSignal,
    externalSignal?: AbortSignal,
  ): Promise<PleGridResponse> {
    if (this.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
      throw new Error('PLE Computers circuit breaker open');
    }

    try {
      const response = await fetch(PLE_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': CHROME_USER_AGENT,
        },
        body: JSON.stringify(payload),
        signal,
      });

      if (!response.ok) {
        throw new Error(`PLE Computers API HTTP ${response.status}`);
      }

      this.consecutiveFailures = 0;
      const raw = (await response.json()) as PleGridResponse;
      return {
        Items: raw.data?.Items ?? raw.Items ?? [],
      };
    } catch (error) {
      if (!externalSignal?.aborted) {
        this.consecutiveFailures += 1;
      }
      throw error;
    }
  }
}
