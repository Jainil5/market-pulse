"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Activity, Layers3 } from "lucide-react";
import { Panel, Pill, StatTile } from "@/components/ui-kit";
import { changeTone, formatCompactINR, formatDayLabel, formatPct } from "@/lib/format";
import {
  ANALYSIS_WINDOWS,
  CORRELATION_SYMBOLS,
  DEFAULT_ANALYSIS_DAYS,
  MAX_CARRIED_SESSIONS,
  MIN_CORRELATION_SESSIONS,
  MIN_RISK_SESSIONS,
  RISK_FREE_PCT,
  buildPortfolioSeries,
  correlationReport,
  effectivePositions,
  holdingContributions,
  portfolioRisk,
  wealthIndex,
  type IndexPoint,
  type PortfolioTotals,
} from "@/lib/portfolio";
import { STORAGE_KEYS, useLocalState } from "@/lib/storage";
import type { Candle, Holding, Position } from "@/lib/types";
import { cn } from "@/lib/utils";

/** /api/candles takes at most 12 symbols per request. */
const CANDLES_CHUNK = 12;

function windowDays(value: number): number {
  return ANALYSIS_WINDOWS.some((entry) => entry.days === value) ? value : DEFAULT_ANALYSIS_DAYS;
}

/** Index level of the book, drawn as plain SVG so it works with no chart library. */
function WealthLine({
  points,
  peakDate,
  troughDate,
}: {
  points: IndexPoint[];
  peakDate: string | null;
  troughDate: string | null;
}) {
  const width = 640;
  const height = 190;
  const pad = { left: 38, right: 10, top: 12, bottom: 20 };
  const levels = points.map((point) => point.level);
  const lo = Math.min(...levels, 100);
  const hi = Math.max(...levels, 100);
  const span = hi - lo || 1;
  const x = (index: number) =>
    pad.left + (points.length === 1 ? 0 : (index / (points.length - 1)) * (width - pad.left - pad.right));
  const y = (level: number) => pad.top + (1 - (level - lo) / span) * (height - pad.top - pad.bottom);
  const line = points.map((point, index) => `${index === 0 ? "M" : "L"}${x(index).toFixed(1)},${y(point.level).toFixed(1)}`).join(" ");
  const area = `${line} L${x(points.length - 1).toFixed(1)},${y(lo).toFixed(1)} L${x(0).toFixed(1)},${y(lo).toFixed(1)} Z`;
  const mark = (date: string | null) => {
    if (!date) return null;
    const index = points.findIndex((point) => point.date === date);
    return index < 0 ? null : { cx: x(index), cy: y(points[index].level), level: points[index].level };
  };
  const peak = mark(peakDate);
  const trough = mark(troughDate);
  const ticks = [hi, (hi + lo) / 2, lo];

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full" role="img" aria-label="Book value indexed to 100">
      {ticks.map((tick) => (
        <g key={tick}>
          <line
            x1={pad.left}
            x2={width - pad.right}
            y1={y(tick)}
            y2={y(tick)}
            stroke="var(--border)"
            strokeWidth="1"
            strokeDasharray={Math.abs(tick - 100) < 0.001 ? "3 3" : undefined}
          />
          <text x={4} y={y(tick) + 3} fill="var(--muted-foreground)" fontSize="10">
            {tick.toFixed(1)}
          </text>
        </g>
      ))}
      <path d={area} fill="var(--brand)" opacity="0.08" />
      <path d={line} fill="none" stroke="var(--brand)" strokeWidth="1.6" />
      {peak && <circle cx={peak.cx} cy={peak.cy} r="2.6" fill="#26a69a" />}
      {trough && <circle cx={trough.cx} cy={trough.cy} r="2.6" fill="#ef5350" />}
      <text x={pad.left} y={height - 6} fill="var(--muted-foreground)" fontSize="10">
        {formatDayLabel(points[0]?.date)}
      </text>
      <text x={width - pad.right} y={height - 6} textAnchor="end" fill="var(--muted-foreground)" fontSize="10">
        {formatDayLabel(points[points.length - 1]?.date)}
      </text>
    </svg>
  );
}

/** Centred bar: a line's share of the book's P&L, in percentage points of cost. */
function ContributionBar({ value, max }: { value: number | null; max: number }) {
  if (value === null) {
    return <div className="h-2 w-full rounded bg-[var(--secondary)]" title="no stored price" />;
  }
  const width = max > 0 ? Math.min(50, (Math.abs(value) / max) * 50) : 0;
  return (
    <div className="relative h-2 w-full rounded bg-[var(--secondary)]">
      <div className="absolute inset-y-0 left-1/2 w-px bg-[var(--border)]" />
      <div
        className={cn("absolute inset-y-0", value >= 0 ? "bg-[var(--up)]" : "bg-[var(--down)]")}
        style={value >= 0 ? { left: "50%", width: `${width}%` } : { right: "50%", width: `${width}%` }}
      />
    </div>
  );
}

function corrTone(r: number | null): string {
  if (r === null) return "text-[var(--muted-foreground)]";
  if (r >= 0.8) return "bg-[#f0b90b] text-black";
  if (r >= 0.5) return "bg-[#f0b90b]/45 text-foreground";
  if (r >= 0.2) return "bg-[#f0b90b]/20 text-foreground";
  if (r > -0.2) return "text-[var(--muted-foreground)]";
  if (r > -0.5) return "bg-[#2962ff]/20 text-foreground";
  return "bg-[#2962ff]/45 text-foreground";
}

/**
 * Risk analytics on the book: an indexed value line, volatility / Sharpe / drawdown
 * / tail loss, the P&L decomposition by line, and a pairwise correlation grid.
 *
 * Every number is measured on stored candles from /api/candles (data/prices/*.csv,
 * written by jobs.update_prices). Sessions where the priced set changes are dropped
 * from the return series rather than faked, the risk-free rate is a stated assumption
 * rather than data, and anything the store cannot support is reported as a gap.
 */
export function PortfolioAnalytics({
  holdings,
  positions,
  totals,
}: {
  holdings: Holding[];
  positions: Position[];
  totals: PortfolioTotals;
}) {
  const { value: storedDays, setValue: setStoredDays, hydrated: windowReady } = useLocalState<number>(
    STORAGE_KEYS.portfolioWindow,
    DEFAULT_ANALYSIS_DAYS,
  );
  const days = windowDays(storedDays);

  const [history, setHistory] = useState<Map<string, Candle[]>>(new Map());
  const [note, setNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const requested = useRef(new Set<string>());

  const symbolsKey = useMemo(
    () => [...new Set(positions.map((position) => position.holding.symbol.toUpperCase()))].join(","),
    [positions],
  );
  const symbols = useMemo(() => (symbolsKey ? symbolsKey.split(",") : []), [symbolsKey]);

  useEffect(() => {
    if (!windowReady || symbolsKey === "") return;
    const list = symbolsKey.split(",");
    const pending = list.filter((symbol) => !requested.current.has(`${days}:${symbol}`));
    if (pending.length === 0) return;
    pending.forEach((symbol) => requested.current.add(`${days}:${symbol}`));
    const chunks: string[][] = [];
    for (let index = 0; index < pending.length; index += CANDLES_CHUNK) {
      chunks.push(pending.slice(index, index + CANDLES_CHUNK));
    }
    let cancelled = false;
    setLoading(true);
    void Promise.all(
      chunks.map(async (chunk) => {
        const response = await fetch(
          `/api/candles?symbols=${encodeURIComponent(chunk.join(","))}&days=${days}`,
        );
        const body = (await response.json()) as {
          series?: { symbol: string; candles: Candle[] }[];
          missing?: string[];
          unknown?: string[];
          error?: string;
        };
        if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
        return body;
      }),
    ).then(
      (parts) => {
        if (cancelled) return;
        setHistory((current) => {
          const next = new Map(current);
          for (const part of parts) {
            for (const row of part.series ?? []) next.set(row.symbol, row.candles);
            for (const symbol of part.missing ?? []) next.set(symbol, []);
            for (const symbol of part.unknown ?? []) next.set(symbol, []);
          }
          return next;
        });
        const empty = parts.flatMap((part) => [...(part.missing ?? []), ...(part.unknown ?? [])]);
        setNote(
          empty.length
            ? `No stored candles for ${empty.join(", ")} — those lines are left out of the risk numbers until python -m jobs.update_prices fills data/prices.`
            : null,
        );
        setLoading(false);
      },
      (cause: unknown) => {
        if (cancelled) return;
        setNote(
          `/api/candles did not answer: ${
            cause instanceof Error ? cause.message : "request failed"
          }. Risk needs stored sessions — it will not read prices off the snapshot instead.`,
        );
        setLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
    // symbolsKey carries the book and days the window, so either one refetches.
  }, [symbolsKey, days, windowReady]);

  const loaded = useMemo(
    () => symbols.every((symbol) => history.has(symbol.toUpperCase())),
    [symbols, history],
  );

  const series = useMemo(
    () => (loaded ? buildPortfolioSeries(holdings, history, { days }) : null),
    [loaded, holdings, history, days],
  );
  const risk = useMemo(() => (series ? portfolioRisk(series) : null), [series]);
  const index = useMemo(() => (series ? wealthIndex(series) : []), [series]);
  const contributions = useMemo(
    () => (loaded ? holdingContributions(positions, history, days) : []),
    [loaded, positions, history, days],
  );
  const correlation = useMemo(() => {
    if (!loaded) return null;
    const entries = positions
      .map((position) => ({
        symbol: position.holding.symbol.toUpperCase(),
        candles: history.get(position.holding.symbol.toUpperCase()) ?? [],
      }))
      .filter((entry) => entry.candles.length >= MIN_CORRELATION_SESSIONS + 1);
    return entries.length > 1 ? correlationReport(entries) : null;
  }, [loaded, positions, history]);
  const effective = useMemo(() => effectivePositions(positions), [positions]);

  if (positions.length === 0) return null;

  if (!windowReady) {
    return (
      <p className="text-sm text-[var(--muted-foreground)]">Reading your analysis window from this browser…</p>
    );
  }

  const maxContribution = Math.max(0.01, ...contributions.map((entry) => Math.abs(entry.contributionPct ?? 0)));
  const thin = risk !== null && risk.sessions < MIN_RISK_SESSIONS;

  return (
    <div className="space-y-3">
      <Panel
        title="Risk over stored sessions"
        subtitle={`${series ? `${series.measured.length}/${positions.length} lines priced` : "loading candles"} · ${
          ANALYSIS_WINDOWS.find((entry) => entry.days === days)?.label ?? `${days} sessions`
        } · close-to-close`}
        actions={
          <div className="flex items-center gap-1">
            {ANALYSIS_WINDOWS.map((entry) => (
              <button
                key={entry.days}
                type="button"
                onClick={() => setStoredDays(entry.days)}
                title={`${entry.label} of data/prices history`}
                className={cn(
                  "rounded border px-2 py-1 text-[11px]",
                  entry.days === days
                    ? "border-[var(--brand)] text-[var(--brand)]"
                    : "border-[var(--border)] text-[var(--muted-foreground)] hover:border-[var(--brand)]",
                )}
              >
                {entry.short}
              </button>
            ))}
          </div>
        }
      >
        {loading && !series && (
          <p className="text-sm text-[var(--muted-foreground)]">
            Fetching {days} stored sessions for {symbols.length} lines from /api/candles…
          </p>
        )}
        {note && (
          <p className="flex items-start gap-1.5 text-xs text-amber-400">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            <span>{note}</span>
          </p>
        )}
        {series && series.measured.length === 0 && (
          <p className="text-sm text-[var(--muted-foreground)]">
            None of these {positions.length} lines has rows in data/prices/*.csv. Run
            <code className="mx-1 rounded bg-[var(--secondary)] px-1">python -m jobs.update_prices</code>
            and reload — nothing below is guessed from the snapshot.
          </p>
        )}
        {series && series.measured.length > 0 && risk && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              <StatTile
                label="Annualised volatility"
                value={thin || risk.annualisedVolPct === null ? "—" : `${risk.annualisedVolPct.toFixed(1)}%`}
                hint={
                  thin
                    ? `${risk.sessions} sessions, need ${MIN_RISK_SESSIONS}`
                    : `${risk.sessions} like-for-like sessions`
                }
              />
              <StatTile
                label="Sharpe (rf assumed)"
                value={risk.sharpe === null ? "—" : risk.sharpe.toFixed(2)}
                tone={risk.sharpe === null ? "neutral" : risk.sharpe >= 1 ? "up" : risk.sharpe < 0 ? "down" : "neutral"}
                hint={`${RISK_FREE_PCT}% rf is an assumption, not data`}
              />
              <StatTile
                label="Max drawdown"
                value={risk.maxDrawdownPct === null || risk.maxDrawdownPct === 0 ? "—" : formatPct(risk.maxDrawdownPct)}
                tone={risk.maxDrawdownPct !== null && risk.maxDrawdownPct < -20 ? "down" : "neutral"}
                hint={
                  risk.troughDate
                    ? `peak ${formatDayLabel(risk.peakDate)} → ${formatDayLabel(risk.troughDate)}`
                    : "no measured drawdown"
                }
              />
              <StatTile
                label="5% session loss (VaR)"
                value={risk.var95Pct === null ? "—" : formatPct(risk.var95Pct)}
                hint="historical percentile, not a model"
              />
            </div>

            {index.length >= 2 ? (
              <div className="rounded border border-[var(--border)] p-2">
                <WealthLine points={index} peakDate={risk.peakDate} troughDate={risk.troughDate} />
                <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--muted-foreground)]">
                  <span className="inline-flex items-center gap-1">
                    <Activity className="size-3" />
                    indexed to 100 on {formatDayLabel(index[0]?.date)}
                  </span>
                  <span className={changeTone(risk.totalReturnPct)}>
                    {formatPct(risk.totalReturnPct)} over the window
                  </span>
                  {risk.recoverDate && <span>recovered {formatDayLabel(risk.recoverDate)}</span>}
                  {!risk.recoverDate && risk.troughDate && (
                    <span>still below the peak as of {formatDayLabel(series.to)}</span>
                  )}
                  <span>{risk.winRatePct === null ? "—" : risk.winRatePct.toFixed(0)}% of sessions up</span>
                </p>
              </div>
            ) : (
              <p className="text-xs text-[var(--muted-foreground)]">
                Only {risk.sessions} like-for-like session change{risk.sessions === 1 ? "" : "s"} could be measured
                across {series.measured.length} lines in {formatDayLabel(series.from)} → {formatDayLabel(series.to)}.
                A longer <code>days</code> window or lines that share more sessions would give a value line.
              </p>
            )}

            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
              <Pill tone="muted">best {risk.best ? `${formatPct(risk.best.retPct)} · ${formatDayLabel(risk.best.date)}` : "—"}</Pill>
              <Pill tone="muted">worst {risk.worst ? `${formatPct(risk.worst.retPct)} · ${formatDayLabel(risk.worst.date)}` : "—"}</Pill>
              {risk.annualisedReturnPct !== null && (
                <Pill tone="muted">CAGR {formatPct(risk.annualisedReturnPct)}</Pill>
              )}
              {risk.breaks > 0 && (
                <Pill tone="warn">
                  {risk.breaks} sessions skipped: a line entered or left the priced set
                </Pill>
              )}
              {risk.stalePoints > 0 && (
                <Pill tone="warn">
                  {risk.stalePoints} sessions used a price carried up to {MAX_CARRIED_SESSIONS} days
                </Pill>
              )}
            </div>
          </div>
        )}
      </Panel>

      {contributions.length > 0 && (
        <div className="grid gap-3 lg:grid-cols-2">
          <Panel
            title="P&L contribution"
            subtitle="Each line's rupee P&L as a share of the priced book's cost"
          >
            <div className="space-y-2">
              {contributions.map((entry) => (
                <div key={entry.symbol} className="text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{entry.symbol}</span>
                    <span className="tabular-nums text-[var(--muted-foreground)]">
                      {entry.contributionPct === null ? "no price" : `${formatPct(entry.contributionPct)} of book`} ·{" "}
                      {formatCompactINR(entry.pnl)} · {entry.weight.toFixed(1)}% weight
                    </span>
                  </div>
                  <div className="mt-1">
                    <ContributionBar value={entry.contributionPct} max={maxContribution} />
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10px] text-[var(--muted-foreground)]">
                    <span className={changeTone(entry.windowReturnPct)}>
                      stock {formatPct(entry.windowReturnPct)}
                    </span>
                    <span>
                      {entry.sessions} sessions{entry.lastDate ? ` to ${formatDayLabel(entry.lastDate)}` : ""}
                    </span>
                  </div>
                </div>
              ))}
              <p className="pt-1 text-[11px] text-[var(--muted-foreground)]">
                {contributions.reduce((sum, entry) => sum + (entry.contributionPct ?? 0), 0).toFixed(2)}% across the{" "}
                {contributions.filter((entry) => entry.contributionPct !== null).length} priced lines — the book&apos;s{" "}
                {formatPct(totals.pnlPct)} is that sum, and{" "}
                {totals.unpriced > 0 ? `${totals.unpriced} line(s) with no mark stay out of it` : "every line is priced"}.
                Equivalent to {effective.toFixed(2)} equally-sized lines.
              </p>
            </div>
          </Panel>

          <Panel
            title="Line correlation"
            subtitle="Pearson r on close-over-close returns, shared sessions only"
          >
            {correlation === null ? (
              <p className="text-xs text-[var(--muted-foreground)]">
                {loaded
                  ? `Fewer than two lines have ${MIN_CORRELATION_SESSIONS}+ stored sessions in this window. Run python -m jobs.update_prices with a longer --days, or widen the window above.`
                  : "Waiting on /api/candles…"}
              </p>
            ) : (
              <div className="space-y-2">
                <div className="scrollbar-thin overflow-auto">
                  <table className="border-collapse text-[11px]">
                    <thead>
                      <tr>
                        <th className="sticky left-0 bg-[var(--card)] px-1 py-1 text-left font-medium" />
                        {correlation.symbols.map((symbol) => (
                          <th key={symbol} className="px-1 py-1 text-center font-medium">
                            {symbol.slice(0, 6)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {correlation.symbols.map((row, i) => (
                        <tr key={row}>
                          <td className="sticky left-0 bg-[var(--card)] px-1 py-1 font-medium">{row}</td>
                          {correlation.symbols.map((column, j) => (
                            <td
                              key={column}
                              title={
                                i === j
                                  ? "self"
                                  : `${row} vs ${column} · r ${
                                      correlation.matrix[i][j] === null
                                        ? "unmeasurable"
                                        : correlation.matrix[i][j]!.toFixed(3)
                                    } on ${correlation.observations[i][j]} shared sessions`
                              }
                              className={cn("px-1 py-1 text-center tabular-nums", corrTone(correlation.matrix[i][j]))}
                            >
                              {i === j
                                ? "1.00"
                                : correlation.matrix[i][j] === null
                                  ? "—"
                                  : correlation.matrix[i][j]!.toFixed(2)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  {correlation.pairs.length > 0 && (
                    <>
                      Most correlated:{" "}
                      <span className="text-foreground">
                        {correlation.pairs[0].a}–{correlation.pairs[0].b} at r {correlation.pairs[0].r!.toFixed(2)}
                      </span>{" "}
                      over {correlation.pairs[0].observations} shared sessions.{" "}
                    </>
                  )}
                  Average pairwise r is {correlation.average === null ? "—" : correlation.average.toFixed(2)} across{" "}
                  {correlation.usable} measurable pair{correlation.usable === 1 ? "" : "s"}
                  {correlation.skipped > 0 ? `, ${correlation.skipped} skipped for thin overlap` : ""}.
                  {correlation.pairs.length > 0 && correlation.pairs[0].r! >= 0.8
                    ? " Those two move as one — doubling the size does not diversify the book."
                    : ""}
                </p>
                <p className="flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                  <Layers3 className="size-3" />
                  {correlation.capped.length > 0
                    ? `Grid shows the ${CORRELATION_SYMBOLS} largest lines; left out: ${correlation.capped.join(", ")}.`
                    : `All ${correlation.symbols.length} lines are in the grid (cap ${CORRELATION_SYMBOLS}).`}
                </p>
              </div>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
