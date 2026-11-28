import type { StoreOffer } from '../../../shared/types.js';
import type { AdapterOptions, NormalizedProduct, RetailerAdapter } from './types.js';

function buildFallbackOffer(
  adapter: Pick<RetailerAdapter, 'id' | 'name' | 'buildSearchUrl'>,
  product: NormalizedProduct,
): StoreOffer {
  const query = product.modelCode || product.title;
  return {
    retailerId: adapter.id,
    retailerName: adapter.name,
    price: null,
    url: adapter.buildSearchUrl(query),
    isSearchFallback: true,
    lastChecked: new Date().toISOString(),
    matchConfidence: 'fallback',
  };
}

/**
 * Umart comparison adapter.
 *
 * Umart sits behind Cloudflare bot protection; per project rules this adapter
 * never scrapes or bypasses it and immediately returns a clean search-link fallback.
 */
export class UmartAdapter implements RetailerAdapter {
  readonly id = 'umart' as const;
  readonly name = 'Umart';
  readonly supportsCatalogue = false;
  readonly supportsComparison = true;

  buildSearchUrl(query: string): string {
    return `https://www.umart.com.au/search.php?keywords=${encodeURIComponent(query)}`;
  }

  async findMatch(product: NormalizedProduct, _options?: AdapterOptions): Promise<StoreOffer> {
    return buildFallbackOffer(this, product);
  }
}

/**
 * HP AU comparison adapter.
 *
 * Returns a clean search-link fallback without issuing network requests.
 */
export class HpAuAdapter implements RetailerAdapter {
  readonly id = 'hp' as const;
  readonly name = 'HP AU';
  readonly supportsCatalogue = false;
  readonly supportsComparison = true;

  buildSearchUrl(query: string): string {
    return `https://www.hp.com/au-en/shop/catalogsearch/result/?q=${encodeURIComponent(query)}`;
  }

  async findMatch(product: NormalizedProduct, _options?: AdapterOptions): Promise<StoreOffer> {
    return buildFallbackOffer(this, product);
  }
}

/**
 * Dell AU comparison adapter.
 *
 * Returns a clean search-link fallback without issuing network requests.
 */
export class DellAuAdapter implements RetailerAdapter {
  readonly id = 'dell' as const;
  readonly name = 'Dell AU';
  readonly supportsCatalogue = false;
  readonly supportsComparison = true;

  buildSearchUrl(query: string): string {
    return `https://www.dell.com/en-au/search/${encodeURIComponent(query)}`;
  }

  async findMatch(product: NormalizedProduct, _options?: AdapterOptions): Promise<StoreOffer> {
    return buildFallbackOffer(this, product);
  }
}

/**
 * Bing Lee comparison adapter.
 *
 * Returns a clean search-link fallback when no affiliate feed match is available.
 */
export class BingLeeAdapter implements RetailerAdapter {
  readonly id = 'binglee' as const;
  readonly name = 'Bing Lee';
  readonly supportsCatalogue = false;
  readonly supportsComparison = true;

  buildSearchUrl(query: string): string {
    return `https://www.binglee.com.au/search?q=${encodeURIComponent(query)}`;
  }

  async findMatch(product: NormalizedProduct, _options?: AdapterOptions): Promise<StoreOffer> {
    return buildFallbackOffer(this, product);
  }
}
