import path from "node:path";
import { readdir, stat } from "node:fs/promises";

import { parse } from "csv-parse/sync";

import { buildScreenerRow, type ScreenerRow } from "@/lib/screener";
import type {
  Candle,
  CalibrationBin,
  EarningsRow,
  Freshness,
  Fundamentals,
  GateThresholds,
  NewsAnalysis,
  NewsArticle,
  Quote,
  ResearchFold,
  ResearchModel,
  ResearchPanelShape,
  ResearchSignal,
  StatusReport,
  Stock,
  Verdict,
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

/**
 * Screener universe: one row per symbol that has stored sessions, with its
 * fundamentals snapshot when `data/fundamentals.csv` has one, plus the technicals
 * computed from its own price history.
 *
 * Same mtime-keyed cache as every other read, so the first request after a refresh
 * re-parses the price files and every later one is free. ~200 symbols x ~250
 * sessions of moving averages, RSI, ADX, ATR, OBV and Supertrend: a few hundred
 * milliseconds on a cold cache, and only on /screener.
 */
export async function getScreenerRows(): Promise<ScreenerRow[]> {
  const [stocks, files, fundamentals] = await Promise.all([
    getStocks(),
    listPriceFiles(),
    getFundamentals(),
  ]);
  const rows = await Promise.all(
    stocks.map(async (stock) => {
      const filePath = files.get(stock.stock_id);
      if (!filePath) return null;
      const candles = await cachedParse(filePath, parseCandles);
      if (!candles || candles.length === 0) return null;
      return buildScreenerRow(stock, candles, fundamentals.get(stock.symbol.toUpperCase()) ?? null);
    }),
  );
  return rows
    .filter((row): row is ScreenerRow => row !== null)
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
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
    }))
    .sort((a, b) => (b.published_at ?? "").localeCompare(a.published_at ?? ""));
}

/** Latest `data/news/articles.csv` rows (newest first), each joined to its analysis. */
export async function getNews(limit = 400): Promise<NewsArticle[]> {
  const [parsed, analyses] = await Promise.all([
    cachedParse(path.join(DATA_DIR, "news", "articles.csv"), parseNews),
    getNewsAnalyses(),
  ]);
  return (parsed ?? [])
    .slice(0, limit)
    .map((article) => ({ ...article, analysis: analyses.get(article.canonical_hash) ?? null }));
}

export async function getNewsForSymbol(symbol: string, limit = 20): Promise<NewsArticle[]> {
  const wanted = symbol.toUpperCase();
  return (await getNews(1500)).filter((a) => a.symbols.includes(wanted)).slice(0, limit);
}

function num(value: string | undefined): number | null {
  if (value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function parseFundamentals(text: string): Fundamentals[] {
  const rows = parse(text, { columns: true, skip_empty_lines: true }) as Record<string, string>[];
  return rows.map((r) => ({
    symbol: (r.symbol ?? "").toUpperCase(),
    stockId: Number(r.stock_id ?? 0),
    company: r.company_name ?? "",
    fetchedAt: r.fetched_at || null,
    source: r.source || null,
    marketCap: num(r.market_cap),
    currentPrice: num(r.current_price),
    trailingPe: num(r.trailing_pe),
    forwardPe: num(r.forward_pe),
    priceToBook: num(r.price_to_book),
    bookValue: num(r.book_value),
    trailingEps: num(r.trailing_eps),
    forwardEps: num(r.forward_eps),
    returnOnEquity: num(r.return_on_equity),
    debtToEquity: num(r.debt_to_equity),
    grossMargin: num(r.gross_margin),
    operatingMargin: num(r.operating_margin),
    profitMargin: num(r.profit_margin),
    revenueGrowth: num(r.revenue_growth),
    earningsGrowth: num(r.earnings_growth),
    totalRevenue: num(r.total_revenue),
    freeCashflow: num(r.free_cashflow),
    totalCash: num(r.total_cash),
    totalDebt: num(r.total_debt),
    dividendYield: num(r.dividend_yield),
    beta: num(r.beta),
    high52w: num(r.high_52w),
    low52w: num(r.low_52w),
    heldInsiders: num(r.held_insiders),
    lastReportDate: r.last_report_date || null,
    lastEpsEstimate: num(r.last_eps_estimate),
    lastEpsActual: num(r.last_eps_actual),
    lastSurprisePct: num(r.last_surprise_pct),
    nextReportDate: r.next_report_date || null,
    nextEpsEstimate: num(r.next_eps_estimate),
  }));
}

function parseEarnings(text: string): EarningsRow[] {
  const rows = parse(text, { columns: true, skip_empty_lines: true }) as Record<string, string>[];
  return rows
    .map((r) => ({
      symbol: (r.symbol ?? "").toUpperCase(),
      reportDate: r.report_date ?? "",
      epsEstimate: num(r.eps_estimate),
      epsActual: num(r.eps_actual),
      surprisePct: num(r.surprise_pct),
      reported: num(r.eps_actual) !== null,
    }))
    .filter((row) => row.symbol && row.reportDate.length === 10)
    .sort((a, b) => b.reportDate.localeCompare(a.reportDate));
}

function parseAnalyses(text: string): NewsAnalysis[] {
  const rows = parse(text, { columns: true, skip_empty_lines: true }) as Record<string, string>[];
  return rows.map((r) => ({
    canonicalHash: r.canonical_hash ?? "",
    eventType: r.event_type || "other",
    sentiment: (r.sentiment || "neutral") as NewsAnalysis["sentiment"],
    importance: Number(r.importance ?? 1),
    confidence: Number(r.confidence ?? 0),
    method: r.method || "rules",
    model: r.model || null,
    rationale: r.rationale || "",
    classifiedAt: r.classified_at || null,
  }));
}

/** symbol -> fundamentals snapshot; empty Map when jobs.update_fundamentals has not run. */
export async function getFundamentals(): Promise<Map<string, Fundamentals>> {
  const rows = await cachedParse(path.join(DATA_DIR, "fundamentals.csv"), parseFundamentals);
  return new Map((rows ?? []).map((row) => [row.symbol, row]));
}

export async function getFundamentalsForSymbol(symbol: string): Promise<Fundamentals | null> {
  const rows = await cachedParse(path.join(DATA_DIR, "fundamentals.csv"), parseFundamentals);
  const wanted = symbol.toUpperCase();
  return (rows ?? []).find((row) => row.symbol === wanted) ?? null;
}

/** Newest-first earnings history for one symbol (estimate vs actual per quarter). */
export async function getEarningsForSymbol(symbol: string, limit = 8): Promise<EarningsRow[]> {
  const rows = await cachedParse(path.join(DATA_DIR, "earnings.csv"), parseEarnings);
  const wanted = symbol.toUpperCase();
  return (rows ?? []).filter((row) => row.symbol === wanted).slice(0, limit);
}

/**
 * Recent earnings rows for every symbol (newest first, capped per symbol).
 * The alert board evaluates results_beat/results_miss in the browser, so it needs
 * the comparison rows — but only the last few quarters of them.
 */
export async function getEarningsSnapshot(perSymbol = 4): Promise<EarningsRow[]> {
  const rows = await cachedParse(path.join(DATA_DIR, "earnings.csv"), parseEarnings);
  const counts = new Map<string, number>();
  const out: EarningsRow[] = [];
  for (const row of rows ?? []) {
    const seen = counts.get(row.symbol) ?? 0;
    if (seen >= perSymbol) continue;
    counts.set(row.symbol, seen + 1);
    out.push(row);
  }
  return out;
}

/** canonical_hash -> machine reading of that story. */
export async function getNewsAnalyses(): Promise<Map<string, NewsAnalysis>> {
  const rows = await cachedParse(path.join(DATA_DIR, "news", "analyses.csv"), parseAnalyses);
  return new Map((rows ?? []).map((row) => [row.canonicalHash, row]));
}

function jsonField<T>(value: string | undefined): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function parseResearchModels(text: string): ResearchModel[] {
  const rows = parse(text, { columns: true, skip_empty_lines: true }) as Record<string, string>[];
  return rows.map((r) => ({
    model: r.model ?? "",
    horizon: Number(r.horizon ?? 0),
    kind: r.kind || "unknown",
    features: r.features || "",
    alpha: num(r.alpha),
    note: r.note || "",
    folds_usable: Number(r.folds_usable ?? 0),
    folds_total: Number(r.folds_total ?? 0),
    test_rows: Number(r.test_rows ?? 0),
    ic_mean: num(r.ic_mean),
    ic_tstat: num(r.ic_tstat),
    ic_dates: num(r.ic_dates),
    hit_rate: num(r.hit_rate),
    majority_rate: num(r.majority_rate),
    up_frequency: num(r.up_frequency),
    auc: num(r.auc),
    brier: num(r.brier),
    calibration_slope: num(r.calibration_slope),
    calibration_slope_pooled: num(r.calibration_slope_pooled),
    mae_pct: num(r.mae_pct),
    rmse_pct: num(r.rmse_pct),
    baseline_hit_rate: num(r.baseline_hit_rate),
    baseline_brier: num(r.baseline_brier),
    verdict: (r.verdict || "baseline") as Verdict,
    failed_criteria: r.failed_criteria || "",
    spec_hash: r.spec_hash || "",
    gate: jsonField<GateThresholds>(r.gate),
    panel: jsonField<ResearchPanelShape>(r.panel),
    evaluated_at: r.evaluated_at || null,
  }));
}

function parseResearchFolds(text: string): ResearchFold[] {
  const rows = parse(text, { columns: true, skip_empty_lines: true }) as Record<string, string>[];
  return rows.map((r) => ({
    model: r.model ?? "",
    horizon: Number(r.horizon ?? 0),
    fold: Number(r.fold ?? 0),
    train_start: r.train_start || "",
    train_end: r.train_end || "",
    test_start: r.test_start || "",
    test_end: r.test_end || "",
    n_train: Number(r.n_train ?? 0),
    n_test: Number(r.n_test ?? 0),
    dates: Number(r.dates ?? 0),
    hit_rate: num(r.hit_rate),
    majority_rate: num(r.majority_rate),
    up_frequency: num(r.up_frequency),
    ic_mean: num(r.ic_mean),
    ic_tstat: num(r.ic_tstat),
    auc: num(r.auc),
    brier: num(r.brier),
    calibration_slope: num(r.calibration_slope),
    mean_probability: num(r.mean_probability),
    mean_predicted_return_pct: num(r.mean_predicted_return_pct),
    baseline_hit_rate: num(r.baseline_hit_rate),
    baseline_brier: num(r.baseline_brier),
  }));
}

function parseCalibration(text: string): CalibrationBin[] {
  const rows = parse(text, { columns: true, skip_empty_lines: true }) as Record<string, string>[];
  return rows.map((r) => ({
    model: r.model ?? "",
    horizon: Number(r.horizon ?? 0),
    bin: Number(r.bin ?? 0),
    n: Number(r.n ?? 0),
    pred_lo: num(r.pred_lo) ?? 0,
    pred_hi: num(r.pred_hi) ?? 0,
    pred_mean: num(r.pred_mean) ?? 0,
    obs_rate: num(r.obs_rate) ?? 0,
  }));
}

function parseSignals(text: string): ResearchSignal[] {
  const rows = parse(text, { columns: true, skip_empty_lines: true }) as Record<string, string>[];
  return rows
    .map((r) => ({
      as_of: r.as_of || "",
      symbol: (r.symbol ?? "").toUpperCase(),
      sector: r.sector || null,
      model: r.model || "",
      horizon: Number(r.horizon ?? 0),
      probability: num(r.probability) ?? 0,
      direction: (r.direction === "down" ? "down" : "up") as ResearchSignal["direction"],
      expected_return_pct: num(r.expected_return_pct),
      signal_id: r.signal_id || "",
      evaluated_at: r.evaluated_at || null,
      ic_mean: num(r.ic_mean),
      hit_rate: num(r.hit_rate),
    }))
    .filter((row) => row.symbol && row.as_of.length === 10);
}

/** One row of data/research/models.csv per (spec, horizon). Null when the job has not run. */
export async function getResearchModels(): Promise<ResearchModel[] | null> {
  return cachedParse(path.join(DATA_DIR, "research", "models.csv"), parseResearchModels);
}

export async function getWalkforward(): Promise<ResearchFold[] | null> {
  return cachedParse(path.join(DATA_DIR, "research", "walkforward.csv"), parseResearchFolds);
}

export async function getCalibration(): Promise<CalibrationBin[] | null> {
  return cachedParse(path.join(DATA_DIR, "research", "calibration.csv"), parseCalibration);
}

/**
 * Published signals — empty array means the file exists but the gate validated
 * nothing, which is a result rather than a missing job. Null = file absent.
 */
export async function getSignals(): Promise<ResearchSignal[] | null> {
  return cachedParse(path.join(DATA_DIR, "research", "signals.csv"), parseSignals);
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
  fundamentals: 0,
  fundamentalsPct: 0,
  fundamentalsAge: null,
  earningsRows: 0,
  nextReport: null,
  analysed: 0,
  events: [],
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
      fundamentals: report.fundamentals?.symbols ?? 0,
      fundamentalsPct: report.fundamentals?.coverage_pct ?? 0,
      fundamentalsAge: report.fundamentals?.newest_fetch ?? null,
      earningsRows: report.fundamentals?.earnings_rows ?? 0,
      nextReport: report.fundamentals?.next_report ?? null,
      analysed: report.analyses?.rows ?? 0,
      events: report.analyses?.events ?? [],
      jobs: report.jobs ?? {},
      runLog: report.run_log ?? [],
    };
  }

  const [stocks, quotes, news, fundamentals, earnings, analyses] = await Promise.all([
    getStocks(),
    getQuotes(),
    cachedParse(path.join(DATA_DIR, "news", "articles.csv"), parseNews),
    cachedParse(path.join(DATA_DIR, "fundamentals.csv"), parseFundamentals),
    cachedParse(path.join(DATA_DIR, "earnings.csv"), parseEarnings),
    cachedParse(path.join(DATA_DIR, "news", "analyses.csv"), parseAnalyses),
  ]);
  if (
    stocks.length === 0 &&
    quotes.size === 0 &&
    (news ?? []).length === 0 &&
    (fundamentals ?? []).length === 0
  ) {
    return EMPTY_FRESHNESS;
  }

  const allNews = news ?? [];
  const lastDates = [...quotes.values()].map((quote) => quote.lastDate).filter(Boolean).sort();
  const lastSession = lastDates.at(-1) ?? null;
  const covered = new Set<string>();
  for (const article of allNews) for (const symbol of article.symbols) covered.add(symbol);

  // Yahoo keeps old quarters with no printed actual — the next report is the
  // soonest unquoted date after the newest reported one, never a stale 2023 row.
  const reportedDays = (earnings ?? [])
    .filter((row) => row.reported)
    .map((row) => row.reportDate)
    .sort();
  const lastReported = reportedDays.at(-1) ?? null;
  const nextReport =
    (earnings ?? [])
      .filter((row) => !row.reported && (lastReported === null || row.reportDate > lastReported))
      .map((row) => row.reportDate)
      .sort()[0] ?? null;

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
    fundamentals: (fundamentals ?? []).length,
    fundamentalsPct: stocks.length
      ? Math.round(((fundamentals ?? []).length / stocks.length) * 1000) / 10
      : 0,
    fundamentalsAge:
      (fundamentals ?? []).map((row) => row.fetchedAt).filter(Boolean).sort().at(-1) ?? null,
    earningsRows: (earnings ?? []).length,
    nextReport,
    analysed: (analyses ?? []).length,
    events: Object.entries(
      (analyses ?? []).reduce<Record<string, number>>((totals, row) => {
        totals[row.eventType] = (totals[row.eventType] ?? 0) + 1;
        return totals;
      }, {}),
    )
      .map(([event, rows]) => ({ event, rows }))
      .sort((a, b) => b.rows - a.rows)
      .slice(0, 10),
    jobs: {},
    runLog: [],
  };
}
