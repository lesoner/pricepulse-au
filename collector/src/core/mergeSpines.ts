import type { RetailerId, StoreOffer } from '../../../shared/types.js';
import type { NormalizedProduct, RawProduct } from '../adapters/types.js';
import { isPriceSane } from './matcher.js';
import { normalizeModelKey } from './modelCode.js';
import { normalizeRawProduct } from './normalize.js';

export interface SpineBatch {
  retailerId: RetailerId;
  retailerName: string;
  rawProducts: RawProduct[];
}

export interface MergedSpinesResult {
  products: NormalizedProduct[];
  offersByProductId: Map<string, StoreOffer[]>;
  uniqueAddedByRetailer: Partial<Record<RetailerId, number>>;
  mergedMatchesByRetailer: Partial<Record<RetailerId, number>>;
}

function makeSpineOffer(
  product: NormalizedProduct,
  retailerName: string,
  nowIso: string,
): StoreOffer {
  return {
    retailerId: product.spineRetailerId,
    retailerName,
    price: product.spinePrice,
    wasPrice: product.rrp,
    url: product.url,
    isSearchFallback: false,
    inStock: product.inStock ?? true,
    lastChecked: nowIso,
    matchConfidence: 'spine',
  };
}

function buildModelMergeKey(brand: string, modelCode: string | null): string | null {
  if (!modelCode) return null;
  const key = normalizeModelKey(modelCode);
  if (key.length < 5) return null;
  const cleanBrand = brand.trim().toLowerCase();
  if (!cleanBrand || cleanBrand === 'unknown') {
    return key.length >= 7 ? `::${key}` : null;
  }
  return `${cleanBrand}::${key}`;
}

/**
 * Merges discounted products from multiple catalogue spines into a single
 * deduplicated product list while pre-populating verified offers for every
 * spine that carries each product.
 */
export function mergeSpineBatches(
  batches: SpineBatch[],
  nowIso: string,
): MergedSpinesResult {
  const byId = new Map<string, NormalizedProduct>();
  const modelKeyToId = new Map<string, string>();
  const offersByProductId = new Map<string, StoreOffer[]>();
  const uniqueAddedByRetailer: Partial<Record<RetailerId, number>> = {};
  const mergedMatchesByRetailer: Partial<Record<RetailerId, number>> = {};

  for (const batch of batches) {
    for (const raw of batch.rawProducts) {
      const normalized = normalizeRawProduct(raw);
      if (!normalized) continue;

      const modelKey = buildModelMergeKey(normalized.brand, normalized.modelCode);
      let targetId = byId.has(normalized.id) ? normalized.id : undefined;
      if (!targetId && modelKey) {
        targetId = modelKeyToId.get(modelKey);
      }

      const incomingOffer = makeSpineOffer(normalized, batch.retailerName, nowIso);

      if (targetId) {
        const existing = byId.get(targetId)!;
        // Guard against wildly different products sharing a short/noisy model key
        if (!isPriceSane(normalized.spinePrice, existing.spinePrice)) {
          continue;
        }

        const offers = offersByProductId.get(targetId)!;
        const existingRetailerIdx = offers.findIndex(
          (o) => o.retailerId === batch.retailerId,
        );
        if (existingRetailerIdx === -1) {
          offers.push(incomingOffer);
          mergedMatchesByRetailer[batch.retailerId] =
            (mergedMatchesByRetailer[batch.retailerId] ?? 0) + 1;
        } else {
          const prevPrice = offers[existingRetailerIdx].price ?? Infinity;
          if (normalized.spinePrice < prevPrice) {
            offers[existingRetailerIdx] = incomingOffer;
          }
        }

        // Keep richer metadata and lowest reference spine price
        byId.set(targetId, {
          ...existing,
          imageUrl: existing.imageUrl ?? normalized.imageUrl,
          modelCode: existing.modelCode ?? normalized.modelCode,
          rrp: Math.max(existing.rrp, normalized.rrp),
          spinePrice: Math.min(existing.spinePrice, normalized.spinePrice),
        });
      } else {
        byId.set(normalized.id, normalized);
        if (modelKey) {
          modelKeyToId.set(modelKey, normalized.id);
        }
        offersByProductId.set(normalized.id, [incomingOffer]);
        uniqueAddedByRetailer[batch.retailerId] =
          (uniqueAddedByRetailer[batch.retailerId] ?? 0) + 1;
      }
    }
  }

  return {
    products: Array.from(byId.values()),
    offersByProductId,
    uniqueAddedByRetailer,
    mergedMatchesByRetailer,
  };
}
