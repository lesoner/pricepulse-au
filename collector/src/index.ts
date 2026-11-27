import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CATEGORIES,
  type CategoryId,
  type DealItem,
  type DealsFeed,
  type ProductHistory,
  type RetailerId,
  type RetailerRunStatus,
  type StoreOffer,
} from '../../shared/types.js';
import { AmazonAuAdapter } from './adapters/amazon.js';
import { BigWAdapter } from './adapters/bigw.js';
import { CentreComAdapter } from './adapters/centrecom.js';
import { GoodGuysAdapter } from './adapters/goodguys.js';
import { HarveyNormanAdapter } from './adapters/harveynorman.js';
import { JbHiFiAdapter } from './adapters/jbhifi.js';
import { OfficeworksAdapter } from './adapters/officeworks.js';
import type { NormalizedProduct, RawProduct, RetailerAdapter } from './adapters/types.js';
import { computeHistoryStats, getSydneyDateString, mergeHistory } from './core/history.js';
import { sortOffers } from './core/matcher.js';
import { normalizeRawProduct } from './core/normalize.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT_DIR = path.resolve(__dirname, '../../web/public/data');

interface CliOptions {
  categories: CategoryId[];
  maxPerCategory: number;
  maxAmazon: number;
  outDir: string;
  skipAmazon: boolean;
}

function parseCliArgs(argv: string[]): CliOptions {
  const validCategories = new Set<string>(CATEGORIES.map((c) => c.id));
  let categories: CategoryId[] = CATEGORIES.map((c) => c.id);
  let maxPerCategory = 150;
  let maxAmazon = 30;
  let outDir = DEFAULT_OUT_DIR;
  let skipAmazon = false;

  for (const arg of argv) {
    if (arg.startsWith('--max-per-category=')) {
      const parsed = Number(arg.slice('--max-per-category='.length));
      if (Number.isFinite(parsed) && parsed > 0) {
        maxPerCategory = Math.floor(parsed);
      }
    } else if (arg.startsWith('--max-amazon=')) {
      const parsed = Number(arg.slice('--max-amazon='.length));
      if (Number.isFinite(parsed) && parsed >= 0) {
        maxAmazon = Math.floor(parsed);
      }
    } else if (arg.startsWith('--categories=')) {
      const requested = arg
        .slice('--categories='.length)
        .split(',')
        .map((s) => s.trim())
        .filter((s): s is CategoryId => validCategories.has(s));
      if (requested.length > 0) {
        categories = requested;
      }
    } else if (arg.startsWith('--out-dir=')) {
      outDir = path.resolve(arg.slice('--out-dir='.length));
    } else if (arg === '--skip-amazon') {
      skipAmazon = true;
    }
  }

  return { categories, maxPerCategory, maxAmazon, outDir, skipAmazon };
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await worker(items[current], current);
    }
  });

  await Promise.all(workers);
  return results;
}

async function readExistingHistory(historyPath: string): Promise<ProductHistory | null> {
  try {
    const raw = await readFile(historyPath, 'utf8');
    return JSON.parse(raw) as ProductHistory;
  } catch {
    return null;
  }
}

function makeSpineOffer(product: NormalizedProduct, adapterName: string, nowIso: string): StoreOffer {
  return {
    retailerId: product.spineRetailerId,
    retailerName: adapterName,
    price: product.spinePrice,
    wasPrice: product.rrp,
    url: product.url,
    isSearchFallback: false,
    inStock: product.inStock ?? true,
    lastChecked: nowIso,
    matchConfidence: 'spine',
  };
}

function makeFallbackOffer(adapter: RetailerAdapter, product: NormalizedProduct, nowIso: string): StoreOffer {
  const query = product.modelCode || product.title;
  return {
    retailerId: adapter.id,
    retailerName: adapter.name,
    price: null,
    wasPrice: null,
    url: adapter.buildSearchUrl(query),
    isSearchFallback: true,
    lastChecked: nowIso,
    matchConfidence: 'fallback',
  };
}

export async function runCollector(opts: CliOptions): Promise<DealsFeed> {
  const startedAt = Date.now();
  const nowIso = new Date().toISOString();
  const todayDate = getSydneyDateString();

  const jbAdapter = new JbHiFiAdapter();
  const goodGuysAdapter = new GoodGuysAdapter();
  const officeworksAdapter = new OfficeworksAdapter();
  const bigWAdapter = new BigWAdapter();
  const centreComAdapter = new CentreComAdapter();
  const amazonAdapter = new AmazonAuAdapter();
  const harveyNormanAdapter = new HarveyNormanAdapter();

  const retailerStatus: Record<RetailerId, RetailerRunStatus> = {
    jbhifi: { ok: false, mode: 'error', itemCount: 0 },
    goodguys: { ok: false, mode: 'error', itemCount: 0 },
    officeworks: { ok: false, mode: 'error', itemCount: 0 },
    bigw: { ok: false, mode: 'error', itemCount: 0 },
    centrecom: { ok: false, mode: 'error', itemCount: 0 },
    amazon: { ok: false, mode: 'fallback', itemCount: 0 },
    harveynorman: {
      ok: true,
      mode: 'fallback',
      itemCount: 0,
      message: 'Pre-filled search link fallback (Imperva challenge)',
    },
  };

  // Step 1: Fetch catalogue spine (JB Hi-Fi primary, The Good Guys co-spine fallback)
  let spineAdapter: RetailerAdapter = jbAdapter;
  let rawProducts: RawProduct[] = [];

  try {
    rawProducts = await jbAdapter.fetchDeals(opts.categories, {
      maxPerCategory: opts.maxPerCategory,
    });
    if (rawProducts.length > 0) {
      retailerStatus.jbhifi = { ok: true, mode: 'live', itemCount: rawProducts.length };
    } else {
      retailerStatus.jbhifi = {
        ok: false,
        mode: 'error',
        itemCount: 0,
        message: 'Returned 0 discounted items; falling back to The Good Guys spine',
      };
    }
  } catch (err) {
    retailerStatus.jbhifi = {
      ok: false,
      mode: 'error',
      itemCount: 0,
      message: err instanceof Error ? err.message : String(err),
    };
  }

  if (rawProducts.length === 0) {
    spineAdapter = goodGuysAdapter;
    rawProducts = await goodGuysAdapter.fetchDeals(opts.categories, {
      maxPerCategory: opts.maxPerCategory,
    });
    retailerStatus.goodguys = {
      ok: rawProducts.length > 0,
      mode: rawProducts.length > 0 ? 'live' : 'error',
      itemCount: rawProducts.length,
    };
  }

  // Step 2: Normalise and deduplicate spine items by deterministic product ID
  const byId = new Map<string, NormalizedProduct>();
  for (const raw of rawProducts) {
    const normalized = normalizeRawProduct(raw);
    if (!normalized) continue;
    const existing = byId.get(normalized.id);
    if (!existing || normalized.spinePrice < existing.spinePrice) {
      byId.set(normalized.id, normalized);
    }
  }
  const products = Array.from(byId.values());

  // Step 3: Cross-store price comparison
  const fastCompareConfigs: Array<{ adapter: RetailerAdapter; concurrency: number; timeoutMs: number; budgetMs: number }> = [
    { adapter: spineAdapter.id === 'jbhifi' ? goodGuysAdapter : jbAdapter, concurrency: 15, timeoutMs: 5000, budgetMs: 180_000 },
    { adapter: officeworksAdapter, concurrency: 15, timeoutMs: 5000, budgetMs: 180_000 },
    { adapter: bigWAdapter, concurrency: 10, timeoutMs: 4000, budgetMs: 180_000 },
    { adapter: centreComAdapter, concurrency: 10, timeoutMs: 4000, budgetMs: 180_000 },
  ];

  const offersByProductId = new Map<string, StoreOffer[]>();
  for (const product of products) {
    offersByProductId.set(product.id, [
      makeSpineOffer(product, spineAdapter.name, nowIso),
    ]);
  }

  console.log(`[PricePulse] Spine (${spineAdapter.id}) ready: ${products.length} deals. Comparing across 4 live JSON retailers in parallel...`);

  // Run all 4 fast JSON API comparison adapters concurrently with per-adapter time budget
  await Promise.all(
    fastCompareConfigs.map(async ({ adapter, concurrency, timeoutMs, budgetMs }) => {
      const adapterStart = Date.now();
      let matchedCount = 0;
      let budgetExceeded = false;

      await runWithConcurrency(products, concurrency, async (product) => {
        if (Date.now() - adapterStart > budgetMs) {
          budgetExceeded = true;
          offersByProductId.get(product.id)!.push(makeFallbackOffer(adapter, product, nowIso));
          return;
        }
        try {
          const offer = await adapter.findMatch(product, { timeoutMs });
          if (!offer.isSearchFallback && offer.price !== null) {
            matchedCount++;
          }
          offersByProductId.get(product.id)!.push(offer);
        } catch {
          offersByProductId.get(product.id)!.push(makeFallbackOffer(adapter, product, nowIso));
        }
      });

      const sec = ((Date.now() - adapterStart) / 1000).toFixed(1);
      console.log(
        `[PricePulse] ${adapter.id}: ${matchedCount}/${products.length} matched in ${sec}s${budgetExceeded ? ' (time budget reached, remainder fallback)' : ''}`
      );
      retailerStatus[adapter.id] = {
        ok: true,
        mode: matchedCount > 0 ? 'live' : 'fallback',
        itemCount: matchedCount,
        ...(budgetExceeded ? { message: 'Partial live comparison (time budget cap)' } : {}),
      };
    })
  );

  // Run Amazon AU sequentially (polite pacing + built-in CAPTCHA circuit breaker + per-run cap)
  let amazonMatched = 0;
  let amazonAttempted = 0;
  for (const product of products) {
    if (opts.skipAmazon || amazonAttempted >= opts.maxAmazon) {
      offersByProductId.get(product.id)!.push(makeFallbackOffer(amazonAdapter, product, nowIso));
      continue;
    }
    amazonAttempted++;
    try {
      const offer = await amazonAdapter.findMatch(product);
      if (!offer.isSearchFallback && offer.price !== null) {
        amazonMatched++;
      }
      offersByProductId.get(product.id)!.push(offer);
    } catch {
      offersByProductId.get(product.id)!.push(makeFallbackOffer(amazonAdapter, product, nowIso));
    }
  }
  retailerStatus.amazon = {
    ok: true,
    mode: amazonMatched > 0 ? 'live' : 'fallback',
    itemCount: amazonMatched,
  };

  // Add Harvey Norman clean pre-filled search links
  for (const product of products) {
    const hnOffer = await harveyNormanAdapter.findMatch(product);
    offersByProductId.get(product.id)!.push(hnOffer);
  }
  retailerStatus.harveynorman.itemCount = products.length;

  // Step 4: Merge 365-day rolling history and build DealItem[]
  const historyDir = path.join(opts.outDir, 'history');
  await mkdir(historyDir, { recursive: true });

  const deals: DealItem[] = [];
  for (const product of products) {
    const sortedOffers = sortOffers(offersByProductId.get(product.id) ?? []);
    const verifiedOffers = sortedOffers.filter(
      (o) => !o.isSearchFallback && o.price !== null && o.price > 0
    );
    if (verifiedOffers.length === 0) continue;

    const cheapest = verifiedOffers[0];
    const bestPrice = cheapest.price as number;
    const bestRetailerId = cheapest.retailerId;

    // Ensure RRP is at least as high as any store's verified wasPrice or spine RRP
    const rrp = Math.max(
      product.rrp,
      ...verifiedOffers.map((o) => (o.wasPrice && o.wasPrice > 0 ? o.wasPrice : 0))
    );
    if (rrp <= bestPrice) continue;

    const savingsDollars = Number((rrp - bestPrice).toFixed(2));
    const savingsPercent = Math.round((savingsDollars / rrp) * 100);
    if (savingsPercent <= 0) continue;

    const historyPath = path.join(historyDir, `${product.id}.json`);
    const existingHistory = await readExistingHistory(historyPath);
    const updatedHistory = mergeHistory(
      existingHistory,
      {
        id: product.id,
        title: product.title,
        rrp,
        offers: sortedOffers,
        bestPrice,
      },
      todayDate,
      365
    );
    await writeFile(historyPath, `${JSON.stringify(updatedHistory, null, 2)}\n`, 'utf8');

    const stats = computeHistoryStats(updatedHistory, bestPrice, rrp);

    deals.push({
      id: product.id,
      title: product.title,
      brand: product.brand,
      modelCode: product.modelCode,
      category: product.category,
      imageUrl: product.imageUrl,
      rrp,
      bestPrice,
      bestRetailerId,
      savingsDollars,
      savingsPercent,
      trackedLow: stats.trackedLow,
      trackedAvg: stats.trackedAvg,
      dropVsAvgPercent: stats.dropVsAvgPercent,
      daysOnSale: stats.daysOnSale,
      firstSeenOnSale: stats.firstSeenOnSale,
      lastUpdated: nowIso,
      offers: sortedOffers,
    });
  }

  deals.sort(
    (a, b) => b.savingsPercent - a.savingsPercent || b.savingsDollars - a.savingsDollars
  );

  const feed: DealsFeed = {
    generatedAt: nowIso,
    spineRetailer: spineAdapter.id,
    retailerStatus,
    deals,
  };

  await mkdir(opts.outDir, { recursive: true });
  await writeFile(
    path.join(opts.outDir, 'deals.json'),
    `${JSON.stringify(feed, null, 2)}\n`,
    'utf8'
  );

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `[PricePulse] Collected ${deals.length} deals (spine: ${spineAdapter.id}) in ${elapsedSec}s`
  );
  for (const [id, status] of Object.entries(retailerStatus)) {
    console.log(
      `  - ${id}: ${status.mode} (${status.itemCount} items)${status.message ? ` — ${status.message}` : ''}`
    );
  }

  return feed;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const cliOpts = parseCliArgs(process.argv.slice(2));
  runCollector(cliOpts).catch((err) => {
    console.error('[PricePulse] Collector failed:', err);
    process.exitCode = 1;
  });
}
