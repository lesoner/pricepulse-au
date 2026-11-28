import { createHash, createHmac } from 'node:crypto';
import { load } from 'cheerio';
import type { StoreOffer } from '../../../shared/types.js';
import { isPriceSane, scoreTitleMatch } from '../core/matcher.js';
import { normalizeModelKey } from '../core/modelCode.js';
import type { AdapterOptions, NormalizedProduct, RetailerAdapter } from './types.js';

const AMAZON_ORIGIN = 'https://www.amazon.com.au';
const PAAPI_HOST = 'webservices.amazon.com.au';
const PAAPI_PATH = '/paapi5/searchitems';
const PAAPI_ENDPOINT = `https://${PAAPI_HOST}${PAAPI_PATH}`;
const PAAPI_REGION = 'us-west-2';
const PAAPI_SERVICE = 'ProductAdvertisingAPI';
const PAAPI_TARGET = 'com.amazon.paapi5.v1.ProductAdvertisingAPIv1.SearchItems';

const DEFAULT_TIMEOUT_MS = 15_000;
const REQUEST_DELAY_MS = 500;
const PAAPI_REQUEST_DELAY_MS = 1_100;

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

export interface AmazonPaApiCredentials {
  accessKey: string;
  secretKey: string;
  partnerTag: string;
}

interface CandidateMatch {
  price: number;
  wasPrice: number | null;
  url: string;
  inStock: boolean;
  confidence: 'exact-model' | 'title-brand';
}

interface PaApiItem {
  ASIN?: string;
  DetailPageURL?: string;
  ItemInfo?: {
    Title?: { DisplayValue?: string };
    ManufactureInfo?: {
      Model?: { DisplayValue?: string };
      ItemPartNumber?: { DisplayValue?: string };
    };
  };
  Offers?: {
    Listings?: Array<{
      Price?: { Amount?: number };
      SavingBasis?: { Amount?: number };
      Availability?: { Type?: string };
    }>;
  };
}

interface PaApiSearchResponse {
  SearchResult?: {
    Items?: PaApiItem[];
  };
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

/**
 * Signs an Amazon PA-API 5.0 SearchItems POST payload using AWS Signature Version 4.
 */
export function buildPaApiSignedHeaders(
  payload: string,
  creds: AmazonPaApiCredentials,
  now: Date = new Date(),
): Record<string, string> {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const contentType = 'application/json; charset=utf-8';
  const contentEncoding = 'amz-1.0';

  const canonicalHeaders =
    `content-encoding:${contentEncoding}\n` +
    `content-type:${contentType}\n` +
    `host:${PAAPI_HOST}\n` +
    `x-amz-date:${amzDate}\n` +
    `x-amz-target:${PAAPI_TARGET}\n`;
  const signedHeaders = 'content-encoding;content-type;host;x-amz-date;x-amz-target';
  const payloadHash = sha256Hex(payload);

  const canonicalRequest = [
    'POST',
    PAAPI_PATH,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${PAAPI_REGION}/${PAAPI_SERVICE}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${creds.secretKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, PAAPI_REGION);
  const kService = hmacSha256(kRegion, PAAPI_SERVICE);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  return {
    'Content-Encoding': contentEncoding,
    'Content-Type': contentType,
    Host: PAAPI_HOST,
    'X-Amz-Date': amzDate,
    'X-Amz-Target': PAAPI_TARGET,
    Authorization: `AWS4-HMAC-SHA256 Credential=${creds.accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

function readPaApiCredentialsFromEnv(): AmazonPaApiCredentials | null {
  const accessKey = process.env.AMAZON_PAAPI_ACCESS_KEY?.trim() ?? '';
  const secretKey = process.env.AMAZON_PAAPI_SECRET_KEY?.trim() ?? '';
  const partnerTag = process.env.AMAZON_PAAPI_PARTNER_TAG?.trim() ?? '';
  if (!accessKey || !secretKey || !partnerTag) return null;
  return { accessKey, secretKey, partnerTag };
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
 * Amazon AU comparison adapter.
 *
 * Uses official Amazon PA-API 5.0 when `AMAZON_PAAPI_ACCESS_KEY`,
 * `AMAZON_PAAPI_SECRET_KEY`, and `AMAZON_PAAPI_PARTNER_TAG` are configured;
 * otherwise falls back to polite HTML search with a CAPTCHA circuit breaker.
 */
export class AmazonAuAdapter implements RetailerAdapter {
  readonly id = 'amazon' as const;
  readonly name = 'Amazon AU';
  readonly supportsCatalogue = false;
  readonly supportsComparison = true;

  private readonly paApiCreds: AmazonPaApiCredentials | null;
  private blocked = false;
  private lastRequestAt = 0;

  constructor(credentials?: AmazonPaApiCredentials | null) {
    this.paApiCreds = credentials === undefined ? readPaApiCredentialsFromEnv() : credentials;
  }

  get isPaApiEnabled(): boolean {
    return this.paApiCreds !== null;
  }

  buildSearchUrl(query: string): string {
    const base = `${AMAZON_ORIGIN}/s?k=${encodeURIComponent(query)}`;
    return this.paApiCreds
      ? `${base}&tag=${encodeURIComponent(this.paApiCreds.partnerTag)}`
      : base;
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

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    options?: AdapterOptions,
  ): Promise<Response> {
    const controller = new AbortController();
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    const externalSignal = options?.signal;
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      return await fetch(url, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  private async waitPacing(delayMs: number, signal?: AbortSignal): Promise<void> {
    if (this.lastRequestAt > 0) {
      const elapsed = Date.now() - this.lastRequestAt;
      if (elapsed < delayMs) {
        await sleep(delayMs - elapsed, signal);
      }
    }
    this.lastRequestAt = Date.now();
  }

  async findMatch(product: NormalizedProduct, options?: AdapterOptions): Promise<StoreOffer> {
    const query = buildSearchQuery(product);
    const searchUrl = this.buildSearchUrl(query);

    if (this.blocked || options?.signal?.aborted) {
      return this.buildFallbackOffer(searchUrl);
    }

    if (this.paApiCreds) {
      return this.findMatchViaPaApi(product, query, searchUrl, this.paApiCreds, options);
    }

    return this.findMatchViaHtml(product, searchUrl, options);
  }

  private async findMatchViaPaApi(
    product: NormalizedProduct,
    query: string,
    searchUrl: string,
    creds: AmazonPaApiCredentials,
    options?: AdapterOptions,
  ): Promise<StoreOffer> {
    try {
      await this.waitPacing(PAAPI_REQUEST_DELAY_MS, options?.signal);

      const payload = JSON.stringify({
        Keywords: query,
        PartnerTag: creds.partnerTag,
        PartnerType: 'Associates',
        Marketplace: 'www.amazon.com.au',
        ItemCount: 5,
        Resources: [
          'ItemInfo.Title',
          'ItemInfo.ManufactureInfo',
          'Offers.Listings.Price',
          'Offers.Listings.SavingBasis',
          'Offers.Listings.Availability.Type',
        ],
      });

      const headers = buildPaApiSignedHeaders(payload, creds);
      const response = await this.fetchWithTimeout(
        PAAPI_ENDPOINT,
        {
          method: 'POST',
          headers,
          body: payload,
        },
        options,
      );

      if (response.status === 429 || response.status === 401 || response.status === 403) {
        this.blocked = true;
        return this.buildFallbackOffer(searchUrl);
      }

      if (!response.ok) {
        return this.buildFallbackOffer(searchUrl);
      }

      const data = (await response.json()) as PaApiSearchResponse;
      const best = this.parsePaApiBestMatch(data.SearchResult?.Items ?? [], product);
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
        inStock: best.inStock,
        lastChecked: new Date().toISOString(),
        matchConfidence: best.confidence,
      };
    } catch {
      return this.buildFallbackOffer(searchUrl);
    }
  }

  private parsePaApiBestMatch(items: PaApiItem[], product: NormalizedProduct): CandidateMatch | null {
    const targetModelKey = product.modelCode ? normalizeModelKey(product.modelCode) : '';
    let best: CandidateMatch | null = null;

    for (const item of items) {
      const candidateTitle = item.ItemInfo?.Title?.DisplayValue?.trim() ?? '';
      const detailUrl = item.DetailPageURL?.trim() ?? '';
      const listing = item.Offers?.Listings?.[0];
      const price = listing?.Price?.Amount;
      if (!candidateTitle || !detailUrl || typeof price !== 'number' || !Number.isFinite(price)) {
        continue;
      }
      if (!isPriceSane(price, product.spinePrice)) continue;

      const partNumber =
        item.ItemInfo?.ManufactureInfo?.ItemPartNumber?.DisplayValue ??
        item.ItemInfo?.ManufactureInfo?.Model?.DisplayValue ??
        '';
      const candidateModelKey = partNumber ? normalizeModelKey(partNumber) : '';
      const exactPartMatch =
        targetModelKey.length >= 4 &&
        candidateModelKey.length >= 4 &&
        candidateModelKey === targetModelKey;

      let confidence: 'exact-model' | 'title-brand' | null = null;
      if (exactPartMatch) {
        confidence = 'exact-model';
      } else {
        const match = scoreTitleMatch(product, candidateTitle);
        if (match.matched && match.confidence !== 'none') {
          confidence = match.confidence;
        }
      }
      if (!confidence) continue;

      const savingBasis = listing?.SavingBasis?.Amount;
      const wasPrice =
        typeof savingBasis === 'number' && Number.isFinite(savingBasis) && savingBasis > price
          ? savingBasis
          : null;
      const inStock = listing?.Availability?.Type !== 'OutOfStock';

      if (
        !best ||
        confidenceRank(confidence) > confidenceRank(best.confidence) ||
        (confidence === best.confidence && price < best.price)
      ) {
        best = {
          price,
          wasPrice,
          url: detailUrl,
          inStock,
          confidence,
        };
      }
    }

    return best;
  }

  private async findMatchViaHtml(
    product: NormalizedProduct,
    searchUrl: string,
    options?: AdapterOptions,
  ): Promise<StoreOffer> {
    try {
      await this.waitPacing(REQUEST_DELAY_MS, options?.signal);

      const response = await this.fetchWithTimeout(
        searchUrl,
        { headers: CHROME_AU_HEADERS },
        options,
      );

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
        inStock: best.inStock,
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
          inStock: true,
          confidence: match.confidence,
        };
      }
    });

    return best;
  }
}
