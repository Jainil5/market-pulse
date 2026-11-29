import type {
  AlertKind,
  AlertRule,
  AlertStatus,
  EarningsRow,
  NewsArticle,
  Quote,
} from "@/lib/types";

/** A results alert is a results-day alert: older numbers belong in the digest.
 * Mirrors RESULTS_WINDOW_DAYS in backend/services/alerts/board.py. */
export const RESULTS_WINDOW_DAYS = 4;

export const ALERT_KINDS: { kind: AlertKind; label: string; unit: string; hint: string }[] = [
  { kind: "price_above", label: "Price rises above", unit: "₹", hint: "triggered at the last close in data/prices" },
  { kind: "price_below", label: "Price falls below", unit: "₹", hint: "triggered at the last close in data/prices" },
  { kind: "change_up", label: "Daily gain above", unit: "%", hint: "close-over-close move of the latest session" },
  { kind: "change_down", label: "Daily drop above", unit: "%", hint: "entered as a positive number" },
  { kind: "volume_spike", label: "Volume above", unit: "× 20d avg", hint: "multiple of the 20-session average" },
  { kind: "news_keyword", label: "News headline contains", unit: "text", hint: "searches titles and excerpts for this stock" },
  { kind: "news_source", label: "New item from source", unit: "source", hint: "e.g. bse_corporate for exchange filings" },
  { kind: "results_beat", label: "Results beat by at least", unit: "%", hint: "needs data/earnings.csv (jobs.update_fundamentals)" },
  { kind: "results_miss", label: "Results miss by at least", unit: "%", hint: "reported EPS vs the consensus estimate" },
];

export function describeKind(kind: AlertKind): string {
  return ALERT_KINDS.find((k) => k.kind === kind)?.label ?? kind;
}

export function describeValue(rule: AlertRule): string {
  const unit = ALERT_KINDS.find((k) => k.kind === rule.kind)?.unit ?? "";
  if (unit === "text" || unit === "source") return `"${rule.value}"`;
  if (unit === "%") return `${rule.value}%`;
  if (unit.startsWith("₹")) return `₹${rule.value}`;
  return `${rule.value}${unit === "× 20d avg" ? "× avg volume" : unit}`;
}

export function describeRule(rule: AlertRule): string {
  return `${rule.symbol} — ${describeKind(rule.kind)} ${describeValue(rule)}`;
}

/**
 * Check rules against the CSV snapshot the page was rendered with.
 * This is the same evaluation the Phase 3 worker will run server-side; doing it
 * in the browser means alerts are useful today, without a scheduler.
 */
export function evaluateAlerts(
  rules: AlertRule[],
  quotes: Map<string, Quote>,
  news: NewsArticle[],
  earnings: EarningsRow[] = [],
): AlertStatus[] {
  const bySymbol = new Map<string, EarningsRow[]>();
  for (const row of earnings) {
    const list = bySymbol.get(row.symbol) ?? [];
    list.push(row);
    bySymbol.set(row.symbol, list);
  }
  const session = latestSession(quotes);

  return rules.map((rule) => {
    if (!rule.active) {
      return { rule, state: "stale" as const, detail: "Paused", observed: null };
    }
    const quote = quotes.get(rule.symbol.toUpperCase());
    const matched = news.filter((a) => a.symbols.includes(rule.symbol.toUpperCase()));

    switch (rule.kind) {
      case "results_beat":
      case "results_miss": {
        return evaluateResults(rule, quote ?? null, bySymbol.get(rule.symbol.toUpperCase()) ?? [], session);
      }
      case "price_above":
      case "price_below": {
        if (!quote) return noPrice(rule);
        const target = Number(rule.value);
        const hit = rule.kind === "price_above" ? quote.last >= target : quote.last <= target;
        return {
          rule,
          state: hit ? ("triggered" as const) : ("watching" as const),
          detail: hit
            ? `Last close ₹${quote.last.toFixed(2)} ${rule.kind === "price_above" ? "at/above" : "at/below"} ₹${target}`
            : `Watching ₹${quote.last.toFixed(2)} vs ₹${target}`,
          observed: quote.last,
        };
      }
      case "change_up":
      case "change_down": {
        if (!quote || quote.dayChangePct == null) return noPrice(rule);
        const target = Math.abs(Number(rule.value));
        const hit = rule.kind === "change_up" ? quote.dayChangePct >= target : quote.dayChangePct <= -target;
        return {
          rule,
          state: hit ? ("triggered" as const) : ("watching" as const),
          detail: `${quote.dayChangePct >= 0 ? "+" : ""}${quote.dayChangePct.toFixed(2)}% on the latest session`,
          observed: quote.dayChangePct,
        };
      }
      case "volume_spike": {
        if (!quote || !quote.avgVolume20) return noPrice(rule);
        const multiple = quote.volume / quote.avgVolume20;
        const hit = multiple >= Number(rule.value);
        return {
          rule,
          state: hit ? ("triggered" as const) : ("watching" as const),
          detail: `Latest volume ${multiple.toFixed(2)}× the 20-session average`,
          observed: multiple,
        };
      }
      case "news_keyword": {
        const needle = String(rule.value).toLowerCase();
        const hits = matched.filter((a) =>
          `${a.title} ${a.content_excerpt ?? ""}`.toLowerCase().includes(needle),
        );
        return {
          rule,
          state: hits.length ? ("triggered" as const) : ("watching" as const),
          detail: hits.length
            ? `${hits.length} headline${hits.length > 1 ? "s" : ""} matching "${rule.value}"`
            : `No "${rule.value}" headline in the ingested feed`,
          observed: hits.length,
        };
      }
      case "news_source": {
        const source = String(rule.value).toLowerCase();
        const hits = matched.filter((a) => a.source_id.toLowerCase().includes(source));
        return {
          rule,
          state: hits.length ? ("triggered" as const) : ("watching" as const),
          detail: hits.length
            ? `${hits.length} item${hits.length > 1 ? "s" : ""} from ${source}`
            : `Nothing from ${source} in the ingested feed`,
          observed: hits.length,
        };
      }
      default:
        return { rule, state: "stale" as const, detail: "Unknown rule type", observed: null };
    }
  });
}

/** Whole days from the report to the newest session in the store (negative = future). */
export function dayGap(session: string | null, day: string): number | null {
  if (!session) return null;
  const a = Date.parse(`${session.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${day.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((a - b) / 86_400_000);
}

export function latestSession(quotes: Map<string, Quote>): string | null {
  const dates = [...quotes.values()].map((q) => q.lastDate).filter(Boolean).sort();
  return dates.length ? (dates[dates.length - 1] as string) : null;
}

/**
 * Mirror of results_rows() in backend/services/alerts/board.py — companies that
 * reported inside the window, biggest surprise first. Flat row list in, rows out.
 */
export function resultsRows(
  earnings: EarningsRow[],
  session: string | null,
  windowDays = RESULTS_WINDOW_DAYS,
): EarningsRow[] {
  return earnings
    .filter((row) => {
      if (!row.reported || row.surprisePct === null) return false;
      const gap = dayGap(session, row.reportDate);
      return gap === null || gap <= windowDays;
    })
    .sort(
      (a, b) => Math.abs(b.surprisePct ?? 0) - Math.abs(a.surprisePct ?? 0) || a.symbol.localeCompare(b.symbol),
    );
}

/** Mirror of upcoming_rows(): the next scheduled report per symbol, soonest first. */
export function upcomingReports(earnings: EarningsRow[], session: string | null, top = 6): EarningsRow[] {
  const bySymbol = new Map<string, EarningsRow>();
  for (const row of earnings) {
    if (row.reported || (session !== null && row.reportDate <= session)) continue;
    const known = bySymbol.get(row.symbol);
    if (!known || row.reportDate < known.reportDate) bySymbol.set(row.symbol, row);
  }
  return [...bySymbol.values()].sort((a, b) => a.reportDate.localeCompare(b.reportDate)).slice(0, top);
}

/** Mirror of _results_rule() in backend/services/alerts/engine.py. */
function evaluateResults(
  rule: AlertRule,
  quote: Quote | null,
  rows: EarningsRow[],
  session: string | null,
): AlertStatus {
  if (rows.length === 0) {
    return {
      rule,
      state: "stale",
      detail: `${rule.symbol} has no earnings rows in data/earnings.csv yet — run the fundamentals job`,
      observed: null,
    };
  }
  const reported = rows.find((row) => row.reported && row.surprisePct !== null);
  if (!reported || reported.surprisePct === null) {
    return {
      rule,
      state: "stale",
      detail: `${rule.symbol} has no reported-vs-estimate row yet in data/earnings.csv`,
      observed: null,
    };
  }
  const surprise = reported.surprisePct;
  const threshold = Math.abs(Number(rule.value));
  const gap = dayGap(session, reported.reportDate);
  if (gap !== null && gap > RESULTS_WINDOW_DAYS) {
    return {
      rule,
      state: "watching",
      detail: `Last result on ${reported.reportDate} was ${signed(surprise)} — outside the ${RESULTS_WINDOW_DAYS}-day results window`,
      observed: surprise,
    };
  }
  const beat = rule.kind === "results_beat";
  const hit = beat ? surprise >= threshold : surprise <= -threshold;
  const comparison =
    reported.epsEstimate === null || reported.epsActual === null
      ? `EPS surprise ${signed(surprise)}`
      : `EPS ₹${reported.epsActual.toFixed(2)} vs ₹${reported.epsEstimate.toFixed(2)} estimated (${signed(surprise)})`;
  const reaction =
    quote && quote.dayChangePct !== null && quote.lastDate === reported.reportDate
      ? `, stock ${signed(quote.dayChangePct)}% that session`
      : "";
  return {
    rule,
    state: hit ? "triggered" : "watching",
    detail: hit
      ? `${reported.reportDate}: ${comparison}${reaction} — ${beat ? "at/above" : "at/below"} ±${threshold}%`
      : `${reported.reportDate}: ${comparison} — needs ±${threshold}% ${beat ? "beat" : "miss"}`,
    observed: surprise,
  };
}

function signed(value: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function noPrice(rule: AlertRule): AlertStatus {
  return {
    rule,
    state: "stale",
    detail: `${rule.symbol} has no rows in data/prices yet — run the market-data job`,
    observed: null,
  };
}

/** Sort triggered first so the board leads with what needs attention. */
export function sortStatuses(statuses: AlertStatus[]): AlertStatus[] {
  const rank = { triggered: 0, watching: 1, stale: 2 } as const;
  return [...statuses].sort((a, b) => rank[a.state] - rank[b.state]);
}
