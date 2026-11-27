import type { CategoryId, RetailerId, StoreOffer } from '../../../shared/types.js';

// Raw product emitted by a catalogue-capable retailer adapter before normalisation.
export interface RawProduct {
  retailerId: RetailerId;
  retailerSku: string;
  title: string;
  brand?: string;
  modelCode?: string | null;
  category: CategoryId;
  price: number;
  wasPrice: number | null;
  url: string;
  imageUrl: string | null;
  inStock?: boolean;
}

// Normalised spine product used as input to cross-retailer comparison adapters.
export interface NormalizedProduct {
  id: string;
  title: string;
  brand: string;
  modelCode: string | null;
  category: CategoryId;
  spineRetailerId: RetailerId;
  spinePrice: number;
  rrp: number;
  url: string;
  imageUrl: string | null;
  inStock?: boolean;
}

export interface AdapterOptions {
  maxPerCategory?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface RetailerAdapter {
  readonly id: RetailerId;
  readonly name: string;
  readonly supportsCatalogue: boolean;
  readonly supportsComparison: boolean;

  fetchDeals?(categories: CategoryId[], options?: AdapterOptions): Promise<RawProduct[]>;
  findMatch(product: NormalizedProduct, options?: AdapterOptions): Promise<StoreOffer>;
  buildSearchUrl(query: string): string;
}
