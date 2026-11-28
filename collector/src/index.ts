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
import { CameraHouseAdapter } from './adapters/camerahouse.js';
import { CentreComAdapter } from './adapters/centrecom.js';
import { CommissionFactoryFeedStore } from './adapters/commissionFactory.js';
import { GoodGuysAdapter } from './adapters/goodguys.js';
import { HarveyNormanAdapter } from './adapters/harveynorman.js';
import { JbHiFiAdapter } from './adapters/jbhifi.js';
import { LenovoAuAdapter } from './adapters/lenovo.js';
import { LenovoOutletAuAdapter } from './adapters/lenovoOutlet.js';
import { MwaveAdapter } from './adapters/mwave.js';
import { OfficeworksAdapter } from './adapters/officeworks.js';
import { PcCaseGearAdapter } from './adapters/pccasegear.js';
import { PleAdapter } from './adapters/ple.js';
import { SamsungAuAdapter } from './adapters/samsung.js';
import {
  BingLeeAdapter,
  DellAuAdapter,
  HpAuAdapter,
  UmartAdapter,
} from './adapters/searchFallbacks.js';
import { TedsAdapter } from './adapters/teds.js';
import type { NormalizedProduct, RawProduct, RetailerAdapter } from './adapters/types.js';
import { computeHistoryStats, getSydneyDateString, mergeHistory } from './core/history.js';
import { sortOffers } from './core/matcher.js';
import { mergeSpineBatches, type SpineBatch } from './core/mergeSpines.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT_DIR = path.resolve(__dirname, '../../web/public/data');

const ALL_CATEGORIES = new Set<CategoryId>(CATEGORIES.map((c) => c.id));
const PC_TECH_CATEGORIES = new Set<CategoryId>([
  'computers',
  'monitors',
  'keyboards-mice',
  'headphones',
  'audio',
]);
const UMART_CATEGORIES = new Set<CategoryId>([
  'computers',
  'monitors',
  'keyboards-mice',
  'headphones',
  'audio',
  'tablets',
  'phones',
]);
const CAMERA_CATEGORIES = new Set<CategoryId>(['cameras']);

interface CliOptions {
  categories: CategoryId[];
  maxPerCategory: number;
  maxSecondaryPerCategory: number;
  maxAmazon: number;
  outDir: string;
  skipAmazon: boolean;
}

function parseCliArgs(argv: string[]): CliOptions {
  const validCategories = new Set<string>(CATEGORIES.map((c) => c.id));
  let categories: CategoryId[] = CATEGORIES.map((c) => c.id);
  let maxPerCategory = 150;
  let maxSecondaryPerCategory = 50;
  let maxAmazon = 30;
  let outDir = DEFAULT_OUT_DIR;
  let skipAmazon = false;

  for (const arg of argv) {
    if (arg.startsWith('--max-per-category=')) {
      const parsed = Number(arg.slice('--max-per-category='.length));
      if (Number.isFinite(parsed) && parsed > 0) {
        maxPerCategory = Math.floor(parsed);
      }
    } else if (arg.startsWith('--max-secondary-per-category=')) {
      const parsed = Number(arg.slice('--max-secondary-per-category='.length));
      if (Number.isFinite(parsed) && parsed > 0) {
        maxSecondaryPerCategory = Math.floor(parsed);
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

  return {
    categories,
    maxPerCategory,
    maxSecondaryPerCategory: Math.min(maxSecondaryPerCategory, maxPerCategory),
    maxAmazon,
    outDir,
    skipAmazon,
  };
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

function hasOfferFrom(offers: StoreOffer[], retailerId: RetailerId): boolean {
  return offers.some((o) => o.retailerId === retailerId);
}

interface CompareAdapterConfig {
  adapter: RetailerAdapter;
  concurrency: number;
  timeoutMs: number;
  budgetMs: number;
  categories: Set<CategoryId>;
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
  const pleAdapter = new PleAdapter();
  const mwaveAdapter = new MwaveAdapter();
  const pcCaseGearAdapter = new PcCaseGearAdapter();
  const cameraHouseAdapter = new CameraHouseAdapter();
  const tedsAdapter = new TedsAdapter();
  const samsungAdapter = new SamsungAuAdapter();
  const lenovoAdapter = new LenovoAuAdapter();
  const lenovoOutletAdapter = new LenovoOutletAuAdapter();
  const amazonAdapter = new AmazonAuAdapter();
  const harveyNormanAdapter = new HarveyNormanAdapter();
  const bingLeeAdapter = new BingLeeAdapter();
  const umartAdapter = new UmartAdapter();
  const hpAdapter = new HpAuAdapter();
  const dellAdapter = new DellAuAdapter();
  const cfFeedStore = new CommissionFactoryFeedStore();

  const retailerStatus: Record<RetailerId, RetailerRunStatus> = {
    jbhifi: { ok: false, mode: 'error', itemCount: 0 },
    goodguys: { ok: false, mode: 'error', itemCount: 0 },
    officeworks: { ok: false, mode: 'error', itemCount: 0 },
    bigw: { ok: false, mode: 'error', itemCount: 0 },
    centrecom: { ok: false, mode: 'error', itemCount: 0 },
    ple: { ok: false, mode: 'error', itemCount: 0 },
    mwave: { ok: false, mode: 'error', itemCount: 0 },
    pccasegear: { ok: false, mode: 'error', itemCount: 0 },
    camerahouse: { ok: false, mode: 'error', itemCount: 0 },
    teds: { ok: false, mode: 'error', itemCount: 0 },
    samsung: { ok: false, mode: 'error', itemCount: 0 },
    lenovo: { ok: false, mode: 'error', itemCount: 0 },
    'lenovo-outlet': { ok: false, mode: 'error', itemCount: 0 },
    amazon: { ok: false, mode: 'fallback', itemCount: 0 },
    harveynorman: {
      ok: true,
      mode: 'fallback',
      itemCount: 0,
      message: 'Pre-filled search link fallback (Imperva challenge)',
    },
    binglee: {
      ok: true,
      mode: 'fallback',
      itemCount: 0,
      message: 'Pre-filled search link fallback (awaiting Commission Factory feed)',
    },
    umart: {
      ok: true,
      mode: 'fallback',
      itemCount: 0,
      message: 'Pre-filled search link fallback (autocomplete-only API)',
    },
    hp: {
      ok: true,
      mode: 'fallback',
      itemCount: 0,
      message: 'Pre-filled search link fallback (Akamai bot block)',
    },
    dell: {
      ok: true,
      mode: 'fallback',
      itemCount: 0,
      message: 'Pre-filled search link fallback (Akamai bot block)',
    },
  };

  // Step 1: Fetch all catalogue spines in parallel (JB Hi-Fi & The Good Guys primary, plus AU tech & manufacturer co-spines)
  const spineConfigs: Array<{ adapter: RetailerAdapter; maxPerCategory: number }> = [
    { adapter: jbAdapter, maxPerCategory: opts.maxPerCategory },
    { adapter: goodGuysAdapter, maxPerCategory: opts.maxPerCategory },
    { adapter: pleAdapter, maxPerCategory: opts.maxSecondaryPerCategory },
    { adapter: mwaveAdapter, maxPerCategory: opts.maxSecondaryPerCategory },
    { adapter: cameraHouseAdapter, maxPerCategory: opts.maxSecondaryPerCategory },
    { adapter: tedsAdapter, maxPerCategory: opts.maxSecondaryPerCategory },
    { adapter: samsungAdapter, maxPerCategory: opts.maxSecondaryPerCategory },
    { adapter: lenovoAdapter, maxPerCategory: opts.maxSecondaryPerCategory },
    { adapter: lenovoOutletAdapter, maxPerCategory: opts.maxSecondaryPerCategory },
  ];

  console.log(
    `[PricePulse] Fetching ${spineConfigs.length} catalogue spines in parallel across ${opts.categories.length} categories...`
  );

  const spineResults = await Promise.all(
    spineConfigs.map(async ({ adapter, maxPerCategory }) => {
      const start = Date.now();
      try {
        const rawProducts: RawProduct[] = adapter.fetchDeals
          ? await adapter.fetchDeals(opts.categories, { maxPerCategory, timeoutMs: 20_000 })
          : [];
        const sec = ((Date.now() - start) / 1000).toFixed(1);
        console.log(`[PricePulse] Spine ${adapter.id}: ${rawProducts.length} discounted items in ${sec}s`);
        retailerStatus[adapter.id] = {
          ok: true,
          mode: rawProducts.length > 0 ? 'live' : 'fallback',
          itemCount: rawProducts.length,
        };
        return {
          retailerId: adapter.id,
          retailerName: adapter.name,
          rawProducts,
        } satisfies SpineBatch;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.log(`[PricePulse] Spine ${adapter.id} failed: ${message}`);
        retailerStatus[adapter.id] = {
          ok: false,
          mode: 'error',
          itemCount: 0,
          message,
        };
        return {
          retailerId: adapter.id,
          retailerName: adapter.name,
          rawProducts: [],
        } satisfies SpineBatch;
      }
    })
  );

  // Step 2: Merge and deduplicate across all spines, pre-populating spine offers
  const merged = mergeSpineBatches(spineResults, nowIso);
  const { products, offersByProductId } = merged;
  const activeSpines = spineResults
    .filter((b) => b.rawProducts.length > 0)
    .map((b) => b.retailerId);
  const primarySpine: RetailerId = activeSpines[0] ?? 'jbhifi';

  console.log(
    `[PricePulse] Merged ${products.length} unique deals across ${activeSpines.length} live spines (${activeSpines.join(', ')}).`
  );

  // Step 3: Category-scoped live cross-store price comparison (skipping products already matched by that spine)
  const compareConfigs: CompareAdapterConfig[] = [
    { adapter: jbAdapter, concurrency: 15, timeoutMs: 5000, budgetMs: 120_000, categories: ALL_CATEGORIES },
    { adapter: goodGuysAdapter, concurrency: 15, timeoutMs: 5000, budgetMs: 120_000, categories: ALL_CATEGORIES },
    { adapter: officeworksAdapter, concurrency: 15, timeoutMs: 5000, budgetMs: 120_000, categories: ALL_CATEGORIES },
    { adapter: bigWAdapter, concurrency: 10, timeoutMs: 4000, budgetMs: 90_000, categories: ALL_CATEGORIES },
    { adapter: centreComAdapter, concurrency: 10, timeoutMs: 4000, budgetMs: 90_000, categories: PC_TECH_CATEGORIES },
    { adapter: pleAdapter, concurrency: 8, timeoutMs: 5000, budgetMs: 90_000, categories: PC_TECH_CATEGORIES },
    { adapter: mwaveAdapter, concurrency: 8, timeoutMs: 5000, budgetMs: 90_000, categories: PC_TECH_CATEGORIES },
    { adapter: cameraHouseAdapter, concurrency: 10, timeoutMs: 5000, budgetMs: 60_000, categories: CAMERA_CATEGORIES },
    { adapter: tedsAdapter, concurrency: 8, timeoutMs: 5000, budgetMs: 60_000, categories: CAMERA_CATEGORIES },
  ];

  console.log(
    `[PricePulse] Comparing across ${compareConfigs.length} category-scoped JSON/GraphQL retailers in parallel...`
  );

  await Promise.all(
    compareConfigs.map(async ({ adapter, concurrency, timeoutMs, budgetMs, categories: scopedCategories }) => {
      const adapterStart = Date.now();
      let matchedCount = 0;
      let budgetExceeded = false;

      const eligibleProducts = products.filter(
        (p) =>
          scopedCategories.has(p.category) &&
          !hasOfferFrom(offersByProductId.get(p.id) ?? [], adapter.id)
      );

      await runWithConcurrency(eligibleProducts, concurrency, async (product) => {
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
      const spineCount =
        (merged.uniqueAddedByRetailer[adapter.id] ?? 0) +
        (merged.mergedMatchesByRetailer[adapter.id] ?? 0);
      const totalVerified = spineCount + matchedCount;

      console.log(
        `[PricePulse] ${adapter.id}: ${matchedCount}/${eligibleProducts.length} compared (+${spineCount} spine) in ${sec}s${budgetExceeded ? ' (budget cap)' : ''}`
      );
      retailerStatus[adapter.id] = {
        ok: true,
        mode: totalVerified > 0 ? 'live' : 'fallback',
        itemCount: totalVerified,
        ...(budgetExceeded ? { message: 'Partial live comparison (time budget cap)' } : {}),
      };
    })
  );

  // Bulk-preload PCCaseGear Algolia (~8 requests total to stay below per-IP 429 rate limits)
  const pccgStart = Date.now();
  const pccgIndexed = await pcCaseGearAdapter.preloadCatalog({ timeoutMs: 20_000 });
  let pccgMatched = 0;
  for (const product of products) {
    if (!PC_TECH_CATEGORIES.has(product.category)) continue;
    const offers = offersByProductId.get(product.id)!;
    if (hasOfferFrom(offers, pcCaseGearAdapter.id)) continue;
    const offer = await pcCaseGearAdapter.findMatch(product);
    if (!offer.isSearchFallback && offer.price !== null) {
      pccgMatched++;
    }
    offers.push(offer);
  }
  const pccgSec = ((Date.now() - pccgStart) / 1000).toFixed(1);
  console.log(
    `[PricePulse] pccasegear: ${pccgMatched} matched from ${pccgIndexed} preloaded models in ${pccgSec}s`
  );
  retailerStatus.pccasegear = {
    ok: true,
    mode: pccgMatched > 0 ? 'live' : 'fallback',
    itemCount: pccgMatched,
  };

  // Zero-HTTP direct manufacturer in-memory modelCode comparison (Samsung AU, Lenovo AU, Lenovo Outlet AU)
  const manufacturerCompare: Array<{ adapter: RetailerAdapter; brands: Set<string> }> = [
    { adapter: samsungAdapter, brands: new Set(['samsung']) },
    { adapter: lenovoAdapter, brands: new Set(['lenovo']) },
    { adapter: lenovoOutletAdapter, brands: new Set(['lenovo']) },
  ];

  for (const { adapter, brands } of manufacturerCompare) {
    let cacheMatches = 0;
    for (const product of products) {
      if (!brands.has(product.brand.toLowerCase())) continue;
      const offers = offersByProductId.get(product.id)!;
      if (hasOfferFrom(offers, adapter.id)) continue;
      const offer = await adapter.findMatch(product);
      if (!offer.isSearchFallback && offer.price !== null) {
        cacheMatches++;
      }
      offers.push(offer);
    }
    const spineCount =
      (merged.uniqueAddedByRetailer[adapter.id] ?? 0) +
      (merged.mergedMatchesByRetailer[adapter.id] ?? 0);
    const totalVerified = spineCount + cacheMatches;
    if (retailerStatus[adapter.id].ok) {
      retailerStatus[adapter.id] = {
        ok: true,
        mode: totalVerified > 0 ? 'live' : 'fallback',
        itemCount: totalVerified,
      };
    }
  }

  // Run Amazon AU sequentially (PA-API 5.0 when configured, else polite HTML + CAPTCHA circuit breaker)
  if (amazonAdapter.isPaApiEnabled) {
    console.log('[PricePulse] Amazon AU: PA-API 5.0 credentials detected');
  }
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
    ...(amazonAdapter.isPaApiEnabled ? { message: 'Amazon PA-API 5.0' } : {}),
  };

  // Preload Commission Factory affiliate feeds once per run when secrets are configured
  if (cfFeedStore.isConfigured()) {
    const cfCounts = await cfFeedStore.preload({ timeoutMs: 25_000 });
    const summary = Object.entries(cfCounts)
      .map(([id, n]) => `${id}=${n}`)
      .join(', ');
    console.log(
      `[PricePulse] Commission Factory feeds preloaded: ${summary || 'none matched'}`,
    );
  }

  // Affiliate-feed comparison with zero-HTTP search-link fallbacks (Harvey Norman & Bing Lee all; Umart PC/mobile; HP & Dell brand-scoped)
  let hnMatched = 0;
  let bingLeeMatched = 0;
  let umartCount = 0;
  let hpMatched = 0;
  let hpCount = 0;
  let dellMatched = 0;
  let dellCount = 0;

  for (const product of products) {
    const offers = offersByProductId.get(product.id)!;

    const hnFeedOffer = cfFeedStore.findMatch('harveynorman', harveyNormanAdapter.name, product);
    if (hnFeedOffer) {
      offers.push(hnFeedOffer);
      hnMatched++;
    } else {
      offers.push(await harveyNormanAdapter.findMatch(product));
    }

    const bingLeeFeedOffer = cfFeedStore.findMatch('binglee', bingLeeAdapter.name, product);
    if (bingLeeFeedOffer) {
      offers.push(bingLeeFeedOffer);
      bingLeeMatched++;
    } else {
      offers.push(await bingLeeAdapter.findMatch(product));
    }

    if (UMART_CATEGORIES.has(product.category)) {
      offers.push(await umartAdapter.findMatch(product));
      umartCount++;
    }

    const brandLower = product.brand.toLowerCase();
    if (brandLower === 'hp') {
      const hpFeedOffer = cfFeedStore.findMatch('hp', hpAdapter.name, product);
      if (hpFeedOffer) {
        offers.push(hpFeedOffer);
        hpMatched++;
      } else {
        offers.push(await hpAdapter.findMatch(product));
      }
      hpCount++;
    } else if (brandLower === 'dell' || brandLower === 'alienware') {
      const dellFeedOffer = cfFeedStore.findMatch('dell', dellAdapter.name, product);
      if (dellFeedOffer) {
        offers.push(dellFeedOffer);
        dellMatched++;
      } else {
        offers.push(await dellAdapter.findMatch(product));
      }
      dellCount++;
    }
  }

  if (hnMatched > 0) {
    retailerStatus.harveynorman = {
      ok: true,
      mode: 'live',
      itemCount: hnMatched,
      message: 'Commission Factory affiliate feed',
    };
  } else {
    retailerStatus.harveynorman.itemCount = products.length;
  }

  if (bingLeeMatched > 0) {
    retailerStatus.binglee = {
      ok: true,
      mode: 'live',
      itemCount: bingLeeMatched,
      message: 'Commission Factory affiliate feed',
    };
  } else {
    retailerStatus.binglee.itemCount = products.length;
  }

  retailerStatus.umart.itemCount = umartCount;

  if (hpMatched > 0) {
    retailerStatus.hp = {
      ok: true,
      mode: 'live',
      itemCount: hpMatched,
      message: 'Commission Factory affiliate feed',
    };
  } else {
    retailerStatus.hp.itemCount = hpCount;
  }

  if (dellMatched > 0) {
    retailerStatus.dell = {
      ok: true,
      mode: 'live',
      itemCount: dellMatched,
      message: 'Commission Factory affiliate feed',
    };
  } else {
    retailerStatus.dell.itemCount = dellCount;
  }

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
    spineRetailer: primarySpine,
    spineRetailers: activeSpines,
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
    `[PricePulse] Collected ${deals.length} deals across ${activeSpines.length} spines in ${elapsedSec}s`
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
