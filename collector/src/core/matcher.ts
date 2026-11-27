import type { StoreOffer } from '../../../shared/types.js';
import type { NormalizedProduct } from '../adapters/types.js';
import { extractModelCode, normalizeModelKey } from './modelCode.js';

const ACCESSORY_KEYWORDS: readonly string[] = [
  'case',
  'cover',
  'strap',
  'band',
  'cable',
  'charger',
  'screen protector',
  'tempered glass',
  'earpads',
  'ear cushions',
  'replacement',
  'mount',
  'stand',
  'bag',
  'sleeve',
  'adapter',
  'remote',
];

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'in',
  'on',
  'of',
  'to',
  'a',
  'an',
  'by',
  'or',
  'from',
  'at',
  'is',
  'as',
]);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasKeyword(text: string, keyword: string): boolean {
  const pattern = new RegExp(`\\b${escapeRegex(keyword)}s?\\b`, 'i');
  return pattern.test(text);
}

function meaningfulTokens(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0 && !STOPWORDS.has(token));
  return new Set(tokens);
}

/**
 * Hard price sanity guard rejecting prices >60% below or >2.5x above reference.
 */
export function isPriceSane(candidatePrice: number, referencePrice: number): boolean {
  if (
    !Number.isFinite(candidatePrice) ||
    !Number.isFinite(referencePrice) ||
    candidatePrice <= 0 ||
    referencePrice <= 0
  ) {
    return false;
  }

  return candidatePrice >= referencePrice * 0.4 && candidatePrice <= referencePrice * 2.5;
}

// Distinguishing product-line / tier tokens that must agree when falling back to title matching.
const VARIANT_TOKENS = new Set([
  'pocket',
  'action',
  'pro',
  'max',
  'ultra',
  'plus',
  'mini',
  'air',
  'lite',
  'fe',
  'se',
  'creator',
  'oled',
  'qled',
]);

/**
 * Scores whether a candidate listing matches a normalised spine product.
 */
export function scoreTitleMatch(
  spine: NormalizedProduct,
  candidateTitle: string,
  candidateModel?: string | null,
): { matched: boolean; confidence: 'exact-model' | 'title-brand' | 'none' } {
  const trimmedCandidate = candidateTitle.trim();
  if (!trimmedCandidate) {
    return { matched: false, confidence: 'none' };
  }

  // Always reject accessory listings unless the spine itself is an accessory.
  for (const keyword of ACCESSORY_KEYWORDS) {
    if (hasKeyword(trimmedCandidate, keyword) && !hasKeyword(spine.title, keyword)) {
      return { matched: false, confidence: 'none' };
    }
  }

  const hasKnownBrand = Boolean(spine.brand && spine.brand.toLowerCase() !== 'unknown');
  const brandRegex = hasKnownBrand
    ? new RegExp(`\\b${escapeRegex(spine.brand)}\\b`, 'i')
    : null;
  const candidateHasBrand = brandRegex ? brandRegex.test(trimmedCandidate) : false;

  const spineKey = spine.modelCode ? normalizeModelKey(spine.modelCode) : '';
  const extractedCandidateModel = extractModelCode(trimmedCandidate, candidateModel);
  const candidateKey = extractedCandidateModel
    ? normalizeModelKey(extractedCandidateModel)
    : '';

  if (spineKey && candidateKey && spineKey === candidateKey) {
    // Short/generic model codes (e.g. BUDS4) require brand agreement to prevent cross-brand collisions.
    if (!hasKnownBrand || candidateHasBrand || spineKey.length >= 7) {
      return { matched: true, confidence: 'exact-model' };
    }
    return { matched: false, confidence: 'none' };
  }

  if (spineKey && spineKey.length >= 4) {
    const normalizedCandidateTitle = normalizeModelKey(trimmedCandidate);
    if (normalizedCandidateTitle.includes(spineKey)) {
      if (!hasKnownBrand || candidateHasBrand || spineKey.length >= 8) {
        return { matched: true, confidence: 'exact-model' };
      }
      return { matched: false, confidence: 'none' };
    }
  }

  // Fallback to brand + token overlap.
  if (!hasKnownBrand || !candidateHasBrand) {
    return { matched: false, confidence: 'none' };
  }

  const spineTokens = meaningfulTokens(spine.title);
  if (spineTokens.size === 0) {
    return { matched: false, confidence: 'none' };
  }

  const candidateTokens = meaningfulTokens(trimmedCandidate);

  // Reject when distinguishing product-line or tier tokens disagree (e.g. Pocket vs Action, Air vs Pro).
  for (const variant of VARIANT_TOKENS) {
    if (spineTokens.has(variant) !== candidateTokens.has(variant)) {
      return { matched: false, confidence: 'none' };
    }
  }

  let overlapCount = 0;
  for (const token of spineTokens) {
    if (candidateTokens.has(token)) {
      overlapCount += 1;
    }
  }

  const overlapRatio = overlapCount / spineTokens.size;
  if (overlapRatio >= 0.78) {
    return { matched: true, confidence: 'title-brand' };
  }

  return { matched: false, confidence: 'none' };
}

function isVerifiedPricedOffer(offer: StoreOffer): boolean {
  return offer.price !== null && Number.isFinite(offer.price) && !offer.isSearchFallback;
}

/**
 * Sorts verified priced offers cheapest-first, followed by fallback/null-price
 * offers alphabetically by retailerName.
 */
export function sortOffers(offers: StoreOffer[]): StoreOffer[] {
  return [...offers].sort((a, b) => {
    const aVerified = isVerifiedPricedOffer(a);
    const bVerified = isVerifiedPricedOffer(b);

    if (aVerified && bVerified) {
      const priceDiff = (a.price as number) - (b.price as number);
      if (priceDiff !== 0) return priceDiff;
      return a.retailerName.localeCompare(b.retailerName);
    }

    if (aVerified !== bVerified) {
      return aVerified ? -1 : 1;
    }

    return a.retailerName.localeCompare(b.retailerName);
  });
}
