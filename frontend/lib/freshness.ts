import type { Freshness, FreshnessLevel } from "@/lib/types";

/**
 * Freshness rules for the data store. Pure functions that take `now` from the
 * caller: the server never renders a clock-dependent string, so the age shown
 * in the banner is always computed in the browser (see components/freshness-bar).
 */

const RANK: Record<FreshnessLevel, number> = { fresh: 0, ageing: 1, stale: 2, missing: 3 };

/** NSE trades Mon-Fri: a Friday close seen on Saturday is still current. */
export function sessionDaysBetween(fromIso: string, to: Date): number {
  const from = new Date(`${fromIso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(from.getTime())) return Number.NaN;
  const start = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  const end = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  if (end < start) return 0;
  let gaps = 0;
  for (let cursor = start; cursor < end; cursor += 86_400_000) {
    const weekday = new Date(cursor).getUTCDay();
    if (weekday !== 0 && weekday !== 6) gaps += 1; // skip Sat + Sun
  }
  return gaps;
}

export function hoursBetween(iso: string | null, now: Date): number | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return null;
  return (now.getTime() - then) / 3_600_000;
}

export function priceLevel(freshness: Freshness, now: Date): FreshnessLevel {
  if (!freshness.lastSession) return "missing";
  const gap = sessionDaysBetween(freshness.lastSession, now);
  if (Number.isNaN(gap)) return "missing";
  if (gap <= 1) return "fresh";
  if (gap <= 4) return "ageing";
  return "stale";
}

export function newsLevel(freshness: Freshness, now: Date): FreshnessLevel {
  if (freshness.newsRows === 0) return "missing";
  const age = hoursBetween(freshness.newestIngested ?? freshness.newestPublished, now);
  if (age === null) return "missing";
  if (age <= 36) return "fresh";
  if (age <= 96) return "ageing";
  return "stale";
}

export function coverageLevel(freshness: Freshness): FreshnessLevel {
  if (freshness.stocksActive === 0 || freshness.priced === 0) return "missing";
  if (freshness.coveragePct >= 99.5) return "fresh";
  if (freshness.coveragePct >= 60) return "ageing";
  return "stale";
}

export function worst(...levels: FreshnessLevel[]): FreshnessLevel {
  return levels.reduce((worstSoFar, level) => (RANK[level] > RANK[worstSoFar] ? level : worstSoFar));
}

export interface FreshnessView {
  overall: FreshnessLevel;
  price: FreshnessLevel;
  news: FreshnessLevel;
  coverage: FreshnessLevel;
  /** Plain-language reasons the board may be lying to the user, newest first. */
  problems: string[];
}

export function evaluate(freshness: Freshness, now: Date): FreshnessView {
  const price = priceLevel(freshness, now);
  const news = newsLevel(freshness, now);
  const coverage = coverageLevel(freshness);
  const problems: string[] = [];

  if (!freshness.lastSession) {
    problems.push("No price CSVs — the detail pages fall back to TradingView only.");
  } else if (price !== "fresh") {
    problems.push(
      `Prices stop at ${freshness.lastSession} (${sessionDaysBetween(freshness.lastSession, now)} session days back) — run jobs.update_market_data.`,
    );
  }
  if (freshness.stocksActive > 0 && freshness.coveragePct < 99.5) {
    problems.push(
      `${freshness.stocksActive - freshness.priced} of ${freshness.stocksActive} symbols have no price history yet.`,
    );
  }
  if (freshness.newsRows === 0) {
    problems.push("News store is empty — run jobs.update_news.");
  } else if (news !== "fresh") {
    problems.push("Newest ingested story is more than a day old — news coverage will look thin.");
  }
  if (freshness.newsMapped < freshness.newsRows) {
    problems.push(
      `${freshness.newsRows - freshness.newsMapped} news rows are not mapped to any symbol.`,
    );
  }

  return { overall: worst(price, news, coverage), price, news, coverage, problems };
}

export const LEVEL_TONE: Record<FreshnessLevel, string> = {
  fresh: "text-[var(--up)]",
  ageing: "text-[#f59e0b]",
  stale: "text-[var(--down)]",
  missing: "text-[var(--muted-foreground)]",
};

export const LEVEL_DOT: Record<FreshnessLevel, string> = {
  fresh: "bg-[var(--up)]",
  ageing: "bg-[#f59e0b]",
  stale: "bg-[var(--down)]",
  missing: "bg-[var(--muted-foreground)]",
};

export const LEVEL_LABEL: Record<FreshnessLevel, string> = {
  fresh: "Current",
  ageing: "Ageing",
  stale: "Stale",
  missing: "No data",
};
