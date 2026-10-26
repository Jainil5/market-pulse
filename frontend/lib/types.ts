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
  stock_id: number;
  trading_date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  adjusted_close: number | null;
  volume: number;
  source: string;
}

export interface Mover {
  stock: Stock;
  lastClose: number;
  prevClose: number | null;
  dayChangePct: number | null;
  weekChangePct: number | null;
  volume: number;
}

export interface NewsArticle {
  id: string;
  publisher: string | null;
  source_url: string;
  title: string;
  published_at: string | null;
  summary: string | null;
  sentiment: string | null;
  event_type: string | null;
  importance: number | null;
}
