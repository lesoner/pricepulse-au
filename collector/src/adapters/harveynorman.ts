import type { StoreOffer } from '../../../shared/types.js';
import type { AdapterOptions, NormalizedProduct, RetailerAdapter } from './types.js';

/**
 * Harvey Norman comparison adapter.
 *
 * Harvey Norman serves an Imperva bot challenge to automated requests; per
 * project rules this adapter never scrapes or bypasses it and immediately
 * returns a clean search-link fallback.
 */
export class HarveyNormanAdapter implements RetailerAdapter {
  readonly id = 'harveynorman' as const;
  readonly name = 'Harvey Norman';
  readonly supportsCatalogue = false;
  readonly supportsComparison = true;

  buildSearchUrl(query: string): string {
    return `https://www.harveynorman.com.au/catalogsearch/result/?q=${encodeURIComponent(query)}`;
  }

  async findMatch(product: NormalizedProduct, _options?: AdapterOptions): Promise<StoreOffer> {
    const query = product.modelCode || product.title;
    return {
      retailerId: this.id,
      retailerName: this.name,
      price: null,
      url: this.buildSearchUrl(query),
      isSearchFallback: true,
      lastChecked: new Date().toISOString(),
      matchConfidence: 'fallback',
    };
  }
}
