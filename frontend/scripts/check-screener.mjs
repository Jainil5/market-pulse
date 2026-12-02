/**
 * Independent check of the screener and the timeframe aggregation.
 *
 *   node --experimental-strip-types scripts/check-screener.mjs
 *
 * Three things are checked, because each one fails differently:
 *  1. buildScreenerRow — every column is recomputed straight from the stored
 *     sessions with the textbook definition (no shared code with lib/screener.ts)
 *     and compared. A wrong screener column is worse than a missing one, because
 *     it looks plausible.
 *  2. applyScreen — the *semantics*, especially the honest ones: an unknown value
 *     excludes a symbol and is counted, boundaries are inclusive, and nulls sort
 *     last whichever way the column is going.
 *  3. resample — weekly/monthly/quarterly bars rebuilt with a plain group-by and
 *     compared bar for bar (open, extremes, close, summed volume, dates).
 *
 * Runs on real ../data/prices rows when the checkout has them and on a fixed
 * synthetic series otherwise, so it works without the data.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import process from "node:process";

// lib/screener.ts imports lib/indicators.ts through the app's "@/..." alias,
// which plain node does not know — register the tiny resolver, then import.
register("./alias-loader.mjs", import.meta.url);

const { buildScreenerRow, applyScreen, toCsv, normaliseScreen, SCREENER_FIELDS } = await import(
  "../lib/screener.ts"
);
const { resample } = await import("../lib/timeframes.ts");

const DATA_DIR =
  process.env.MARKETPULSE_DATA_DIR ?? path.resolve(process.cwd(), "..", "data");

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

function close(a, b, eps = 1e-9) {
  if (a === null || b === null || a === undefined || b === undefined) return a === b;
  return Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
}

/* ---------------------------------------------------------------------------
 * Reference maths, written from the definitions.
 * ------------------------------------------------------------------------- */

const ref = {
  sma(closes, period) {
    if (closes.length < period) return null;
    const slice = closes.slice(-period);
    return slice.reduce((sum, value) => sum + value, 0) / period;
  },
  /** Wilder's RSI, recomputed from scratch each step. */
  rsi(closes, period = 14) {
    if (closes.length <= period) return null;
    let avgGain = 0;
    let avgLoss = 0;
    for (let i = 1; i <= period; i += 1) {
      const change = closes[i] - closes[i - 1];
      avgGain += Math.max(change, 0);
      avgLoss += Math.max(-change, 0);
    }
    avgGain /= period;
    avgLoss /= period;
    for (let i = period + 1; i < closes.length; i += 1) {
      const change = closes[i] - closes[i - 1];
      avgGain = (avgGain * (period - 1) + Math.max(change, 0)) / period;
      avgLoss = (avgLoss * (period - 1) + Math.max(-change, 0)) / period;
    }
    if (avgLoss === 0) return 100;
    return 100 - 100 / (1 + avgGain / avgLoss);
  },
  /** Wilder's ATR, O(n·period), no carried state. */
  atr(candles, period = 14) {
    const ranges = [];
    for (let i = 1; i < candles.length; i += 1) {
      const prevClose = candles[i - 1].close;
      ranges.push(
        Math.max(
          candles[i].high - candles[i].low,
          Math.abs(candles[i].high - prevClose),
          Math.abs(candles[i].low - prevClose),
        ),
      );
    }
    if (ranges.length < period) return null;
    let value = ranges.slice(0, period).reduce((sum, item) => sum + item, 0) / period;
    for (let i = period; i < ranges.length; i += 1) {
      value = (value * (period - 1) + ranges[i]) / period;
    }
    return value;
  },
  /** MACD histogram = macd - signal, macd = ema12 - ema26, signal = ema9 of macd. */
  ema(values, period) {
    const k = 2 / (period + 1);
    let avg = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
    const out = [avg];
    for (let i = period; i < values.length; i += 1) {
      avg = values[i] * k + avg * (1 - k);
      out.push(avg);
    }
    return out;
  },
  macdHist(closes) {
    if (closes.length < 35) return null;
    const fast = ref.ema(closes, 12);
    const slow = ref.ema(closes, 26);
    // align: both series start at different indexes; rebuild macd on a common grid
    const macdLine = closes.map((_, index) => {
      const f = index >= 11 ? fast[index - 11] : null;
      const s = index >= 25 ? slow[index - 25] : null;
      return f !== null && s !== null ? f - s : null;
    });
    const values = macdLine.filter((value) => value !== null);
    if (values.length < 9) return null;
    const signal = ref.ema(values, 9);
    const last = values.length - 1;
    return values[last] - signal[signal.length - 1];
  },
  roc(closes, period = 20) {
    if (closes.length <= period) return null;
    const from = closes[closes.length - 1 - period];
    return from ? ((closes[closes.length - 1] - from) / from) * 100 : null;
  },
};

/* ---------------------------------------------------------------------------
 * Synthetic, fixed, weekday-only daily bars.
 * ------------------------------------------------------------------------- */

function syntheticSessions(count) {
  let seed = 20260201;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const candles = [];
  let price = 900;
  const cursor = new Date(Date.UTC(2024, 9, 1));
  while (candles.length < count) {
    const dow = cursor.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const drift = (rand() - 0.45) * 14;
      const open = price;
      const close2 = Math.max(20, price + drift);
      const high = Math.max(open, close2) + rand() * 6;
      const low = Math.min(open, close2) - rand() * 6;
      candles.push({
        trading_date: cursor.toISOString().slice(0, 10),
        open: Number(open.toFixed(2)),
        high: Number(high.toFixed(2)),
        low: Number(low.toFixed(2)),
        close: Number(close2.toFixed(2)),
        volume: Math.round(150_000 + rand() * 900_000),
      });
      price = close2;
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return candles;
}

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

function storeCandles(limit = 3) {
  const dir = path.join(DATA_DIR, "prices");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".csv"))
    .slice(0, limit)
    .map((name) => {
      const rows = readCsv(path.join(dir, name));
      const candles = rows
        .map((row) => ({
          trading_date: row.date || row.trading_date,
          open: Number(row.open),
          high: Number(row.high),
          low: Number(row.low),
          close: Number(row.close),
          volume: Number(row.volume),
        }))
        .filter((candle) => Number.isFinite(candle.close) && candle.trading_date)
        .sort((a, b) => a.trading_date.localeCompare(b.trading_date));
      return { name, candles };
    })
    .filter((entry) => entry.candles.length > 60);
}

/* ---------------------------------------------------------------------------
 * 1. Row values recomputed from scratch.
 * ------------------------------------------------------------------------- */

const stock = { symbol: "TESTCO", company_name: "Test Company Ltd", sector: "Metals" };
const fundamentals = {
  marketCap: 12_345,
  trailingPe: 22.5,
  priceToBook: 3.1,
  returnOnEquity: 14.2,
  debtToEquity: 0.6,
  profitMargin: 9.4,
  revenueGrowth: 5.5,
  dividendYield: 1.2,
  beta: 0.98,
};

function checkRow(label, candles) {
  const row = buildScreenerRow(stock, candles, fundamentals);
  assert(row !== null, `${label}: row built`);
  if (!row) return;
  const closes = candles.map((candle) => candle.close);
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];

  assert(row.symbol === "TESTCO" && row.company === "Test Company Ltd", `${label}: identity kept`);
  assert(row.sessions === candles.length, `${label}: session count`, String(row.sessions));
  assert(close(row.last, last.close, 1e-9), `${label}: last close`);
  assert(close(row.dayChangePct, ((last.close - prev.close) / prev.close) * 100, 1e-9), `${label}: session change`);
  assert(row.lastDate === last.trading_date, `${label}: last date`);
  assert(row.volume === last.volume, `${label}: volume`);

  assert(close(row.sma20, ref.sma(closes, 20), 1e-9), `${label}: SMA 20`);
  assert(close(row.sma50, ref.sma(closes, 50), 1e-9), `${label}: SMA 50`);
  if (closes.length >= 200) {
    assert(close(row.sma200, ref.sma(closes, 200), 1e-9), `${label}: SMA 200`);
  } else {
    assert(row.sma200 === null, `${label}: SMA 200 is null without 200 sessions`);
  }
  assert(close(row.rsi14, ref.rsi(closes, 14), 1e-6), `${label}: RSI 14`, `${row.rsi14}`);
  assert(close(row.atr14, ref.atr(candles, 14), 1e-6), `${label}: ATR 14`, `${row.atr14}`);
  assert(close(row.atr14Pct, (ref.atr(candles, 14) / last.close) * 100, 1e-6), `${label}: ATR %`);
  assert(close(row.roc20, ref.roc(closes, 20), 1e-6), `${label}: ROC 20`);
  if (closes.length >= 35) {
    assert(close(row.macdHist, ref.macdHist(closes), 1e-4), `${label}: MACD histogram`, `${row.macdHist}`);
  }

  // Volume ratio against the trailing 20 sessions, recomputed.
  const recent = candles.slice(-20);
  const avgVolume = recent.reduce((sum, candle) => sum + candle.volume, 0) / recent.length;
  assert(close(row.volumeRatio, last.volume / avgVolume, 1e-9), `${label}: volume ratio`);

  // 52-week window = last 250 stored sessions, not a calendar year.
  const window = candles.slice(-250);
  const high = Math.max(...window.map((candle) => candle.high));
  const low = Math.min(...window.map((candle) => candle.low));
  assert(close(row.high52w, high, 1e-9), `${label}: window high`);
  assert(close(row.low52w, low, 1e-9), `${label}: window low`);
  assert(close(row.rangePosition, ((last.close - low) / (high - low)) * 100, 1e-9), `${label}: range position`);
  assert(row.rangePosition >= 0 && row.rangePosition <= 100, `${label}: range position bounded`, String(row.rangePosition));

  assert(row.aboveSma50 === (last.close > row.sma50), `${label}: above SMA 50 flag`);
  if (row.sma200 === null) {
    assert(row.goldCross === null, `${label}: gold cross needs both averages`);
  } else {
    assert(row.goldCross === row.sma50 > row.sma200, `${label}: gold cross flag`);
  }
  assert(row.marketCap === 12_345 && row.trailingPe === 22.5, `${label}: fundamentals passed through`);

  // A short history must produce nulls, not zeros.
  const short = buildScreenerRow(stock, candles.slice(0, 12), null);
  assert(short !== null && short.sma50 === null && short.rsi14 === null && short.atr14 === null,
    `${label}: warm-ups stay null on 12 sessions`);
  assert(short !== null && short.trailingPe === null && short.marketCap === null,
    `${label}: missing fundamentals stay null`);
  assert(buildScreenerRow(stock, [], fundamentals) === null, `${label}: no sessions -> no row`);
}

const synth = syntheticSessions(320);
checkRow("synthetic", synth);

const store = storeCandles();
for (const entry of store) {
  checkRow(entry.name.replace(".csv", ""), entry.candles);
}

/* ---------------------------------------------------------------------------
 * 2. Screening semantics.
 * ------------------------------------------------------------------------- */

const rows = [
  { ...buildScreenerRow({ symbol: "AAA", company_name: "Alpha", sector: "Metals" }, synth, fundamentals) },
  { ...buildScreenerRow({ symbol: "BBB", company_name: "Beta", sector: null }, synth.slice(0, 40), null) },
  { ...buildScreenerRow({ symbol: "CCC", company_name: "Gamma", sector: "Metals" }, synth.slice(0, 15), null) },
];

// A condition on a field with no value excludes the row *and* is counted.
{
  const result = applyScreen(rows, {
    search: "",
    sectors: [],
    conditions: [{ field: "trailingPe", op: "gte", value: 0 }],
    sort: { field: "symbol", dir: "asc" },
  });
  const dropped = result.unknown.find((item) => item.field === "trailingPe");
  assert(result.rows.length === 1 && result.rows[0].symbol === "AAA", "unknown value excludes",
    result.rows.map((row) => row.symbol).join(","));
  assert(dropped && dropped.count === 2, "unknown value is counted", JSON.stringify(result.unknown));
  assert(result.measured === 1, "measured counts passes only");
}

// Boundaries are inclusive on both sides.
{
  const value = rows[0].rsi14;
  const gte = applyScreen(rows.slice(0, 1), {
    search: "", sectors: [], conditions: [{ field: "rsi14", op: "gte", value }], sort: { field: "symbol", dir: "asc" },
  });
  const lte = applyScreen(rows.slice(0, 1), {
    search: "", sectors: [], conditions: [{ field: "rsi14", op: "lte", value }], sort: { field: "symbol", dir: "asc" },
  });
  assert(gte.rows.length === 1 && lte.rows.length === 1, "boundary inclusive", `${value}`);
}

// Flags answer `is` only, and 1/0 map to true/false.
{
  const yes = applyScreen(rows.slice(0, 1), {
    search: "", sectors: [], conditions: [{ field: "goldCross", op: "is", value: 1 }], sort: { field: "symbol", dir: "asc" },
  });
  const no = applyScreen(rows.slice(0, 1), {
    search: "", sectors: [], conditions: [{ field: "goldCross", op: "is", value: 0 }], sort: { field: "symbol", dir: "asc" },
  });
  assert(yes.rows.length + no.rows.length === 1, "flag condition is exclusive", `yes=${yes.rows.length} no=${no.rows.length}`);
}

// nulls sort last in either direction.
{
  const desc = applyScreen(rows, { search: "", sectors: [], conditions: [], sort: { field: "trailingPe", dir: "desc" } });
  const asc = applyScreen(rows, { search: "", sectors: [], conditions: [], sort: { field: "trailingPe", dir: "asc" } });
  assert(desc.rows.at(-1).trailingPe === null, "null last when sorting desc", desc.rows.map((r) => r.symbol).join(","));
  assert(asc.rows.at(-1).trailingPe === null, "null last when sorting asc", asc.rows.map((r) => r.symbol).join(","));
}

// Sector filter treats a missing sector as "Unclassified".
{
  const unclassified = applyScreen(rows, { search: "", sectors: ["Unclassified"], conditions: [], sort: { field: "symbol", dir: "asc" } });
  assert(unclassified.rows.length === 1 && unclassified.rows.every((row) => row.sector === null),
    "missing sector groups as Unclassified", unclassified.rows.map((r) => r.symbol).join(","));
  const metals = applyScreen(rows, { search: "", sectors: ["Metals"], conditions: [], sort: { field: "symbol", dir: "asc" } });
  assert(metals.rows.length === 2, "sector filter matches", String(metals.rows.length));
}

// Search covers symbol, company and sector.
{
  const byCompany = applyScreen(rows, { search: "gamma", sectors: [], conditions: [], sort: { field: "symbol", dir: "asc" } });
  const bySector = applyScreen(rows, { search: "metals", sectors: [], conditions: [], sort: { field: "symbol", dir: "asc" } });
  assert(byCompany.rows.length === 1 && byCompany.rows[0].symbol === "CCC", "search hits company name");
  assert(bySector.rows.length === 2, "search hits sector name", String(bySector.rows.length));
}

// A screen that removes everything is reported as zero, not as an error.
{
  const none = applyScreen(rows, { search: "", sectors: [], conditions: [{ field: "rsi14", op: "gte", value: 999 }], sort: { field: "symbol", dir: "asc" } });
  assert(none.rows.length === 0 && none.measured === 0, "impossible condition yields zero");
}

// normaliseScreen drops junk rather than trusting localStorage.
{
  const junk = normaliseScreen({
    search: "x".repeat(80),
    sectors: ["Metals", 42],
    conditions: [
      { field: "nope", op: "gte", value: 1 },
      { field: "goldCross", op: "gte", value: 1 },
      { field: "rsi14", op: "is", value: 1 },
      { field: "rsi14", op: "gte", value: "NaN" },
      { field: "rsi14", op: "gte", value: 55 },
      null,
    ],
    sort: { field: "bogus", dir: "sideways" },
  });
  assert(junk.conditions.length === 1 && junk.conditions[0].field === "rsi14" && junk.conditions[0].value === 55,
    "junk conditions dropped", JSON.stringify(junk.conditions));
  assert(junk.sort.field === "last" && junk.sort.dir === "desc", "bad sort falls back", JSON.stringify(junk.sort));
  assert(junk.sectors.length === 1 && junk.search.length === 40, "sectors and search sanitised",
    `${junk.sectors.length}/${junk.search.length}`);
  assert(normaliseScreen(null).conditions.length === 0 && normaliseScreen("{}").sort.field === "last",
    "non-objects fall back");
}

// CSV round-trips the visible set and leaves unknowns blank.
{
  const csv = toCsv(rows, ["symbol", "rsi14", "trailingPe"].filter((id) => id !== "symbol"));
  const lines = csv.split("\n");
  assert(lines.length === rows.length + 1, "csv has one line per row", String(lines.length));
  assert(lines[0].split(",").length === 5, "csv header is symbol,company,sector + fields", lines[0]);
  assert(lines[3].endsWith(","), "unknown fundamentals export as empty cells", lines[3]);
  assert(!/NaN|null/.test(csv), "no NaN or null leaks into the export");
}

/* ---------------------------------------------------------------------------
 * 3. Timeframe aggregation, group-by rebuilt independently.
 * ------------------------------------------------------------------------- */

function groupBy(candles, keyOf) {
  const out = [];
  let key = null;
  let bucket = [];
  for (const candle of candles) {
    const next = keyOf(candle.trading_date);
    if (next !== key) {
      if (bucket.length) out.push(bucket);
      bucket = [];
      key = next;
    }
    bucket.push(candle);
  }
  if (bucket.length) out.push(bucket);
  return out;
}

function monday(date) {
  const time = Date.parse(`${date}T00:00:00Z`);
  const dow = new Date(time).getUTCDay();
  const back = dow === 0 ? -6 : 1 - dow;
  return new Date(time + back * 86_400_000).toISOString().slice(0, 10);
}

function checkResample(label, candles, timeframe, keyOf) {
  const result = resample(candles, timeframe);
  const buckets = groupBy(candles, keyOf);
  assert(result.candles.length === buckets.length, `${label} ${timeframe}: bucket count`,
    `${result.candles.length} vs ${buckets.length}`);
  if (result.candles.length !== buckets.length) return;

  let volumeTotal = 0;
  buckets.forEach((bucket, index) => {
    const bar = result.candles[index];
    const high = Math.max(...bucket.map((candle) => candle.high));
    const low = Math.min(...bucket.map((candle) => candle.low));
    const volume = bucket.reduce((sum, candle) => sum + candle.volume, 0);
    assert(bar.trading_date === bucket[bucket.length - 1].trading_date, `${label} ${timeframe} bar ${index}: dated by last session`);
    assert(bar.open === bucket[0].open, `${label} ${timeframe} bar ${index}: open from first session`);
    assert(bar.close === bucket[bucket.length - 1].close, `${label} ${timeframe} bar ${index}: close from last session`);
    assert(bar.high >= Math.max(bar.open, bar.close) && bar.low <= Math.min(bar.open, bar.close),
      `${label} ${timeframe} bar ${index}: body inside wick`);
    assert(close(bar.high, high, 1e-9) && close(bar.low, low, 1e-9), `${label} ${timeframe} bar ${index}: extremes`);
    assert(bar.volume === volume, `${label} ${timeframe} bar ${index}: volume summed`);
    volumeTotal += volume;
  });
  assert(volumeTotal === candles.reduce((sum, candle) => sum + candle.volume, 0),
    `${label} ${timeframe}: volume conserved`);

  const ascending = result.candles.every(
    (bar, index) => index === 0 || bar.trading_date > result.candles[index - 1].trading_date,
  );
  assert(ascending, `${label} ${timeframe}: dates strictly ascending (chart library needs it)`);
  assert(result.sessions === candles.length, `${label} ${timeframe}: sessions reported`);
  const tail = groupBy(candles, keyOf).at(-1);
  assert(result.lastBucketSessions === tail.length, `${label} ${timeframe}: open-bucket size`,
    `${result.lastBucketSessions} vs ${tail.length}`);
}

checkResample("synthetic", synth, "1w", monday);
checkResample("synthetic", synth, "1m", (date) => date.slice(0, 7));
checkResample("synthetic", synth, "3m", (date) => `${date.slice(0, 4)}-Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`);

// Same group-by against real rows, where holiday gaps sit inside a week.
for (const entry of store) {
  const label = entry.name.replace(".csv", "");
  checkResample(label, entry.candles, "1w", monday);
  checkResample(label, entry.candles, "1m", (date) => date.slice(0, 7));
}

// Daily is a passthrough, and a calendar quarter never spans two years.
{
  const daily = resample(synth, "1d");
  assert(daily.candles === synth, "1d returns the stored rows untouched");
  assert(daily.lastBucketSessions === 1, "1d reports one session per bar");
  const quarterly = resample(synth, "3m");
  const years = new Set(quarterly.candles.map((bar) => bar.trading_date.slice(0, 4)));
  assert(years.size >= 1 && quarterly.candles.length <= 8, "quarterly buckets span the stored range",
    `${quarterly.candles.length} bars / ${years.size} years`);
  const single = resample([synth[0]], "1w");
  assert(single.candles.length === 1 && single.candles[0].volume === synth[0].volume, "single session survives");
  assert(resample([], "1w").candles.length === 0, "empty history yields no bars");
}

// Weeks that hold one session must not merge with the previous week.
{
  const sparse = [
    { trading_date: "2025-01-03", open: 10, high: 11, low: 9, close: 10.5, volume: 100 }, // Friday
    { trading_date: "2025-01-06", open: 10.5, high: 12, low: 10, close: 11.5, volume: 200 }, // next Monday
    { trading_date: "2025-01-07", open: 11.5, high: 13, low: 11, close: 12, volume: 300 },
  ];
  const weeks = resample(sparse, "1w");
  assert(weeks.candles.length === 2, "Monday starts a new bucket", String(weeks.candles.length));
  assert(weeks.candles[0].volume === 100 && weeks.candles[1].volume === 500, "buckets keep their own volume");
  assert(weeks.lastBucketSessions === 2, "open bucket size counts both sessions");
}

/* ---------------------------------------------------------------------------
 * Field registry sanity — the board renders straight from it.
 * ------------------------------------------------------------------------- */
{
  const ids = Object.keys(SCREENER_FIELDS);
  const groups = new Set(ids.map((id) => SCREENER_FIELDS[id].group));
  assert(ids.length >= 20 && groups.size === 4, "field registry complete", `${ids.length} fields / ${groups.size} groups`);
  assert(ids.every((id) => SCREENER_FIELDS[id].note && SCREENER_FIELDS[id].column),
    "every field names its source note and column");
  assert(rows.every((row) => ids.every((id) => {
    const value = SCREENER_FIELDS[id].get(row);
    return value === null || Number.isFinite(value);
  })), "no field ever returns NaN");
}

if (store.length === 0) {
  console.log("(no ../data/prices checkout — ran on synthetic bars only)");
} else {
  console.log(`Ran against ${store.length} real symbols from the store.`);
}

if (failures > 0) {
  console.error(`\nFAIL ${failures}/${checks}`);
  for (const line of failed) console.error(` - ${line}`);
  process.exit(1);
}
console.log(`OK ${checks} screener / timeframe assertions passed.`);
