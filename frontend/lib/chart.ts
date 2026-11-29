import type { Candle } from "@/lib/types";

/**
 * Chart workspace state.
 *
 * The chart is driven by the CSV store (data/prices/*.csv, one row per session),
 * so a "range" is a count of sessions rather than a date span — that keeps the
 * server render clock-free and makes 1M/3M/6M/1Y mean the same thing on a holiday
 * as on a full trading week.
 */

export type ChartType = "candles" | "bars" | "line" | "area";
export type RangeKey = "1M" | "3M" | "6M" | "1Y" | "MAX";

export interface ChartStudies {
  sma20: boolean;
  sma50: boolean;
  ema20: boolean;
  bollinger: boolean;
  volume: boolean;
  rsi: boolean;
  macd: boolean;
}

export interface ChartSettings {
  type: ChartType;
  range: RangeKey;
  studies: ChartStudies;
  log: boolean;
}

/** A named symbol set + study config, saved in this browser. */
export interface ChartLayout {
  id: string;
  name: string;
  symbols: string[];
  settings: ChartSettings;
}

export const CHART_TYPES: ChartType[] = ["candles", "bars", "line", "area"];

export const RANGES: { key: RangeKey; sessions: number; label: string }[] = [
  { key: "1M", sessions: 22, label: "1M" },
  { key: "3M", sessions: 66, label: "3M" },
  { key: "6M", sessions: 126, label: "6M" },
  { key: "1Y", sessions: 250, label: "1Y" },
  { key: "MAX", sessions: Number.MAX_SAFE_INTEGER, label: "Max" },
];

export const STUDY_LABELS: Record<keyof ChartStudies, string> = {
  sma20: "SMA 20",
  sma50: "SMA 50",
  ema20: "EMA 20",
  bollinger: "Bollinger 20·2",
  volume: "Volume",
  rsi: "RSI 14",
  macd: "MACD 12·26·9",
};

export const DEFAULT_STUDIES: ChartStudies = {
  sma20: true,
  sma50: false,
  ema20: false,
  bollinger: false,
  volume: true,
  rsi: false,
  macd: false,
};

export const DEFAULT_SETTINGS: ChartSettings = {
  type: "candles",
  range: "6M",
  studies: DEFAULT_STUDIES,
  log: false,
};

export function sessionsFor(range: RangeKey): number {
  return RANGES.find((item) => item.key === range)?.sessions ?? 126;
}

/** Volume/RSI/MACD each get a pane below the price pane, at a fixed height. */
export const STUDY_PANE_HEIGHT = 96;
export const PANE_SEPARATOR = 8;

function studyPanes(studies: ChartStudies): number {
  return [studies.volume, studies.rsi, studies.macd].filter(Boolean).length;
}

/**
 * Total container height for a chart: the price pane keeps the height the caller
 * asked for, and every study pane is added below it. Squeezing all of them into
 * one fixed box is what makes the price pane collapse to a third of the chart.
 */
export function containerHeight(price: number, studies: ChartStudies): number {
  return price + studyPanes(studies) * (STUDY_PANE_HEIGHT + PANE_SEPARATOR);
}

/** Last N sessions, oldest first — the order the chart library expects. */
export function clampRange(candles: Candle[], range: RangeKey): Candle[] {
  const sessions = sessionsFor(range);
  return sessions >= candles.length ? candles : candles.slice(candles.length - sessions);
}

/** Ticker tokens only: these go into fetch URLs and localStorage. */
export function isSymbolToken(value: string): boolean {
  return /^[A-Z0-9&._-]{1,24}$/.test(value);
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * localStorage may hold anything (an old shape, a hand-edit, a half-written
 * object), so settings are rebuilt field by field instead of trusted.
 */
export function normaliseSettings(raw: unknown): ChartSettings {
  if (typeof raw !== "object" || raw === null) return DEFAULT_SETTINGS;
  const value = raw as Record<string, unknown>;
  const type = CHART_TYPES.includes(value.type as ChartType)
    ? (value.type as ChartType)
    : DEFAULT_SETTINGS.type;
  const range = RANGES.some((item) => item.key === value.range)
    ? (value.range as RangeKey)
    : DEFAULT_SETTINGS.range;
  const studies = (
    typeof value.studies === "object" && value.studies !== null
      ? value.studies
      : {}
  ) as Record<string, unknown>;
  return {
    type,
    range,
    log: bool(value.log, DEFAULT_SETTINGS.log),
    studies: {
      sma20: bool(studies.sma20, DEFAULT_STUDIES.sma20),
      sma50: bool(studies.sma50, DEFAULT_STUDIES.sma50),
      ema20: bool(studies.ema20, DEFAULT_STUDIES.ema20),
      bollinger: bool(studies.bollinger, DEFAULT_STUDIES.bollinger),
      volume: bool(studies.volume, DEFAULT_STUDIES.volume),
      rsi: bool(studies.rsi, DEFAULT_STUDIES.rsi),
      macd: bool(studies.macd, DEFAULT_STUDIES.macd),
    },
  };
}

export function normaliseLayouts(raw: unknown): ChartLayout[] {
  if (!Array.isArray(raw)) return [];
  const out: ChartLayout[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const value = item as Record<string, unknown>;
    if (typeof value.id !== "string" || typeof value.name !== "string") continue;
    const symbols = Array.isArray(value.symbols)
      ? value.symbols.filter((symbol): symbol is string => typeof symbol === "string" && isSymbolToken(symbol))
      : [];
    out.push({
      id: value.id,
      name: value.name.slice(0, 40),
      symbols: symbols.slice(0, 12),
      settings: normaliseSettings(value.settings),
    });
  }
  return out.slice(0, 20);
}

/**
 * Which sessions each overlay symbol covers, aligned to the primary series.
 * An overlay starts where the two histories share a date, so a younger listing
 * does not drag the whole comparison to zero.
 */
export function alignOverlay(
  primaryDates: string[],
  overlay: Candle[],
): { date: string; close: number }[] {
  const byDate = new Map(overlay.map((candle) => [candle.trading_date, candle.close]));
  const out: { date: string; close: number }[] = [];
  for (const date of primaryDates) {
    const close = byDate.get(date);
    if (close !== undefined) out.push({ date, close });
  }
  return out;
}
