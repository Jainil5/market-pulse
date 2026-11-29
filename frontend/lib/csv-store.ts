import path from "node:path";
import { readdir, stat } from "node:fs/promises";

import { parse } from "csv-parse/sync";

import type {
  Candle,
  Freshness,
  NewsArticle,
  Quote,
  StatusReport,
  Stock,
} from "@/lib/types";

/**
 * Filesystem store for the Python pipeline's CSV output (repo `data/`).
 * The frontend reads these directly — no database needed.
 * Override location with MARKETPULSE_DATA_DIR (absolute path).
 */
const DATA_DIR =
  process.env.MARKETPULSE_DATA_DIR ?? path.resolve(process.cwd(), "..", "data");

interface CacheEntry<T> {
  mtimeMs: number;
  value: T;
}

const cache = new Map<string, CacheEntry<unknown>>();

/** Re-parse a file only when its mtime changed, so a prod build doesn't
 * re-parse 200 CSVs on every render. */
async function cachedParse<T>(
  filePath: string,
  parser: (text: string) => T,
): Promise<T | null> {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    return null; // file absent — caller decides how to surface it
  }
  const hit = cache.get(filePath) as CacheEntry<T> | undefined;
  if (hit && hit.mtimeMs === info.mtimeMs) return hit.value;

  const { readFile } = await import("node:fs/promises");
  const value = parser(await readFile(filePath, "utf8"));
  cache.set(filePath, { mtimeMs: info.mtimeMs, value });
  return value;
}

function parseStocks(text: string): Stock[] {
  const rows = parse(text, { columns: true, skip_empty_lines: true }) as Record<string, string>[];
  return rows.map((r) => ({
    stock_id: Number(r.stock_id),
    exchange: r.exchange,
    symbol: r.symbol,
    company_name: r.company_name,
    sector: r.sector || null,
    industry: r.industry || null,
    yahoo_ticker: r.yahoo_ticker || null,
    // pandas writes Python booleans as "True"/"False"
    is_active: r.is_active === "True",
  }));
}

function parseCandles(text: string): Candle[] {
  const rows = parse(text, { columns: true, skip_empty_lines: true }) as Record<string, string>[];
  const candles: Candle[] = [];
  for (const r of rows) {
    const close = Number(r.close);
    if (!r.trading_date || Number.isNaN(close)) continue;
    candles.push({
      trading_date: r.trading_date,
      open: Number(r.open),
      high: Number(r.high),
      low: Number(r.low),
      close,
      volume: Number(r.volume),
    });
  }
  return candles.sort((a, b) => a.trading_date.localeCompare(b.trading_date));
}

export interface DataStatus {
  ok: boolean;
  reason?: string;
}

export async function getDataStatus(): Promise<DataStatus> {
  const stocks = await loadStockMaster();
  if (stocks === null) {
    return {
      ok: false,
      reason: `No stock master found at ${path.join(DATA_DIR, "stocks.csv")} — run the pipeline first.`,
    };
  }
  if (stocks.length === 0) return { ok: false, reason: "Stock master is empty." };
  return { ok: true };
}

export async function loadStockMaster(): Promise<Stock[] | null> {
  return cachedParse(path.join(DATA_DIR, "stocks.csv"), parseStocks);
}

export async function getStocks(): Promise<Stock[]> {
  const stocks = await loadStockMaster();
  return (stocks ?? []).filter((s) => s.is_active);
}

export async function getStockBySymbol(symbol: string): Promise<Stock | null> {
  const stocks = await loadStockMaster();
  if (!stocks) return null;
  return stocks.find((s) => s.symbol.toLowerCase() === symbol.toLowerCase()) ?? null;
}

/** Map stock_id -> price CSV path. Filenames are `{stock_id}_{name}.csv`;
 * the id is taken from the filename and validated against the stock master,
 * so no user-controlled path is ever constructed. */
async function listPriceFiles(): Promise<Map<number, string>> {
  const dir = path.join(DATA_DIR, "prices");
  const byStock = new Map<number, string>();
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return byStock;
  }
  for (const file of entries) {
    const match = /^(\d+)_[^/]+\.csv$/.exec(file);
    if (!match) continue;
    byStock.set(Number(match[1]), path.join(dir, file));
  }
  return byStock;
}

export async function getCandles(
  stockId: number,
  days = 60,
): Promise<Candle[]> {
  const files = await listPriceFiles();
  const filePath = files.get(stockId);
  if (!filePath) return [];
  const candles = await cachedParse(filePath, parseCandles);
  if (!candles) return [];
  return candles.slice(-days);
}

function toQuote(stock: Stock, candles: Candle[]): Quote | null {
  if (candles.length === 0) return null;
  const last = candles[candles.length - 1];
  const prev = candles.length > 1 ? candles[candles.length - 2] : null;
  const weekAgo = candles.length >= 6 ? candles[candles.length - 6] : null;
  // 52-week extremes over whatever history the pipeline has stored (up to a year).
  const window = candles.slice(-250);
  const recent = candles.slice(-20);
  const avgVolume20 = recent.length
    ? recent.reduce((sum, c) => sum + (c.volume || 0), 0) / recent.length
    : null;
  return {
    symbol: stock.symbol,
    stockId: stock.stock_id,
    company: stock.company_name,
    sector: stock.sector,
    last: last.close,
    prev: prev ? prev.close : null,
    dayChangePct: prev ? ((last.close - prev.close) / prev.close) * 100 : null,
    weekChangePct: weekAgo ? ((last.close - weekAgo.close) / weekAgo.close) * 100 : null,
    volume: last.volume,
    avgVolume20,
    lastDate: last.trading_date,
    high52w: Math.max(...window.map((c) => c.high)),
    low52w: Math.min(...window.map((c) => c.low)),
    series: candles.slice(-120).map((c) => ({ date: c.trading_date, close: c.close })),
  };
}

/**
 * symbol -> latest quote for every stock that has price history.
 * One pass over the CSVs; the board, watchlist, portfolio and alerts all read it.
 */
export async function getQuotes(): Promise<Map<string, Quote>> {
  const stocks = await getStocks();
  const files = await listPriceFiles();
  const quotes = new Map<string, Quote>();

  await Promise.all(
    stocks.map(async (stock) => {
      const filePath = files.get(stock.stock_id);
      if (!filePath) return;
      const candles = await cachedParse(filePath, parseCandles);
      if (!candles) return;
      const quote = toQuote(stock, candles);
      if (quote) quotes.set(stock.symbol.toUpperCase(), quote);
    }),
  );
  return quotes;
}

export async function getQuote(symbol: string): Promise<Quote | null> {
  const stock = await getStockBySymbol(symbol);
  if (!stock) return null;
  const candles = await getCandles(stock.stock_id, 400);
  return toQuote(stock, candles);
}

function parseNews(text: string): NewsArticle[] {
  const rows = parse(text, { columns: true, skip_empty_lines: true }) as Record<string, string>[];
  return rows
    .map((r) => ({
      canonical_hash: r.canonical_hash,
      title: r.title,
      source_url: r.source_url,
      publisher: r.publisher || null,
      source_id: r.source_id || "unknown",
      published_at: r.published_at || null,
      fetched_at: r.fetched_at || null,
      content_excerpt: r.content_excerpt || null,
      symbols: (r.symbols ?? "").split("|").map((s) => s.trim()).filter(Boolean),
      stock_ids: (r.stock_ids ?? "").split("|").map(Number).filter((n) => !Number.isNaN(n)),
      mapping_method: (r.mapping_method ?? "unresolved") as NewsArticle["mapping_method"],
      relevance: Number(r.relevance ?? 0),
      event_type: r.event_type || null,
      sentiment: r.sentiment || null,
      importance: r.importance ? Number(r.importance) : null,
    }))
    .sort((a, b) => (b.published_at ?? "").localeCompare(a.published_at ?? ""));
}

/** Latest `data/news/articles.csv` rows (newest first), empty when ingestion hasn't run. */
export async function getNews(limit = 400): Promise<NewsArticle[]> {
  const parsed = await cachedParse(path.join(DATA_DIR, "news", "articles.csv"), parseNews);
  return (parsed ?? []).slice(0, limit);
}

export async function getNewsForSymbol(symbol: string, limit = 20): Promise<NewsArticle[]> {
  const wanted = symbol.toUpperCase();
  return (await getNews(1500)).filter((a) => a.symbols.includes(wanted)).slice(0, limit);
}

/** The pipeline's own report, when it has written one. */
export async function getStatusReport(): Promise<StatusReport | null> {
  return cachedParse(path.join(DATA_DIR, "status.json"), (text) => JSON.parse(text) as StatusReport);
}

const EMPTY_FRESHNESS: Freshness = {
  source: "derived",
  generatedAt: null,
  stocksActive: 0,
  priced: 0,
  coveragePct: 0,
  lastSession: null,
  priceRows: 0,
  behind: 0,
  missing: [],
  newsRows: 0,
  newsMapped: 0,
  newsSymbols: 0,
  newestPublished: null,
  newestIngested: null,
  newsSources: [],
  jobs: {},
  runLog: [],
};

/**
 * How current the store is. Prefers data/status.json (written by the jobs) and
 * falls back to scanning the CSVs through the same cached readers the pages use,
 * so the banner works before the pipeline has ever produced a report.
 */
export async function getFreshness(): Promise<Freshness> {
  const report = await getStatusReport();
  if (report) {
    return {
      source: "report",
      generatedAt: report.generated_at ?? null,
      stocksActive: report.stocks?.active ?? 0,
      priced: report.prices?.symbols ?? 0,
      coveragePct: report.prices?.coverage_pct ?? 0,
      lastSession: report.prices?.last_session ?? null,
      priceRows: report.prices?.rows ?? 0,
      behind: report.prices?.behind_count ?? 0,
      missing: report.prices?.missing ?? [],
      newsRows: report.news?.rows ?? 0,
      newsMapped: report.news?.mapped ?? 0,
      newsSymbols: report.news?.symbols ?? 0,
      newestPublished: report.news?.newest_published ?? null,
      newestIngested: report.news?.newest_ingested ?? null,
      newsSources: report.news?.sources ?? [],
      jobs: report.jobs ?? {},
      runLog: report.run_log ?? [],
    };
  }

  const [stocks, quotes, news] = await Promise.all([
    getStocks(),
    getQuotes(),
    cachedParse(path.join(DATA_DIR, "news", "articles.csv"), parseNews),
  ]);
  if (stocks.length === 0 && quotes.size === 0 && (news ?? []).length === 0) {
    return EMPTY_FRESHNESS;
  }

  const allNews = news ?? [];
  const lastDates = [...quotes.values()].map((quote) => quote.lastDate).filter(Boolean).sort();
  const lastSession = lastDates.at(-1) ?? null;
  const covered = new Set<string>();
  for (const article of allNews) for (const symbol of article.symbols) covered.add(symbol);

  return {
    source: "derived",
    generatedAt: null,
    stocksActive: stocks.length,
    priced: quotes.size,
    coveragePct: stocks.length ? Math.round((quotes.size / stocks.length) * 1000) / 10 : 0,
    lastSession,
    // Counting every CSV row here would mean parsing 200 files just for a
    // banner, so the derived path leaves it out and the UI shows "—".
    priceRows: 0,
    behind: lastSession ? lastDates.filter((day) => day !== lastSession).length : 0,
    missing: stocks
      .filter((stock) => !quotes.has(stock.symbol.toUpperCase()))
      .slice(0, 25)
      .map((stock) => stock.symbol),
    newsRows: allNews.length,
    newsMapped: allNews.filter((article) => article.symbols.length > 0).length,
    newsSymbols: covered.size,
    newestPublished: allNews[0]?.published_at ?? null,
    newestIngested:
      allNews.map((article) => article.fetched_at).filter(Boolean).sort().at(-1) ?? null,
    newsSources: Object.entries(
      allNews.reduce<Record<string, number>>((totals, article) => {
        totals[article.source_id] = (totals[article.source_id] ?? 0) + 1;
        return totals;
      }, {}),
    )
      .map(([source, rows]) => ({ source, rows }))
      .sort((a, b) => b.rows - a.rows)
      .slice(0, 8),
    jobs: {},
    runLog: [],
  };
}
