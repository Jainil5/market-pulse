import { DEFAULT_STUDIES, PANE_IDS, STUDIES, type StudyId } from "@/lib/studies";
import { isTimeframe, resample, type TimeframeKey } from "@/lib/timeframes";
import type { Candle } from "@/lib/types";

/**
 * Chart workspace state.
 *
 * The chart is driven by the CSV store (data/prices/*.csv, one row per session),
 * so a "range" is a count of sessions rather than a date span — that keeps the
 * server render clock-free and makes 1M/3M/6M/1Y mean the same thing on a holiday
 * as on a full trading week. Weekly and monthly bars are *derived* from those
 * daily rows (see lib/timeframes.ts); the store has no intraday data, so 1H and
 * below are not offered.
 */

export type ChartType = "candles" | "bars" | "line" | "area";
export type RangeKey = "1M" | "3M" | "6M" | "1Y" | "MAX";

/** Which studies are on. Keys come from the study registry, ids only. */
export type ChartStudies = Record<StudyId, boolean>;

export interface ChartSettings {
  type: ChartType;
  range: RangeKey;
  timeframe: TimeframeKey;
  studies: ChartStudies;
  log: boolean;
  /** Volume profile of the visible window, plus its POC/VAH/VAL lines. */
  profile: boolean;
  /** Price buckets the profile is built from (lib/volume-profile.ts clamps 4…120). */
  profileBins: number;
  /** Share of volume the value area is grown to cover. */
  profileArea: number;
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

export const STUDY_LABELS: Record<StudyId, string> = Object.fromEntries(
  (Object.keys(STUDIES) as StudyId[]).map((id) => [id, STUDIES[id].label]),
) as Record<StudyId, string>;

export const DEFAULT_SETTINGS: ChartSettings = {
  type: "candles",
  range: "6M",
  timeframe: "1d",
  studies: DEFAULT_STUDIES,
  log: false,
  profile: false,
  profileBins: 24,
  profileArea: 0.7,
};

/** The profile controls offered in the toolbar; lib/volume-profile.ts has the hard clamps. */
export const PROFILE_BINS = [16, 24, 36, 48];
export const PROFILE_AREAS = [
  { value: 0.7, label: "70%" },
  { value: 0.8, label: "80%" },
];

export function sessionsFor(range: RangeKey): number {
  return RANGES.find((item) => item.key === range)?.sessions ?? 126;
}

/** Volume/RSI/MACD each get a pane below the price pane, at a fixed height. */
export const STUDY_PANE_HEIGHT = 96;
export const PANE_SEPARATOR = 8;

/** Panes stack in registry order (see computeStudies), so switching one on only
 * ever appends below the ones already there. */
export function studyPanes(studies: ChartStudies): number {
  return PANE_IDS.reduce((count, id) => count + (studies[id] ? 1 : 0), 0);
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

/**
 * The sessions a chart actually draws: aggregated to the chosen timeframe, then
 * trimmed to the range. Anything measured "on screen" — the volume profile, its
 * POC/VAH/VAL lines — has to go through here, or it would quietly describe a
 * different window than the one the user is looking at.
 */
export function visibleCandles(
  candles: Candle[],
  settings: Pick<ChartSettings, "timeframe" | "range">,
): Candle[] {
  return clampRange(resample(candles, settings.timeframe).candles, settings.range);
}

/** Ticker tokens only: these go into fetch URLs and localStorage. */
export function isSymbolToken(value: string): boolean {
  return /^[A-Z0-9&._-]{1,24}$/.test(value);
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** localStorage holds numbers of any shape, including none at all. */
function num(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/**
 * localStorage may hold anything (an old shape, a hand-edit, a half-written
 * object), so settings are rebuilt field by field instead of trusted.
 *
 * Study settings from before the registry existed are picked up unchanged: the
 * seven original ids (sma20, sma50, ema20, bollinger, volume, rsi, macd) kept
 * their names, so an old layout or saved chart just gets the new studies turned
 * off. Keys that are not study ids are dropped rather than written back.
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
  const timeframe = isTimeframe(value.timeframe) ? value.timeframe : DEFAULT_SETTINGS.timeframe;
  const studies = (
    typeof value.studies === "object" && value.studies !== null
      ? value.studies
      : {}
  ) as Record<string, unknown>;
  const next: ChartStudies = { ...DEFAULT_STUDIES };
  for (const id of Object.keys(STUDIES) as StudyId[]) {
    next[id] = bool(studies[id], DEFAULT_STUDIES[id]);
  }
  return {
    type,
    range,
    timeframe,
    log: bool(value.log, DEFAULT_SETTINGS.log),
    profile: bool(value.profile, DEFAULT_SETTINGS.profile),
    // The panel offers PROFILE_BINS / PROFILE_AREAS, but a hand-edit outside those
    // lists still lands inside the range lib/volume-profile.ts accepts.
    profileBins: Math.round(num(value.profileBins, DEFAULT_SETTINGS.profileBins, 4, 120)),
    profileArea: num(value.profileArea, DEFAULT_SETTINGS.profileArea, 0.1, 1),
    studies: next,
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
