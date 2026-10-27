import path from "node:path";
import { readdir, stat } from "node:fs/promises";

import { parse } from "csv-parse/sync";

import type { Candle, Mover, Stock } from "@/lib/types";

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

/** Top movers computed from each active stock's last ~6 sessions. */
export async function getTopMovers(): Promise<Mover[]> {
  const stocks = await getStocks();
  const files = await listPriceFiles();

  const movers: Mover[] = [];
  await Promise.all(
    stocks.map(async (stock) => {
      const filePath = files.get(stock.stock_id);
      if (!filePath) return;
      const candles = await cachedParse(filePath, parseCandles);
      if (!candles || candles.length === 0) return;
      const last = candles[candles.length - 1];
      const prev = candles.length > 1 ? candles[candles.length - 2] : null;
      const weekAgo = candles.length >= 6 ? candles[candles.length - 6] : null;
      movers.push({
        stock,
        lastClose: last.close,
        prevClose: prev ? prev.close : null,
        dayChangePct: prev ? ((last.close - prev.close) / prev.close) * 100 : null,
        weekChangePct: weekAgo ? ((last.close - weekAgo.close) / weekAgo.close) * 100 : null,
        volume: last.volume,
        lastDate: last.trading_date,
      });
    }),
  );
  return movers;
}
