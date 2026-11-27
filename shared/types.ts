// Shared data contracts between the collector pipeline and the PricePulse AU PWA.

export type CategoryId =
  | 'tvs'
  | 'computers'
  | 'monitors'
  | 'phones'
  | 'tablets'
  | 'headphones'
  | 'audio'
  | 'keyboards-mice'
  | 'cameras'
  | 'smartwatches';

export const CATEGORIES: ReadonlyArray<{ id: CategoryId; label: string }> = [
  { id: 'tvs', label: 'TVs' },
  { id: 'computers', label: 'Computers' },
  { id: 'monitors', label: 'Monitors' },
  { id: 'phones', label: 'Phones' },
  { id: 'tablets', label: 'Tablets' },
  { id: 'headphones', label: 'Headphones' },
  { id: 'audio', label: 'Audio' },
  { id: 'keyboards-mice', label: 'Keyboards & Mice' },
  { id: 'cameras', label: 'Cameras' },
  { id: 'smartwatches', label: 'Smartwatches' },
] as const;

export type RetailerId =
  | 'jbhifi'
  | 'goodguys'
  | 'officeworks'
  | 'bigw'
  | 'centrecom'
  | 'amazon'
  | 'harveynorman';

export const RETAILERS: ReadonlyArray<{ id: RetailerId; label: string; color: string }> = [
  { id: 'jbhifi', label: 'JB Hi-Fi', color: '#FACC15' },
  { id: 'goodguys', label: 'The Good Guys', color: '#38BDF8' },
  { id: 'officeworks', label: 'Officeworks', color: '#60A5FA' },
  { id: 'bigw', label: 'Big W', color: '#22D3EE' },
  { id: 'centrecom', label: 'Centre Com', color: '#F472B6' },
  { id: 'amazon', label: 'Amazon AU', color: '#FB923C' },
  { id: 'harveynorman', label: 'Harvey Norman', color: '#A78BFA' },
] as const;

export type MatchConfidence = 'spine' | 'exact-model' | 'title-brand' | 'fallback';

export interface StoreOffer {
  retailerId: RetailerId;
  retailerName: string;
  price: number | null;
  wasPrice?: number | null;
  url: string;
  isSearchFallback: boolean;
  inStock?: boolean;
  lastChecked: string;
  matchConfidence: MatchConfidence;
}

export interface DealItem {
  id: string;
  title: string;
  brand: string;
  modelCode: string | null;
  category: CategoryId;
  imageUrl: string | null;
  rrp: number;
  bestPrice: number;
  bestRetailerId: RetailerId;
  savingsDollars: number;
  savingsPercent: number;
  trackedLow: number;
  trackedAvg: number;
  dropVsAvgPercent: number;
  daysOnSale: number;
  firstSeenOnSale: string;
  lastUpdated: string;
  offers: StoreOffer[];
}

export interface RetailerRunStatus {
  ok: boolean;
  mode: 'live' | 'fallback' | 'error';
  itemCount: number;
  message?: string;
}

export interface DealsFeed {
  generatedAt: string;
  spineRetailer: RetailerId;
  retailerStatus: Record<RetailerId, RetailerRunStatus>;
  deals: DealItem[];
}

export interface HistoryPoint {
  date: string; // YYYY-MM-DD (Australia/Sydney)
  prices: Partial<Record<RetailerId, number>>;
  bestPrice: number;
  rrp?: number;
}

export interface ProductHistory {
  id: string;
  title: string;
  rrp: number;
  points: HistoryPoint[];
}
