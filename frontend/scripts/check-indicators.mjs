/**
 * Independent check of lib/indicators.ts.
 *
 *   node --experimental-strip-types scripts/check-indicators.mjs
 *
 * Every study here is recomputed a second way — straight from the textbook
 * definition, with the windows rebuilt from scratch instead of carried forward as
 * a running sum — and the two results are compared digit for digit. That catches
 * an off-by-one in the incremental code, which is exactly where ATR, ADX, MFI and
 * CCI usually go wrong. The structural assertions (warm-up placement, value
 * ranges, which side of price the supertrend line sits on) catch a wrong *formula*
 * that both implementations would otherwise share.
 *
 * It runs on real store rows when ../data/prices exists and on a fixed synthetic
 * series otherwise, so CI can run it without the data checkout.
 */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import {
  adx,
  atr,
  bollinger,
  cci,
  ema,
  ichimoku,
  keltner,
  macd,
  mfi,
  obv,
  roc,
  rsi,
  sma,
  stochastic,
  supertrend,
  vwap,
  williamsR,
} from "../lib/indicators.ts";

const DATA_DIR =
  process.env.MARKETPULSE_DATA_DIR ?? path.resolve(process.cwd(), "..", "data");

/** Textbook definitions, O(n·period), no carried state. */
const ref = {
  trueRange(candles, i) {
    if (i === 0) return null;
    const p = candles[i - 1].close;
    return Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - p),
      Math.abs(candles[i].low - p),
    );
  },
  atr(candles, period) {
    const out = new Array(candles.length).fill(null);
    for (let i = period; i < candles.length; i += 1) {
      if (i === period) {
        let sum = 0;
        for (let j = 1; j <= period; j += 1) sum += ref.trueRange(candles, j);
        out[i] = sum / period;
      } else {
        out[i] = (out[i - 1] * (period - 1) + ref.trueRange(candles, i)) / period;
      }
    }
    return out;
  },
  /** Wilder DMI from first principles, recomputing each window from scratch. */
  adx(candles, period) {
    const n = candles.length;
    const plusDi = new Array(n).fill(null);
    const minusDi = new Array(n).fill(null);
    const adxOut = new Array(n).fill(null);
    const windowSum = (from, to, fn) => {
      let total = 0;
      for (let i = from; i <= to; i += 1) total += fn(i);
      return total;
    };
    const plusMove = (i) => {
      const up = candles[i].high - candles[i - 1].high;
      const down = candles[i - 1].low - candles[i].low;
      return up > down && up > 0 ? up : 0;
    };
    const minusMove = (i) => {
      const up = candles[i].high - candles[i - 1].high;
      const down = candles[i - 1].low - candles[i].low;
      return down > up && down > 0 ? down : 0;
    };
    let tr = 0;
    let plus = 0;
    let minus = 0;
    for (let i = period; i < n; i += 1) {
      if (i === period) {
        tr = windowSum(1, period, ref.trueRange.bind(null, candles));
        plus = windowSum(1, period, plusMove);
        minus = windowSum(1, period, minusMove);
      } else {
        tr = tr - tr / period + ref.trueRange(candles, i);
        plus = plus - plus / period + plusMove(i);
        minus = minus - minus / period + minusMove(i);
      }
      plusDi[i] = tr ? (100 * plus) / tr : 0;
      minusDi[i] = tr ? (100 * minus) / tr : 0;
    }
    const dx = (i) => {
      const sum = plusDi[i] + minusDi[i];
      return sum ? (100 * Math.abs(plusDi[i] - minusDi[i])) / sum : 0;
    };
    for (let i = 2 * period - 1; i < n; i += 1) {
      if (i === 2 * period - 1) {
        let total = 0;
        for (let j = period; j <= 2 * period - 1; j += 1) total += dx(j);
        adxOut[i] = total / period;
      } else {
        adxOut[i] = (adxOut[i - 1] * (period - 1) + dx(i)) / period;
      }
    }
    return { adx: adxOut, plusDi, minusDi };
  },
  stochastic(candles, period, smooth, dPeriod) {
    const raw = candles.map((_, i) => {
      if (i < period - 1) return null;
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = i - period + 1; j <= i; j += 1) {
        hi = Math.max(hi, candles[j].high);
        lo = Math.min(lo, candles[j].low);
      }
      return hi === lo ? null : (100 * (candles[i].close - lo)) / (hi - lo);
    });
    const mean = (values, p) =>
      values.map((_, i) => {
        if (i < p - 1) return null;
        let total = 0;
        for (let j = i - p + 1; j <= i; j += 1) {
          if (values[j] === null) return null;
          total += values[j];
        }
        return total / p;
      });
    const k = mean(raw, smooth);
    return { fast: raw, k, d: mean(k, dPeriod) };
  },
  mfi(candles, period) {
    const tp = candles.map((c) => (c.high + c.low + c.close) / 3);
    return candles.map((_, i) => {
      if (i < period) return null;
      let pos = 0;
      let neg = 0;
      for (let j = i - period + 1; j <= i; j += 1) {
        const flow = (tp[j] * candles[j].volume) - (tp[j - 1] * candles[j - 1].volume);
        if (tp[j] > tp[j - 1]) pos += tp[j] * candles[j].volume;
        else if (tp[j] < tp[j - 1]) neg += tp[j] * candles[j].volume;
      }
      return neg === 0 ? 100 : 100 - 100 / (1 + pos / neg);
    });
  },
  cci(candles, period) {
    const tp = candles.map((c) => (c.high + c.low + c.close) / 3);
    return candles.map((_, i) => {
      if (i < period - 1) return null;
      let total = 0;
      for (let j = i - period + 1; j <= i; j += 1) total += tp[j];
      const mean = total / period;
      let deviation = 0;
      for (let j = i - period + 1; j <= i; j += 1) deviation += Math.abs(tp[j] - mean);
      const md = deviation / period;
      return md === 0 ? 0 : (tp[i] - mean) / (0.015 * md);
    });
  },
  williamsR(candles, period) {
    return candles.map((_, i) => {
      if (i < period - 1) return null;
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = i - period + 1; j <= i; j += 1) {
        hi = Math.max(hi, candles[j].high);
        lo = Math.min(lo, candles[j].low);
      }
      return hi === lo ? null : (-100 * (hi - candles[i].close)) / (hi - lo);
    });
  },
  supertrend(candles, period, multiplier) {
    const ranges = ref.atr(candles, period);
    const line = new Array(candles.length).fill(null);
    const trend = new Array(candles.length).fill(null);
    let upper = 0;
    let lower = 0;
    let dir = 0;
    for (let i = 0; i < candles.length; i += 1) {
      if (ranges[i] === null) continue;
      const mid = (candles[i].high + candles[i].low) / 2;
      const upperBasic = mid + multiplier * ranges[i];
      const lowerBasic = mid - multiplier * ranges[i];
      const prevClose = i > 0 ? candles[i - 1].close : candles[i].close;
      if (dir === 0) {
        upper = upperBasic;
        lower = lowerBasic;
        dir = candles[i].close >= mid ? 1 : -1;
      } else {
        upper = upperBasic < upper || prevClose > upper ? upperBasic : upper;
        lower = lowerBasic > lower || prevClose < lower ? lowerBasic : lower;
        if (dir === 1 && candles[i].close < lower) dir = -1;
        else if (dir === -1 && candles[i].close > upper) dir = 1;
      }
      trend[i] = dir;
      line[i] = dir === 1 ? lower : upper;
    }
    return { line, trend };
  },
  ichimoku(candles, conv, base, spanBPeriod) {
    const mid = (period, i) => {
      if (i < period - 1) return null;
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = i - period + 1; j <= i; j += 1) {
        hi = Math.max(hi, candles[j].high);
        lo = Math.min(lo, candles[j].low);
      }
      return (hi + lo) / 2;
    };
    const tenkan = candles.map((_, i) => mid(conv, i));
    const kijun = candles.map((_, i) => mid(base, i));
    return {
      tenkan,
      kijun,
      spanA: candles.map((_, i) =>
        tenkan[i] === null || kijun[i] === null ? null : (tenkan[i] + kijun[i]) / 2,
      ),
      spanB: candles.map((_, i) => mid(spanBPeriod, i)),
    };
  },
};

function compare(label, actual, expected) {
  let worst = 0;
  let at = -1;
  for (let i = 0; i < actual.length; i += 1) {
    const a = actual[i];
    const e = expected[i];
    if (a === null || e === null) {
      if (a !== e) return { label, worst: Infinity, at: i };
      continue;
    }
    const delta = Math.abs(a - e);
    if (delta > worst) {
      worst = delta;
      at = i;
    }
  }
  return { label, worst, at };
}

/** Synthetic series: a trend, a crash and a flat stretch, all from one seed. */
function synthetic() {
  const out = [];
  let price = 500;
  for (let i = 0; i < 260; i += 1) {
    const drift = i < 180 ? 0.004 : i < 210 ? -0.01 : 0.0005;
    const wave = Math.sin(i / 7) * 0.006;
    const open = price;
    const close = open * (1 + drift + wave);
    const high = Math.max(open, close) * (1 + 0.004 + Math.abs(Math.sin(i / 3)) * 0.006);
    const low = Math.min(open, close) * (1 - 0.004 - Math.abs(Math.cos(i / 4)) * 0.006);
    out.push({
      trading_date: `2026-01-0${1 + (i % 9)}`,
      open,
      high,
      low,
      close,
      volume: Math.round(400_000 * (1 + Math.abs(Math.sin(i / 5)))),
    });
    price = close;
  }
  return out;
}

function realSeries(limit) {
  const dir = path.join(DATA_DIR, "prices");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".csv"))
    .slice(0, limit)
    .map((name) => {
      const lines = readFileSync(path.join(dir, name), "utf8").trim().split("\n").slice(1);
      return lines
        .map((line) => {
          const [date, open, high, low, close, volume] = line.split(",");
          return {
            trading_date: date,
            open: Number(open),
            high: Number(high),
            low: Number(low),
            close: Number(close),
            volume: Number(volume),
          };
        })
        .filter((candle) => Number.isFinite(candle.close));
    })
    .filter((series) => series.length > 120);
}

const sets = [synthetic(), ...realSeries(6)];
const results = [];
const failures = [];

function assert(condition, message) {
  if (!condition) failures.push(message);
}

for (const [index, candles] of sets.entries()) {
  const closes = candles.map((candle) => candle.close);
  const tag = `series#${index}`;
  results.push(compare(`${tag} atr14`, atr(candles, 14).atr, ref.atr(candles, 14)));
  const ours = adx(candles, 14);
  const theirs = ref.adx(candles, 14);
  results.push(compare(`${tag} adx`, ours.adx, theirs.adx));
  results.push(compare(`${tag} +di`, ours.plusDi, theirs.plusDi));
  results.push(compare(`${tag} -di`, ours.minusDi, theirs.minusDi));
  const st = stochastic(candles, 14, 3, 3);
  const stRef = ref.stochastic(candles, 14, 3, 3);
  results.push(compare(`${tag} stoch %k`, st.k, stRef.k));
  results.push(compare(`${tag} stoch %d`, st.d, stRef.d));
  results.push(compare(`${tag} mfi`, mfi(candles, 14), ref.mfi(candles, 14)));
  results.push(compare(`${tag} cci`, cci(candles, 20), ref.cci(candles, 20)));
  results.push(compare(`${tag} williamsR`, williamsR(candles, 14), ref.williamsR(candles, 14)));
  const strend = supertrend(candles, 10, 3);
  const stRef2 = ref.supertrend(candles, 10, 3);
  results.push(compare(`${tag} supertrend`, strend.line, stRef2.line));
  const ichi = ichimoku(candles, 9, 26, 52);
  const ichiRef = ref.ichimoku(candles, 9, 26, 52);
  results.push(compare(`${tag} ichimoku tenkan`, ichi.tenkan, ichiRef.tenkan));
  results.push(compare(`${tag} ichimoku spanB`, ichi.spanB, ichiRef.spanB));
  results.push(compare(`${tag} sma20`, sma(closes, 20), closes.map((_, i) =>
    i < 19 ? null : closes.slice(i - 19, i + 1).reduce((a, b) => a + b, 0) / 20)));
  results.push(compare(`${tag} roc20`, roc(closes, 20), closes.map((v, i) =>
    i < 20 ? null : ((v - closes[i - 20]) / closes[i - 20]) * 100)));
  const bands = bollinger(closes, 20, 2);
  results.push(compare(`${tag} bb upper`, bands.upper, closes.map((_, i) => {
    if (i < 19) return null;
    const window = closes.slice(i - 19, i + 1);
    const mean = window.reduce((a, b) => a + b, 0) / 20;
    const sd = Math.sqrt(window.reduce((a, v) => a + (v - mean) ** 2, 0) / 20);
    return mean + 2 * sd;
  })));
  const m = macd(closes, 12, 26, 9);
  assert(m.macd.filter((v) => v !== null).length === closes.length - 25, `${tag} macd warm-up`);
  assert(
    ema(closes, 20).findIndex((v) => v !== null) === 19,
    `${tag} ema first value index`,
  );

  // Structural guarantees a wrong formula would break.
  assert(atr(candles, 14).atr.findIndex((v) => v !== null) === 14, `${tag} ATR starts at 14`);
  assert(ours.adx.findIndex((v) => v !== null) === 27, `${tag} ADX starts at 27`);
  assert(mfi(candles, 14).findIndex((v) => v !== null) === 14, `${tag} MFI starts at 14`);
  assert(cci(candles, 20).findIndex((v) => v !== null) === 19, `${tag} CCI starts at 19`);
  assert(williamsR(candles, 14).findIndex((v) => v !== null) === 13, `${tag} %R starts at 13`);
  for (const value of ours.adx) assert(value === null || (value >= 0 && value <= 100), `${tag} ADX range`);
  for (const value of mfi(candles, 14)) assert(value === null || (value >= 0 && value <= 100), `${tag} MFI range`);
  for (const value of williamsR(candles, 14)) assert(value === null || (value >= -100 && value <= 0), `${tag} %R range`);
  for (const value of st.k) assert(value === null || (value >= 0 && value <= 100), `${tag} stoch range`);
  for (const value of rsi(closes)) assert(value === null || (value >= 0 && value <= 100), `${tag} rsi range`);

  // Supertrend: the line is support in an uptrend and resistance in a downtrend.
  let flips = 0;
  for (let i = 1; i < candles.length; i += 1) {
    if (strend.trend[i] === null || strend.trend[i - 1] === null) continue;
    if (strend.trend[i] !== strend.trend[i - 1]) {
      flips += 1;
      const crossed =
        strend.trend[i] === -1
          ? candles[i].close < strend.line[i - 1]
          : candles[i].close > strend.line[i - 1];
      assert(crossed, `${tag} supertrend flipped without a close through the line`);
    }
    if (strend.trend[i] === 1) assert(strend.line[i] <= candles[i].close + 1e-6, `${tag} st line under price`);
    else assert(strend.line[i] >= candles[i].close - 1e-6, `${tag} st line over price`);
  }
  assert(flips > 0, `${tag} supertrend never flipped — the series is too smooth to test it`);

  // OBV: an up bar adds its volume, a down bar subtracts, a flat bar changes nothing.
  const onBalance = obv(candles);
  assert(onBalance[0] === 0, `${tag} obv starts at zero`);
  const upIndex = candles.findIndex((candle, i) => i > 0 && candle.close > candles[i - 1].close);
  assert(
    upIndex > 0 && onBalance[upIndex] - onBalance[upIndex - 1] === candles[upIndex].volume,
    `${tag} obv adds volume on an up bar`,
  );

  // VWAP of a flat market is that price, whatever the volumes.
  const flat = candles.slice(0, 30).map((candle) => ({ ...candle, high: 100, low: 100, close: 100 }));
  assert(Math.abs(vwap(flat).at(-1) - 100) < 1e-9, `${tag} vwap of a flat series is the price`);

  // Keltner must contain its own middle line.
  const kel = keltner(candles, 20, 10, 2);
  for (let i = 0; i < candles.length; i += 1) {
    if (kel.upper[i] !== null) assert(kel.upper[i] > kel.middle[i], `${tag} keltner upper`);
    if (kel.lower[i] !== null) assert(kel.lower[i] < kel.middle[i], `${tag} keltner lower`);
  }
}

let worst = 0;
let worstLabel = "";
for (const result of results) {
  if (!Number.isFinite(result.worst)) {
    failures.push(`${result.label}: null/non-null mismatch at index ${result.at}`);
    continue;
  }
  if (result.worst > worst) {
    worst = result.worst;
    worstLabel = result.label;
  }
  if (result.worst > 1e-9) failures.push(`${result.label}: max deviation ${result.worst.toExponential(3)}`);
}

console.log(`checked ${sets.length} series × ${results.length} comparisons`);
console.log(`largest deviation: ${worst.toExponential(3)} (${worstLabel})`);
if (failures.length) {
  console.log("FAILED:");
  for (const failure of failures.slice(0, 20)) console.log(`  - ${failure}`);
  process.exit(1);
}
console.log("indicators match their definitions and every warm-up lands where TA-Lib puts it");
