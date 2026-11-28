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
  | 'umart'
  | 'samsung'
  | 'lenovo'
  | 'lenovo-outlet'
  | 'hp'
  | 'dell'
  | 'binglee';

export type StoreGroup = 'major' | 'specialist' | 'direct';

export const STORE_GROUPS: ReadonlyArray<{ id: StoreGroup; label: string }> = [
  { id: 'major', label: 'Major Retailers' },
  { id: 'specialist', label: 'PC & Camera' },
  { id: 'direct', label: 'Direct & Outlet' },
] as const;

export const RETAILERS: ReadonlyArray<{
  id: RetailerId;
  label: string;
  color: string;
  group: StoreGroup;
}> = [
  { id: 'jbhifi', label: 'JB Hi-Fi', color: '#FACC15', group: 'major' },
  { id: 'goodguys', label: 'The Good Guys', color: '#38BDF8', group: 'major' },
  { id: 'officeworks', label: 'Officeworks', color: '#60A5FA', group: 'major' },
  { id: 'bigw', label: 'Big W', color: '#22D3EE', group: 'major' },
  { id: 'centrecom', label: 'Centre Com', color: '#F472B6', group: 'specialist' },
  { id: 'ple', label: 'PLE Computers', color: '#34D399', group: 'specialist' },
  { id: 'mwave', label: 'Mwave', color: '#F87171', group: 'specialist' },
  { id: 'pccasegear', label: 'PCCaseGear', color: '#FB7185', group: 'specialist' },
  { id: 'camerahouse', label: 'Camera House', color: '#C084FC', group: 'specialist' },
  { id: 'teds', label: "Ted's Cameras", color: '#E879F9', group: 'specialist' },
  { id: 'samsung', label: 'Samsung AU', color: '#818CF8', group: 'direct' },
  { id: 'lenovo', label: 'Lenovo AU', color: '#EF4444', group: 'direct' },
  { id: 'lenovo-outlet', label: 'Lenovo Outlet AU', color: '#F97316', group: 'direct' },
  { id: 'amazon', label: 'Amazon AU', color: '#FB923C', group: 'major' },
  { id: 'harveynorman', label: 'Harvey Norman', color: '#A78BFA', group: 'major' },
  { id: 'binglee', label: 'Bing Lee', color: '#2DD4BF', group: 'major' },
  { id: 'umart', label: 'Umart', color: '#FBBF24', group: 'specialist' },
  { id: 'hp', label: 'HP AU', color: '#0EA5E9', group: 'direct' },
  { id: 'dell', label: 'Dell AU', color: '#06B6D4', group: 'direct' },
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
