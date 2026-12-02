import type { Candle, Holding, Position, Quote } from "@/lib/types";

/**
 * Portfolio maths over the local CSV snapshot. Prices are the pipeline's last
 * daily close (not live), so every P&L figure is labelled "at last close".
 */
export function buildPositions(holdings: Holding[], quotes: Map<string, Quote>): Position[] {
  let totalValue = 0;
  const positions: Position[] = holdings.map((holding) => {
    const quote = quotes.get(holding.symbol.toUpperCase()) ?? null;
    const last = quote ? quote.last : null;
    const prev = quote ? quote.prev : null;
    const value = last == null ? null : last * holding.quantity;
    const invested = holding.avgPrice * holding.quantity;
    if (value != null) totalValue += value;
    return {
      holding,
      quote,
      last,
      invested,
      value,
      pnl: value == null ? null : value - invested,
      pnlPct: value == null || invested === 0 ? null : ((value - invested) / invested) * 100,
      dayPnl: value == null || prev == null ? null : (last! - prev) * holding.quantity,
      weight: 0,
    };
  });

  for (const position of positions) {
    position.weight = position.value == null || totalValue === 0 ? 0 : (position.value / totalValue) * 100;
  }
  return positions.sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
}

export interface PortfolioTotals {
  /** Cost of every line in the book, priced or not. */
  invested: number;
  /** Cost of the lines that actually have a mark. P&L percentages use this. */
  pricedInvested: number;
  value: number;
  pnl: number;
  pnlPct: number | null;
  dayPnl: number;
  dayPnlPct: number | null;
  unpriced: number;
  unpricedInvested: number;
}

/**
 * Book totals. A line with no row in data/prices has no mark, so it is left out of
 * P&L entirely — counting its cost as a loss (the old behaviour) turned a missing
 * fetch into a -100% holding.
 */
export function portfolioTotals(positions: Position[]): PortfolioTotals {
  const invested = positions.reduce((sum, p) => sum + p.invested, 0);
  const value = positions.reduce((sum, p) => sum + (p.value ?? 0), 0);
  const priced = positions.filter((p) => p.value != null);
  const pricedInvested = priced.reduce((sum, p) => sum + p.invested, 0);
  const prevValue = positions.reduce(
    (sum, p) => sum + (p.quote && p.quote.prev != null ? p.quote.prev * p.holding.quantity : p.value ?? 0),
    0,
  );
  const pnl = value - pricedInvested;
  const dayPnl = prevValue ? value - prevValue : 0;
  return {
    invested,
    pricedInvested,
    value,
    pnl,
    pnlPct: pricedInvested ? (pnl / pricedInvested) * 100 : null,
    dayPnl,
    dayPnlPct: prevValue ? (dayPnl / prevValue) * 100 : null,
    unpriced: positions.length - priced.length,
    unpricedInvested: invested - pricedInvested,
  };
}

/** Concentration check for the dashboard: top holding share of the book. */
export function topWeight(positions: Position[]): number {
  return positions.length ? Math.max(...positions.map((p) => p.weight)) : 0;
}

export function sectorExposure(positions: Position[]): { sector: string; weight: number; value: number }[] {
  const bySector = new Map<string, number>();
  for (const position of positions) {
    const sector = position.quote?.sector ?? "Unclassified";
    bySector.set(sector, (bySector.get(sector) ?? 0) + (position.value ?? 0));
  }
  const total = [...bySector.values()].reduce((sum, v) => sum + v, 0) || 1;
  return [...bySector.entries()]
    .map(([sector, value]) => ({ sector, value, weight: (value / total) * 100 }))
    .sort((a, b) => b.value - a.value);
}

/* ---------------------------------------------------------------------------
 * Risk analytics — the part of a portfolio dashboard that is not a table of
 * marks. Everything here is measured over *stored* sessions from
 * /api/candles (data/prices/*.csv, written by jobs.update_prices). Nothing is
 * simulated, annualised from thin air, or forward-filled beyond MAX_CARRIED_SESSIONS.
 * ------------------------------------------------------------------------- */

/** Session counts the analytics can be run over; /api/candles caps at 1600. */
export const ANALYSIS_WINDOWS: { days: number; short: string; label: string }[] = [
  { days: 90, short: "90d", label: "90 sessions" },
  { days: 180, short: "180d", label: "180 sessions" },
  { days: 365, short: "1Y", label: "1 year" },
  { days: 750, short: "3Y", label: "750 sessions" },
];
export const DEFAULT_ANALYSIS_DAYS = 365;

/** Trading sessions a year, for annualising. A convention, not a measurement. */
export const TRADING_SESSIONS_PER_YEAR = 252;

/** Sharpe is meaningless without a risk-free rate and this store has none
 * (no data/indices.csv, no RBI policy feed), so the number is an assumption the
 * UI has to state out loud. */
export const RISK_FREE_PCT = 6.5;

/** How many sessions a mark may be carried before the line drops out of the
 * book instead of being held flat. A stale price held flat prints fake calm. */
export const MAX_CARRIED_SESSIONS = 3;

/** Below this many like-for-like sessions, annualised figures are not reported. */
export const MIN_RISK_SESSIONS = 20;

/** The correlation grid is O(n²); the heaviest lines are the useful ones. */
export const CORRELATION_SYMBOLS = 10;
export const MIN_CORRELATION_SESSIONS = 20;

export interface PortfolioPoint {
  date: string;
  /** Mark-to-market of the lines priced on this session. */
  value: number;
  /** Cost basis of exactly those lines. */
  invested: number;
  pnl: number;
  pnlPct: number | null;
  /** Like-for-like change vs the previous session, null when the composition moved. */
  retPct: number | null;
  priced: number;
  carried: number;
  absent: number;
}

export interface PortfolioSeries {
  points: PortfolioPoint[];
  /** Lines with at least one stored close in the window. */
  measured: string[];
  /** Lines with no stored close at all — skipped, never assumed flat. */
  unpriced: string[];
  /** Sessions where the priced set changed, so no return is claimed. */
  compositionBreaks: number;
  /** Sessions that used at least one carried (older) price. */
  stalePoints: number;
  from: string | null;
  to: string | null;
}

/**
 * Daily book value over stored sessions.
 *
 * Each symbol brings its own session dates, so the series walks the union of them.
 * A line is priced (real close that day), carried (its last close, aged at most
 * MAX_CARRIED_SESSIONS) or absent (nothing usable). Value changes are only called a
 * return when the same set of lines is priced on both sides — otherwise a line
 * entering the window would look like the book doubling.
 */
export function buildPortfolioSeries(
  holdings: Holding[],
  history: Map<string, Candle[]>,
  options: { days?: number } = {},
): PortfolioSeries {
  const days = Math.max(2, Math.floor(options.days ?? DEFAULT_ANALYSIS_DAYS));
  const lines = holdings.filter(
    (holding) => holding.quantity > 0 && Number.isFinite(holding.avgPrice) && holding.avgPrice >= 0,
  );

  const marks = new Map<string, Map<string, number>>();
  const measured: string[] = [];
  const unpriced: string[] = [];
  for (const holding of lines) {
    const symbol = holding.symbol.toUpperCase();
    const candles = history.get(symbol) ?? [];
    const byDate = new Map<string, number>();
    for (const candle of candles.slice(Math.max(0, candles.length - days))) {
      if (Number.isFinite(candle.close) && candle.close > 0) byDate.set(candle.trading_date, candle.close);
    }
    if (byDate.size === 0) {
      if (!unpriced.includes(symbol)) unpriced.push(symbol);
      continue;
    }
    marks.set(symbol, byDate);
    if (!measured.includes(symbol)) measured.push(symbol);
  }

  const dates = new Set<string>();
  for (const byDate of marks.values()) for (const date of byDate.keys()) dates.add(date);
  const sessions = [...dates].sort().slice(-days);

  const carriedPrice = new Map<string, { price: number; age: number }>();
  const points: PortfolioPoint[] = [];
  let compositionBreaks = 0;
  let stalePoints = 0;
  let previous: PortfolioPoint | null = null;
  let previousSet = "";

  for (const date of sessions) {
    let value = 0;
    let invested = 0;
    let priced = 0;
    let carried = 0;
    const present: string[] = [];
    for (const holding of lines) {
      const symbol = holding.symbol.toUpperCase();
      const byDate = marks.get(symbol);
      if (!byDate) continue; // never priced in this window
      const close = byDate.get(date);
      let price: number | null = null;
      if (close !== undefined) {
        carriedPrice.set(symbol, { price: close, age: 0 });
        priced += 1;
        price = close;
      } else {
        const held = carriedPrice.get(symbol);
        if (held && held.age < MAX_CARRIED_SESSIONS) {
          held.age += 1;
          carried += 1;
          price = held.price;
        }
      }
      if (price !== null) {
        value += price * holding.quantity;
        invested += holding.avgPrice * holding.quantity;
        present.push(symbol);
      }
    }

    const setKey = present.join("|");
    const likeForLike = previous !== null && previousSet === setKey && previous.value > 0 && invested > 0;
    if (previous !== null && !likeForLike) compositionBreaks += 1;
    if (carried > 0) stalePoints += 1;
    const pnl = value - invested;
    points.push({
      date,
      value,
      invested,
      pnl,
      pnlPct: invested > 0 ? (pnl / invested) * 100 : null,
      retPct: likeForLike ? (value / previous!.value - 1) * 100 : null,
      priced,
      carried,
      absent: lines.length - present.length,
    });
    previous = points[points.length - 1];
    previousSet = setKey;
  }

  return {
    points,
    measured,
    unpriced,
    compositionBreaks,
    stalePoints,
    from: points.length ? points[0].date : null,
    to: points.length ? points[points.length - 1].date : null,
  };
}

/**
 * The book indexed to 100 on the first session and compounded through the
 * like-for-like returns only. Levels are continuous; the dates are the sessions
 * that actually moved, which is why composition breaks simply do not appear.
 */
export interface IndexPoint {
  date: string;
  level: number;
}

export function wealthIndex(series: PortfolioSeries): IndexPoint[] {
  const out: IndexPoint[] = [];
  let level = 100;
  for (const point of series.points) {
    if (point.retPct === null) {
      if (out.length === 0) out.push({ date: point.date, level });
      continue;
    }
    level *= 1 + point.retPct / 100;
    out.push({ date: point.date, level });
  }
  return out;
}

export interface SessionMove {
  date: string;
  retPct: number;
}

export interface PortfolioRisk {
  /** Like-for-like sessions behind every number below. */
  sessions: number;
  totalReturnPct: number | null;
  annualisedReturnPct: number | null;
  annualisedVolPct: number | null;
  sharpe: number | null;
  maxDrawdownPct: number | null;
  peakDate: string | null;
  troughDate: string | null;
  recoverDate: string | null;
  best: SessionMove | null;
  worst: SessionMove | null;
  /** Historical 5th percentile of session returns — a loss shown as a negative. */
  var95Pct: number | null;
  winRatePct: number | null;
  breaks: number;
  stalePoints: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  if (sorted.length === 1) return sorted[0];
  const position = (sorted.length - 1) * p;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

/** Volatility, drawdown and tail loss from the measured returns — no model, no forecast. */
export function portfolioRisk(series: PortfolioSeries, riskFreePct = RISK_FREE_PCT): PortfolioRisk {
  const returns: SessionMove[] = [];
  for (const point of series.points) {
    if (point.retPct !== null) returns.push({ date: point.date, retPct: point.retPct });
  }
  const n = returns.length;
  const empty: PortfolioRisk = {
    sessions: n,
    totalReturnPct: null,
    annualisedReturnPct: null,
    annualisedVolPct: null,
    sharpe: null,
    maxDrawdownPct: null,
    peakDate: null,
    troughDate: null,
    recoverDate: null,
    best: null,
    worst: null,
    var95Pct: null,
    winRatePct: null,
    breaks: series.compositionBreaks,
    stalePoints: series.stalePoints,
  };
  if (n === 0) return empty;

  const mean = returns.reduce((sum, r) => sum + r.retPct, 0) / n;
  const variance = n > 1 ? returns.reduce((sum, r) => sum + (r.retPct - mean) ** 2, 0) / (n - 1) : 0;
  const vol = Math.sqrt(variance);
  const annualisedVol = vol * Math.sqrt(TRADING_SESSIONS_PER_YEAR);

  let product = 1;
  for (const move of returns) product *= 1 + move.retPct / 100;
  const totalReturn = (product - 1) * 100;
  const annualisedReturn =
    n >= MIN_RISK_SESSIONS && product > 0
      ? (product ** (TRADING_SESSIONS_PER_YEAR / n) - 1) * 100
      : null;
  const sharpe =
    annualisedReturn !== null && annualisedVol > 0
      ? (annualisedReturn - riskFreePct) / annualisedVol
      : null;

  let best: SessionMove | null = null;
  let worst: SessionMove | null = null;
  for (const move of returns) {
    if (best === null || move.retPct > best.retPct) best = move;
    if (worst === null || move.retPct < worst.retPct) worst = move;
  }

  const index = wealthIndex(series);
  let peak = Number.NEGATIVE_INFINITY;
  let peakDate: string | null = null;
  let maxDown = 0;
  let downPeakDate: string | null = null;
  let downTroughDate: string | null = null;
  let downTroughIndex = -1;
  let downPeakLevel = 0;
  index.forEach((point, position) => {
    if (point.level > peak) {
      peak = point.level;
      peakDate = point.date;
    }
    const drop = peak > 0 ? (point.level / peak - 1) * 100 : 0;
    if (drop < maxDown) {
      maxDown = drop;
      downPeakDate = peakDate;
      downPeakLevel = peak;
      downTroughDate = point.date;
      downTroughIndex = position;
    }
  });
  let recoverDate: string | null = null;
  if (downTroughIndex >= 0) {
    for (let position = downTroughIndex + 1; position < index.length; position += 1) {
      if (index[position].level >= downPeakLevel) {
        recoverDate = index[position].date;
        break;
      }
    }
  }

  const sorted = returns.map((r) => r.retPct).sort((a, b) => a - b);
  const ups = returns.filter((r) => r.retPct > 0).length;
  return {
    sessions: n,
    totalReturnPct: totalReturn,
    annualisedReturnPct: annualisedReturn,
    annualisedVolPct: annualisedVol,
    sharpe,
    maxDrawdownPct: maxDown,
    peakDate: downPeakDate,
    troughDate: downTroughDate,
    recoverDate,
    best,
    worst,
    var95Pct: n >= 5 ? percentile(sorted, 0.05) : null,
    winRatePct: (ups / n) * 100,
    breaks: series.compositionBreaks,
    stalePoints: series.stalePoints,
  };
}

export interface HoldingContribution {
  symbol: string;
  invested: number;
  value: number | null;
  pnl: number | null;
  /** This line's P&L as a share of the priced book's cost. The parts sum to the book's pnlPct. */
  contributionPct: number | null;
  weight: number;
  /** First stored close → last stored close inside the window. */
  windowReturnPct: number | null;
  sessions: number;
  lastDate: string | null;
}

/**
 * Decomposition of the book's P&L %. Costs are split across lines so a small line
 * cannot look important just because it doubled.
 */
export function holdingContributions(
  positions: Position[],
  history: Map<string, Candle[]>,
  days = DEFAULT_ANALYSIS_DAYS,
): HoldingContribution[] {
  const pricedInvested = positions.reduce((sum, p) => sum + (p.value == null ? 0 : p.invested), 0);
  return positions.map((position) => {
    const symbol = position.holding.symbol.toUpperCase();
    const stored = history.get(symbol) ?? [];
    const closes = stored
      .slice(Math.max(0, stored.length - days))
      .filter((candle) => Number.isFinite(candle.close) && candle.close > 0);
    const first = closes.length ? closes[0].close : null;
    const last = closes.length ? closes[closes.length - 1].close : null;
    return {
      symbol,
      invested: position.invested,
      value: position.value,
      pnl: position.pnl,
      contributionPct:
        position.pnl === null || pricedInvested === 0 ? null : (position.pnl / pricedInvested) * 100,
      weight: position.weight,
      windowReturnPct: first === null || last === null || first === 0 ? null : (last / first - 1) * 100,
      sessions: closes.length,
      lastDate: closes.length ? closes[closes.length - 1].trading_date : null,
    };
  });
}

/**
 * 1 / Σ wᵢ² — how many equally-sized lines this book is really worth. A 40/60
 * two-line book scores 1.95, not 2, and a concentrated one collapses toward 1.
 */
export function effectivePositions(positions: Position[]): number {
  const priced = positions.filter((p) => p.value != null);
  const total = priced.reduce((sum, p) => sum + (p.value ?? 0), 0);
  if (total <= 0) return 0;
  const herfindahl = priced.reduce((sum, p) => sum + (p.value! / total) ** 2, 0);
  return herfindahl > 0 ? 1 / herfindahl : 0;
}

export interface CorrelationPair {
  a: string;
  b: string;
  r: number | null;
  observations: number;
}

export interface CorrelationReport {
  symbols: string[];
  matrix: (number | null)[][];
  observations: number[][];
  /** Measurable pairs, strongest relationship first. */
  pairs: CorrelationPair[];
  average: number | null;
  usable: number;
  skipped: number;
  /** Heaviest lines were kept; these are left out of the grid. */
  capped: string[];
  minObservations: number;
}

function pearson(x: number[], y: number[]): number | null {
  const n = x.length;
  if (n < 2) return null;
  const meanX = x.reduce((sum, v) => sum + v, 0) / n;
  const meanY = y.reduce((sum, v) => sum + v, 0) / n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let index = 0; index < n; index += 1) {
    const dx = x[index] - meanX;
    const dy = y[index] - meanY;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  if (sxx <= 0 || syy <= 0) return null; // one side never moved — correlation is undefined
  return Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)));
}

/**
 * Close-over-close correlation between the heaviest lines, measured only on the
 * dates both symbols actually traded. A missing session is dropped from the pair,
 * never carried — carrying would invent an agreed zero return.
 */
export function correlationReport(
  entries: { symbol: string; candles: Candle[] }[],
  options: { maxSymbols?: number; minObservations?: number } = {},
): CorrelationReport {
  const maxSymbols = options.maxSymbols ?? CORRELATION_SYMBOLS;
  const minObservations = options.minObservations ?? MIN_CORRELATION_SESSIONS;
  const kept = entries.slice(0, maxSymbols);
  const capped = entries.slice(maxSymbols).map((entry) => entry.symbol);

  const closes = kept.map((entry) => {
    const byDate = new Map<string, number>();
    for (const candle of entry.candles) {
      if (Number.isFinite(candle.close) && candle.close > 0) byDate.set(candle.trading_date, candle.close);
    }
    return { symbol: entry.symbol, byDate };
  });

  const matrix: (number | null)[][] = [];
  const observations: number[][] = [];
  const pairs: CorrelationPair[] = [];
  let usable = 0;
  let skipped = 0;

  for (let i = 0; i < closes.length; i += 1) {
    matrix.push([]);
    observations.push([]);
  }

  for (let i = 0; i < closes.length; i += 1) {
    for (let j = 0; j < closes.length; j += 1) {
      if (i === j) {
        matrix[i][j] = 1;
        observations[i][j] = closes[i].byDate.size;
        continue;
      }
      const shared = [...closes[i].byDate.keys()].filter((date) => closes[j].byDate.has(date)).sort();
      const x: number[] = [];
      const y: number[] = [];
      for (let k = 1; k < shared.length; k += 1) {
        const a0 = closes[i].byDate.get(shared[k - 1])!;
        const a1 = closes[i].byDate.get(shared[k])!;
        const b0 = closes[j].byDate.get(shared[k - 1])!;
        const b1 = closes[j].byDate.get(shared[k])!;
        if (a0 <= 0 || b0 <= 0) continue;
        x.push(a1 / a0 - 1);
        y.push(b1 / b0 - 1);
      }
      const r = x.length >= minObservations ? pearson(x, y) : null;
      matrix[i][j] = r;
      observations[i][j] = x.length;
      if (r === null) {
        if (i < j) skipped += 1;
      } else if (i < j) {
        usable += 1;
        pairs.push({ a: closes[i].symbol, b: closes[j].symbol, r, observations: x.length });
      }
    }
  }

  pairs.sort((left, right) => Math.abs(right.r!) - Math.abs(left.r!));
  const average = pairs.length ? pairs.reduce((sum, pair) => sum + pair.r!, 0) / pairs.length : null;
  return {
    symbols: closes.map((entry) => entry.symbol),
    matrix,
    observations,
    pairs,
    average,
    usable,
    skipped,
    capped,
    minObservations,
  };
}
