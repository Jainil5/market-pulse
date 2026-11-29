import { connection } from "next/server";

import { isSymbolToken } from "@/lib/chart";
import { getCandles, getStockBySymbol } from "@/lib/csv-store";
import type { Candle } from "@/lib/types";

const MAX_SYMBOLS = 12;
const MIN_DAYS = 20;
const MAX_DAYS = 1600;

interface SeriesPayload {
  symbol: string;
  company: string;
  candles: Candle[];
}

/**
 * Raw OHLCV for the in-house chart, straight from data/prices/*.csv.
 *
 * The chart needs far more history than the server-rendered pages do (a year of
 * sessions to draw SMA 50 and MACD without a huge warm-up gap), so the browser
 * asks for it instead of every page shipping hundreds of candles inline.
 * `connection()` keeps this request-time under cacheComponents; symbols are
 * filtered through isSymbolToken so nothing user-controlled reaches the store.
 */
export async function GET(request: Request) {
  await connection();

  const url = new URL(request.url);
  const raw = url.searchParams.get("symbols") ?? "";
  const symbols = [
    ...new Set(
      raw
        .split(",")
        .map((symbol) => symbol.trim().toUpperCase())
        .filter((symbol) => symbol.length > 0 && isSymbolToken(symbol)),
    ),
  ].slice(0, MAX_SYMBOLS);

  if (symbols.length === 0) {
    return Response.json(
      { ok: false, error: "symbols required (comma-separated ticker tokens)" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const parsed = Number(url.searchParams.get("days") ?? "");
  const days = Number.isFinite(parsed) && parsed > 0
    ? Math.min(MAX_DAYS, Math.max(MIN_DAYS, Math.floor(parsed)))
    : 250;

  const series: SeriesPayload[] = [];
  const missing: string[] = [];
  const unknown: string[] = [];

  for (const symbol of symbols) {
    const stock = await getStockBySymbol(symbol);
    if (!stock) {
      // Not in the stock master at all — a typo or a delisted ticker.
      unknown.push(symbol);
      continue;
    }
    const candles = await getCandles(stock.stock_id, days);
    if (candles.length < 2) {
      missing.push(symbol);
      continue;
    }
    series.push({ symbol: stock.symbol, company: stock.company_name, candles });
  }

  // 200 even when nothing was found: `missing` and `unknown` say *which* tickers
  // came up empty and why, so the chart can name them instead of showing a bare
  // error — a symbol with no history needs jobs.update_prices, a symbol the
  // master does not know needs jobs.update_market_data.
  return Response.json(
    { ok: series.length > 0, series, missing, unknown },
    { headers: { "Cache-Control": "no-store" } },
  );
}
