import type { CategoryId, StoreOffer } from '../../../shared/types.js';
import {
  fetchLenovoDlpDeals,
  lookupLenovoCachedOffer,
  type LenovoDlpCatalogConfig,
} from './lenovo.js';
import type {
  AdapterOptions,
  NormalizedProduct,
  RawProduct,
  RetailerAdapter,
} from './types.js';

const LENOVO_OUTLET_BASE_URL = 'https://www.lenovo.com/au/outlet/en';
const LENOVO_OUTLET_DLP_ENDPOINT =
  'https://openapi.lenovo.com/au/outlet/en/ofp/search/dlp/product/query/get/_tsc';

export const LENOVO_OUTLET_CATEGORY_FILTERS: Partial<
  Record<CategoryId, { filterIds: readonly string[]; maxPages: number; discoveryUrls?: readonly string[] }>
> = {
  computers: {
    filterIds: [
      'bc28bd39-77a5-4246-a506-78f998df8473', // Laptops
      'c967a265-710e-46d9-9e27-37f0b841c9a5', // Desktops
      'd775f866-6791-44a9-8365-00181cb10b74', // Workstations
    ],
    maxPages: 2,
    discoveryUrls: [
      'https://www.lenovo.com/au/outlet/en/laptops/',
      'https://www.lenovo.com/au/outlet/en/desktops/',
      'https://www.lenovo.com/au/outlet/en/workstations/',
    ],
  },
};

function formatOutletTitle(rawTitle: string): string {
  if (/\b(?:outlet|refurbished)\b/i.test(rawTitle)) {
    return rawTitle;
  }
  return `[Outlet] ${rawTitle}`;
}

/**
 * Direct Lenovo Outlet AU store adapter backed by Lenovo Outlet's DLP query API.
 */
export class LenovoOutletAuAdapter implements RetailerAdapter {
  readonly id = 'lenovo-outlet' as const;
  readonly name = 'Lenovo Outlet AU';
  readonly supportsCatalogue = true;
  readonly supportsComparison = true;

  private readonly catalogByModelKey = new Map<string, StoreOffer>();

  buildSearchUrl(query: string): string {
    return `${LENOVO_OUTLET_BASE_URL}/laptops/?q=${encodeURIComponent(query)}`;
  }

  async fetchDeals(
    categories: CategoryId[],
    options?: AdapterOptions,
  ): Promise<RawProduct[]> {
    return fetchLenovoDlpDeals(this.getConfig(), categories, options);
  }

  async findMatch(
    product: NormalizedProduct,
    _options?: AdapterOptions,
  ): Promise<StoreOffer> {
    return lookupLenovoCachedOffer(this.getConfig(), product);
  }

  private getConfig(): LenovoDlpCatalogConfig {
    return {
      retailerId: this.id,
      retailerName: this.name,
      apiEndpoint: LENOVO_OUTLET_DLP_ENDPOINT,
      referer: `${LENOVO_OUTLET_BASE_URL}/laptops/`,
      relativeUrlBase: LENOVO_OUTLET_BASE_URL,
      categoryFilters: LENOVO_OUTLET_CATEGORY_FILTERS,
      catalogByModelKey: this.catalogByModelKey,
      buildSearchUrl: (query) => this.buildSearchUrl(query),
      formatTitle: formatOutletTitle,
    };
  }
}
