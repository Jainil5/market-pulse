export interface Stock {
  stock_id: number;
  exchange: string;
  symbol: string;
  company_name: string;
  sector: string | null;
  industry: string | null;
  yahoo_ticker: string | null;
  is_active: boolean;
}

export interface Candle {
  trading_date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Latest-session view of one stock, used by the board, watchlist and portfolio. */
export interface Quote {
  symbol: string;
  stockId: number;
  company: string;
  sector: string | null;
  last: number;
  prev: number | null;
  dayChangePct: number | null;
  weekChangePct: number | null;
  volume: number;
  /** 20-session average volume, the baseline for volume-spike alerts. */
  avgVolume20: number | null;
  lastDate: string | null;
  high52w: number | null;
  low52w: number | null;
  series: { date: string; close: number }[];
}

/** One row of data/news/articles.csv (backend/services/news/fetch_news.py). */
export interface NewsArticle {
  canonical_hash: string;
  title: string;
  source_url: string;
  publisher: string | null;
  source_id: string;
  published_at: string | null;
  fetched_at: string | null;
  content_excerpt: string | null;
  symbols: string[];
  stock_ids: number[];
  mapping_method: MappingMethod;
  relevance: number;
  // Filled by the Phase 4 AI pass; absent until then.
  event_type?: string | null;
  sentiment?: string | null;
  importance?: number | null;
}

export type MappingMethod =
  | "exact_symbol"
  | "exchange_filing"
  | "name_alias"
  | "unresolved";

/** How a news row got attached to a stock, in human words. */
export const MAPPING_LABELS: Record<MappingMethod, string> = {
  exact_symbol: "Provider ticker",
  exchange_filing: "Exchange filing",
  name_alias: "Name / headline match",
  unresolved: "Unmapped",
};

export type AlertKind =
  | "price_above"
  | "price_below"
  | "change_up"
  | "change_down"
  | "volume_spike"
  | "news_keyword"
  | "news_source";

export type AlertChannel = "app" | "email" | "telegram" | "webhook";

/** A stored alert rule. Evaluated against the local CSV snapshot in the browser;
 * the Phase 3 worker evaluates the same shape server-side and delivers channels. */
export interface AlertRule {
  id: string;
  symbol: string;
  kind: AlertKind;
  /** Rupee level for price rules, percent for change rules, text for news rules. */
  value: number | string;
  channels: AlertChannel[];
  active: boolean;
  createdAt: string;
  note?: string;
}

export type AlertState = "triggered" | "watching" | "stale";

export interface AlertStatus {
  rule: AlertRule;
  state: AlertState;
  detail: string;
  observed: number | null;
}

/** A position in the portfolio, priced against data/prices/*.csv. */
export interface Holding {
  symbol: string;
  quantity: number;
  avgPrice: number;
}

export interface Position {
  holding: Holding;
  quote: Quote | null;
  last: number | null;
  invested: number;
  value: number | null;
  pnl: number | null;
  pnlPct: number | null;
  dayPnl: number | null;
  weight: number;
}

export interface Watchlist {
  id: string;
  name: string;
  symbols: string[];
  createdAt: string;
}

export interface ResearchMessage {
  role: "user" | "assistant";
  content: string;
  citations?: { title: string; url: string; publisher: string | null }[];
  /** Which path answered: the configured LLM, or the local data digest. */
  mode?: "llm" | "local" | "error";
  error?: string;
}

/** Mirror of data/status.json, written by backend/services/market_data/status.py. */
export interface StatusReport {
  version: number;
  generated_at: string;
  data_dir: string;
  stocks: { total: number; active: number; sectors: number };
  prices: {
    files: number;
    rows: number;
    symbols: number;
    coverage_pct: number;
    last_session: string | null;
    sessions: Record<string, number>;
    behind: { symbol: string; last: string }[];
    behind_count: number;
    missing: string[];
    missing_count: number;
  };
  news: {
    rows: number;
    mapped: number;
    unmapped: number;
    symbols: number;
    newest_published: string | null;
    newest_ingested: string | null;
    sources: { source: string; rows: number }[];
  };
  jobs: Record<string, { ok?: boolean; seconds?: number; ran_at?: string; summary?: unknown }>;
  run_log: {
    job: string;
    ran_at: string;
    ok: boolean;
    seconds: number | null;
    summary: unknown;
  }[];
}

/** How current one side of the store is, computed in the browser. */
export type FreshnessLevel = "fresh" | "ageing" | "stale" | "missing";

export interface Freshness {
  /** Where the numbers came from: the pipeline's own report, or a file scan. */
  source: "report" | "derived";
  generatedAt: string | null;
  stocksActive: number;
  priced: number;
  coveragePct: number;
  lastSession: string | null;
  priceRows: number;
  behind: number;
  missing: string[];
  newsRows: number;
  newsMapped: number;
  newsSymbols: number;
  newestPublished: string | null;
  newestIngested: string | null;
  newsSources: { source: string; rows: number }[];
  jobs: StatusReport["jobs"];
  runLog: StatusReport["run_log"];
}
