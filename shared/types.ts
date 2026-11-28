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
  | 'harveynorman'
  | 'ple'
  | 'mwave'
  | 'pccasegear'
  | 'camerahouse'
  | 'teds'
  | 'mobileciti'
  | 'umart'
  | 'samsung'
  | 'lenovo'
  | 'lenovo-outlet'
  | 'hp'
  | 'dell';

export const RETAILERS: ReadonlyArray<{ id: RetailerId; label: string; color: string }> = [
  { id: 'jbhifi', label: 'JB Hi-Fi', color: '#FACC15' },
  { id: 'goodguys', label: 'The Good Guys', color: '#38BDF8' },
  { id: 'officeworks', label: 'Officeworks', color: '#60A5FA' },
  { id: 'bigw', label: 'Big W', color: '#22D3EE' },
  { id: 'centrecom', label: 'Centre Com', color: '#F472B6' },
  { id: 'ple', label: 'PLE Computers', color: '#34D399' },
  { id: 'mwave', label: 'Mwave', color: '#F87171' },
  { id: 'pccasegear', label: 'PCCaseGear', color: '#FB7185' },
  { id: 'camerahouse', label: 'Camera House', color: '#C084FC' },
  { id: 'teds', label: "Ted's Cameras", color: '#E879F9' },
  { id: 'mobileciti', label: 'Mobileciti', color: '#2DD4BF' },
  { id: 'samsung', label: 'Samsung AU', color: '#818CF8' },
  { id: 'lenovo', label: 'Lenovo AU', color: '#EF4444' },
  { id: 'lenovo-outlet', label: 'Lenovo Outlet AU', color: '#F97316' },
  { id: 'amazon', label: 'Amazon AU', color: '#FB923C' },
  { id: 'harveynorman', label: 'Harvey Norman', color: '#A78BFA' },
  { id: 'umart', label: 'Umart', color: '#FBBF24' },
  { id: 'hp', label: 'HP AU', color: '#0EA5E9' },
  { id: 'dell', label: 'Dell AU', color: '#06B6D4' },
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
  spineRetailers?: RetailerId[];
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
