import { getSupabase } from "@/lib/supabase";
import type { Candle, Mover, NewsArticle, Stock } from "@/lib/types";

/**
 * Server-side query helpers. Every function returns { data, error } with
 * nulls on "not configured / tables missing" so pages can render guidance
 * instead of crashing (the app must stay browsable before migrations run).
 */

async function fail(reason: string) {
  return { data: null as never, error: reason };
}

export async function getStocks(): Promise<{ data: Stock[] | null; error: string | null }> {
  const supabase = getSupabase();
  if (!supabase) return fail("Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL/ANON_KEY.");
  const { data, error } = await supabase
    .from("stocks")
    .select("*")
    .eq("is_active", true)
    .order("symbol")
    .limit(300);
  if (error) return fail(`${error.code}: ${error.message}`);
  return { data: (data ?? []) as Stock[], error: null };
}

export async function getStockBySymbol(symbol: string) {
  const supabase = getSupabase();
  if (!supabase) return fail("Supabase is not configured.");
  const { data, error } = await supabase
    .from("stocks")
    .select("*")
    .eq("symbol", symbol.toUpperCase())
    .maybeSingle();
  if (error) return fail(`${error.code}: ${error.message}`);
  return { data: (data as Stock | null) ?? null, error: null };
}

export async function getCandles(stockId: number, days = 60) {
  const supabase = getSupabase();
  if (!supabase) return fail("Supabase is not configured.");
  const { data, error } = await supabase
    .from("ohlcv_daily")
    .select("*")
    .eq("stock_id", stockId)
    .order("trading_date", { ascending: false })
    .limit(days);
  if (error) return fail(`${error.code}: ${error.message}`);
  const candles = ((data ?? []) as Candle[]).sort((a, b) =>
    a.trading_date.localeCompare(b.trading_date)
  );
  return { data: candles, error: null };
}

/**
 * Top movers computed in JS from the most recent candles.
 * NOTE: relies on PostgREST's 1000-row cap, so with the full Nifty 200
 * universe this covers the ~5 latest sessions — enough for a daily board.
 */
export async function getTopMovers(): Promise<{ data: Mover[] | null; error: string | null }> {
  const supabase = getSupabase();
  if (!supabase) return fail("Supabase is not configured.");

  const [{ data: stocks, error: stocksError }, { data: candles, error: candlesError }] =
    await Promise.all([
      supabase.from("stocks").select("*").eq("is_active", true).limit(300),
      supabase.from("ohlcv_daily").select("*").order("trading_date", { ascending: false }).limit(1000),
    ]);
  if (stocksError) return fail(`${stocksError.code}: ${stocksError.message}`);
  if (candlesError) return fail(`${candlesError.code}: ${candlesError.message}`);

  const byStock = new Map<number, Candle[]>();
  for (const c of (candles ?? []) as Candle[]) {
    const list = byStock.get(c.stock_id) ?? [];
    list.push(c);
    byStock.set(c.stock_id, list);
  }
  // Candles came newest-first; reverse per stock for change math.
  for (const list of byStock.values()) list.reverse();

  const stockById = new Map(((stocks ?? []) as Stock[]).map((s) => [s.stock_id, s]));
  const movers: Mover[] = [];
  for (const [stockId, list] of byStock) {
    const stock = stockById.get(stockId);
    if (!stock || list.length === 0) continue;
    const last = list[list.length - 1];
    const prev = list.length > 1 ? list[list.length - 2] : null;
    const weekAgo = list.length >= 5 ? list[list.length - 6] : null;
    movers.push({
      stock,
      lastClose: Number(last.close),
      prevClose: prev ? Number(prev.close) : null,
      dayChangePct: prev ? ((Number(last.close) - Number(prev.close)) / Number(prev.close)) * 100 : null,
      weekChangePct: weekAgo
        ? ((Number(last.close) - Number(weekAgo.close)) / Number(weekAgo.close)) * 100
        : null,
      volume: Number(last.volume),
    });
  }
  return { data: movers, error: null };
}

export async function getLatestNews(limit = 50): Promise<{ data: NewsArticle[] | null; error: string | null }> {
  const supabase = getSupabase();
  if (!supabase) return fail("Supabase is not configured.");
  const { data, error } = await supabase
    .from("news_articles")
    .select("id, publisher, source_url, title, published_at, news_analyses(summary, sentiment, event_type, importance)")
    .order("published_at", { ascending: false })
    .limit(limit);
  if (error) return fail(`${error.code}: ${error.message}`);
  const articles: NewsArticle[] = (data ?? []).map((row: Record<string, unknown>) => {
    const analysis = (row.news_analyses ?? null) as Record<string, unknown> | null;
    return {
      id: row.id as string,
      publisher: row.publisher as string | null,
      source_url: row.source_url as string,
      title: row.title as string,
      published_at: row.published_at as string | null,
      summary: (analysis?.summary as string) ?? null,
      sentiment: (analysis?.sentiment as string) ?? null,
      event_type: (analysis?.event_type as string) ?? null,
      importance: (analysis?.importance as number) ?? null,
    };
  });
  return { data: articles, error: null };
}

export async function getNewsForStock(stockId: number, limit = 20) {
  const supabase = getSupabase();
  if (!supabase) return fail("Supabase is not configured.");
  const { data, error } = await supabase
    .from("news_stock_links")
    .select("news_id, news_articles(id, publisher, source_url, title, published_at, news_analyses(summary, sentiment, event_type, importance))")
    .eq("stock_id", stockId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) return fail(`${error.code}: ${error.message}`);
  return { data: data ?? [], error: null };
}
