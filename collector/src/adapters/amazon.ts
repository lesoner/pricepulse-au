import { load } from 'cheerio';
import type { StoreOffer } from '../../../shared/types.js';
import { isPriceSane, scoreTitleMatch } from '../core/matcher.js';
import type { AdapterOptions, NormalizedProduct, RetailerAdapter } from './types.js';

const AMAZON_ORIGIN = 'https://www.amazon.com.au';
const DEFAULT_TIMEOUT_MS = 15_000;
const REQUEST_DELAY_MS = 500;

const CHROME_AU_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
  'Accept-Language': 'en-AU,en;q=0.9',
  'Cache-Control': 'no-cache',
  Pragma: 'no-cache',
  'Upgrade-Insecure-Requests': '1',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
};

const CAPTCHA_PATTERN = /validateCaptcha|Robot Check|captcha/i;

interface CandidateMatch {
  price: number;
  wasPrice: number | null;
  url: string;
  confidence: 'exact-model' | 'title-brand';
}

function parseAudPrice(raw: string): number | null {
  const match = raw.match(/(\d[\d,]*(?:\.\d{1,2})?)/);
  if (!match) return null;
  const parsed = Number.parseFloat(match[1].replace(/,/g, ''));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function cleanAmazonUrl(href: string): string | null {
  try {
    const resolved = new URL(href, AMAZON_ORIGIN);
    if (!resolved.hostname.endsWith('amazon.com.au')) {
      return null;
    }
    const cleanPath = resolved.pathname.replace(/\/ref=[^/]*$/, '');
    return `${resolved.origin}${cleanPath}`;
  } catch {
    return null;
  }
}

function buildSearchQuery(product: NormalizedProduct): string {
  if (product.modelCode) return product.modelCode;
  const titlePrefix = product.title.split(' ').slice(0, 6).join(' ');
  if (product.brand && product.brand.toLowerCase() !== 'unknown') {
    return `${product.brand} ${titlePrefix}`;
  }
  return titlePrefix;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function confidenceRank(confidence: 'exact-model' | 'title-brand'): number {
  return confidence === 'exact-model' ? 2 : 1;
}

/**
 * Best-effort Amazon AU search comparison adapter with a run-scoped circuit
 * breaker for rate limits and CAPTCHA challenges.
 */
export class AmazonAuAdapter implements RetailerAdapter {
  readonly id = 'amazon' as const;
  readonly name = 'Amazon AU';
  readonly supportsCatalogue = false;
  readonly supportsComparison = true;

  private blocked = false;
  private lastRequestAt = 0;

  buildSearchUrl(query: string): string {
    return `${AMAZON_ORIGIN}/s?k=${encodeURIComponent(query)}`;
  }

  private buildFallbackOffer(searchUrl: string): StoreOffer {
    return {
      retailerId: this.id,
      retailerName: this.name,
      price: null,
      url: searchUrl,
      isSearchFallback: true,
      lastChecked: new Date().toISOString(),
      matchConfidence: 'fallback',
    };
  }

  private async fetchSearchHtml(url: string, options?: AdapterOptions): Promise<Response> {
    const controller = new AbortController();
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    const externalSignal = options?.signal;
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      return await fetch(url, {
        headers: CHROME_AU_HEADERS,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async findMatch(product: NormalizedProduct, options?: AdapterOptions): Promise<StoreOffer> {
    const searchUrl = this.buildSearchUrl(buildSearchQuery(product));

    if (this.blocked || options?.signal?.aborted) {
      return this.buildFallbackOffer(searchUrl);
    }

    try {
      if (this.lastRequestAt > 0) {
        const elapsed = Date.now() - this.lastRequestAt;
        if (elapsed < REQUEST_DELAY_MS) {
          await sleep(REQUEST_DELAY_MS - elapsed, options?.signal);
        }
      }

      this.lastRequestAt = Date.now();
      const response = await this.fetchSearchHtml(searchUrl, options);

      if (response.status === 503 || response.status === 429) {
        this.blocked = true;
        return this.buildFallbackOffer(searchUrl);
      }

      if (!response.ok) {
        return this.buildFallbackOffer(searchUrl);
      }

      const html = await response.text();
      if (CAPTCHA_PATTERN.test(html)) {
        this.blocked = true;
        return this.buildFallbackOffer(searchUrl);
      }

      const best = this.parseBestMatch(html, product);
      if (!best) {
        return this.buildFallbackOffer(searchUrl);
      }

      return {
        retailerId: this.id,
        retailerName: this.name,
        price: best.price,
        ...(best.wasPrice !== null ? { wasPrice: best.wasPrice } : {}),
        url: best.url,
        isSearchFallback: false,
        inStock: true,
        lastChecked: new Date().toISOString(),
        matchConfidence: best.confidence,
      };
    } catch {
      return this.buildFallbackOffer(searchUrl);
    }
  }

  private parseBestMatch(html: string, product: NormalizedProduct): CandidateMatch | null {
    const $ = load(html);
    let best: CandidateMatch | null = null;

    $('[data-component-type="s-search-result"][data-asin]').each((_, element) => {
      const card = $(element);
      const asin = card.attr('data-asin')?.trim();
      if (!asin || card.hasClass('AdHolder')) return;

      const titleRecipe = card.find('div[data-cy="title-recipe"]');
      const linkEl = titleRecipe.find('a:has(h2)').first();
      const href = linkEl.attr('href')?.trim() ?? '';
      if (!href || href.includes('/sspa/click')) return;

      const candidateTitle = (
        linkEl.find('h2').first().text() || titleRecipe.find('h2').first().text()
      ).trim();
      if (!candidateTitle) return;

      const priceText = card
        .find('div[data-cy="price-recipe"] .a-price:not(.a-text-price) .a-offscreen')
        .first()
        .text()
        .trim();
      const price = parseAudPrice(priceText);
      if (price === null || !isPriceSane(price, product.spinePrice)) return;

      const match = scoreTitleMatch(product, candidateTitle);
      if (!match.matched || match.confidence === 'none') return;

      const candidateUrl = cleanAmazonUrl(href);
      if (!candidateUrl) return;

      const wasPriceText = card
        .find('div[data-cy="price-recipe"] .a-price.a-text-price .a-offscreen')
        .first()
        .text()
        .trim();
      const parsedWasPrice = parseAudPrice(wasPriceText);
      const wasPrice = parsedWasPrice !== null && parsedWasPrice > price ? parsedWasPrice : null;

      if (
        !best ||
        confidenceRank(match.confidence) > confidenceRank(best.confidence) ||
        (match.confidence === best.confidence && price < best.price)
      ) {
        best = {
          price,
          wasPrice,
          url: candidateUrl,
          confidence: match.confidence,
        };
      }
    });

    return best;
  }
}
