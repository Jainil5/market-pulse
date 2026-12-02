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
} from "@/lib/indicators";
import type { Candle } from "@/lib/types";

/**
 * Study registry: one place that says which indicators exist, where each one is
 * drawn (on the price pane or in its own pane below), what it looks like and how
 * to compute it from the store's OHLCV rows.
 *
 * The chart component and the indicator picker both read this list, so a study
 * cannot appear in the menu without being drawn, or be drawn without a way to
 * switch it off. Every number comes from `lib/indicators.ts`, which is checked
 * against an independent implementation in `scripts/check-indicators.mjs`.
 */

export type StudyId =
  // price-pane overlays
  | "sma20"
  | "sma50"
  | "sma200"
  | "ema20"
  | "ema50"
  | "bollinger"
  | "keltner"
  | "supertrend"
  | "ichimoku"
  | "vwap"
  // indicator panes, in the order they stack below the price pane
  | "volume"
  | "rsi"
  | "macd"
  | "stochastic"
  | "adx"
  | "mfi"
  | "cci"
  | "williams"
  | "obv"
  | "roc"
  | "atr";

export type StudyCategory = "Trend" | "Channels" | "Momentum" | "Volatility" | "Volume";
export type StudyFormat = "price" | "index" | "percent" | "volume" | "count";

export interface StudySeries {
  /** Label used in the legend, e.g. "%K", "signal", "upper". */
  title: string;
  /** Index-aligned with the candles passed to `compute`; null during warm-up. */
  values: (number | null)[];
  format: StudyFormat;
  /** Line colour; omitted for bar series. */
  color?: string;
  width?: 1 | 2 | 3;
  legend?: boolean;
  /** Drawn as a histogram, coloured per bar instead of by a single line colour. */
  bars?: {
    up: string;
    down: string;
    /** `direction` colours by the session's own close vs open, `sign` by the value. */
    by: "direction" | "sign";
  };
}

export interface StudyMark {
  value: number;
  label: string;
  tone: "up" | "down" | "neutral";
}

export interface StudyDef {
  id: StudyId;
  /** Full name in the picker, e.g. "RSI 14". */
  label: string;
  /** Compact name in the legend. */
  short: string;
  category: StudyCategory;
  place: "overlay" | "pane";
  /** What the picker says about it, including any caveat about the data. */
  note: string;
  /** Keywords for the picker's search box. */
  search: string;
  series: (candles: Candle[]) => StudySeries[];
  /**
   * `true` means the study is computed on the visible window only, because its
   * meaning depends on where the series starts (VWAP's anchor). Everything else
   * is computed on the full stored history and then trimmed to the window, so a
   * 1M chart still shows an honest SMA 50.
   */
  windowed?: boolean;
  marks?: StudyMark[];
  /** Draw a zero line (MACD histogram). */
  zero?: boolean;
}

const UP = "#26a69a";
const DOWN = "#ef5350";
const AMBER = "#f5a623";
const BLUE = "#29b6f6";

const closes = (candles: Candle[]) => candles.map((candle) => candle.close);

export const STUDIES: Record<StudyId, StudyDef> = {
  sma20: {
    id: "sma20",
    label: "SMA 20",
    short: "SMA 20",
    category: "Trend",
    place: "overlay",
    note: "Simple moving average of the last 20 closes.",
    search: "sma moving average trend",
    series: (candles) => [
      { title: "SMA20", values: sma(closes(candles), 20), color: AMBER, legend: true, format: "price" },
    ],
  },
  sma50: {
    id: "sma50",
    label: "SMA 50",
    short: "SMA 50",
    category: "Trend",
    place: "overlay",
    note: "Simple moving average of the last 50 closes.",
    search: "sma moving average trend",
    series: (candles) => [
      { title: "SMA50", values: sma(closes(candles), 50), color: "#7e57c2", legend: true, format: "price" },
    ],
  },
  sma200: {
    id: "sma200",
    label: "SMA 200",
    short: "SMA 200",
    category: "Trend",
    place: "overlay",
    note: "The long-term reference line. Needs ~200 stored sessions to start.",
    search: "sma moving average trend long term 200",
    series: (candles) => [
      { title: "SMA200", values: sma(closes(candles), 200), color: "#b0bec5", width: 2, legend: true, format: "price" },
    ],
  },
  ema20: {
    id: "ema20",
    label: "EMA 20",
    short: "EMA 20",
    category: "Trend",
    place: "overlay",
    note: "Exponential average, SMA-seeded like every other charting package.",
    search: "ema exponential moving average trend",
    series: (candles) => [
      { title: "EMA20", values: ema(closes(candles), 20), color: BLUE, legend: true, format: "price" },
    ],
  },
  ema50: {
    id: "ema50",
    label: "EMA 50",
    short: "EMA 50",
    category: "Trend",
    place: "overlay",
    note: "Exponential average over 50 sessions.",
    search: "ema exponential moving average trend",
    series: (candles) => [
      { title: "EMA50", values: ema(closes(candles), 50), color: "#7986cb", legend: true, format: "price" },
    ],
  },
  bollinger: {
    id: "bollinger",
    label: "Bollinger Bands 20·2",
    short: "BB",
    category: "Channels",
    place: "overlay",
    note: "SMA 20 ± 2 standard deviations. The middle band is the SMA itself.",
    search: "bollinger bands volatility channel std deviation",
    series: (candles) => {
      const bands = bollinger(closes(candles));
      return [
        { title: "BB up", values: bands.upper, color: "rgba(141, 153, 174, 0.75)", legend: true, format: "price" },
        { title: "BB mid", values: bands.middle, color: "rgba(141, 153, 174, 0.45)", format: "price" },
        { title: "BB low", values: bands.lower, color: "rgba(141, 153, 174, 0.75)", legend: true, format: "price" },
      ];
    },
  },
  keltner: {
    id: "keltner",
    label: "Keltner 20·10·2",
    short: "KC",
    category: "Channels",
    place: "overlay",
    note: "EMA 20 ± 2 · ATR 10 — an ATR channel instead of a sigma channel.",
    search: "keltner channel volatility atr",
    series: (candles) => {
      const kc = keltner(candles);
      return [
        { title: "KC up", values: kc.upper, color: "#4db6ac", legend: true, format: "price" },
        { title: "KC mid", values: kc.middle, color: "rgba(77, 182, 172, 0.45)", format: "price" },
        { title: "KC low", values: kc.lower, color: "#4db6ac", legend: true, format: "price" },
      ];
    },
  },
  supertrend: {
    id: "supertrend",
    label: "Supertrend 10·3",
    short: "ST",
    category: "Trend",
    place: "overlay",
    note: "ATR trailing stop. Green segment = bullish, red = bearish.",
    search: "supertrend trend trailing stop atr",
    series: (candles) => {
      const st = supertrend(candles);
      return [
        {
          title: "ST long",
          values: st.line.map((value, i) => (st.trend[i] === 1 ? value : null)),
          color: UP,
          width: 2,
          legend: true,
          format: "price",
        },
        {
          title: "ST short",
          values: st.line.map((value, i) => (st.trend[i] === -1 ? value : null)),
          color: DOWN,
          width: 2,
          legend: true,
          format: "price",
        },
      ];
    },
  },
  ichimoku: {
    id: "ichimoku",
    label: "Ichimoku 9·26·52",
    short: "Ichimoku",
    category: "Trend",
    place: "overlay",
    note: "Tenkan, Kijun and both cloud edges. Plotted on the bar that produced them — no 26-session forward shift, and no shaded cloud.",
    search: "ichimoku cloud tenkan kijun senkou trend",
    series: (candles) => {
      const study = ichimoku(candles);
      return [
        { title: "Tenkan", values: study.tenkan, color: "#ffca28", legend: true, format: "price" },
        { title: "Kijun", values: study.kijun, color: "#ec407a", legend: true, format: "price" },
        { title: "Span A", values: study.spanA, color: "rgba(121, 134, 203, 0.8)", format: "price" },
        { title: "Span B", values: study.spanB, color: "rgba(77, 208, 225, 0.8)", format: "price" },
      ];
    },
  },
  vwap: {
    id: "vwap",
    label: "VWAP (window-anchored)",
    short: "VWAP",
    category: "Volume",
    place: "overlay",
    note: "Volume-weighted average price anchored to the first session in view. The store has no intraday rows, so this is not the session VWAP a broker shows.",
    search: "vwap volume weighted average price anchored",
    windowed: true,
    series: (candles) => [
      { title: "VWAP", values: vwap(candles), color: "#f0f4ff", width: 2, legend: true, format: "price" },
    ],
  },
  volume: {
    id: "volume",
    label: "Volume",
    short: "Vol",
    category: "Volume",
    place: "pane",
    note: "Shares traded each session, coloured by the session's own direction.",
    search: "volume traded shares",
    series: (candles) => [
      {
        title: "Volume",
        values: candles.map((candle) => candle.volume),
        bars: { up: "rgba(38, 166, 154, 0.6)", down: "rgba(239, 83, 80, 0.6)", by: "direction" },
        legend: true,
        format: "volume",
      },
    ],
  },
  rsi: {
    id: "rsi",
    label: "RSI 14",
    short: "RSI",
    category: "Momentum",
    place: "pane",
    note: "Wilder's relative strength index, clamped to 0-100.",
    search: "rsi relative strength momentum oscillator wilder",
    marks: [
      { value: 70, label: "overbought", tone: "down" },
      { value: 30, label: "oversold", tone: "up" },
    ],
    series: (candles) => [
      { title: "RSI", values: rsi(closes(candles)), color: AMBER, legend: true, format: "index" },
    ],
  },
  macd: {
    id: "macd",
    label: "MACD 12·26·9",
    short: "MACD",
    category: "Momentum",
    place: "pane",
    note: "EMA 12 − EMA 26, its 9-EMA signal line, and the histogram between them.",
    search: "macd convergence moving average signal histogram",
    zero: true,
    series: (candles) => {
      const study = macd(closes(candles));
      return [
        {
          title: "Hist",
          values: study.histogram,
          bars: { up: "rgba(38, 166, 154, 0.7)", down: "rgba(239, 83, 80, 0.7)", by: "sign" },
          format: "price",
        },
        { title: "MACD", values: study.macd, color: BLUE, legend: true, format: "price" },
        { title: "sig", values: study.signal, color: AMBER, legend: true, format: "price" },
      ];
    },
  },
  stochastic: {
    id: "stochastic",
    label: "Stochastic 14·3·3",
    short: "Stoch",
    category: "Momentum",
    place: "pane",
    note: "Slow %K and %D. Where RSI compares closes, this compares the close to the range it sits in.",
    search: "stochastic fast slow k d oscillator",
    marks: [
      { value: 80, label: "overbought", tone: "down" },
      { value: 20, label: "oversold", tone: "up" },
    ],
    series: (candles) => {
      const study = stochastic(candles);
      return [
        { title: "%K", values: study.k, color: BLUE, legend: true, format: "index" },
        { title: "%D", values: study.d, color: AMBER, legend: true, format: "index" },
      ];
    },
  },
  adx: {
    id: "adx",
    label: "ADX 14 (+DI / -DI)",
    short: "ADX",
    category: "Trend",
    place: "pane",
    note: "Wilder's directional movement. ADX measures trend strength, not direction, and needs 2·period bars before the first value.",
    search: "adx di directional movement trend strength wilder",
    marks: [{ value: 25, label: "trending", tone: "neutral" }],
    series: (candles) => {
      const study = adx(candles);
      return [
        { title: "ADX", values: study.adx, color: AMBER, width: 2, legend: true, format: "index" },
        { title: "+DI", values: study.plusDi, color: UP, legend: true, format: "index" },
        { title: "-DI", values: study.minusDi, color: DOWN, legend: true, format: "index" },
      ];
    },
  },
  mfi: {
    id: "mfi",
    label: "MFI 14",
    short: "MFI",
    category: "Volume",
    place: "pane",
    note: "Money Flow Index — RSI computed on typical price × volume instead of price alone.",
    search: "mfi money flow volume oscillator",
    marks: [
      { value: 80, label: "overbought", tone: "down" },
      { value: 20, label: "oversold", tone: "up" },
    ],
    series: (candles) => [
      { title: "MFI", values: mfi(candles), color: "#ab47bc", legend: true, format: "index" },
    ],
  },
  cci: {
    id: "cci",
    label: "CCI 20",
    short: "CCI",
    category: "Momentum",
    place: "pane",
    note: "Commodity Channel Index — typical price's distance from its mean in mean-deviation units. Unbounded.",
    search: "cci commodity channel index deviation",
    marks: [
      { value: 100, label: "above band", tone: "down" },
      { value: -100, label: "below band", tone: "up" },
    ],
    series: (candles) => [
      { title: "CCI", values: cci(candles), color: "#26c6da", legend: true, format: "index" },
    ],
  },
  williams: {
    id: "williams",
    label: "Williams %R 14",
    short: "%R",
    category: "Momentum",
    place: "pane",
    note: "Stochastic inverted onto the -100…0 scale: 0 is the top of the range, -100 the bottom.",
    search: "williams r percent r oscillator",
    marks: [
      { value: -20, label: "overbought", tone: "down" },
      { value: -80, label: "oversold", tone: "up" },
    ],
    series: (candles) => [
      { title: "%R", values: williamsR(candles), color: "#ff7043", legend: true, format: "index" },
    ],
  },
  obv: {
    id: "obv",
    label: "OBV",
    short: "OBV",
    category: "Volume",
    place: "pane",
    note: "On-balance volume — a running total of signed volume. The level is meaningless; the slope is the reading.",
    search: "obv on balance volume accumulation",
    series: (candles) => [
      { title: "OBV", values: obv(candles), color: "#42a5f5", legend: true, format: "count" },
    ],
  },
  roc: {
    id: "roc",
    label: "ROC 12",
    short: "ROC",
    category: "Momentum",
    place: "pane",
    note: "Rate of change: percent move over the last 12 sessions.",
    search: "roc rate of change momentum percent",
    marks: [{ value: 0, label: "flat", tone: "neutral" }],
    series: (candles) => [
      { title: "ROC", values: roc(closes(candles), 12), color: "#26a69a", legend: true, format: "percent" },
    ],
  },
  atr: {
    id: "atr",
    label: "ATR 14",
    short: "ATR",
    category: "Volatility",
    place: "pane",
    note: "Average true range in rupees — the per-session range a stop distance should be measured against.",
    search: "atr average true range volatility stop",
    series: (candles) => [
      { title: "ATR", values: atr(candles).atr, color: "#ffca28", legend: true, format: "price" },
    ],
  },
};

/**
 * Registry order is the display order: overlays first, then panes stacked top to
 * bottom. `computeStudies` walks this list, so a newly enabled pane is always
 * appended below the ones already on screen.
 */
export const STUDY_IDS = Object.keys(STUDIES) as StudyId[];
export const OVERLAY_IDS = STUDY_IDS.filter((id) => STUDIES[id].place === "overlay");
export const PANE_IDS = STUDY_IDS.filter((id) => STUDIES[id].place === "pane");
export const STUDY_CATEGORIES: StudyCategory[] = [
  "Trend",
  "Channels",
  "Momentum",
  "Volume",
  "Volatility",
];

export const DEFAULT_STUDIES: Record<StudyId, boolean> = {
  sma20: true,
  sma50: false,
  sma200: false,
  ema20: false,
  ema50: false,
  bollinger: false,
  keltner: false,
  supertrend: false,
  ichimoku: false,
  vwap: false,
  volume: true,
  rsi: false,
  macd: false,
  stochastic: false,
  adx: false,
  mfi: false,
  cci: false,
  williams: false,
  obv: false,
  roc: false,
  atr: false,
};

/** Presets offered next to the picker — a starting point, not a hidden default. */
export const STUDY_PRESETS: { name: string; note: string; studies: Partial<Record<StudyId, boolean>> }[] = [
  {
    name: "Trend",
    note: "SMA 20/50/200 + EMA 20 on price, volume below.",
    studies: { sma20: true, sma50: true, sma200: true, ema20: true, volume: true },
  },
  {
    name: "Momentum",
    note: "RSI, MACD and stochastic panes with volume.",
    studies: { rsi: true, macd: true, stochastic: true, volume: true, sma50: true },
  },
  {
    name: "Volatility",
    note: "Bollinger and Keltner channels with an ATR pane.",
    studies: { bollinger: true, keltner: true, atr: true, volume: true },
  },
  {
    name: "Volume read",
    note: "Volume, OBV and MFI — is the move being paid for?",
    studies: { volume: true, obv: true, mfi: true, vwap: true },
  },
  {
    name: "Clean",
    note: "Nothing but candles and volume.",
    studies: { volume: true },
  },
];

/** Last `n` values of an index-aligned series — `view` is the tail of `history`. */
function tail(values: (number | null)[], n: number): (number | null)[] {
  return values.length <= n ? values : values.slice(values.length - n);
}

/**
 * Compute every enabled study, aligned to the visible window.
 *
 * `history` is everything the store has for the symbol, `view` is the slice being
 * drawn. A study whose definition is not windowed runs over `history` first, so
 * the left edge of a 1M chart still has a real SMA 50 behind it.
 */
export interface ComputedStudy {
  id: StudyId;
  def: StudyDef;
  series: StudySeries[];
}

export function computeStudies(
  history: Candle[],
  view: Candle[],
  enabled: Record<StudyId, boolean>,
): ComputedStudy[] {
  if (view.length === 0) return [];
  const out: ComputedStudy[] = [];
  for (const id of STUDY_IDS) {
    if (!enabled[id]) continue;
    const def = STUDIES[id];
    let series: StudySeries[];
    try {
      const source = def.windowed ? view : history;
      series = def.series(source).map((line) => ({
        ...line,
        values: def.windowed ? line.values : tail(line.values, view.length),
      }));
    } catch {
      // A study that cannot be computed on this history is skipped, never faked.
      continue;
    }
    if (series.length === 0) continue;
    out.push({ id, def, series });
  }
  return out;
}
