import type { Candle } from "@/lib/types";

/**
 * Chart studies computed in the browser from the store's own OHLCV rows.
 *
 * Everything here is pure and index-aligned with the candle array it is given,
 * so the same numbers drive the chart panes, the legend and any later export.
 * `null` means "not enough history yet" — never a fake zero.
 */

export interface LinePoint {
  time: string;
  value: number;
}

export interface VolumePoint {
  time: string;
  value: number;
  color: string;
}

export interface MacdResult {
  macd: (number | null)[];
  signal: (number | null)[];
  histogram: (number | null)[];
}

/** Simple moving average, `null` until `period` closes exist. */
export function sma(values: number[], period: number): (number | null)[] {
  if (period <= 0) return values.map(() => null);
  const out: (number | null)[] = [];
  let windowSum = 0;
  for (let i = 0; i < values.length; i += 1) {
    windowSum += values[i];
    if (i >= period) windowSum -= values[i - period];
    out.push(i >= period - 1 ? windowSum / period : null);
  }
  return out;
}

/**
 * Exponential moving average, seeded with the SMA of the first `period` closes
 * (the convention every charting package uses, so our line matches the one the
 * user sees on TradingView).
 */
export function ema(values: number[], period: number): (number | null)[] {
  if (period <= 0 || values.length < period) return values.map(() => null);
  const k = 2 / (period + 1);
  const out: (number | null)[] = new Array(values.length).fill(null);
  let seed = 0;
  for (let i = 0; i < period; i += 1) seed += values[i];
  out[period - 1] = seed / period;
  for (let i = period; i < values.length; i += 1) {
    out[i] = (out[i - 1] as number) + k * (values[i] - (out[i - 1] as number));
  }
  return out;
}

/** Wilder's RSI (the standard 14-period form), clamped to 0-100. */
export function rsi(values: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = values.map(() => null);
  if (values.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const delta = values[i] - values[i - 1];
    gain += Math.max(delta, 0);
    loss += Math.max(-delta, 0);
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < values.length; i += 1) {
    const delta = values[i] - values[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(delta, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-delta, 0)) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out.map((value) => (value === null ? null : Math.min(100, Math.max(0, value))));
}

/** MACD(12,26,9): fast EMA minus slow EMA, signal on the MACD line itself. */
export function macd(values: number[], fast = 12, slow = 26, signalPeriod = 9): MacdResult {
  const fastEma = ema(values, fast);
  const slowEma = ema(values, slow);
  const line: (number | null)[] = values.map((_, i) =>
    fastEma[i] !== null && slowEma[i] !== null ? (fastEma[i] as number) - (slowEma[i] as number) : null,
  );
  const present = line.filter((value): value is number => value !== null);
  const signalPresent = ema(present, signalPeriod);
  const signal: (number | null)[] = values.map(() => null);
  let cursor = 0;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === null) continue;
    signal[i] = signalPresent[cursor];
    cursor += 1;
  }
  const histogram: (number | null)[] = values.map((_, i) =>
    line[i] !== null && signal[i] !== null ? (line[i] as number) - (signal[i] as number) : null,
  );
  return { macd: line, signal, histogram };
}

/** Bollinger bands (SMA ± k·σ) — one overlay, three aligned series. */
export function bollinger(values: number[], period = 20, deviation = 2) {
  const middle = sma(values, period);
  const upper: (number | null)[] = values.map(() => null);
  const lower: (number | null)[] = values.map(() => null);
  for (let i = period - 1; i < values.length; i += 1) {
    const window = values.slice(i - period + 1, i + 1);
    const mean = middle[i] as number;
    const variance = window.reduce((sum, v) => sum + (v - mean) ** 2, 0) / period;
    const sd = Math.sqrt(variance);
    upper[i] = mean + deviation * sd;
    lower[i] = mean - deviation * sd;
  }
  return { middle, upper, lower };
}

/** Drop the warm-up nulls — lightweight-charts wants contiguous points. */
export function toLine(times: string[], values: (number | null)[]): LinePoint[] {
  const out: LinePoint[] = [];
  for (let i = 0; i < times.length; i += 1) {
    const value = values[i];
    if (value !== null && Number.isFinite(value)) out.push({ time: times[i], value });
  }
  return out;
}

/** Volume histogram coloured by the session that produced it. */
export function volumePoints(candles: Candle[], up: string, down: string): VolumePoint[] {
  return candles.map((candle) => ({
    time: candle.trading_date,
    value: candle.volume,
    color: candle.close >= candle.open ? up : down,
  }));
}

/**
 * ---------------------------------------------------------------------------
 * Range, trend and momentum studies.
 *
 * Same contract as the four above: every function is pure, returns an array the
 * length of its input, and uses `null` for the warm-up instead of a fake zero.
 * Each one is cross-checked against an independent implementation over the
 * store's own rows (see scripts/check-indicators.mjs) rather than assumed right.
 * ---------------------------------------------------------------------------
 */

export interface RangeStudy {
  /** Wilder's Average True Range, `null` for the first `period` bars. */
  atr: (number | null)[];
  trueRange: (number | null)[];
}

/**
 * True range and ATR. TR needs the previous close, so bar 0 has none and ATR(14)
 * first appears at index 14 — the same placement every charting package uses.
 */
export function atr(candles: Candle[], period = 14): RangeStudy {
  const trueRange: (number | null)[] = candles.map(() => null);
  for (let i = 1; i < candles.length; i += 1) {
    const candle = candles[i];
    const prevClose = candles[i - 1].close;
    trueRange[i] = Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - prevClose),
      Math.abs(candle.low - prevClose),
    );
  }
  const out: (number | null)[] = candles.map(() => null);
  if (candles.length <= period) return { atr: out, trueRange };
  let sum = 0;
  for (let i = 1; i <= period; i += 1) sum += trueRange[i] as number;
  let value = sum / period;
  out[period] = value;
  for (let i = period + 1; i < candles.length; i += 1) {
    value = (value * (period - 1) + (trueRange[i] as number)) / period;
    out[i] = value;
  }
  return { atr: out, trueRange };
}

export interface AdxStudy {
  adx: (number | null)[];
  plusDi: (number | null)[];
  minusDi: (number | null)[];
}

/**
 * Wilder's DMI/ADX. Directional indicators exist from index `period`; the ADX
 * itself is a smoothed average of DX, so it starts at index `2 * period - 1` —
 * an ADX plotted earlier than that is not the same number as everyone else's.
 */
export function adx(candles: Candle[], period = 14): AdxStudy {
  const n = candles.length;
  const plusDi: (number | null)[] = candles.map(() => null);
  const minusDi: (number | null)[] = candles.map(() => null);
  const adxOut: (number | null)[] = candles.map(() => null);
  if (n <= period) return { adx: adxOut, plusDi, minusDi };

  let trSum = 0;
  let plusSum = 0;
  let minusSum = 0;
  const dx: (number | null)[] = candles.map(() => null);
  for (let i = 1; i < n; i += 1) {
    const up = candles[i].high - candles[i - 1].high;
    const down = candles[i - 1].low - candles[i].low;
    const plus = up > down && up > 0 ? up : 0;
    const minus = down > up && down > 0 ? down : 0;
    const tr = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low - candles[i - 1].close),
    );
    if (i <= period) {
      trSum += tr;
      plusSum += plus;
      minusSum += minus;
      if (i === period) {
        plusDi[i] = trSum ? (100 * plusSum) / trSum : 0;
        minusDi[i] = trSum ? (100 * minusSum) / trSum : 0;
      }
    } else {
      // Wilder smoothing of the three running sums, then DI from them.
      trSum = trSum - trSum / period + tr;
      plusSum = plusSum - plusSum / period + plus;
      minusSum = minusSum - minusSum / period + minus;
      plusDi[i] = trSum ? (100 * plusSum) / trSum : 0;
      minusDi[i] = trSum ? (100 * minusSum) / trSum : 0;
    }
    if (plusDi[i] !== null && minusDi[i] !== null) {
      const sum = (plusDi[i] as number) + (minusDi[i] as number);
      dx[i] = sum ? (100 * Math.abs((plusDi[i] as number) - (minusDi[i] as number))) / sum : 0;
    }
  }

  const first = 2 * period - 1;
  if (n <= first) return { adx: adxOut, plusDi, minusDi };
  let seed = 0;
  for (let i = period; i <= first; i += 1) seed += (dx[i] as number) || 0;
  let value = seed / period;
  adxOut[first] = value;
  for (let i = first + 1; i < n; i += 1) {
    value = (value * (period - 1) + ((dx[i] as number) || 0)) / period;
    adxOut[i] = value;
  }
  return { adx: adxOut, plusDi, minusDi };
}

/** Highest high over a trailing window, `null` during the warm-up. */
export function highest(candles: Candle[], period: number): (number | null)[] {
  return candles.map((_, i) => {
    if (i < period - 1) return null;
    let value = -Infinity;
    for (let j = i - period + 1; j <= i; j += 1) value = Math.max(value, candles[j].high);
    return value;
  });
}

/** Lowest low over a trailing window. */
export function lowest(candles: Candle[], period: number): (number | null)[] {
  return candles.map((_, i) => {
    if (i < period - 1) return null;
    let value = Infinity;
    for (let j = i - period + 1; j <= i; j += 1) value = Math.min(value, candles[j].low);
    return value;
  });
}

export interface StochasticStudy {
  /** Raw %K, before the smoothing most platforms apply. */
  fast: (number | null)[];
  k: (number | null)[];
  d: (number | null)[];
}

/**
 * Slow stochastic oscillator: raw %K over `period`, smoothed by `smooth`, then
 * %D as a moving average of the smoothed line. A window containing any null
 * yields null, so the warm-up never becomes a fake 50.
 */
export function stochastic(
  candles: Candle[],
  period = 14,
  smooth = 3,
  dPeriod = 3,
): StochasticStudy {
  const high = highest(candles, period);
  const low = lowest(candles, period);
  const fast: (number | null)[] = candles.map((candle, i) => {
    const hi = high[i];
    const lo = low[i];
    if (hi === null || lo === null || hi === lo) return null;
    return (100 * (candle.close - lo)) / (hi - lo);
  });
  const k = smoothBy(fast, smooth);
  const d = smoothBy(k, dPeriod);
  return { fast, k, d };
}

/** Trailing mean that treats a null inside the window as "not yet". */
export function smoothBy(values: (number | null)[], period: number): (number | null)[] {
  if (period <= 1) return values.slice();
  return values.map((_, i) => {
    if (i < period - 1) return null;
    let sum = 0;
    for (let j = i - period + 1; j <= i; j += 1) {
      const value = values[j];
      if (value === null) return null;
      sum += value;
    }
    return sum / period;
  });
}

export interface SuperTrendStudy {
  /** The active line: support while bullish, resistance while bearish. */
  line: (number | null)[];
  /** 1 while bullish, -1 while bearish, 0 during the warm-up. */
  trend: (number | null)[];
}

/**
 * Supertrend from ATR(period) · multiplier. The plotted line sits *under* price
 * in an uptrend and *over* it in a downtrend, and flips only when the close
 * crosses it — so a choppy session cannot repaint the whole trend.
 */
export function supertrend(candles: Candle[], period = 10, multiplier = 3): SuperTrendStudy {
  const { atr: atrValues } = atr(candles, period);
  const line: (number | null)[] = candles.map(() => null);
  const trend: (number | null)[] = candles.map(() => null);
  let finalUpper = 0;
  let finalLower = 0;
  let direction = 0;
  for (let i = 0; i < candles.length; i += 1) {
    const value = atrValues[i];
    if (value === null) continue;
    const mid = (candles[i].high + candles[i].low) / 2;
    const upperBasic = mid + multiplier * value;
    const lowerBasic = mid - multiplier * value;
    const prevClose = i > 0 ? candles[i - 1].close : candles[i].close;
    if (direction === 0) {
      finalUpper = upperBasic;
      finalLower = lowerBasic;
      direction = candles[i].close >= mid ? 1 : -1;
    } else {
      finalUpper = upperBasic < finalUpper || prevClose > finalUpper ? upperBasic : finalUpper;
      finalLower = lowerBasic > finalLower || prevClose < finalLower ? lowerBasic : finalLower;
      if (direction === 1 && candles[i].close < finalLower) direction = -1;
      else if (direction === -1 && candles[i].close > finalUpper) direction = 1;
    }
    trend[i] = direction;
    line[i] = direction === 1 ? finalLower : finalUpper;
  }
  return { line, trend };
}

/** On-balance volume: cumulative signed volume, starting at 0 on the first bar. */
export function obv(candles: Candle[]): number[] {
  const out: number[] = [];
  let total = 0;
  candles.forEach((candle, index) => {
    if (index > 0) {
      const previous = candles[index - 1].close;
      if (candle.close > previous) total += candle.volume;
      else if (candle.close < previous) total -= candle.volume;
    }
    out.push(total);
  });
  return out;
}

/** Rate of change over `period` bars, in percent. */
export function roc(values: number[], period: number): (number | null)[] {
  return values.map((value, index) => {
    if (index < period) return null;
    const base = values[index - period];
    return base ? ((value - base) / base) * 100 : null;
  });
}

function typicalPrice(candles: Candle[]): number[] {
  return candles.map((candle) => (candle.high + candle.low + candle.close) / 3);
}

/** Money Flow Index — RSI weighted by volume instead of by price change. */
export function mfi(candles: Candle[], period = 14): (number | null)[] {
  const tp = typicalPrice(candles);
  const raw = tp.map((value, index) => value * candles[index].volume);
  const out: (number | null)[] = candles.map(() => null);
  for (let i = period; i < candles.length; i += 1) {
    let positive = 0;
    let negative = 0;
    for (let j = i - period + 1; j <= i; j += 1) {
      if (tp[j] > tp[j - 1]) positive += raw[j];
      else if (tp[j] < tp[j - 1]) negative += raw[j];
    }
    out[i] = negative === 0 ? 100 : 100 - 100 / (1 + positive / negative);
  }
  return out;
}

/** Commodity Channel Index — deviation of typical price from its mean, scaled. */
export function cci(candles: Candle[], period = 20): (number | null)[] {
  const tp = typicalPrice(candles);
  const mean = sma(tp, period);
  const out: (number | null)[] = candles.map(() => null);
  for (let i = period - 1; i < candles.length; i += 1) {
    const centre = mean[i];
    if (centre === null) continue;
    let deviation = 0;
    for (let j = i - period + 1; j <= i; j += 1) deviation += Math.abs(tp[j] - centre);
    const md = deviation / period;
    out[i] = md === 0 ? 0 : (tp[i] - centre) / (0.015 * md);
  }
  return out;
}

/** Williams %R, in the -100..0 range the original formula uses. */
export function williamsR(candles: Candle[], period = 14): (number | null)[] {
  const high = highest(candles, period);
  const low = lowest(candles, period);
  return candles.map((candle, i) => {
    const hi = high[i];
    const lo = low[i];
    if (hi === null || lo === null || hi === lo) return null;
    return (-100 * (hi - candle.close)) / (hi - lo);
  });
}

/**
 * Volume-weighted average price over the bars it is given. On a daily store this
 * is an *anchored* VWAP: the anchor is the first bar in the array, so the chart
 * must pass exactly the session window the user is looking at.
 */
export function vwap(candles: Candle[]): number[] {
  const out: number[] = [];
  let priceVolume = 0;
  let totalVolume = 0;
  for (const candle of candles) {
    priceVolume += ((candle.high + candle.low + candle.close) / 3) * candle.volume;
    totalVolume += candle.volume;
    out.push(totalVolume ? priceVolume / totalVolume : candle.close);
  }
  return out;
}

/** Keltner channels: EMA ± multiplier · ATR. */
export function keltner(candles: Candle[], emaPeriod = 20, atrPeriod = 10, multiplier = 2) {
  const closes = candles.map((candle) => candle.close);
  const middle = ema(closes, emaPeriod);
  const { atr: range } = atr(candles, atrPeriod);
  const upper: (number | null)[] = candles.map(() => null);
  const lower: (number | null)[] = candles.map(() => null);
  for (let i = 0; i < candles.length; i += 1) {
    if (middle[i] === null || range[i] === null) continue;
    upper[i] = (middle[i] as number) + multiplier * (range[i] as number);
    lower[i] = (middle[i] as number) - multiplier * (range[i] as number);
  }
  return { middle, upper, lower };
}

export interface IchimokuStudy {
  tenkan: (number | null)[];
  kijun: (number | null)[];
  spanA: (number | null)[];
  spanB: (number | null)[];
}

/**
 * Ichimoku 9·26·52. TradingView displaces the cloud 26 bars forward; these arrays
 * stay aligned to the bar that produced them and the chart labels them as such,
 * because an index shift would silently compare today's price to a cloud that
 * was not drawn yet.
 */
export function ichimoku(candles: Candle[], conv = 9, base = 26, spanBPeriod = 52): IchimokuStudy {
  const convHigh = highest(candles, conv);
  const convLow = lowest(candles, conv);
  const baseHigh = highest(candles, base);
  const baseLow = lowest(candles, base);
  const longHigh = highest(candles, spanBPeriod);
  const longLow = lowest(candles, spanBPeriod);
  const tenkan: (number | null)[] = candles.map((_, i) =>
    convHigh[i] === null || convLow[i] === null
      ? null
      : ((convHigh[i] as number) + (convLow[i] as number)) / 2,
  );
  const kijun: (number | null)[] = candles.map((_, i) =>
    baseHigh[i] === null || baseLow[i] === null
      ? null
      : ((baseHigh[i] as number) + (baseLow[i] as number)) / 2,
  );
  const spanA: (number | null)[] = candles.map((_, i) =>
    tenkan[i] === null || kijun[i] === null
      ? null
      : ((tenkan[i] as number) + (kijun[i] as number)) / 2,
  );
  const spanB: (number | null)[] = candles.map((_, i) =>
    longHigh[i] === null || longLow[i] === null
      ? null
      : ((longHigh[i] as number) + (longLow[i] as number)) / 2,
  );
  return { tenkan, kijun, spanA, spanB };
}

/** The most recent non-null value of a study — what a table or filter reads. */
export function lastValue(values: (number | null)[]): number | null {
  for (let i = values.length - 1; i >= 0; i -= 1) {
    const value = values[i];
    if (value !== null && Number.isFinite(value)) return value;
  }
  return null;
}
