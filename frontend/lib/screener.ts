import { adx, atr, lastValue, macd, obv, roc, rsi, sma, supertrend } from "@/lib/indicators";
import type { Candle, Fundamentals, Stock } from "@/lib/types";

/**
 * Screener model.
 *
 * A row is one listed symbol with three kinds of number next to it:
 *  - price facts from data/prices/<id>.csv (last close, 52-week range, volume),
 *  - fundamentals from data/fundamentals.csv — a *snapshot* of today's ratios,
 *  - technicals computed here, from the stored sessions, by the same functions
 *    the chart draws (and which scripts/check-indicators.mjs cross-checks).
 *
 * Everything is optional-by-data rather than optional-by-code: a symbol with no
 * fundamentals row still appears, with `—` in those columns, and any condition on
 * a fundamentals field silently excludes it (stated in the UI, not hidden). A
 * filter that removes everything is a real answer, and the board says so.
 */

export interface ScreenerRow {
  symbol: string;
  company: string;
  sector: string | null;
  last: number;
  dayChangePct: number | null;
  volume: number;
  lastDate: string | null;
  high52w: number | null;
  low52w: number | null;

  marketCap: number | null;
  trailingPe: number | null;
  priceToBook: number | null;
  returnOnEquity: number | null;
  debtToEquity: number | null;
  profitMargin: number | null;
  revenueGrowth: number | null;
  dividendYield: number | null;
  beta: number | null;

  sma20: number | null;
  sma50: number | null;
  sma200: number | null;
  rsi14: number | null;
  adx14: number | null;
  macdHist: number | null;
  atr14: number | null;
  atr14Pct: number | null;
  roc20: number | null;
  /** OBV change over the last 20 sessions — flow direction, absolute shares. */
  obv20: number | null;
  volumeRatio: number | null;
  /** Where the close sits in the stored range: 0 = bottom, 100 = top. */
  rangePosition: number | null;
  aboveSma50: boolean | null;
  aboveSma200: boolean | null;
  /** SMA 50 above SMA 200, the classic long-term regime flag. */
  goldCross: boolean | null;
  supertrendLong: boolean | null;
  /** How many sessions back these technicals. Below ~60 the long studies are `—`. */
  sessions: number;
}

export type FieldKind = "price" | "pct" | "ratio" | "index" | "flag" | "crore" | "shares";

export type ScreenerFieldId =
  | "last"
  | "dayChangePct"
  | "volume"
  | "volumeRatio"
  | "rangePosition"
  | "marketCap"
  | "trailingPe"
  | "priceToBook"
  | "returnOnEquity"
  | "debtToEquity"
  | "profitMargin"
  | "revenueGrowth"
  | "dividendYield"
  | "beta"
  | "rsi14"
  | "adx14"
  | "macdHist"
  | "atr14Pct"
  | "roc20"
  | "obv20"
  | "aboveSma50"
  | "goldCross"
  | "supertrendLong";

export interface ScreenerField {
  id: ScreenerFieldId;
  label: string;
  /** Column header, shorter than the label. */
  column: string;
  kind: FieldKind;
  /** Where the number comes from — decides the honest "needs X" note. */
  source: "price" | "fundamentals" | "technical";
  group: "Price & volume" | "Valuation" | "Quality & growth" | "Technicals";
  note: string;
  get: (row: ScreenerRow) => number | null;
}

const flag = (value: boolean | null): number | null => (value === null ? null : value ? 1 : 0);

export const SCREENER_FIELDS: Record<ScreenerFieldId, ScreenerField> = {
  last: {
    id: "last",
    label: "Last close (₹)",
    column: "Close",
    kind: "price",
    source: "price",
    group: "Price & volume",
    note: "The newest stored session's close.",
    get: (row) => row.last,
  },
  dayChangePct: {
    id: "dayChangePct",
    label: "Session change (%)",
    column: "1D %",
    kind: "pct",
    source: "price",
    group: "Price & volume",
    note: "Close vs the previous stored session.",
    get: (row) => row.dayChangePct,
  },
  volume: {
    id: "volume",
    label: "Volume (shares)",
    column: "Vol",
    kind: "shares",
    source: "price",
    group: "Price & volume",
    note: "Shares traded on the newest session.",
    get: (row) => row.volume,
  },
  volumeRatio: {
    id: "volumeRatio",
    label: "Volume vs 20-session average (×)",
    column: "Vol×",
    kind: "ratio",
    source: "technical",
    group: "Price & volume",
    note: "Above 1 means the session traded harder than its own recent norm.",
    get: (row) => row.volumeRatio,
  },
  rangePosition: {
    id: "rangePosition",
    label: "Position in 52-week range (%)",
    column: "Rng %",
    kind: "pct",
    source: "technical",
    group: "Price & volume",
    note: "100 is the stored high, 0 the stored low.",
    get: (row) => row.rangePosition,
  },
  marketCap: {
    id: "marketCap",
    label: "Market cap (₹ crore)",
    column: "Mcap",
    kind: "crore",
    source: "fundamentals",
    group: "Valuation",
    note: "From data/fundamentals.csv — needs jobs.update_fundamentals.",
    get: (row) => (row.marketCap === null ? null : row.marketCap / 1e7),
  },
  trailingPe: {
    id: "trailingPe",
    label: "Trailing P/E",
    column: "P/E",
    kind: "ratio",
    source: "fundamentals",
    group: "Valuation",
    note: "Snapshot ratio as fetched today; it is not point-in-time.",
    get: (row) => row.trailingPe,
  },
  priceToBook: {
    id: "priceToBook",
    label: "Price / book",
    column: "P/B",
    kind: "ratio",
    source: "fundamentals",
    group: "Valuation",
    note: "Snapshot ratio as fetched today.",
    get: (row) => row.priceToBook,
  },
  dividendYield: {
    id: "dividendYield",
    label: "Dividend yield (%)",
    column: "Yield",
    kind: "pct",
    source: "fundamentals",
    group: "Valuation",
    note: "As reported by the provider, in percent.",
    get: (row) => row.dividendYield,
  },
  beta: {
    id: "beta",
    label: "Beta",
    column: "Beta",
    kind: "ratio",
    source: "fundamentals",
    group: "Valuation",
    note: "Provider beta over its own trailing window.",
    get: (row) => row.beta,
  },
  returnOnEquity: {
    id: "returnOnEquity",
    label: "Return on equity (%)",
    column: "RoE",
    kind: "pct",
    source: "fundamentals",
    group: "Quality & growth",
    note: "Trailing RoE as fetched.",
    get: (row) => row.returnOnEquity,
  },
  profitMargin: {
    id: "profitMargin",
    label: "Profit margin (%)",
    column: "Margin",
    kind: "pct",
    source: "fundamentals",
    group: "Quality & growth",
    note: "Net margin as fetched.",
    get: (row) => row.profitMargin,
  },
  debtToEquity: {
    id: "debtToEquity",
    label: "Debt / equity",
    column: "D/E",
    kind: "ratio",
    source: "fundamentals",
    group: "Quality & growth",
    note: "Balance-sheet gearing as fetched.",
    get: (row) => row.debtToEquity,
  },
  revenueGrowth: {
    id: "revenueGrowth",
    label: "Revenue growth (%)",
    column: "Rev gr",
    kind: "pct",
    source: "fundamentals",
    group: "Quality & growth",
    note: "Provider's trailing revenue growth.",
    get: (row) => row.revenueGrowth,
  },
  rsi14: {
    id: "rsi14",
    label: "RSI 14",
    column: "RSI",
    kind: "index",
    source: "technical",
    group: "Technicals",
    note: "Wilder RSI on the stored closes.",
    get: (row) => row.rsi14,
  },
  adx14: {
    id: "adx14",
    label: "ADX 14",
    column: "ADX",
    kind: "index",
    source: "technical",
    group: "Technicals",
    note: "Trend strength, not direction. Above 25 is an established trend.",
    get: (row) => row.adx14,
  },
  macdHist: {
    id: "macdHist",
    label: "MACD histogram (₹)",
    column: "MACD h",
    kind: "price",
    source: "technical",
    group: "Technicals",
    note: "MACD minus its signal line, in rupees.",
    get: (row) => row.macdHist,
  },
  atr14Pct: {
    id: "atr14Pct",
    label: "ATR 14 as % of price",
    column: "ATR%",
    kind: "pct",
    source: "technical",
    group: "Technicals",
    note: "Per-session range, normalised so symbols are comparable.",
    get: (row) => row.atr14Pct,
  },
  roc20: {
    id: "roc20",
    label: "Rate of change, 20 sessions (%)",
    column: "ROC20",
    kind: "pct",
    source: "technical",
    group: "Technicals",
    note: "Move over roughly a trading month.",
    get: (row) => row.roc20,
  },
  obv20: {
    id: "obv20",
    label: "On-balance volume, 20 sessions (shares)",
    column: "OBV20",
    kind: "shares",
    source: "technical",
    group: "Technicals",
    note: "Signed volume added over the last 20 sessions.",
    get: (row) => row.obv20,
  },
  aboveSma50: {
    id: "aboveSma50",
    label: "Close above SMA 50",
    column: ">50d",
    kind: "flag",
    source: "technical",
    group: "Technicals",
    note: "1 = above the 50-session average, 0 = below.",
    get: (row) => flag(row.aboveSma50),
  },
  goldCross: {
    id: "goldCross",
    label: "SMA 50 above SMA 200",
    column: "50>200",
    kind: "flag",
    source: "technical",
    group: "Technicals",
    note: "Needs ~200 stored sessions; otherwise it is `—`, not false.",
    get: (row) => flag(row.goldCross),
  },
  supertrendLong: {
    id: "supertrendLong",
    label: "Supertrend 10·3 is long",
    column: "ST",
    kind: "flag",
    source: "technical",
    group: "Technicals",
    note: "ATR trailing stop sitting under price.",
    get: (row) => flag(row.supertrendLong),
  },
};

/** Fields offered in the condition editor, in group order. */
export const FIELD_GROUPS: { group: ScreenerField["group"]; fields: ScreenerFieldId[] }[] = (
  ["Price & volume", "Valuation", "Quality & growth", "Technicals"] as ScreenerField["group"][]
).map((group) => ({
  group,
  fields: (Object.keys(SCREENER_FIELDS) as ScreenerFieldId[]).filter(
    (id) => SCREENER_FIELDS[id].group === group,
  ),
}));

/**
 * Build one row from a symbol's stored sessions and (optional) fundamentals.
 * Pure, and shared by the server read and any later export.
 */
export function buildScreenerRow(
  stock: Pick<Stock, "symbol" | "company_name" | "sector">,
  candles: Candle[],
  fundamentals: Fundamentals | null,
): ScreenerRow | null {
  const n = candles.length;
  if (n === 0) return null;
  const closes = candles.map((candle) => candle.close);
  const last = candles[n - 1];
  const prev = n > 1 ? candles[n - 2] : null;

  const window = candles.slice(-250);
  const high52w = window.reduce((value, candle) => Math.max(value, candle.high), -Infinity);
  const low52w = window.reduce((value, candle) => Math.min(value, candle.low), Infinity);

  const sma50 = lastValue(sma(closes, 50));
  const sma200 = lastValue(sma(closes, 200));
  const atrStudy = atr(candles, 14);
  const atr14 = lastValue(atrStudy.atr);
  const obvSeries = obv(candles);
  const recent = candles.slice(-20);
  const avgVolume = recent.length
    ? recent.reduce((sum, candle) => sum + (candle.volume || 0), 0) / recent.length
    : 0;
  const stTrend = lastValue(supertrend(candles).trend);

  return {
    symbol: stock.symbol,
    company: stock.company_name,
    sector: stock.sector,
    last: last.close,
    dayChangePct: prev && prev.close ? ((last.close - prev.close) / prev.close) * 100 : null,
    volume: last.volume,
    lastDate: last.trading_date,
    high52w: Number.isFinite(high52w) ? high52w : null,
    low52w: Number.isFinite(low52w) ? low52w : null,

    marketCap: fundamentals?.marketCap ?? null,
    trailingPe: fundamentals?.trailingPe ?? null,
    priceToBook: fundamentals?.priceToBook ?? null,
    returnOnEquity: fundamentals?.returnOnEquity ?? null,
    debtToEquity: fundamentals?.debtToEquity ?? null,
    profitMargin: fundamentals?.profitMargin ?? null,
    revenueGrowth: fundamentals?.revenueGrowth ?? null,
    dividendYield: fundamentals?.dividendYield ?? null,
    beta: fundamentals?.beta ?? null,

    sma20: lastValue(sma(closes, 20)),
    sma50,
    sma200,
    rsi14: lastValue(rsi(closes)),
    adx14: lastValue(adx(candles, 14).adx),
    macdHist: lastValue(macd(closes).histogram),
    atr14,
    atr14Pct: atr14 !== null && last.close ? (atr14 / last.close) * 100 : null,
    roc20: lastValue(roc(closes, 20)),
    obv20: n > 20 ? obvSeries[n - 1] - obvSeries[n - 21] : null,
    volumeRatio: avgVolume > 0 ? last.volume / avgVolume : null,
    rangePosition:
      high52w > low52w ? ((last.close - low52w) / (high52w - low52w)) * 100 : null,
    aboveSma50: sma50 === null ? null : last.close > sma50,
    aboveSma200: sma200 === null ? null : last.close > sma200,
    goldCross: sma50 === null || sma200 === null ? null : sma50 > sma200,
    supertrendLong: stTrend === 0 || stTrend === null ? null : stTrend === 1,
    sessions: n,
  };
}

export type ConditionOp = "gte" | "lte" | "is";

export interface Condition {
  field: ScreenerFieldId;
  op: ConditionOp;
  value: number;
}

export const OP_LABELS: Record<ConditionOp, string> = {
  gte: "≥",
  lte: "≤",
  is: "is",
};

/** Flags only take `is`; numbers only take ≥ / ≤. */
export function opsFor(field: ScreenerField): ConditionOp[] {
  return field.kind === "flag" ? ["is"] : ["gte", "lte"];
}

export interface ScreenSort {
  field: ScreenerFieldId | "symbol";
  dir: "asc" | "desc";
}

export interface Screen {
  search: string;
  sectors: string[];
  conditions: Condition[];
  sort: ScreenSort;
}

export interface ScreenResult {
  rows: ScreenerRow[];
  /** Rows dropped because the field has no value — reported, never counted as a fail. */
  unknown: { field: ScreenerFieldId; count: number }[];
  measured: number;
}

/**
 * Apply the screen. A condition on a field a symbol has no value for *excludes*
 * that symbol (an unknown is not a pass) but is counted in `unknown` so the board
 * can say "12 symbols have no P/E, so the P/E filter dropped them".
 */
export function applyScreen(rows: ScreenerRow[], screen: Screen): ScreenResult {
  const needle = screen.search.trim().toLowerCase();
  const sectorSet = new Set(screen.sectors);
  const unknown = new Map<ScreenerFieldId, number>();
  const measured: ScreenerRow[] = [];

  for (const row of rows) {
    if (sectorSet.size > 0 && !sectorSet.has(row.sector ?? "Unclassified")) continue;
    if (needle) {
      const hay = `${row.symbol} ${row.company} ${row.sector ?? ""}`.toLowerCase();
      if (!hay.includes(needle)) continue;
    }
    let pass = true;
    for (const condition of screen.conditions) {
      const value = SCREENER_FIELDS[condition.field].get(row);
      if (value === null) {
        unknown.set(condition.field, (unknown.get(condition.field) ?? 0) + 1);
        pass = false;
        break;
      }
      if (condition.op === "is" ? value !== condition.value : condition.op === "gte" ? value < condition.value : value > condition.value) {
        pass = false;
        break;
      }
    }
    if (pass) measured.push(row);
  }

  const { field, dir } = screen.sort;
  const sorted = [...measured].sort((a, b) => {
    if (field === "symbol") return dir === "asc" ? a.symbol.localeCompare(b.symbol) : b.symbol.localeCompare(a.symbol);
    const left = SCREENER_FIELDS[field].get(a);
    const right = SCREENER_FIELDS[field].get(b);
    // Rows with no value for the sort field always go last, either direction.
    if (left === null && right === null) return a.symbol.localeCompare(b.symbol);
    if (left === null) return 1;
    if (right === null) return -1;
    return dir === "asc" ? left - right : right - left;
  });

  return {
    rows: sorted,
    unknown: [...unknown.entries()].map(([f, count]) => ({ field: f, count })),
    measured: measured.length,
  };
}

/** Ready-made starting points. Each is a claim about the market, testable on the board. */
export const SCREEN_PRESETS: { name: string; note: string; screen: Omit<Screen, "sort"> & { sort?: ScreenSort } }[] = [
  {
    name: "Momentum leaders",
    note: "Rising prices, RSI above 60, and volume behind the move.",
    screen: {
      search: "",
      sectors: [],
      conditions: [
        { field: "rsi14", op: "gte", value: 60 },
        { field: "roc20", op: "gte", value: 5 },
        { field: "aboveSma50", op: "is", value: 1 },
        { field: "volumeRatio", op: "gte", value: 1.5 },
      ],
      sort: { field: "roc20", dir: "desc" },
    },
  },
  {
    name: "Quiet trend",
    note: "Long-term regime up, ADX confirming, ATR under 2.5% of price.",
    screen: {
      search: "",
      sectors: [],
      conditions: [
        { field: "goldCross", op: "is", value: 1 },
        { field: "adx14", op: "gte", value: 20 },
        { field: "atr14Pct", op: "lte", value: 2.5 },
      ],
      sort: { field: "adx14", dir: "desc" },
    },
  },
  {
    name: "Cheap and profitable",
    note: "P/E under 25 with RoE above 15% and gearing under 1 — fundamentals required.",
    screen: {
      search: "",
      sectors: [],
      conditions: [
        { field: "trailingPe", op: "lte", value: 25 },
        { field: "returnOnEquity", op: "gte", value: 15 },
        { field: "debtToEquity", op: "lte", value: 1 },
      ],
      sort: { field: "returnOnEquity", dir: "desc" },
    },
  },
  {
    name: "Near the highs",
    note: "Top 10% of the stored 52-week range with a real trend behind it.",
    screen: {
      search: "",
      sectors: [],
      conditions: [
        { field: "rangePosition", op: "gte", value: 90 },
        { field: "adx14", op: "gte", value: 20 },
      ],
      sort: { field: "rangePosition", dir: "desc" },
    },
  },
  {
    name: "Beaten down, still earning",
    note: "RSI under 35 on companies with a positive net margin.",
    screen: {
      search: "",
      sectors: [],
      conditions: [
        { field: "rsi14", op: "lte", value: 35 },
        { field: "profitMargin", op: "gte", value: 5 },
      ],
      sort: { field: "rsi14", dir: "asc" },
    },
  },
];

export const EMPTY_SCREEN: Screen = {
  search: "",
  sectors: [],
  conditions: [],
  sort: { field: "last", dir: "desc" },
};

/** Saved screens are browser state, like watchlists and chart layouts. */
export interface SavedScreen {
  id: string;
  name: string;
  screen: Screen;
  createdAt: string;
}

export function normaliseScreen(raw: unknown, fallback: Screen = EMPTY_SCREEN): Screen {
  if (typeof raw !== "object" || raw === null) return fallback;
  const value = raw as Record<string, unknown>;
  const conditions: Condition[] = [];
  if (Array.isArray(value.conditions)) {
    for (const item of value.conditions) {
      if (typeof item !== "object" || item === null) continue;
      const condition = item as Record<string, unknown>;
      const field = condition.field as ScreenerFieldId;
      if (!(field in SCREENER_FIELDS)) continue;
      const op = condition.op as ConditionOp;
      const number = typeof condition.value === "number" && Number.isFinite(condition.value) ? condition.value : null;
      if (!opsFor(SCREENER_FIELDS[field]).includes(op) || number === null) continue;
      conditions.push({ field, op, value: number });
      if (conditions.length >= 8) break;
    }
  }
  const sort = (typeof value.sort === "object" && value.sort !== null ? value.sort : {}) as Record<
    string,
    unknown
  >;
  const sortField = sort.field === "symbol" || sortFieldIsKnown(sort.field) ? (sort.field as ScreenSort["field"]) : fallback.sort.field;
  return {
    search: typeof value.search === "string" ? value.search.slice(0, 40) : "",
    sectors: Array.isArray(value.sectors)
      ? value.sectors.filter((sector): sector is string => typeof sector === "string").slice(0, 24)
      : [],
    conditions,
    sort: {
      field: sortField,
      dir: sort.dir === "asc" ? "asc" : "desc",
    },
  };
}

function sortFieldIsKnown(value: unknown): boolean {
  return typeof value === "string" && value in SCREENER_FIELDS;
}

/** URL-safe check for ?sort= — a typo falls back to the default sort. */
export function isSortField(value: unknown): value is ScreenerFieldId {
  return sortFieldIsKnown(value);
}

export function normaliseSaved(raw: unknown): SavedScreen[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedScreen[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const value = item as Record<string, unknown>;
    if (typeof value.id !== "string" || typeof value.name !== "string") continue;
    out.push({
      id: value.id,
      name: value.name.slice(0, 40),
      screen: normaliseScreen(value.screen),
      createdAt: typeof value.createdAt === "string" ? value.createdAt : "",
    });
    if (out.length >= 20) break;
  }
  return out;
}

/** CSV for the current result set, so a screen can leave the browser. */
export function toCsv(rows: ScreenerRow[], fields: ScreenerFieldId[]): string {
  const header = ["symbol", "company", "sector", ...fields.map((id) => id)];
  const lines = [header.join(",")];
  for (const row of rows) {
    const cells = [row.symbol, row.company, row.sector ?? "", ...fields.map((id) => {
      const value = SCREENER_FIELDS[id].get(row);
      return value === null ? "" : String(Math.round(value * 1e4) / 1e4);
    })];
    lines.push(cells.map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(","));
  }
  return lines.join("\n");
}
