import type { NewsArticle, Quote } from "@/lib/types";

/**
 * Aggregations over the CSV snapshot. Pure and clock-free so they can run in a
 * server render — under Next's cacheComponents validation, `Date.now()` during a
 * prerender is a build error, so "how fresh is this" is answered from the data's
 * own `trading_date` / `published_at` strings instead.
 */

export interface SectorStat {
  sector: string;
  count: number;
  avg: number;
  advancers: number;
  decliners: number;
  turnover: number;
}

export function sectorStats(quotes: Quote[]): SectorStat[] {
  const bySector = new Map<string, Quote[]>();
  for (const quote of quotes) {
    const sector = quote.sector ?? "Unclassified";
    const bucket = bySector.get(sector);
    if (bucket) bucket.push(quote);
    else bySector.set(sector, [quote]);
  }
  return [...bySector.entries()]
    .map(([sector, bucket]) => {
      const changes = bucket.map((q) => q.dayChangePct).filter((v): v is number => v != null);
      return {
        sector,
        count: bucket.length,
        avg: changes.length ? changes.reduce((sum, v) => sum + v, 0) / changes.length : 0,
        advancers: changes.filter((v) => v > 0).length,
        decliners: changes.filter((v) => v < 0).length,
        turnover: bucket.reduce((sum, q) => sum + q.volume, 0),
      };
    })
    .sort((a, b) => Math.abs(b.avg) - Math.abs(a.avg));
}

export interface Breadth {
  measured: number;
  advancers: number;
  decliners: number;
  unchanged: number;
  avgMove: number;
  turnover: number;
  advanceRatio: number; // 0..1, for the breadth bar
}

export function breadth(quotes: Quote[]): Breadth {
  const measured = quotes.filter((q) => q.dayChangePct != null);
  const advancers = measured.filter((q) => q.dayChangePct! > 0).length;
  const decliners = measured.filter((q) => q.dayChangePct! < 0).length;
  const unchanged = measured.length - advancers - decliners;
  return {
    measured: measured.length,
    advancers,
    decliners,
    unchanged,
    avgMove: measured.length
      ? measured.reduce((sum, q) => sum + q.dayChangePct!, 0) / measured.length
      : 0,
    turnover: quotes.reduce((sum, q) => sum + q.volume, 0),
    advanceRatio: measured.length ? advancers / measured.length : 0.5,
  };
}

/** Latest session shared by the loaded price files (the board's "as of"). */
export function latestSession(quotes: Quote[]): string | null {
  return quotes.map((q) => q.lastDate).filter((d): d is string => !!d).sort().at(-1) ?? null;
}

/** Highest volume relative to its own 20-session average. */
export function volumeSpikes(quotes: Quote[], limit = 6): Quote[] {
  return quotes
    .filter((q) => q.avgVolume20 && q.avgVolume20 > 0)
    .sort((a, b) => b.volume / b.avgVolume20! - a.volume / a.avgVolume20!)
    .slice(0, limit);
}

export function topByChange(quotes: Quote[], direction: "up" | "down", limit = 8): Quote[] {
  const measured = quotes.filter((q) => q.dayChangePct != null);
  const sorted = [...measured].sort((a, b) =>
    direction === "up" ? b.dayChangePct! - a.dayChangePct! : a.dayChangePct! - b.dayChangePct!,
  );
  return sorted.slice(0, limit);
}

export interface NewsDigest {
  total: number;
  mapped: number;
  withExchangeFiling: number;
  latest: string | null;
  sources: { source: string; count: number }[];
  bySymbol: Map<string, number>;
}

/** Feed health numbers for the news dashboard header. */
export function newsDigest(news: NewsArticle[], sourceLimit = 8): NewsDigest {
  const sources = new Map<string, number>();
  const bySymbol = new Map<string, number>();
  let mapped = 0;
  let withExchangeFiling = 0;
  for (const article of news) {
    sources.set(article.source_id, (sources.get(article.source_id) ?? 0) + 1);
    if (article.symbols.length) mapped += 1;
    if (article.mapping_method === "exchange_filing") withExchangeFiling += 1;
    for (const symbol of article.symbols) {
      bySymbol.set(symbol, (bySymbol.get(symbol) ?? 0) + 1);
    }
  }
  return {
    total: news.length,
    mapped,
    withExchangeFiling,
    latest: news[0]?.published_at ?? news[0]?.fetched_at ?? null,
    sources: [...sources.entries()]
      .map(([source, count]) => ({ source, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, sourceLimit),
    bySymbol,
  };
}
