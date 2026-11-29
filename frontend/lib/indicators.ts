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
