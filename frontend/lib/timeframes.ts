import {
  adx,
  atr,
  lastValue,
  macd,
  obv,
  roc,
  rsi,
  sma,
  stochastic,
  supertrend,
} from "@/lib/indicators";
import type { Candle } from "@/lib/types";

/**
 * Multi-timeframe views over the store's daily rows.
 *
 * data/prices/*.csv holds one row per session and nothing intraday, so the only
 * honest way to offer 1W/1M/3M is to aggregate the daily bars, in the browser.
 * The rules are the ones every charting package uses: open from the first session
 * of the bucket, high/low from the extremes inside it, close from the last
 * session, volume summed, bar dated by that last session.
 *
 * Consequences the UI states out loud: a weekly bar covers 3-6 sessions depending
 * on holidays, the newest bar is usually still open, and 247 sessions become ~50
 * weekly or ~12 monthly bars — a long-period study simply has no value there, so
 * it renders `—` instead of a warm-up zero.
 */

export type TimeframeKey = "1d" | "1w" | "1m" | "3m";

export const TIMEFRAMES: { key: TimeframeKey; label: string; name: string; note: string }[] = [
  { key: "1d", label: "Daily", name: "1D", note: "One stored session per bar." },
  { key: "1w", label: "Weekly", name: "1W", note: "Monday-anchored buckets of the daily rows." },
  { key: "1m", label: "Monthly", name: "1M", note: "Calendar-month buckets." },
  { key: "3m", label: "Quarterly", name: "3M", note: "Calendar-quarter buckets — ~4 bars per stored year." },
];

export function isTimeframe(value: unknown): value is TimeframeKey {
  return value === "1d" || value === "1w" || value === "1m" || value === "3m";
}

export function timeframeLabel(key: TimeframeKey): string {
  return TIMEFRAMES.find((item) => item.key === key)?.label ?? "Daily";
}

/** Monday of the week containing `date`, computed in UTC so no device timezone. */
function weekAnchor(date: string): string {
  const time = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(time)) return date;
  const dow = new Date(time).getUTCDay(); // 0 = Sunday
  const backToMonday = dow === 0 ? -6 : 1 - dow;
  return new Date(time + backToMonday * 86_400_000).toISOString().slice(0, 10);
}

function bucketKey(date: string, timeframe: TimeframeKey): string {
  if (timeframe === "1w") return weekAnchor(date);
  if (timeframe === "3m") {
    const month = Number(date.slice(5, 7));
    return `${date.slice(0, 4)}-Q${Math.floor((month - 1) / 3) + 1}`;
  }
  return date.slice(0, 7); // 1m — YYYY-MM
}

export interface Resampled {
  timeframe: TimeframeKey;
  candles: Candle[];
  /** Daily sessions the buckets were built from. */
  sessions: number;
  /** Sessions behind the newest bar — fewer than a full bucket means it is open. */
  lastBucketSessions: number;
}

/** Number of daily sessions in the final bucket. */
function countTail(candles: Candle[], timeframe: TimeframeKey): number {
  const key = bucketKey(candles[candles.length - 1].trading_date, timeframe);
  let count = 0;
  for (let i = candles.length - 1; i >= 0; i -= 1) {
    if (bucketKey(candles[i].trading_date, timeframe) !== key) break;
    count += 1;
  }
  return count;
}

/**
 * Aggregate oldest-first daily bars into `timeframe`. Dates stay unique and
 * ascending (the newest session of each bucket), which is what the charting
 * library requires.
 */
export function resample(candles: Candle[], timeframe: TimeframeKey): Resampled {
  if (timeframe === "1d" || candles.length === 0) {
    return {
      timeframe,
      candles,
      sessions: candles.length,
      lastBucketSessions: candles.length ? 1 : 0,
    };
  }
  const bars: Candle[] = [];
  let currentKey = "";
  let bucket: Candle[] = [];
  const flush = () => {
    if (bucket.length === 0) return;
    const first = bucket[0];
    const last = bucket[bucket.length - 1];
    bars.push({
      trading_date: last.trading_date,
      open: first.open,
      high: bucket.reduce((value, candle) => Math.max(value, candle.high), -Infinity),
      low: bucket.reduce((value, candle) => Math.min(value, candle.low), Infinity),
      close: last.close,
      volume: bucket.reduce((sum, candle) => sum + candle.volume, 0),
    });
    bucket = [];
  };
  for (const candle of candles) {
    const key = bucketKey(candle.trading_date, timeframe);
    if (key !== currentKey) {
      flush();
      currentKey = key;
    }
    bucket.push(candle);
  }
  flush();
  return {
    timeframe,
    candles: bars,
    sessions: candles.length,
    lastBucketSessions: bars.length ? countTail(candles, timeframe) : 0,
  };
}

/**
 * ---------------------------------------------------------------------------
 * Mechanical read of one timeframe.
 *
 * This is a written-down version of what a chartist would read off the same
 * candles: price against its averages, momentum, trend strength, volume flow.
 * It is *not* a forecast and not a model — none of it has been walk-forward
 * validated, so the UI calls it a read and never a signal (README: predictive
 * features ship only after leakage-safe, out-of-sample validation).
 * ---------------------------------------------------------------------------
 */

export type ReadTone = "bullish" | "bearish" | "neutral";

export interface IndicatorRead {
  label: string;
  value: string;
  tone: ReadTone;
  /** Why this read carries this tone. */
  why: string;
}

export interface TimeframeReadout {
  key: TimeframeKey;
  label: string;
  bars: number;
  /** Daily sessions these bars came from. */
  sessions: number;
  from: string | null;
  to: string | null;
  lastBucketSessions: number;
  close: number | null;
  /** Newest bar's close vs the bar before it. */
  barChangePct: number | null;
  /** First bar's close to the newest close. */
  spanChangePct: number | null;
  rsi: number | null;
  macd: number | null;
  macdSignal: number | null;
  adx: number | null;
  stochastic: number | null;
  atr: number | null;
  /** ATR as a percent of price — comparable across symbols. */
  atrPct: number | null;
  /** Newest bar's volume over the average bar volume in view. */
  volumeRatio: number | null;
  /** Where the close sits in the bar range: 0 = bottom, 100 = top. */
  rangePosition: number | null;
  reads: IndicatorRead[];
  score: number;
  signal: ReadTone;
  /** Studies with no value at this granularity, so the UI can say so. */
  unavailable: string[];
}

function fmtIndex(value: number | null, digits = 1): string {
  return value === null ? "—" : value.toFixed(digits);
}

function fmtPct(value: number | null): string {
  return value === null ? "—" : `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

/**
 * Read one bar series. A study with too few bars to compute becomes an
 * `unavailable` entry rather than a neutral vote, so a 13-bar quarterly chart
 * does not get to claim "neutral" — it gets labelled as having nothing to say.
 */
export function readout(series: Candle[], timeframe: TimeframeKey): TimeframeReadout {
  const n = series.length;
  const closes = series.map((candle) => candle.close);
  const lastBar = n ? series[n - 1] : null;
  const prevBar = n > 1 ? series[n - 2] : null;
  const close = lastBar ? lastBar.close : null;

  const rsiLast = lastValue(rsi(closes));
  const macdStudy = macd(closes);
  const macdLast = lastValue(macdStudy.macd);
  const macdSignal = lastValue(macdStudy.signal);
  const macdHist = lastValue(macdStudy.histogram);
  const adxStudy = adx(series);
  const adxLast = lastValue(adxStudy.adx);
  const stochStudy = stochastic(series);
  const stochLast = lastValue(stochStudy.k);
  const atrLast = lastValue(atr(series).atr);

  const sma20 = lastValue(sma(closes, 20));
  const sma50 = lastValue(sma(closes, 50));
  const sma200 = lastValue(sma(closes, 200));

  const reads: IndicatorRead[] = [];
  const unavailable: string[] = [];

  // 1. Price against every average the history is long enough to support.
  const averages = [
    { label: "MA 20", value: sma20 },
    { label: "MA 50", value: sma50 },
    { label: "MA 200", value: sma200 },
  ].filter((item): item is { label: string; value: number } => item.value !== null && close !== null);
  if (averages.length === 0) {
    unavailable.push("moving averages");
  } else {
    const above = averages.filter((item) => close! > item.value).length;
    reads.push({
      label: `Price vs ${averages.map((item) => item.label).join(" / ")}`,
      value: `${above}/${averages.length} above`,
      tone: above === averages.length ? "bullish" : above === 0 ? "bearish" : "neutral",
      why:
        above === averages.length
          ? "The close is above every average this history supports."
          : above === 0
            ? "The close is below every average this history supports."
            : "The averages disagree, so there is no clean trend line.",
    });
  }

  // 2. Fast average over slow average.
  if (sma20 !== null && sma50 !== null) {
    reads.push({
      label: "MA 20 vs MA 50",
      value: fmtPct(((sma20 - sma50) / sma50) * 100),
      tone: sma20 > sma50 ? "bullish" : "bearish",
      why:
        sma20 > sma50
          ? "The fast average sits above the slow one — recent prices are richer."
          : "The fast average sits below the slow one — recent prices are cheaper.",
    });
  } else {
    unavailable.push("MA 20/50");
  }

  // 3. Momentum.
  if (rsiLast !== null) {
    reads.push({
      label: "RSI",
      value: fmtIndex(rsiLast),
      tone: rsiLast >= 60 ? "bullish" : rsiLast <= 40 ? "bearish" : "neutral",
      why:
        rsiLast >= 60
          ? "Above 60 — the up sessions have been winning more often."
          : rsiLast <= 40
            ? "Below 40 — the down sessions have been winning more often."
            : "Between 40 and 60 — no momentum edge either way.",
    });
  } else {
    unavailable.push("RSI");
  }

  if (macdLast !== null) {
    const bullish = macdHist !== null ? macdHist >= 0 : macdLast >= 0;
    reads.push({
      label: "MACD",
      value: `${fmtIndex(macdLast, 2)}${macdSignal === null ? "" : ` vs sig ${fmtIndex(macdSignal, 2)}`}`,
      tone: bullish ? "bullish" : "bearish",
      why: bullish
        ? "Histogram ≥ 0 — the MACD line is above its signal line."
        : "Histogram < 0 — the MACD line is below its signal line.",
    });
  } else {
    unavailable.push("MACD");
  }

  if (stochLast !== null) {
    const d = lastValue(stochStudy.d);
    reads.push({
      label: "Stochastic %K",
      value: `${fmtIndex(stochLast)}${d === null ? "" : ` / %D ${fmtIndex(d)}`}`,
      tone: stochLast >= 80 ? "bullish" : stochLast <= 20 ? "bearish" : "neutral",
      why:
        stochLast >= 80
          ? "The close sits at the top of its recent range — strong, and stretched."
          : stochLast <= 20
            ? "The close sits at the bottom of its recent range — weak, and stretched."
            : "The close sits mid-range.",
    });
  } else {
    unavailable.push("Stochastic");
  }

  // 4. Trend strength and direction.
  if (adxLast !== null) {
    const plus = lastValue(adxStudy.plusDi);
    const minus = lastValue(adxStudy.minusDi);
    const side = plus !== null && minus !== null ? (plus > minus ? "bullish" : "bearish") : "neutral";
    reads.push({
      label: "ADX (+DI / -DI)",
      value: `${fmtIndex(adxLast)}${
        plus === null || minus === null ? "" : ` · ${fmtIndex(plus)} / ${fmtIndex(minus)}`
      }`,
      tone: adxLast >= 25 ? side : "neutral",
      why:
        adxLast >= 25
          ? `ADX ≥ 25 — the ${side === "bullish" ? "+DI" : "-DI"} side is steering a trend, not noise.`
          : "ADX < 25 — there is no established trend to read, only a range.",
    });
  } else {
    unavailable.push("ADX");
  }

  const st = supertrend(series);
  const stTrend = lastValue(st.trend);
  if (stTrend === 1 || stTrend === -1) {
    reads.push({
      label: "Supertrend",
      value: stTrend === 1 ? "long" : "short",
      tone: stTrend === 1 ? "bullish" : "bearish",
      why: "The ATR trailing line sits under price while long and over it while short.",
    });
  } else {
    unavailable.push("Supertrend");
  }

  // 5. Does volume agree with the move?
  const obvSeries = obv(series);
  if (n > 12 && obvSeries.length === n) {
    const slope = obvSeries[n - 1] - obvSeries[n - 13];
    const priceUp = (lastValue(roc(closes, 12)) ?? 0) >= 0;
    const agrees = slope === 0 || priceUp === slope > 0;
    reads.push({
      label: "OBV, 12 bars",
      value: slope >= 0 ? "accumulating" : "distributing",
      tone: slope === 0 ? "neutral" : agrees ? "bullish" : "bearish",
      why: agrees
        ? "Volume flow and price are moving the same way."
        : "Volume flow disagrees with the price move.",
    });
  } else {
    unavailable.push("OBV");
  }

  const avgVolume = n ? series.reduce((sum, candle) => sum + candle.volume, 0) / n : 0;
  const volumeRatio = lastBar && avgVolume > 0 ? lastBar.volume / avgVolume : null;
  const high = n ? series.reduce((value, candle) => Math.max(value, candle.high), -Infinity) : null;
  const low = n ? series.reduce((value, candle) => Math.min(value, candle.low), Infinity) : null;
  const rangePosition =
    close !== null && high !== null && low !== null && high > low
      ? ((close - low) / (high - low)) * 100
      : null;

  const decisive = reads.filter((read) => read.tone !== "neutral").length;
  const score = reads.reduce(
    (sum, read) => sum + (read.tone === "bullish" ? 1 : read.tone === "bearish" ? -1 : 0),
    0,
  );

  return {
    key: timeframe,
    label: timeframeLabel(timeframe),
    bars: n,
    sessions: n,
    from: n ? series[0].trading_date : null,
    to: lastBar ? lastBar.trading_date : null,
    lastBucketSessions: n ? countTail(series, timeframe) : 0,
    close,
    barChangePct:
      lastBar && prevBar && prevBar.close
        ? ((lastBar.close - prevBar.close) / prevBar.close) * 100
        : null,
    spanChangePct: n > 1 && closes[0] ? ((closes[n - 1] - closes[0]) / closes[0]) * 100 : null,
    rsi: rsiLast,
    macd: macdLast,
    macdSignal,
    adx: adxLast,
    stochastic: stochLast,
    atr: atrLast,
    atrPct: atrLast !== null && close ? (atrLast / close) * 100 : null,
    volumeRatio,
    rangePosition,
    reads,
    score,
    // One agreeing indicator is not a picture; say neutral unless two or more point
    // the same way by a margin of at least 2.
    signal: decisive < 2 ? "neutral" : score >= 2 ? "bullish" : score <= -2 ? "bearish" : "neutral",
    unavailable,
  };
}

/** Rows for the multi-timeframe table, from the finest bars to the coarsest. */
export function multiTimeframeReadout(candles: Candle[]): TimeframeReadout[] {
  return TIMEFRAMES.map((frame) => {
    const series = resample(candles, frame.key);
    const row = readout(series.candles, frame.key);
    return { ...row, sessions: series.sessions, lastBucketSessions: series.lastBucketSessions };
  });
}

/** One honest sentence about what is actually being drawn. */
export function describeSeries(series: Resampled): string {
  const first = series.candles[0]?.trading_date ?? "—";
  const last = series.candles[series.candles.length - 1]?.trading_date ?? "—";
  if (series.timeframe === "1d") {
    return `${series.candles.length} daily bars, ${first} → ${last}`;
  }
  const label = timeframeLabel(series.timeframe).toLowerCase();
  return `${series.candles.length} ${label} bars from ${series.sessions} sessions (${first} → ${last}) — newest bar covers ${
    series.lastBucketSessions
  } session${series.lastBucketSessions === 1 ? "" : "s"} and may still be open`;
}
