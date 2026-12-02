import { atr, macd, rsi, sma } from "@/lib/indicators";
import type {
  AlertCondition,
  AlertKind,
  AlertMatch,
  AlertRule,
  AlertSource,
  AlertState,
  AlertStatus,
  Candle,
  ConditionStatus,
  EarningsRow,
  NewsArticle,
  Quote,
} from "@/lib/types";

/** A results alert is a results-day alert: older numbers belong in the digest.
 * Mirrors RESULTS_WINDOW_DAYS in backend/services/alerts/board.py. */
export const RESULTS_WINDOW_DAYS = 4;

/**
 * Everything the board can watch, with what each check actually reads.
 *
 * `needs` is what turns an empty panel into an instruction: a rule whose history
 * is not in the store says which job fills it. `worker` is the honesty flag —
 * `backend/services/alerts/engine.py` evaluates the original nine kinds today, so
 * an indicator rule fires on this board and nowhere else until the engine learns
 * it. The export button counts those rules rather than pretending they will email.
 */
export interface KindMeta {
  kind: AlertKind;
  label: string;
  /** What the value field means, shown next to the input. */
  unit: string;
  hint: string;
  needs: AlertSource;
  worker: boolean;
  /** The condition needs no number (a MACD cross uses its standard periods). */
  optional?: boolean;
}

export const ALERT_KINDS: KindMeta[] = [
  { kind: "price_above", label: "Price rises above", unit: "₹", hint: "triggered at the last close in data/prices", needs: "quote", worker: true },
  { kind: "price_below", label: "Price falls below", unit: "₹", hint: "triggered at the last close in data/prices", needs: "quote", worker: true },
  { kind: "change_up", label: "Daily gain above", unit: "%", hint: "close-over-close move of the latest session", needs: "quote", worker: true },
  { kind: "change_down", label: "Daily drop above", unit: "%", hint: "entered as a positive number", needs: "quote", worker: true },
  { kind: "volume_spike", label: "Volume above", unit: "× 20d avg", hint: "multiple of the 20-session average", needs: "quote", worker: true },
  { kind: "news_keyword", label: "News headline contains", unit: "text", hint: "searches titles and excerpts for this stock", needs: "news", worker: true },
  { kind: "news_source", label: "New item from source", unit: "source", hint: "e.g. bse_corporate for exchange filings", needs: "news", worker: true },
  { kind: "results_beat", label: "Results beat by at least", unit: "%", hint: "needs data/earnings.csv (jobs.update_fundamentals)", needs: "earnings", worker: true },
  { kind: "results_miss", label: "Results miss by at least", unit: "%", hint: "reported EPS vs the consensus estimate", needs: "earnings", worker: true },
  { kind: "close_above_sma", label: "Close above SMA", unit: "period", hint: "latest close vs SMA(n) of stored closes", needs: "history", worker: false },
  { kind: "close_below_sma", label: "Close below SMA", unit: "period", hint: "latest close vs SMA(n) of stored closes", needs: "history", worker: false },
  { kind: "sma_cross_up", label: "SMA fast crosses above slow", unit: "fast,slow", hint: "fires on the session the cross prints, e.g. 20,50", needs: "history", worker: false },
  { kind: "sma_cross_down", label: "SMA fast crosses below slow", unit: "fast,slow", hint: "the dead cross, e.g. 20,50", needs: "history", worker: false },
  { kind: "rsi_above", label: "RSI(14) above level", unit: "level", hint: "overbought: 70 is the usual line", needs: "history", worker: false },
  { kind: "rsi_below", label: "RSI(14) below level", unit: "level", hint: "oversold: 30 is the usual line", needs: "history", worker: false },
  { kind: "macd_cross_up", label: "MACD crosses above signal", unit: "fast,slow,signal", hint: "12,26,9 unless you change it", needs: "history", worker: false, optional: true },
  { kind: "macd_cross_down", label: "MACD crosses below signal", unit: "fast,slow,signal", hint: "12,26,9 unless you change it", needs: "history", worker: false, optional: true },
  { kind: "new_high", label: "Close at an N-session high", unit: "sessions", hint: "252 ≈ 52 weeks of NSE sessions", needs: "history", worker: false },
  { kind: "new_low", label: "Close at an N-session low", unit: "sessions", hint: "drawdown to a new closing low", needs: "history", worker: false },
  { kind: "pullback", label: "Pullback from window peak", unit: "%", hint: "trailing-stop style: how far the close is below the highest close it has made", needs: "history", worker: false },
  { kind: "atr_move", label: "Session move above", unit: "× ATR14", hint: "range expansion: |close − prev close| vs ATR(14)", needs: "history", worker: false },
];

export const KIND_META: Record<AlertKind, KindMeta> = Object.fromEntries(
  ALERT_KINDS.map((meta) => [meta.kind, meta]),
) as Record<AlertKind, KindMeta>;

/** A condition the browser can check but engine.py cannot, yet. */
export function isBrowserOnly(kind: AlertKind): boolean {
  return !KIND_META[kind]?.worker;
}

/** Kinds that need stored candles, so the board knows what to fetch. */
export function needsHistory(kind: AlertKind): boolean {
  return KIND_META[kind]?.needs === "history";
}

export function describeKind(kind: AlertKind): string {
  return KIND_META[kind]?.label ?? kind;
}

export function describeValue(rule: AlertCondition): string {
  const unit = KIND_META[rule.kind]?.unit ?? "";
  if (unit === "text" || unit === "source") return `"${rule.value}"`;
  if (unit === "%") return `${rule.value}%`;
  if (unit === "₹") return `₹${rule.value}`;
  if (unit === "× 20d avg") return `${rule.value}× avg volume`;
  if (unit === "× ATR14") return `${rule.value}× ATR(14)`;
  if (unit === "period" || unit === "sessions") return `${rule.value}`;
  if (rule.value === "" || rule.value === 0) return "default";
  return `${rule.value}`;
}

/** The conditions a rule is made of: its kind/value pair plus anything added. */
export function ruleConditions(rule: AlertRule): AlertCondition[] {
  return [{ kind: rule.kind, value: rule.value }, ...(rule.with ?? [])];
}

export function describeRule(rule: AlertRule): string {
  const parts = ruleConditions(rule);
  const body = parts.map((part) => `${describeKind(part.kind)} ${describeValue(part)}`).join(
    rule.match === "any" ? " or " : " and ",
  );
  return `${rule.symbol} — ${body}`;
}

/** Symbols whose rules need candle history, so the board fetches exactly those. */
export function historySymbols(rules: AlertRule[]): string[] {
  const out = new Set<string>();
  for (const rule of rules) {
    if (!rule.active) continue;
    if (ruleConditions(rule).some((condition) => needsHistory(condition.kind))) {
      out.add(rule.symbol.toUpperCase());
    }
  }
  return [...out];
}

/** Rules the delivery worker will not evaluate, with the conditions it will skip. */
export function browserOnlyRules(rules: AlertRule[]): { rule: AlertRule; kinds: AlertKind[] }[] {
  const out: { rule: AlertRule; kinds: AlertKind[] }[] = [];
  for (const rule of rules) {
    const kinds = ruleConditions(rule)
      .map((condition) => condition.kind)
      .filter(isBrowserOnly);
    if (kinds.length) out.push({ rule, kinds });
  }
  return out;
}

/** A single-session cross is easy to miss, so the board names the last one it saw. */
const CROSS_LOOKBACK = 60;

/* ---------------------------------------------------------------------------
 * Parsing
 * ------------------------------------------------------------------------- */

function numValue(value: number | string, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(String(value).replace(/[, ]+/g, " ").trim());
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * "20,50" → [20, 50], "12,26,9" → [12, 26, 9]. A part that is missing, not a
 * number, or out of range falls back to the standard period rather than to NaN —
 * a junk value should evaluate the normal MACD, and the detail line always prints
 * the periods actually used, so nothing is hidden.
 */
function periods(value: number | string, fallback: number[], max = 500): number[] {
  const parts = String(value).split(",");
  return fallback.map((def, index) => {
    const parsed = Number(String(parts[index] ?? "").trim());
    return Number.isFinite(parsed) && parsed >= 2 && parsed <= max ? Math.round(parsed) : def;
  });
}

/* ---------------------------------------------------------------------------
 * Evaluation
 * ------------------------------------------------------------------------- */

interface RuleContext {
  symbol: string;
  quote: Quote | null;
  candles: Candle[] | null;
  news: NewsArticle[];
  earnings: EarningsRow[];
  session: string | null;
}

const money = (value: number) => `₹${value.toFixed(2)}`;
const signed = (value: number) => `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;

function stale(detail: string): Omit<ConditionStatus, "kind" | "value"> {
  return { state: "stale", detail, observed: null };
}

/**
 * Check one condition. Every path either returns a number the store supports or
 * says which job would fill the gap — a condition that cannot be measured is
 * never reported as "not triggered", because those are different statements.
 */
function evaluateCondition(
  condition: AlertCondition,
  context: RuleContext,
): Omit<ConditionStatus, "kind" | "value"> {
  const { quote, candles } = context;
  const meta = KIND_META[condition.kind];
  if (!meta) return stale(`Unknown condition type "${condition.kind}"`);

  if (meta.needs === "news" || meta.needs === "earnings") {
    if (meta.needs === "earnings") {
      return evaluateResults(
        condition.kind,
        condition.value,
        context.symbol,
        quote,
        context.earnings,
        context.session,
      );
    }
    const matched = context.news.filter((article) => article.symbols.includes(context.symbol));
    if (condition.kind === "news_source") {
      const source = String(condition.value).toLowerCase();
      const hits = matched.filter((article) => article.source_id.toLowerCase().includes(source));
      return {
        state: hits.length ? "triggered" : "watching",
        detail: hits.length
          ? `${hits.length} item${hits.length > 1 ? "s" : ""} from ${source}`
          : `Nothing from ${source} in the ingested feed`,
        observed: hits.length,
      };
    }
    const needle = String(condition.value).toLowerCase();
    const hits = matched.filter((article) =>
      `${article.title} ${article.content_excerpt ?? ""}`.toLowerCase().includes(needle),
    );
    return {
      state: hits.length ? "triggered" : "watching",
      detail: hits.length
        ? `${hits.length} headline${hits.length > 1 ? "s" : ""} matching "${condition.value}"`
        : `No "${condition.value}" headline in the ingested feed`,
      observed: hits.length,
    };
  }

  if (meta.needs === "quote") {
    if (!quote) {
      return stale(`${context.symbol} has no rows in data/prices yet — run the market-data job`);
    }
    return evaluateQuote(condition, quote);
  }

  // history
  if (!candles || candles.length === 0) {
    return stale(
      `${context.symbol}'s stored candles are not loaded here — the board fetches them from /api/candles; if the symbol has no data/prices rows, run jobs.update_prices`,
    );
  }
  return evaluateHistory(condition, context.symbol, candles);
}

function evaluateQuote(
  condition: AlertCondition,
  quote: Quote,
): Omit<ConditionStatus, "kind" | "value"> {
  switch (condition.kind) {
    case "price_above":
    case "price_below": {
      const target = numValue(condition.value, NaN);
      if (!Number.isFinite(target)) return stale("The rule has no usable price level");
      const hit = condition.kind === "price_above" ? quote.last >= target : quote.last <= target;
      return {
        state: hit ? "triggered" : "watching",
        detail: hit
          ? `Last close ${money(quote.last)} ${condition.kind === "price_above" ? "at/above" : "at/below"} ${money(target)}`
          : `Watching ${money(quote.last)} vs ${money(target)}`,
        observed: quote.last,
      };
    }
    case "change_up":
    case "change_down": {
      if (quote.dayChangePct == null) {
        return stale(`${quote.symbol} has no previous close, so a daily move cannot be measured`);
      }
      const target = Math.abs(numValue(condition.value, NaN));
      if (!Number.isFinite(target)) return stale("The rule has no usable percentage");
      const hit =
        condition.kind === "change_up" ? quote.dayChangePct >= target : quote.dayChangePct <= -target;
      return {
        state: hit ? "triggered" : "watching",
        detail: `${signed(quote.dayChangePct)} on the latest session vs ${target}%`,
        observed: quote.dayChangePct,
      };
    }
    case "volume_spike": {
      if (!quote.avgVolume20) {
        return stale(`${quote.symbol} has fewer than 20 stored sessions, so there is no average to compare to`);
      }
      const multiple = quote.volume / quote.avgVolume20;
      const target = numValue(condition.value, NaN);
      if (!Number.isFinite(target)) return stale("The rule has no usable multiple");
      return {
        state: multiple >= target ? "triggered" : "watching",
        detail: `Latest volume ${multiple.toFixed(2)}× the 20-session average (needs ${target}×)`,
        observed: multiple,
      };
    }
    default:
      return stale(`Not a quote condition: ${condition.kind}`);
  }
}

/**
 * Conditions measured over stored sessions. Warm-ups return "needs data" rather
 * than "not triggered" — an SMA 200 with 60 sessions does not exist yet.
 */
function evaluateHistory(
  condition: AlertCondition,
  symbol: string,
  candles: Candle[],
): Omit<ConditionStatus, "kind" | "value"> {
  const closes = candles.map((candle) => candle.close);
  const last = candles.length - 1;
  const latest = candles[last];
  const short = (need: number, label: string): Omit<ConditionStatus, "kind" | "value"> | null =>
    candles.length >= need
      ? null
      : stale(
          `${symbol} has ${candles.length} stored sessions; ${label} needs ${need} — run jobs.update_prices with a longer window`,
        );

  switch (condition.kind) {
    case "close_above_sma":
    case "close_below_sma": {
      const period = Math.round(Math.min(400, Math.max(2, numValue(condition.value, 50))));
      const missing = short(period, `SMA${period}`);
      if (missing) return missing;
      const line = sma(closes, period)[last];
      if (line == null) return stale(`SMA${period} has not formed on ${latest.trading_date} yet`);
      const above = latest.close > line;
      const hit = condition.kind === "close_above_sma" ? above : !above;
      const gapPct = ((latest.close - line) / line) * 100;
      return {
        state: hit ? "triggered" : "watching",
        detail: `Close ${money(latest.close)} is ${signed(gapPct)} versus SMA${period} ${money(line)} (${latest.trading_date})`,
        observed: gapPct,
      };
    }

    case "sma_cross_up":
    case "sma_cross_down": {
      const [fast, slow] = periods(condition.value, [20, 50]);
      if (fast >= slow) return stale(`"fast,slow" needs the faster period first (got ${fast},${slow})`);
      const missing = short(slow + 2, `SMA${slow} plus a session to cross in`);
      if (missing) return missing;
      return cross(
        condition.kind === "sma_cross_up",
        `SMA${fast}`,
        `SMA${slow}`,
        sma(closes, fast),
        sma(closes, slow),
        latest,
        candles,
      );
    }

    case "macd_cross_up":
    case "macd_cross_down": {
      const [fast, slow, signal] = periods(condition.value, [12, 26, 9]);
      if (fast >= slow) return stale(`MACD periods must rise (got ${fast},${slow},${signal})`);
      const missing = short(slow + signal + 2, `MACD ${fast},${slow},${signal} to warm up`);
      if (missing) return missing;
      const study = macd(closes, fast, slow, signal);
      return cross(
        condition.kind === "macd_cross_up",
        `MACD ${fast},${slow}`,
        `signal ${signal}`,
        study.macd,
        study.signal,
        latest,
        candles,
      );
    }

    case "rsi_above":
    case "rsi_below": {
      const level = Math.min(100, Math.max(0, numValue(condition.value, NaN)));
      if (!Number.isFinite(level)) return stale("The rule has no usable RSI level");
      const missing = short(16, "RSI(14)");
      if (missing) return missing;
      const values = rsi(closes, 14);
      const now = values[last];
      const before = values[last - 1];
      if (now == null) return stale(`RSI(14) has not formed on ${latest.trading_date} yet`);
      // An unchanged tape makes avgLoss 0, which the indicator reports as RSI 100
      // (TA-Lib's convention). On a chart that is fine; as an alert it would shout
      // "overbought" about a stock that never moved, so the flat window is called out.
      const window = closes.slice(Math.max(0, last - 14));
      if (Math.max(...window) === Math.min(...window)) {
        return {
          state: "watching",
          detail: `RSI(14) ${now.toFixed(1)} is an artifact: all ${window.length} sessions in the window closed at ${money(latest.close)}, so there were no losses to weigh`,
          observed: now,
        };
      }
      const hit = condition.kind === "rsi_above" ? now >= level : now <= level;
      const drift = before == null ? null : now - before;
      return {
        state: hit ? "triggered" : "watching",
        detail: `RSI(14) ${now.toFixed(1)} on ${latest.trading_date} vs ${level}${
          drift === null ? "" : `, ${drift >= 0 ? "rising" : "falling"} ${Math.abs(drift).toFixed(1)} from the prior session`
        }`,
        observed: now,
      };
    }

    case "new_high":
    case "new_low": {
      const period = Math.round(Math.min(1000, Math.max(2, numValue(condition.value, 252))));
      const missing = short(20, "a closing-extreme check");
      if (missing) return missing;
      const high = condition.kind === "new_high";
      // Only closes up to and including the latest session count, and the window is
      // whatever is actually stored — a 52-week high claim needs 252 sessions.
      const window = closes.slice(Math.max(0, last - period + 1));
      const prior = window.slice(0, window.length - 1);
      const extreme = high ? Math.max(...prior) : Math.min(...prior);
      const at = prior.indexOf(extreme) + (closes.length - window.length);
      const hit = high ? latest.close >= extreme : latest.close <= extreme;
      const covered = window.length;
      return {
        state: hit ? "triggered" : "watching",
        detail: `${money(latest.close)} on ${latest.trading_date} is ${
          hit ? "at or above" : "below"
        } the other ${covered - 1} closing ${high ? "highs" : "lows"} (best ${money(extreme)} on ${
          candles[at]?.trading_date ?? "—"
        })${covered < period ? ` — only ${covered} sessions stored, not the ${period} asked for` : ""}`,
        observed: ((latest.close - extreme) / extreme) * 100,
      };
    }

    case "pullback": {
      const need = Math.min(90, Math.max(0.5, numValue(condition.value, 10)));
      const missing = short(20, "a peak-to-close pullback");
      if (missing) return missing;
      let peak = -Infinity;
      let peakIndex = 0;
      closes.forEach((close, index) => {
        if (close > peak) {
          peak = close;
          peakIndex = index;
        }
      });
      const drawdown = ((peak - latest.close) / peak) * 100;
      return {
        state: drawdown >= need ? "triggered" : "watching",
        detail: `Close ${money(latest.close)} is ${drawdown.toFixed(1)}% below the window peak ${money(peak)} (${
          candles[peakIndex].trading_date
        }) — the trigger is ${need}% over ${candles.length} sessions from ${candles[0].trading_date}`,
        observed: drawdown,
      };
    }

    case "atr_move": {
      const multiple = Math.min(10, Math.max(0.1, numValue(condition.value, 1.5)));
      const missing = short(16, "ATR(14)");
      if (missing) return missing;
      const values = atr(candles, 14).atr;
      const average = values[last];
      if (average == null || average <= 0) return stale(`ATR(14) has not formed on ${latest.trading_date} yet`);
      const move = Math.abs(latest.close - closes[last - 1]);
      const movePct = (move / closes[last - 1]) * 100;
      const ratio = move / average;
      return {
        state: ratio >= multiple ? "triggered" : "watching",
        detail: `${latest.trading_date} moved ${money(move)} (${signed(movePct)}) = ${ratio.toFixed(
          2,
        )}× ATR(14) ${money(average)}, needs ${multiple}×`,
        observed: ratio,
      };
    }

    default:
      return stale(`Not a history condition: ${condition.kind}`);
  }
}

/**
 * A cross fires on the session it prints — that is what a crossover alert means.
 * The detail still names the most recent cross inside the stored window, because
 * "it crossed three weeks ago and is still above" is the information a user wants
 * when they open the board the next morning.
 */
function cross(
  upward: boolean,
  fastLabel: string,
  slowLabel: string,
  fast: (number | null)[],
  slow: (number | null)[],
  latest: Candle,
  candles: Candle[],
): Omit<ConditionStatus, "kind" | "value"> {
  const last = candles.length - 1;
  const now = fast[last];
  const nowSlow = slow[last];
  if (now == null || nowSlow == null) {
    return stale(`${fastLabel} and ${slowLabel} have not both formed on ${latest.trading_date}`);
  }
  const above = now > nowSlow;
  const floor = Math.max(1, last - CROSS_LOOKBACK);
  let crossedAt = -1;
  for (let index = last; index >= floor; index -= 1) {
    const a = fast[index];
    const b = slow[index];
    const pa = fast[index - 1];
    const pb = slow[index - 1];
    if (a == null || b == null || pa == null || pb == null) continue;
    if (upward ? a > b && pa <= pb : a < b && pa >= pb) {
      crossedAt = index;
      break;
    }
  }
  const gap = ((now - nowSlow) / nowSlow) * 100;
  const position = `${fastLabel} ${money(now)} ${above ? "above" : "below"} ${slowLabel} ${money(nowSlow)}`;
  if (crossedAt === last) {
    return {
      state: "triggered",
      detail: `${upward ? "Crossed above" : "Crossed below"} on ${latest.trading_date} — ${position}`,
      observed: gap,
    };
  }
  const tail = crossedAt >= 0
    ? `last cross was ${last - crossedAt} session${last - crossedAt === 1 ? "" : "s"} ago (${candles[crossedAt].trading_date})`
    : `no ${upward ? "up" : "down"} cross in the last ${last - floor + 1} stored sessions`;
  return {
    state: "watching",
    detail: `${position} (${signed(gap)}), ${tail} — the alert wants the session it prints`,
    observed: gap,
  };
}

/**
 * Check rules against the CSV snapshot the page was rendered with, plus the candle
 * history the board fetched for the indicator conditions.
 *
 * This is the same evaluation the Phase 3 worker runs server-side for the kinds it
 * knows; doing it in the browser means alerts are useful today, without a scheduler.
 */
export function evaluateAlerts(
  rules: AlertRule[],
  quotes: Map<string, Quote>,
  news: NewsArticle[],
  earnings: EarningsRow[] = [],
  history: Map<string, Candle[]> = new Map(),
): AlertStatus[] {
  const bySymbol = new Map<string, EarningsRow[]>();
  for (const row of earnings) {
    const list = bySymbol.get(row.symbol) ?? [];
    list.push(row);
    bySymbol.set(row.symbol, list);
  }
  const session = latestSession(quotes);

  return rules.map((rule) => {
    const symbol = rule.symbol.toUpperCase();
    const context: RuleContext = {
      symbol,
      quote: quotes.get(symbol) ?? null,
      candles: history.get(symbol) ?? null,
      news: news.filter((article) => article.symbols.includes(symbol)),
      earnings: bySymbol.get(symbol) ?? [],
      session,
    };
    if (!rule.active) {
      return {
        rule,
        state: "stale" as AlertState,
        detail: "Paused",
        observed: null,
        conditions: ruleConditions(rule).map((condition) => ({ ...condition, state: "stale" as AlertState, detail: "Paused", observed: null })),
      };
    }
    const conditions: ConditionStatus[] = ruleConditions(rule).map((condition) => ({
      kind: condition.kind,
      value: condition.value,
      ...evaluateCondition(condition, context),
    }));
    const combined = combineConditions(conditions, rule.match ?? "all");
    return { rule, ...combined, conditions };
  });
}

/**
 * Multi-condition logic, stated so it can be argued with:
 *  - "all": every condition must hold, and one that cannot be measured means the
 *    rule cannot be measured either (never a silent pass);
 *  - "any": one condition firing is enough; the rule is only "needs data" when
 *    every condition is unmeasurable.
 */
export function combineConditions(
  conditions: ConditionStatus[],
  match: AlertMatch,
): { state: AlertState; detail: string; observed: number | null } {
  const first = conditions[0];
  if (!conditions.length) return { state: "stale", detail: "The rule has no conditions", observed: null };
  if (conditions.length === 1) return { state: first.state, detail: first.detail, observed: first.observed };

  const triggered = conditions.filter((item) => item.state === "triggered").length;
  const staleCount = conditions.filter((item) => item.state === "stale").length;
  const state: AlertState =
    match === "any"
      ? triggered > 0
        ? "triggered"
        : staleCount === conditions.length
          ? "stale"
          : "watching"
      : staleCount > 0
        ? "stale"
        : triggered === conditions.length
          ? "triggered"
          : "watching";
  const summary = conditions
    .map((item) => `${describeKind(item.kind)} ${describeValue(item)}: ${item.state}`)
    .join(" · ");
  return {
    state,
    detail: `${triggered}/${conditions.length} met (${match === "all" ? "needs all" : "needs any"}) — ${summary}`,
    observed: triggered > 0 ? (conditions.find((item) => item.state === "triggered")?.observed ?? first.observed) : first.observed,
  };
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
  kind: AlertKind,
  value: number | string,
  symbol: string,
  quote: Quote | null,
  rows: EarningsRow[],
  session: string | null,
): Omit<ConditionStatus, "kind" | "value"> {
  if (rows.length === 0) {
    return stale(`${symbol} has no earnings rows in data/earnings.csv yet — run the fundamentals job`);
  }
  const reported = rows.find((row) => row.reported && row.surprisePct !== null);
  if (!reported || reported.surprisePct === null) {
    return stale(`${symbol} has no reported-vs-estimate row yet in data/earnings.csv — run the fundamentals job`);
  }
  const surprise = reported.surprisePct;
  const threshold = Math.abs(numValue(value, 0));
  const gap = dayGap(session, reported.reportDate);
  if (gap !== null && gap > RESULTS_WINDOW_DAYS) {
    return {
      state: "watching",
      detail: `Last result on ${reported.reportDate} was ${signed(surprise)} — outside the ${RESULTS_WINDOW_DAYS}-day results window`,
      observed: surprise,
    };
  }
  const beat = kind === "results_beat";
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
    state: hit ? "triggered" : "watching",
    detail: hit
      ? `${reported.reportDate}: ${comparison}${reaction} — ${beat ? "at/above" : "at/below"} ±${threshold}%`
      : `${reported.reportDate}: ${comparison} — needs ±${threshold}% ${beat ? "beat" : "miss"}`,
    observed: surprise,
  };
}

/** Sort triggered first so the board leads with what needs attention. */
export function sortStatuses(statuses: AlertStatus[]): AlertStatus[] {
  const rank = { triggered: 0, watching: 1, stale: 2 } as const;
  return [...statuses].sort((a, b) => rank[a.state] - rank[b.state]);
}

/** Value the input field expects, so a re-created rule starts sensible. */
export function defaultKindValue(kind: AlertKind): string {
  switch (KIND_META[kind]?.unit) {
    case "period":
      return "50";
    case "fast,slow":
      return "20,50";
    case "fast,slow,signal":
      return "12,26,9";
    case "level":
      return kind === "rsi_above" ? "70" : "30";
    case "sessions":
      return "252";
    case "× ATR14":
      return "1.5";
    case "%":
      return kind === "pullback" ? "10" : "2";
    case "× 20d avg":
      return "2";
    case "source":
      return "bse_corporate";
    default:
      return "";
  }
}

