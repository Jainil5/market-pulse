import type { AlertKind, AlertRule, AlertStatus, NewsArticle, Quote } from "@/lib/types";

export const ALERT_KINDS: { kind: AlertKind; label: string; unit: string; hint: string }[] = [
  { kind: "price_above", label: "Price rises above", unit: "₹", hint: "triggered at the last close in data/prices" },
  { kind: "price_below", label: "Price falls below", unit: "₹", hint: "triggered at the last close in data/prices" },
  { kind: "change_up", label: "Daily gain above", unit: "%", hint: "close-over-close move of the latest session" },
  { kind: "change_down", label: "Daily drop above", unit: "%", hint: "entered as a positive number" },
  { kind: "volume_spike", label: "Volume above", unit: "× 20d avg", hint: "multiple of the 20-session average" },
  { kind: "news_keyword", label: "News headline contains", unit: "text", hint: "searches titles and excerpts for this stock" },
  { kind: "news_source", label: "New item from source", unit: "source", hint: "e.g. bse_corporate for exchange filings" },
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
): AlertStatus[] {
  return rules.map((rule) => {
    if (!rule.active) {
      return { rule, state: "stale" as const, detail: "Paused", observed: null };
    }
    const quote = quotes.get(rule.symbol.toUpperCase());
    const matched = news.filter((a) => a.symbols.includes(rule.symbol.toUpperCase()));

    switch (rule.kind) {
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
