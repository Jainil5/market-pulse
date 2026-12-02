/**
 * Independent check of the portfolio analytics in lib/portfolio.ts.
 *
 *   node --experimental-strip-types scripts/check-portfolio.mjs
 *
 * A risk panel is read as fact, so every figure below is pinned to an answer
 * worked out by hand rather than echoed from the library:
 *
 *  - book value per session is multiplied out from the closes in the fixture;
 *  - a session where the priced set changed is *not* a return, and the count of
 *    those sessions is asserted, because a line entering the window would
 *    otherwise look like the book doubling;
 *  - a stale mark is carried for at most MAX_CARRIED_SESSIONS and then drops out,
 *    which is what keeps an unpriced holding from printing fake calm;
 *  - volatility, Sharpe, drawdown, VaR and win rate are recomputed from the
 *    fixture's own returns with the textbook formulas;
 *  - the P&L contributions must sum, to the float, to the book's P&L percent;
 *  - correlation is Pearson on close-over-close returns over shared sessions, so
 *    r = 1 for a duplicated line, r = -1 for its mirror, undefined for a flat one;
 *  - then the same functions run against real data/prices rows.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import process from "node:process";

register("./alias-loader.mjs", import.meta.url);

const {
  ANALYSIS_WINDOWS,
  CORRELATION_SYMBOLS,
  MAX_CARRIED_SESSIONS,
  MIN_CORRELATION_SESSIONS,
  MIN_RISK_SESSIONS,
  RISK_FREE_PCT,
  TRADING_SESSIONS_PER_YEAR,
  buildPortfolioSeries,
  buildPositions,
  correlationReport,
  effectivePositions,
  holdingContributions,
  portfolioRisk,
  portfolioTotals,
  wealthIndex,
} = await import("../lib/portfolio.ts");

const DATA_DIR = process.env.MARKETPULSE_DATA_DIR ?? path.resolve(process.cwd(), "..", "data");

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

function near(actual, expected, tolerance = 1e-9) {
  return typeof actual === "number" && Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
}

/** ISO session labels that sort correctly. */
function day(index) {
  const start = Date.UTC(2026, 0, 1);
  return new Date(start + index * 86_400_000).toISOString().slice(0, 10);
}

function candles(closes, startOffset = 0) {
  return closes.map((close, index) => ({
    trading_date: day(startOffset + index),
    open: close,
    high: close,
    low: close,
    close,
    volume: 1000,
  }));
}

function holding(symbol, quantity, avgPrice) {
  return { symbol, quantity, avgPrice };
}

function quote(overrides) {
  return {
    symbol: "TEST",
    stockId: 1,
    company: "Test Ltd",
    sector: "Testing",
    last: 100,
    prev: 100,
    dayChangePct: 0,
    weekChangePct: 0,
    volume: 1000,
    avgVolume20: 1000,
    lastDate: day(0),
    high52w: 100,
    low52w: 100,
    series: [],
    ...overrides,
  };
}

/* ---------------------------------------------------------------------------
 * Totals: an unpriced line is excluded, not written off
 * ------------------------------------------------------------------------- */

{
  const positions = buildPositions(
    [holding("ALPHA", 10, 100), holding("BETA", 5, 200), holding("GHOST", 8, 50)],
    new Map([
      ["ALPHA", quote({ symbol: "ALPHA", last: 120, prev: 110 })],
      ["BETA", quote({ symbol: "BETA", last: 180, prev: 190 })],
    ]),
  );
  const totals = portfolioTotals(positions);
  assert(totals.invested === 1000 + 1000 + 400, "invested counts every line", String(totals.invested));
  assert(totals.pricedInvested === 2000, "priced cost excludes the unpriced line", String(totals.pricedInvested));
  assert(totals.unpricedInvested === 400, "the excluded money is named", String(totals.unpricedInvested));
  assert(totals.value === 1200 + 900, "value is the sum of marks", String(totals.value));
  // 2100 vs 2000 of priced cost: +100, i.e. +5%. The old code said -300 / -15%.
  assert(totals.pnl === 100, "P&L is measured on priced lines only", String(totals.pnl));
  assert(near(totals.pnlPct, 5), "P&L % divides by priced cost", String(totals.pnlPct));
  assert(totals.unpriced === 1, "one line reported unpriced", String(totals.unpriced));
  // Day P&L: ALPHA +10*10, BETA 5*(-10) = +50 against a previous value of 2050.
  assert(totals.dayPnl === 50, "day P&L is close over close", String(totals.dayPnl));
  assert(near(totals.dayPnlPct, 50 / 2050 * 100), "day P&L % divides by the previous value", String(totals.dayPnlPct));

  const all = portfolioTotals(buildPositions([holding("GHOST", 8, 50)], new Map()));
  assert(all.pnl === 0 && all.pnlPct === null, "a wholly unpriced book reports no P&L rather than a total loss");
}

/* ---------------------------------------------------------------------------
 * buildPortfolioSeries: value, composition breaks, carrying
 * ------------------------------------------------------------------------- */

{
  const history = new Map([
    ["A", candles([100, 110, 99, 108.9])],
    ["B", candles([200, 200, 220, 220])],
  ]);
  const holdings = [holding("A", 10, 100), holding("B", 5, 200)];
  const series = buildPortfolioSeries(holdings, history);
  assert(series.points.length === 4, "one point per stored session", String(series.points.length));
  assert(series.from === day(0) && series.to === day(3), "window spans the fixture");
  assert(series.measured.join(",") === "A,B", "both lines measured", series.measured.join(","));
  assert(series.unpriced.length === 0, "nothing unpriced");
  assert(series.compositionBreaks === 0, "the priced set never changed");
  assert(series.stalePoints === 0, "no carried prices");

  const values = series.points.map((point) => point.value);
  assert(
    values.map((v) => Math.round(v * 100) / 100).join(",") === "2000,2100,2090,2189",
    "book value multiplied out from the closes",
    values.join(","),
  );
  assert(series.points.every((point) => point.invested === 2000), "cost basis is constant while the book is");
  assert(series.points[0].retPct === null, "the first session has no previous value");
  assert(near(series.points[1].retPct, 5), "session 2 is +5%", String(series.points[1].retPct));
  assert(near(series.points[2].retPct, (2090 / 2100 - 1) * 100), "session 3 is -0.476190%");
  assert(near(series.points[3].retPct, (2189 / 2090 - 1) * 100), "session 4 is +4.736842%");
  assert(near(series.points[2].pnlPct, (2090 / 2000 - 1) * 100), "pnlPct is vs cost, not vs yesterday");
  assert(series.points.every((point) => point.priced === 2 && point.carried === 0 && point.absent === 0), "every line priced");
}

{
  // B has no rows before session 3: the book grows by a whole position that day.
  const history = new Map([
    ["A", candles([100, 110, 121, 133.1, 146.41])],
    ["B", candles([200, 200, 200], 2)],
  ]);
  const series = buildPortfolioSeries([holding("A", 10, 100), holding("B", 5, 200)], history);
  assert(series.points.length === 5, "sessions are the union of both symbols", String(series.points.length));
  assert(series.points[0].absent === 1 && series.points[0].priced === 1, "B absent on day 1");
  assert(series.points[1].retPct !== null, "A alone still gives a like-for-like return");
  assert(series.points[2].retPct === null, "the session B joins is not a return");
  assert(series.compositionBreaks === 1, "one break counted", String(series.compositionBreaks));
  assert(near(series.points[2].value, 1210 + 1000), "value includes B from the session it is priced");
  assert(series.points[3].retPct !== null, "the next session is like-for-like again");
  assert(near(series.points[3].retPct, (1331 + 1000) / (1210 + 1000) * 100 - 100), "return measured on the shared set");
}

{
  // B stops being priced: carried for MAX_CARRIED_SESSIONS, then dropped.
  const aCloses = [100, 100, 100, 100, 100, 100, 100, 100];
  const history = new Map([
    ["A", candles(aCloses)],
    ["B", candles([200, 200])],
  ]);
  const series = buildPortfolioSeries([holding("A", 10, 100), holding("B", 5, 200)], history);
  const carried = series.points.filter((point) => point.carried > 0).map((point) => point.date);
  assert(carried.length === MAX_CARRIED_SESSIONS, "a stale mark is carried exactly 3 sessions", carried.join(","));
  assert(carried.join(",") === [day(2), day(3), day(4)].join(","), "carried on sessions 3, 4 and 5", carried.join(","));
  assert(series.points[3].value === 1000 + 1000, "a carried price holds its last value, so it adds no return");
  assert(near(series.points[3].retPct, 0), "A is flat too, so the book is flat", String(series.points[3].retPct));
  assert(series.points[5].priced === 1 && series.points[5].absent === 1, "on session 6 B is gone, not flat");
  assert(series.points[5].retPct === null, "dropping a line is a composition break, not a 1000 rupee loss");
  assert(series.compositionBreaks === 1, "one break when B leaves", String(series.compositionBreaks));
  assert(series.stalePoints === MAX_CARRIED_SESSIONS, "stale sessions reported", String(series.stalePoints));
  assert(series.points[5].value === 1000, "value only counts priced-and-carried lines", String(series.points[5].value));
}

{
  const history = new Map([["X", []], ["Y", candles([100, 101])]]);
  const series = buildPortfolioSeries([holding("X", 5, 100), holding("Y", 5, 100)], history);
  assert(series.measured.join(",") === "Y", "the line with no rows is not measured");
  assert(series.unpriced.join(",") === "X", "and is named as unpriced", series.unpriced.join(","));
  assert(series.points.every((point) => point.absent === 1), "X never enters the value");
  assert(series.points[0].priced === 1 && series.points[0].carried === 0, "Y priced on its own sessions");

  const empty = buildPortfolioSeries([holding("X", 5, 100)], history);
  assert(empty.points.length === 0 && empty.from === null && empty.to === null, "a book with no prices has no series");

  const junk = buildPortfolioSeries(
    [holding("J", 0, 100), holding("K", 5, Number.NaN), holding("Y", 5, 100)],
    history,
  );
  assert(junk.measured.join(",") === "Y", "a line with no quantity or no cost cannot be valued", junk.measured.join(","));
}

{
  const history = new Map([["A", candles([100, 101, 102, 103, 104, 105, 106, 107, 108, 109])]]);
  const series = buildPortfolioSeries([holding("A", 10, 100)], history, { days: 3 });
  assert(series.points.length === 3, "the window is trimmed to the sessions asked for", String(series.points.length));
  assert(series.from === day(7) && series.to === day(9), "trimmed window keeps the newest sessions");
  assert(series.points[0].retPct === null, "the trimmed first session has no previous value in the window");

  const huge = buildPortfolioSeries([holding("A", 10, 100)], history, { days: 9999 });
  assert(huge.points.length === 10, "a window longer than the store does not invent sessions");
  const tiny = buildPortfolioSeries([holding("A", 10, 100)], history, { days: 0 });
  assert(tiny.points.length >= 2, "a zero window falls back to the minimum", String(tiny.points.length));
}

/* ---------------------------------------------------------------------------
 * wealthIndex and portfolioRisk
 * ------------------------------------------------------------------------- */

{
  const history = new Map([
    ["A", candles([100, 110, 99, 108.9])],
    ["B", candles([200, 200, 220, 220])],
  ]);
  const series = buildPortfolioSeries([holding("A", 10, 100), holding("B", 5, 200)], history);
  const index = wealthIndex(series);
  assert(index.length === 4, "index keeps every session here");
  assert(
    index.map((point) => point.level.toFixed(4)).join(",") === "100.0000,105.0000,104.5000,109.4500",
    "index is the value line compounded from 100",
    index.map((point) => point.level.toFixed(4)).join(","),
  );

  const risk = portfolioRisk(series);
  assert(risk.sessions === 3, "three like-for-like returns", String(risk.sessions));
  assert(near(risk.totalReturnPct, 9.45, 1e-6), "total return is 2189/2000 - 1", String(risk.totalReturnPct));
  assert(risk.annualisedReturnPct === null, `annualising needs ${MIN_RISK_SESSIONS} sessions`);
  assert(risk.sharpe === null, "no Sharpe on a thin sample");
  assert(risk.var95Pct === null, "a 5% percentile needs at least 5 sessions");
  assert(near(risk.maxDrawdownPct, (104.5 / 105 - 1) * 100), "drawdown is the worst fall from the running peak");
  assert(risk.peakDate === day(1) && risk.troughDate === day(2), "drawdown dates point at the fixture", `${risk.peakDate}→${risk.troughDate}`);
  assert(risk.recoverDate === day(3), "recovery is the first session back at the peak", String(risk.recoverDate));
  assert(risk.best.date === day(1) && near(risk.best.retPct, 5), "the +5% session is the best one", `${risk.best.date} ${risk.best.retPct}`);
  assert(risk.worst.date === day(2) && near(risk.worst.retPct, (2090 / 2100 - 1) * 100), "worst session named");
  assert(near(risk.winRatePct, (2 / 3) * 100), "two of three sessions up", String(risk.winRatePct));

  const thin = portfolioRisk(buildPortfolioSeries([holding("A", 10, 100)], new Map([["A", candles([100])]])));
  assert(thin.sessions === 0 && thin.totalReturnPct === null, "a single session yields no risk numbers");
  assert(thin.maxDrawdownPct === null, "and no drawdown claim");
}

{
  // Twenty sessions alternating +1% then -0.5%: every statistic has a closed form.
  const closes = [100];
  for (let i = 0; i < 20; i += 1) closes.push(closes[closes.length - 1] * (i % 2 === 0 ? 1.01 : 0.995));
  const series = buildPortfolioSeries([holding("A", 10, 90)], new Map([["A", candles(closes)]]));
  const risk = portfolioRisk(series);
  const returns = [];
  for (let i = 0; i < 20; i += 1) returns.push(i % 2 === 0 ? 1 : -0.5);

  assert(risk.sessions === 20, "twenty like-for-like sessions", String(risk.sessions));
  assert(risk.breaks === 0 && risk.stalePoints === 0, "clean series, no skips");

  const mean = returns.reduce((sum, r) => sum + r, 0) / returns.length;
  assert(near(mean, 0.25), "fixture mean is 0.25%");
  const variance = returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (returns.length - 1);
  const annualisedVol = Math.sqrt(variance) * Math.sqrt(TRADING_SESSIONS_PER_YEAR);
  assert(near(risk.annualisedVolPct, annualisedVol, 1e-9), "annualised vol = sample sd × √252", String(risk.annualisedVolPct));

  const product = returns.reduce((acc, r) => acc * (1 + r / 100), 1);
  assert(near(risk.totalReturnPct, (product - 1) * 100, 1e-7), "total return compounds the fixture", String(risk.totalReturnPct));
  const annualisedReturn = (product ** (TRADING_SESSIONS_PER_YEAR / returns.length) - 1) * 100;
  assert(near(risk.annualisedReturnPct, annualisedReturn, 1e-7), "CAGR uses 252 sessions a year", String(risk.annualisedReturnPct));
  assert(near(risk.sharpe, (annualisedReturn - RISK_FREE_PCT) / annualisedVol, 1e-7), "Sharpe vs the stated risk-free assumption", String(risk.sharpe));
  assert(near(risk.winRatePct, 50), "half the sessions up", String(risk.winRatePct));
  assert(near(risk.var95Pct, -0.5, 1e-9), "5th percentile sits inside the ten -0.5% sessions", String(risk.var95Pct));
  assert(near(risk.maxDrawdownPct, -0.5, 1e-9), "the deepest fall is one -0.5% session", String(risk.maxDrawdownPct));
  assert(risk.recoverDate !== null, "the book recovers its peak the next session");
  assert(near(risk.best.retPct, 1, 1e-6) && near(risk.worst.retPct, -0.5, 1e-6), "best and worst are the fixture's own moves");

  // A different risk-free rate must move Sharpe, exactly by the arithmetic.
  const alt = portfolioRisk(series, 0);
  assert(near(alt.sharpe, (annualisedReturn - 0) / annualisedVol, 1e-7), "Sharpe is rf-dependent, and says so");
}

{
  // A flat tape: no dispersion, so volatility is zero and Sharpe is undefined.
  const series = buildPortfolioSeries([holding("A", 10, 100)], new Map([["A", candles(new Array(21).fill(100))]]));
  const risk = portfolioRisk(series);
  assert(risk.sessions === 20, "twenty flat sessions");
  assert(risk.annualisedVolPct === 0, "flat prices have zero volatility", String(risk.annualisedVolPct));
  assert(risk.sharpe === null, "zero volatility gives no Sharpe rather than infinity");
  assert(risk.totalReturnPct === 0, "no return on a flat tape");
  assert(risk.maxDrawdownPct === 0 && risk.troughDate === null, "no drawdown to report");
  assert(risk.best.retPct === 0 && risk.worst.retPct === 0, "best and worst are both flat");
  assert(risk.var95Pct === 0, "the 5th percentile of zeros is zero", String(risk.var95Pct));
}

{
  // A single tail session decides VaR and the drawdown together.
  const closes = [100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 70, 71];
  const series = buildPortfolioSeries([holding("A", 10, 100)], new Map([["A", candles(closes)]]));
  const risk = portfolioRisk(series);
  assert(risk.sessions === 11, "eleven returns", String(risk.sessions));
  assert(near(risk.maxDrawdownPct, (700 / 1090 - 1) * 100, 1e-9), "drawdown from the 109 session to 70");
  assert(risk.peakDate === day(9) && risk.troughDate === day(10), "peak and trough are the crash sessions");
  assert(risk.recoverDate === null, "never recovered by the end of the window");
  assert(risk.worst.date === day(10), "worst session is the crash");
  const sorted = series.points.filter((p) => p.retPct !== null).map((p) => p.retPct).sort((a, b) => a - b);
  assert(near(risk.var95Pct, sorted[0] + (sorted[1] - sorted[0]) * 0.5, 1e-9), "VaR interpolates the two worst sessions", String(risk.var95Pct));
  assert(risk.var95Pct < 0, "a tail loss is a negative number");
}

/* ---------------------------------------------------------------------------
 * Contributions, concentration, correlation
 * ------------------------------------------------------------------------- */

{
  const history = new Map([
    ["A", candles([100, 110, 120])],
    ["B", candles([200, 190, 180])],
  ]);
  const holdings = [holding("A", 10, 100), holding("B", 5, 200), holding("GHOST", 4, 90)];
  const positions = buildPositions(
    holdings,
    new Map([
      ["A", quote({ symbol: "A", last: 120, prev: 110, series: [] })],
      ["B", quote({ symbol: "B", last: 180, prev: 190, series: [] })],
    ]),
  );
  const totals = portfolioTotals(positions);
  const rows = holdingContributions(positions, history, 365);
  const bySymbol = new Map(rows.map((row) => [row.symbol, row]));

  assert(near(bySymbol.get("A").contributionPct, 200 / 2000 * 100), "A added 200 on 2000 of priced cost", String(bySymbol.get("A").contributionPct));
  assert(near(bySymbol.get("B").contributionPct, -100 / 2000 * 100), "B cost 100", String(bySymbol.get("B").contributionPct));
  assert(bySymbol.get("GHOST").contributionPct === null, "an unpriced line contributes nothing, not -100%");
  const sum = rows.reduce((acc, row) => acc + (row.contributionPct ?? 0), 0);
  assert(near(sum, totals.pnlPct, 1e-9), "parts add up to the book's P&L %", `${sum} vs ${totals.pnlPct}`);
  assert(near(bySymbol.get("A").windowReturnPct, 20), "A's own 100→120 move", String(bySymbol.get("A").windowReturnPct));
  assert(near(bySymbol.get("B").windowReturnPct, -10), "B's own 200→180 move");
  assert(bySymbol.get("A").sessions === 3 && bySymbol.get("A").lastDate === day(2), "session count and date from the fixture");
  assert(bySymbol.get("GHOST").sessions === 0 && bySymbol.get("GHOST").lastDate === null, "GHOST has no sessions to count");
  assert(bySymbol.get("GHOST").windowReturnPct === null, "and no window return");

  assert(near(effectivePositions(positions), 1 / ((1200 / 2100) ** 2 + (900 / 2100) ** 2), 1e-9), "two uneven lines are worth < 2", String(effectivePositions(positions)));
  const even = buildPositions(
    [holding("A", 10, 100), holding("B", 5, 200)],
    new Map([
      ["A", quote({ symbol: "A", last: 100 })],
      ["B", quote({ symbol: "B", last: 200 })],
    ]),
  );
  assert(near(effectivePositions(even), 2, 1e-9), "a 50/50 book scores exactly 2", String(effectivePositions(even)));
  const one = buildPositions([holding("A", 10, 100)], new Map([["A", quote({ symbol: "A", last: 100 })]]));
  assert(near(effectivePositions(one), 1, 1e-9), "a single line scores 1");
  assert(effectivePositions([]) === 0, "an empty book scores 0");
}

{
  const closes = [100, 102, 101, 105, 104, 108, 110, 109, 112, 115, 113, 118, 120, 119, 122, 125, 124, 128, 130, 132, 131];
  const a = { symbol: "A", candles: candles(closes) };
  const twin = { symbol: "TWIN", candles: candles(closes) };
  const mirror = { symbol: "MIRROR", candles: candles(closes.map((c, i) => (i === 0 ? 100 : 200 - (c - 100) * 2))) };
  const flat = { symbol: "FLAT", candles: candles(new Array(closes.length).fill(100)) };
  const sparse = { symbol: "SPARSE", candles: candles(closes.slice(0, 8)) };

  const report = correlationReport([a, twin, mirror, flat, sparse]);
  assert(report.symbols.join(",") === "A,TWIN,MIRROR,FLAT,SPARSE", "grid keeps the given order", report.symbols.join(","));
  assert(report.matrix[0][0] === 1, "a line correlates with itself at 1");
  assert(near(report.matrix[0][1], 1, 1e-9), "a duplicated line is r = 1", String(report.matrix[0][1]));
  assert(report.matrix[0][3] === null, "a line that never moves has no correlation, not 0");
  assert(report.matrix[0][4] === null, "7 shared returns is below the 20-session floor");
  assert(report.observations[0][4] === 7, "observations are shared dates minus one", String(report.observations[0][4]));
  assert(near(report.matrix[1][0], report.matrix[0][1], 1e-12), "the grid is symmetric");
  assert(report.pairs.every((pair, i) => i === 0 || Math.abs(report.pairs[i - 1].r) >= Math.abs(pair.r)), "pairs sorted by |r|");
  assert(report.usable === report.pairs.length, "usable count matches the pair list");
  assert(report.capped.length === 0, "under the cap, nothing is dropped");

  // 14 lines: the grid keeps the first 10 (heaviest) and names the leftovers.
  const many = Array.from({ length: 14 }, (_, index) => ({
    symbol: `S${index}`,
    candles: candles(closes.map((c) => c + index)),
  }));
  const capped = correlationReport(many);
  assert(capped.symbols.length === CORRELATION_SYMBOLS, "grid caps at the heaviest 10 lines", String(capped.symbols.length));
  assert(capped.capped.join(",") === "S10,S11,S12,S13", "the leftovers are named, not hidden", capped.capped.join(","));

  const empty = correlationReport([]);
  assert(empty.symbols.length === 0 && empty.average === null, "no lines, no grid");
  const single = correlationReport([a]);
  assert(single.pairs.length === 0 && single.usable === 0, "one line has no pairs");
  assert(single.matrix.length === 1 && single.matrix[0][0] === 1, "and the grid is just its own diagonal");
}

{
  // Built from returns, so r = +1 and r = -1 are exact rather than approximate.
  const moves = [];
  for (let i = 0; i < 21; i += 1) moves.push(i % 2 === 0 ? 0.012 : -0.006);
  function fromReturns(base, returns) {
    const closes = [base];
    for (const ret of returns) closes.push(closes[closes.length - 1] * (1 + ret));
    return closes;
  }
  const a = { symbol: "A", candles: candles(fromReturns(100, moves)) };
  const twin = { symbol: "TWIN", candles: candles(fromReturns(250, moves)) };
  const mirror = { symbol: "MIRROR", candles: candles(fromReturns(80, moves.map((m) => -2 * m))) };
  const flat = { symbol: "FLAT", candles: candles(new Array(moves.length + 1).fill(100)) };
  const sparse = { symbol: "SPARSE", candles: candles(fromReturns(100, moves).slice(0, 8)) };
  const report = correlationReport([a, twin, mirror, flat, sparse]);

  assert(near(report.matrix[0][2], -1, 1e-9), "an inverted line is r = -1", String(report.matrix[0][2]));
  assert(report.pairs.length === 3, "A-twin, A-mirror, twin-mirror are measurable", String(report.pairs.length));
  assert(report.skipped === 7, "the rest is skipped for thin overlap or no movement", String(report.skipped));
  assert(report.pairs[0].r === 1 || near(report.pairs[0].r, 1, 1e-9), "the strongest pair is the duplicated line");
  assert(near(report.average, (1 - 1 - 1) / 3, 1e-9), "average r counts the sign", String(report.average));
  assert(report.pairs.every((pair) => pair.observations === 21), "full overlap gives 21 return observations");

  // A lagged copy shares only part of the calendar; the returns that do line up still read r = 1.
  const shifted = { symbol: "SHIFT", candles: candles(fromReturns(100, moves), 2) };
  const lag = correlationReport([a, shifted], { minObservations: 5 });
  assert(near(lag.matrix[0][1], 1, 1e-6), "a lagged copy still reads r = 1 on shared dates", String(lag.matrix[0][1]));
  assert(lag.observations[0][1] === moves.length - 2, "only the overlapping sessions count", String(lag.observations[0][1]));
  const thinLag = correlationReport([a, sparse]);
  assert(thinLag.matrix[0][1] === null && thinLag.skipped === 1, "thin overlap is reported as unmeasurable");
}

/* ---------------------------------------------------------------------------
 * Constants the UI prints as claims
 * ------------------------------------------------------------------------- */

assert(ANALYSIS_WINDOWS.every((entry) => entry.days >= 90 && entry.days <= 1600), "windows stay inside what /api/candles serves");
assert(ANALYSIS_WINDOWS.length === 4, "four windows offered");
assert(new Set(ANALYSIS_WINDOWS.map((entry) => entry.short)).size === 4, "each window has a distinct button label");
assert(ANALYSIS_WINDOWS.every((entry) => entry.short.length <= 4 && /^[0-9]+[dY]$/.test(entry.short)), "labels stay short enough for the toolbar", ANALYSIS_WINDOWS.map((e) => e.short).join(","));
assert(ANALYSIS_WINDOWS.every((entry) => entry.label.length > 4), "each window has a long-form label for the subtitle");
assert(TRADING_SESSIONS_PER_YEAR === 252, "annualisation uses 252 sessions");
assert(RISK_FREE_PCT > 0, "the risk-free rate is an explicit assumption");
assert(MAX_CARRIED_SESSIONS >= 1 && MAX_CARRIED_SESSIONS <= 5, "carrying stays short");
assert(MIN_CORRELATION_SESSIONS >= 10, "correlation needs a real overlap");

/* ---------------------------------------------------------------------------
 * Real store rows
 * ------------------------------------------------------------------------- */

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

/** data/prices files are named `{stock_id}_{company}.csv`; the ticker comes from the master. */
function symbolById() {
  const file = path.join(DATA_DIR, "stocks.csv");
  if (!existsSync(file)) return new Map();
  const map = new Map();
  for (const row of readCsv(file)) {
    if (row.symbol) map.set(String(row.stock_id), String(row.symbol).toUpperCase());
  }
  return map;
}

function storeBook(limit = 4) {
  const dir = path.join(DATA_DIR, "prices");
  if (!existsSync(dir)) return [];
  const ids = symbolById();
  return readdirSync(dir)
    .filter((name) => name.endsWith(".csv"))
    .slice(0, limit)
    .map((name) => {
      const rows = readCsv(path.join(dir, name));
      const list = rows
        .map((row) => ({
          trading_date: row.date || row.trading_date,
          open: Number(row.open),
          high: Number(row.high),
          low: Number(row.low),
          close: Number(row.close),
          volume: Number(row.volume),
        }))
        .filter((candle) => Number.isFinite(candle.close) && candle.close > 0)
        .sort((x, y) => x.trading_date.localeCompare(y.trading_date))
        .slice(-180);
      const id = name.split("_")[0];
      return { symbol: ids.get(id) ?? name.replace(".csv", "").toUpperCase(), candles: list };
    })
    .filter((entry) => entry.candles.length >= MIN_CORRELATION_SESSIONS + 5);
}

const store = storeBook();
if (store.length === 0) {
  console.log("no data/prices rows — skipped the real-store section (run python -m jobs.update_prices)");
} else {
  const history = new Map(store.map((entry) => [entry.symbol, entry.candles]));
  const holdings = store.map((entry) => {
    const closes = entry.candles;
    return holding(entry.symbol, Math.max(1, Math.round(50000 / closes[closes.length - 1].close)), closes[0].close);
  });
  const series = buildPortfolioSeries(holdings, history);
  const risk = portfolioRisk(series);

  assert(series.measured.length === store.length, "every stored line is measured", `${series.measured.length}/${store.length}`);
  assert(series.points.length > 0, "real sessions produce a series", String(series.points.length));
  assert(series.points[series.points.length - 1].priced >= 1, "the newest session prices at least one line");

  // Recompute the value line straight from the CSV rows, independently.
  const dates = [...new Set(store.flatMap((entry) => entry.candles.map((candle) => candle.trading_date)))].sort();
  assert(series.points.map((point) => point.date).join(",") === dates.join(","), "sessions are the union of stored dates");
  const byDate = new Map(store.map((entry) => [entry.symbol, new Map(entry.candles.map((c) => [c.trading_date, c.close]))]));
  let mismatch = 0;
  for (const point of series.points) {
    let expected = 0;
    for (const line of holdings) {
      const close = byDate.get(line.symbol)?.get(point.date);
      if (close !== undefined) expected += close * line.quantity;
    }
    if (point.priced === series.measured.length && point.carried === 0 && !near(point.value, expected, 1e-6)) mismatch += 1;
  }
  assert(mismatch === 0, "fully priced sessions equal the direct sum of closes × quantity", String(mismatch));

  const observed = series.points.filter((point) => point.retPct !== null);
  assert(observed.length === risk.sessions, "risk sessions are exactly the like-for-like ones");
  for (const point of observed) {
    const index = series.points.indexOf(point);
    const previous = series.points[index - 1];
    if (!near(point.retPct, (point.value / previous.value - 1) * 100, 1e-9)) {
      assert(false, "return matches the two values", point.date);
    } else {
      assert(true, "return matches the two values");
    }
  }

  if (risk.sessions >= MIN_RISK_SESSIONS) {
    const returns = observed.map((point) => point.retPct);
    const mean = returns.reduce((sum, r) => sum + r, 0) / returns.length;
    const sd = Math.sqrt(returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (returns.length - 1));
    assert(near(risk.annualisedVolPct, sd * Math.sqrt(TRADING_SESSIONS_PER_YEAR), 1e-6), "real annualised vol matches the direct formula");
    assert(risk.annualisedVolPct >= 0, "annualised vol is not negative");
    assert(near(risk.totalReturnPct, (returns.reduce((acc, r) => acc * (1 + r / 100), 1) - 1) * 100, 1e-6), "real total return compounds");
    assert(risk.maxDrawdownPct <= 0, "a drawdown is a fall", String(risk.maxDrawdownPct));
    if (risk.recoverDate) assert(risk.recoverDate > risk.troughDate, "recovery follows the trough");
    if (risk.var95Pct !== null) {
      assert(
        risk.var95Pct >= risk.worst.retPct - 1e-9 && risk.var95Pct <= risk.best.retPct + 1e-9,
        "VaR sits inside the observed session range",
        `${risk.var95Pct} vs ${risk.worst.retPct}..${risk.best.retPct}`,
      );
    }
  } else {
    assert(risk.annualisedReturnPct === null, "a thin real book reports no CAGR");
  }

  const positions = buildPositions(
    holdings,
    new Map(store.map((entry) => {
      const closes = entry.candles.map((candle) => candle.close);
      const last = closes[closes.length - 1];
      return [entry.symbol, quote({ symbol: entry.symbol, last, prev: closes[closes.length - 2], lastDate: entry.candles.at(-1).trading_date })];
    })),
  );
  const totals = portfolioTotals(positions);
  const rows = holdingContributions(positions, history);
  assert(near(rows.reduce((sum, row) => sum + (row.contributionPct ?? 0), 0), totals.pnlPct ?? 0, 1e-6), "real contributions add to the real P&L %");
  assert(effectivePositions(positions) <= positions.length + 1e-9, "effective lines never exceed the book");
  assert(effectivePositions(positions) >= 1 - 1e-9, "and never below one line");

  const report = correlationReport(store.map((entry) => ({ symbol: entry.symbol, candles: entry.candles })));
  assert(report.symbols.length === store.length, "real grid covers the sampled lines");
  let symmetric = true;
  let bounded = true;
  for (let i = 0; i < report.symbols.length; i += 1) {
    for (let j = 0; j < report.symbols.length; j += 1) {
      if (report.matrix[i][j] !== report.matrix[j][i]) symmetric = false;
      if (report.matrix[i][j] !== null && Math.abs(report.matrix[i][j]) > 1 + 1e-9) bounded = false;
      if (i !== j && report.matrix[i][j] !== null && report.observations[i][j] < MIN_CORRELATION_SESSIONS) bounded = false;
    }
  }
  assert(symmetric, "real grid is symmetric");
  assert(bounded, "real correlations stay inside [-1, 1] with enough sessions");
  assert(report.average === null || Math.abs(report.average) <= 1, "average r is a correlation");
  for (const pair of report.pairs) {
    assert(pair.observations >= MIN_CORRELATION_SESSIONS, "every reported pair has real overlap", `${pair.a}-${pair.b} ${pair.observations}`);
    assert(Number.isFinite(pair.r), "every reported pair is a number");
  }
}

/* ---------------------------------------------------------------------------
 * Report
 * ------------------------------------------------------------------------- */

console.log(`\ncheck-portfolio: ${checks - failures}/${checks} assertions passed`);
if (failures) {
  for (const line of failed.slice(0, 40)) console.log(`  FAIL ${line}`);
  process.exit(1);
}
