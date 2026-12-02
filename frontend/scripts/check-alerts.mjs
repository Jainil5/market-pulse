/**
 * Independent check of lib/alerts.ts.
 *
 *   node --experimental-strip-types scripts/check-alerts.mjs
 *
 * The alert board is the one surface where a wrong number turns into a wrong
 * action, so the rules below are hand-computed answers rather than echoes of the
 * library:
 *
 *  - every indicator kind is tested on a series whose value can be written down
 *    (flat prices → SMA = price; equal ranges → ATR is exactly the range);
 *  - a cross fires only on the session it prints, and the detail names when the
 *    last one happened instead of pretending nothing occurred;
 *  - a condition that cannot be measured is "stale" and names a job, never
 *    "watching" — those are different claims about the world;
 *  - the all/any truth table, including how a stale condition changes it;
 *  - real store rows for every kind, checking the shape of each verdict.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import process from "node:process";

register("./alias-loader.mjs", import.meta.url);

const {
  ALERT_KINDS,
  KIND_META,
  browserOnlyRules,
  combineConditions,
  defaultKindValue,
  describeRule,
  describeValue,
  evaluateAlerts,
  historySymbols,
  needsHistory,
  ruleConditions,
} = await import("../lib/alerts.ts");

const DATA_DIR = process.env.MARKETPULSE_DATA_DIR ?? path.resolve(process.cwd(), "..", "data");

let checks = 0;
let failures = 0;
const failed = [];

function assert(ok, label, detail = "") {
  checks += 1;
  if (!ok) {
    failures += 1;
    failed.push(`${label}${detail ? ` — ${detail}` : ""}`);
  }
}

/* ---------------------------------------------------------------------------
 * Fixtures
 * ------------------------------------------------------------------------- */

let counter = 0;
function rule(symbol, kind, value, extra = {}) {
  counter += 1;
  return {
    id: `r${counter}`,
    symbol,
    kind,
    value,
    channels: ["app"],
    active: true,
    createdAt: "2025-01-01T00:00:00.000Z",
    ...extra,
  };
}

function quote(over = {}) {
  return {
    symbol: "TEST",
    stockId: 1,
    company: "Test Ltd",
    sector: "Information Technology",
    last: 100,
    prev: 100,
    dayChangePct: 0,
    weekChangePct: 0,
    volume: 1_000_000,
    avgVolume20: 1_000_000,
    lastDate: "2025-06-02",
    high52w: 120,
    low52w: 80,
    series: [],
    ...over,
  };
}

/** `n` sessions of an equal 100–101–99 range, closes all `price`. */
function flat(n, price = 100, start = 0) {
  return Array.from({ length: n }, (_, index) => ({
    trading_date: day(start + index),
    open: price,
    high: price + 1,
    low: price - 1,
    close: price,
    volume: 1000,
  }));
}

/** Session dates from a fixed Monday so weekday arithmetic stays honest. */
function day(index) {
  const base = Date.parse("2025-01-06T00:00:00Z");
  let added = 0;
  let cursor = base;
  while (added < index) {
    cursor += 86_400_000;
    if (new Date(cursor).getUTCDay() !== 0 && new Date(cursor).getUTCDay() !== 6) added += 1;
  }
  return new Date(cursor).toISOString().slice(0, 10);
}

/** Flat, then a linear ramp starting at `rampAt` (that is where SMA20 crosses SMA50). */
function ramped(total, rampAt, step = 1) {
  const out = [];
  for (let index = 0; index < total; index += 1) {
    const price = index >= rampAt ? 100 + (index - rampAt + 1) * step : 100;
    out.push({
      trading_date: day(index),
      open: price,
      high: price + 0.5,
      low: price - 0.5,
      close: price,
      volume: 1000,
    });
  }
  return out;
}

/** 140 flat sessions, one session with a known ATR and a known move. */
function atrCase(lastClose) {
  const bars = flat(140);
  const last = bars[bars.length - 1];
  last.close = lastClose;
  last.open = 100;
  last.high = lastClose + 1;
  last.low = lastClose - 1;
  return bars;
}

function run(rules, quotes, history = new Map(), news = [], earnings = []) {
  return evaluateAlerts(
    rules,
    new Map(quotes.map((item) => [item.symbol, item])),
    news,
    earnings,
    history,
  );
}

/* ---------------------------------------------------------------------------
 * Registry shape
 * ------------------------------------------------------------------------- */

{
  const kinds = ALERT_KINDS.map((meta) => meta.kind);
  assert(new Set(kinds).size === kinds.length, "every kind is listed once");
  assert(
    Object.keys(KIND_META).length === kinds.length,
    "KIND_META covers the registry",
    `${Object.keys(KIND_META).length} vs ${kinds.length}`,
  );
  for (const meta of ALERT_KINDS) {
    assert(
      ["quote", "history", "news", "earnings"].includes(meta.needs),
      `${meta.kind} declares a real source`,
      meta.needs,
    );
    assert(typeof meta.worker === "boolean", `${meta.kind} declares worker support`);
    assert(meta.hint.length > 8, `${meta.kind} explains itself`);
    assert(defaultKindValue(meta.kind) !== undefined, `${meta.kind} has a default value`);
    assert(needsHistory(meta.kind) === (meta.needs === "history"), `${meta.kind} history flag agrees`);
  }
  const workerKinds = ALERT_KINDS.filter((meta) => meta.worker).map((meta) => meta.kind);
  assert(workerKinds.length === 9, "the nine original kinds are the worker-supported ones", String(workerKinds.length));
}

/* ---------------------------------------------------------------------------
 * Single-condition truth, computed by hand.
 * ------------------------------------------------------------------------- */

{
  // price_above: last close 100 vs 99 (at/above) and vs 100 (equality counts as met).
  const [above, equal, below] = run(
    [rule("TEST", "price_above", 99), rule("TEST", "price_above", 100), rule("TEST", "price_above", 101)],
    [quote()],
  );
  assert(above.state === "triggered", "price_above met");
  assert(equal.state === "triggered", "price_above treats equality as met");
  assert(below.state === "watching", "price_above not met");
  assert(above.observed === 100, "observed is the price that was compared", String(above.observed));

  const [gain, drop] = run(
    [rule("TEST", "change_up", 2), rule("TEST", "change_down", 2)],
    [quote({ dayChangePct: 2.5 })],
  );
  assert(gain.state === "triggered" && drop.state === "watching", "change kinds read the sign");

  const [spike] = run([rule("TEST", "volume_spike", 2)], [quote({ volume: 3_000_000, avgVolume20: 1_000_000 })]);
  assert(spike.state === "triggered" && Math.abs(spike.observed - 3) < 1e-9, "volume multiple", String(spike.observed));

  const [noQuote] = run([rule("MISSING", "price_above", 10)], []);
  assert(noQuote.state === "stale" && /data\/prices/.test(noQuote.detail), "unknown symbol asks for the job", noQuote.detail);

  const [noAvg] = run([rule("TEST", "volume_spike", 2)], [quote({ avgVolume20: null })]);
  assert(noAvg.state === "stale" && /20/.test(noAvg.detail), "volume spike needs 20 sessions", noAvg.detail);
}

/* ---------------------------------------------------------------------------
 * Indicator kinds on known series.
 * ------------------------------------------------------------------------- */

const HISTORY_KINDS = ALERT_KINDS.filter((meta) => meta.needs === "history").map((meta) => meta.kind);

function statusFor(kind, value, candles, symbol = "TEST") {
  const [status] = run([rule(symbol, kind, value)], [quote({ symbol })], new Map([[symbol, candles]]));
  return status;
}

{
  // SMA on a flat series is the price itself.
  const above = statusFor("close_above_sma", 20, flat(60, 100));
  // Close equals the SMA: "above" is strict, so this must be watching, not triggered.
  assert(above.state === "watching", "flat series is not above its own SMA", above.detail);
  assert(/SMA20 ₹100\.00/.test(above.detail), "detail prints the SMA it compared against", above.detail);

  const rising = ramped(80, 40);
  const up = statusFor("close_above_sma", 20, rising);
  // Independent SMA20 of the last 20 closes (41..60 ramp values then 61..80 → hand-checkable).
  const closes = rising.map((bar) => bar.close);
  const sma20 = closes.slice(-20).reduce((sum, value) => sum + value, 0) / 20;
  assert(up.state === "triggered", "rising close above SMA20");
  assert(Math.abs(up.observed - ((closes[closes.length - 1] - sma20) / sma20) * 100) < 1e-9,
    "observed gap is the real percentage", `${up.observed}`);

  const down = statusFor("close_below_sma", 20, rising);
  assert(down.state === "watching", "a rising series is not below its SMA");
  const downFalling = statusFor("close_below_sma", 20, ramped(80, 40, -1));
  assert(downFalling.state === "triggered", "a falling series is below its SMA");

  // Warm-up: SMA200 over 60 sessions cannot exist, and must say so.
  const warm = statusFor("close_above_sma", 200, flat(60));
  assert(warm.state === "stale", "SMA200 on 60 sessions is not measurable", warm.detail);
  assert(/jobs\.update_prices/.test(warm.detail), "warm-up names the job", warm.detail);

  // No history at all is a different failure from a short history.
  const unloaded = run([rule("TEST", "close_above_sma", 20)], [quote()], new Map())[0];
  assert(unloaded.state === "stale" && /\/api\/candles/.test(unloaded.detail),
    "missing candles name the endpoint that fills them", unloaded.detail);
}

{
  // The cross prints on exactly the first ramp session (index `rampAt`).
  const total = 121;
  const rampAt = 120;
  const onCross = statusFor("sma_cross_up", "20,50", ramped(total, rampAt));
  assert(onCross.state === "triggered", "SMA20 crosses SMA50 on the first up-session", onCross.detail);
  assert(onCross.conditions[0].detail.includes(ramped(total, rampAt)[total - 1].trading_date),
    "the cross detail carries the session date");

  const oneAfter = statusFor("sma_cross_up", "20,50", ramped(122, rampAt));
  assert(oneAfter.state === "watching", "a cross from yesterday is not today's cross", oneAfter.detail);
  assert(/1 session ago/.test(oneAfter.detail), "detail still says when it crossed", oneAfter.detail);

  const dead = statusFor("sma_cross_down", "20,50", ramped(121, 120));
  assert(dead.state === "watching" && /no down cross/.test(dead.detail),
    "an up-trend has no down cross to report", dead.detail);

  const backwards = statusFor("sma_cross_up", "50,20", ramped(140, 60));
  assert(backwards.state === "stale" && /faster period first/.test(backwards.detail),
    "fast,slow the wrong way round is rejected", backwards.detail);

  // MACD crosses on the same ramp once the histogram turns positive.
  const macdUp = statusFor("macd_cross_up", "12,26,9", ramped(160, 120));
  assert(["triggered", "watching"].includes(macdUp.state), "MACD cross returns a real verdict", macdUp.state);
  assert(/MACD|signal/.test(macdUp.conditions[0].detail), "MACD detail names the lines", macdUp.conditions[0].detail);

  const macdShort = statusFor("macd_cross_up", "12,26,9", flat(20));
  assert(macdShort.state === "stale", "MACD on 20 sessions is not measurable", macdShort.detail);
}

{
  // RSI is 100 on an all-gains series and 0 on an all-losses series, by definition.
  const gains = ramped(60, 0, 1);
  const losses = ramped(60, 0, -1).map((bar) => ({ ...bar, close: Math.max(1, bar.close) }));
  const overbought = statusFor("rsi_above", 70, gains);
  assert(overbought.state === "triggered", "all-gains RSI is above 70", overbought.detail);
  assert(Math.abs(overbought.observed - 100) < 1e-9, "all-gains RSI is exactly 100", String(overbought.observed));
  assert(/rising/.test(overbought.conditions[0].detail) || /RSI\(14\) 100\.0/.test(overbought.conditions[0].detail),
    "RSI detail shows the level", overbought.conditions[0].detail);

  const oversold = statusFor("rsi_below", 30, losses);
  assert(oversold.state === "triggered", "all-losses RSI is below 30", oversold.detail);
  const notOversold = statusFor("rsi_below", 30, gains);
  assert(notOversold.state === "watching", "gains are not oversold");

  const flatRsi = statusFor("rsi_above", 70, flat(40));
  assert(flatRsi.state === "watching", "a flat series is neither overbought nor oversold", flatRsi.detail);
  assert(/artifact/.test(flatRsi.conditions[0].detail), "the flat-window reason is stated, not hidden",
    flatRsi.conditions[0].detail);
  assert(statusFor("rsi_above", 70, flat(10)).state === "stale", "RSI needs 16 sessions");

  // Levels outside 0..100 are clamped rather than trusted.
  assert(statusFor("rsi_above", 250, gains).observed === 100, "RSI level clamps to 100");
}

{
  const highs = ramped(60, 0, 1);
  const nh = statusFor("new_high", 252, highs);
  assert(nh.state === "triggered", "a rising close is at its window high", nh.detail);
  // The store holds 60 sessions, so a "52-week high" claim must say it is a 60-session high.
  assert(/only 60 sessions stored, not the 252 asked for/.test(nh.conditions[0].detail),
    "short history cannot overstate the lookback", nh.conditions[0].detail);

  const shortWindow = statusFor("new_high", 10, ramped(40, 0, 1).slice(0, 40));
  assert(/10 closing highs|9 closing highs/.test(shortWindow.conditions[0].detail),
    "the window used is the one described", shortWindow.conditions[0].detail);

  const lows = ramped(60, 0, -1).map((bar) => ({ ...bar, close: Math.max(1, bar.close) }));
  assert(statusFor("new_low", 30, lows).state === "triggered", "a falling close makes a new window low");
  assert(statusFor("new_low", 30, highs).state === "watching", "a rising close makes no new low");
  assert(statusFor("new_high", 30, flat(15)).state === "stale", "extremes need at least 20 sessions");
}

{
  // Equal 100 ± 1 ranges make ATR(14) exactly 2 before the last bar.
  const calm = atrCase(100);
  const calmMove = statusFor("atr_move", 1.5, calm);
  assert(calmMove.state === "watching", "no move, no expansion", calmMove.detail);

  const big = atrCase(104);
  // TR on the last bar = max(2, 105-100, 103-100) = 5 → ATR = (2·13 + 5)/14 = 31/14.
  const expected = 4 / (31 / 14);
  const expansion = statusFor("atr_move", 1.5, big);
  assert(expansion.state === "triggered", "a 4-point move is ~1.81× ATR", expansion.detail);
  assert(Math.abs(expansion.observed - expected) < 1e-9, "ATR ratio is the hand-computed number",
    `${expansion.observed} vs ${expected}`);
  assert(statusFor("atr_move", 2, big).state === "watching", "the same move is not 2× ATR");
  assert(statusFor("atr_move", 1.5, flat(10)).state === "stale", "ATR needs 16 sessions");
}

{
  // Peak 130, close 100 → a 23.08% pullback from the highest close in the window.
  const bars = flat(40, 100);
  bars[10] = { ...bars[10], close: 130 };
  const pull = statusFor("pullback", 20, bars);
  assert(pull.state === "triggered", "a 30-point fall from the peak triggers", pull.detail);
  assert(Math.abs(pull.observed - ((130 - 100) / 130) * 100) < 1e-9, "pullback percentage", String(pull.observed));
  assert(pull.conditions[0].detail.includes(bars[10].trading_date), "the peak date is named", pull.conditions[0].detail);
  assert(statusFor("pullback", 40, bars).state === "watching", "a 23% fall is not a 40% fall");

  // No peak at all when the last session is the high of the window.
  const stillRising = ramped(50, 0, 1);
  const none = statusFor("pullback", 5, stillRising);
  assert(none.state === "watching" && /0\.0% below/.test(none.detail), "a closing high has no pullback", none.detail);
}

/* ---------------------------------------------------------------------------
 * Multi-condition rules and the combination table.
 * ------------------------------------------------------------------------- */

{
  const candles = ramped(130, 100, 1);
  const symbol = "TEST";
  const history = new Map([[symbol, candles]]);
  const q = quote({ symbol, last: 105, dayChangePct: 3 });

  const both = run(
    [rule(symbol, "price_above", 100, { with: [{ kind: "change_up", value: 2 }] })],
    [q],
    history,
  )[0];
  assert(both.state === "triggered", "all: both met", both.detail);
  assert(both.conditions.length === 2, "every condition is reported", String(both.conditions.length));

  const oneMet = run(
    [rule(symbol, "price_above", 100, { with: [{ kind: "change_up", value: 90 }] })],
    [q],
    history,
  )[0];
  assert(oneMet.state === "watching", "all: one unmet condition holds the rule", oneMet.detail);
  assert(/1\/2 met \(needs all\)/.test(oneMet.detail), "the summary counts what is met", oneMet.detail);

  const anyMet = run(
    [rule(symbol, "price_above", 900, { with: [{ kind: "change_up", value: 2 }], match: "any" })],
    [q],
    history,
  )[0];
  assert(anyMet.state === "triggered", "any: one met condition is enough", anyMet.detail);
  assert(/1\/2 met \(needs any\)/.test(anyMet.detail), "any summary", anyMet.detail);

  // A stale condition cannot be voted around.
  const staleAll = run(
    [rule(symbol, "price_above", 100, { with: [{ kind: "close_above_sma", value: 200 }] })],
    [q],
    history,
  )[0];
  assert(staleAll.state === "stale", "all: an unmeasurable condition makes the rule unmeasurable", staleAll.detail);

  const staleAny = run(
    [rule(symbol, "price_above", 100, { with: [{ kind: "close_above_sma", value: 200 }], match: "any" })],
    [q],
    history,
  )[0];
  assert(staleAny.state === "triggered", "any: a met condition still fires despite a stale one", staleAny.detail);

  const allStale = run(
    [rule(symbol, "price_above", 100, { with: [{ kind: "rsi_above", value: 70 }], match: "any" })],
    [],
    new Map(),
  )[0];
  assert(allStale.state === "stale", "any: nothing measurable is still nothing measurable", allStale.detail);
}

{
  const parts = [
    { kind: "price_above", value: 1, state: "triggered", detail: "a", observed: 1 },
    { kind: "price_below", value: 1, state: "watching", detail: "b", observed: 2 },
    { kind: "rsi_above", value: 70, state: "stale", detail: "c", observed: null },
  ];
  assert(combineConditions(parts, "all").state === "stale", "table: all + stale = stale");
  assert(combineConditions(parts, "any").state === "triggered", "table: any + one triggered = triggered");
  assert(combineConditions(parts.slice(0, 1), "all").detail === "a", "single condition keeps its own words");
  assert(combineConditions(parts.slice(2), "any").state === "stale", "table: all stale = stale");
  assert(combineConditions([], "all").state === "stale", "no conditions is not a pass");
  const mixed = combineConditions(parts, "all");
  assert(/1\/3 met/.test(mixed.detail) && mixed.detail.includes("Price rises above"), "summary lists each condition", mixed.detail);
}

/* ---------------------------------------------------------------------------
 * Paused rules, helpers, and the export honesty check.
 * ------------------------------------------------------------------------- */

{
  const paused = run([rule("TEST", "price_above", 1, { active: false })], [quote()])[0];
  assert(paused.state === "stale" && paused.detail === "Paused", "a paused rule says paused", paused.detail);
  assert(paused.conditions.length === 1 && paused.conditions[0].state === "stale",
    "paused conditions do not pretend to have been checked");
}

{
  const multi = rule("TEST", "price_above", 100, {
    with: [{ kind: "rsi_above", value: 70 }, { kind: "news_keyword", value: "buyback" }],
    match: "any",
  });
  assert(ruleConditions(multi).length === 3, "ruleConditions keeps order and count");
  assert(ruleConditions(multi)[0].kind === "price_above", "the rule's own kind comes first");
  assert(describeRule(multi).includes(" or "), "describeRule reflects the match mode", describeRule(multi));
  assert(describeValue({ kind: "sma_cross_up", value: "20,50" }) === "20,50", "period pairs print as entered");
  assert(describeValue({ kind: "pullback", value: 15 }) === "15%", "percent unit suffix");
  assert(describeValue({ kind: "news_keyword", value: "buyback" }) === '"buyback"', "text is quoted");
  assert(describeValue({ kind: "macd_cross_up", value: "" }) === "default", "an optional value reads as default");

  const rules = [
    rule("AAA", "sma_cross_up", "20,50"),
    rule("BBB", "price_above", 100),
    rule("CCC", "rsi_below", 30, { with: [{ kind: "change_up", value: 3 }] }),
    rule("DDD", "volume_spike", 2, { active: false }),
    rule("EEE", "close_below_sma", 50),
  ];
  const wanted = historySymbols(rules);
  assert(wanted.join(",") === "AAA,CCC,EEE", "history symbols lists exactly the rules that need candles", wanted.join(","));
  assert(!wanted.includes("DDD"), "a paused rule does not trigger a fetch");
  const gaps = browserOnlyRules(rules);
  assert(gaps.length === 3, "the three rules with an indicator condition are the ones flagged", String(gaps.length));
  assert(gaps.map((gap) => gap.rule.symbol).join(",") === "AAA,CCC,EEE", "flagged rules are named", gaps.map((gap) => gap.rule.symbol).join(","));
  assert(gaps.every((gap) => gap.kinds.length > 0), "each gap names the offending kinds");
}

/* ---------------------------------------------------------------------------
 * Real store rows: every history kind, on real sessions.
 * ------------------------------------------------------------------------- */

function readCsv(file) {
  const lines = readFileSync(file, "utf8").trim().split(/\r?\n/);
  const header = lines[0].split(",");
  return lines.slice(1).map((line) => {
    const cells = line.split(",");
    const row = {};
    header.forEach((key, index) => {
      row[key.trim()] = cells[index];
    });
    return row;
  });
}

/** data/prices files are named `{stock_id}_{company}.csv`; the ticker comes from the master. */
function symbolById() {
  const file = path.join(DATA_DIR, "stocks.csv");
  if (!existsSync(file)) return new Map();
  const map = new Map();
  for (const row of readCsv(file)) {
    if (row.symbol) map.set(String(row.stock_id), String(row.symbol).toUpperCase());
  }
  return map;
}

function storeCandles(limit = 4) {
  const dir = path.join(DATA_DIR, "prices");
  if (!existsSync(dir)) return [];
  const ids = symbolById();
  return readdirSync(dir)
    .filter((name) => name.endsWith(".csv"))
    .slice(0, limit)
    .map((name) => {
      const candles = readCsv(path.join(dir, name))
        .map((row) => ({
          trading_date: row.date || row.trading_date,
          open: Number(row.open),
          high: Number(row.high),
          low: Number(row.low),
          close: Number(row.close),
          volume: Number(row.volume),
        }))
        .filter((candle) => Number.isFinite(candle.close) && Number.isFinite(candle.high))
        .sort((a, b) => a.trading_date.localeCompare(b.trading_date))
        .slice(-400);
      const id = name.split("_")[0];
      return { symbol: ids.get(id) ?? name.replace(".csv", "").toUpperCase(), candles };
    })
    .filter((entry) => entry.candles.length >= 30);
}

const store = storeCandles();
for (const entry of store) {
  const history = new Map([[entry.symbol, entry.candles]]);
  const quotes = [quote({ symbol: entry.symbol, last: entry.candles.at(-1).close, lastDate: entry.candles.at(-1).trading_date })];
  for (const kind of HISTORY_KINDS) {
    const [status] = run([rule(entry.symbol, kind, defaultKindValue(kind) || 20)], quotes, history);
    const condition = status.conditions[0];
    assert(["triggered", "watching", "stale"].includes(condition.state),
      `${entry.symbol}/${kind}: returns a real state`, condition.state);
    assert(condition.detail.length > 20, `${entry.symbol}/${kind}: detail is a sentence`);
    if (condition.state === "stale") {
      assert(/jobs\.update_prices|\/api\/candles|needs|not/.test(condition.detail),
        `${entry.symbol}/${kind}: a stale verdict says why`, condition.detail);
    } else {
      // A measured verdict must contain a number the store can be checked against.
      assert(/\d/.test(condition.detail), `${entry.symbol}/${kind}: measured detail has a figure`, condition.detail);
    }
  }

  // Cross-check close_above_sma against an independently computed SMA on real data.
  const closes = entry.candles.map((candle) => candle.close);
  const period = 50;
  const reference = closes.slice(-period).reduce((sum, value) => sum + value, 0) / period;
  const last = closes[closes.length - 1];
  const [smaStatus] = run([rule(entry.symbol, "close_above_sma", period)], quotes, history);
  if (entry.candles.length < period) {
    // Fewer sessions than the period: the honest verdict is "needs data", never a vote.
    assert(smaStatus.conditions[0].state === "stale" && /jobs\.update_prices/.test(smaStatus.conditions[0].detail),
      `${entry.symbol}: ${entry.candles.length} sessions cannot answer an SMA50 question`,
      smaStatus.conditions[0].detail);
  } else {
    assert(
      (smaStatus.conditions[0].state === "triggered") === (last > reference),
      `${entry.symbol}: close vs SMA50 agrees with the direct average`,
      `${last} vs ${reference} → ${smaStatus.conditions[0].state}`,
    );
  }

  // new_high over a 20-session window must equal the max of the last 20 closes.
  const window = closes.slice(-20);
  const [highStatus] = run([rule(entry.symbol, "new_high", 20)], quotes, history);
  assert(
    (highStatus.conditions[0].state === "triggered") === (last >= Math.max(...window.slice(0, -1))),
    `${entry.symbol}: 20-session high check matches the direct maximum`,
    highStatus.conditions[0].detail,
  );
}

if (store.length === 0) console.log("(no ../data/prices checkout — ran on fixtures only)");
else console.log(`Ran indicator conditions against ${store.length} real symbols.`);

if (failures > 0) {
  console.error(`\nFAIL ${failures}/${checks}`);
  for (const line of failed.slice(0, 40)) console.error(` - ${line}`);
  process.exit(1);
}
console.log(`OK ${checks} alert assertions passed.`);
