"use client";

import { useMemo, useState } from "react";
import { Activity, ChevronDown, ChevronRight } from "lucide-react";

import { multiTimeframeReadout, type TimeframeReadout as Readout, type ReadTone } from "@/lib/timeframes";
import type { Candle } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Multi-timeframe read, computed in the browser from the store's daily rows.
 *
 * One row per timeframe (daily bars aggregated to weekly, monthly and quarterly)
 * with the same studies the chart draws, and a mechanical bull/bear tally. Expand
 * a row to see which indicator produced which vote and why.
 *
 * Deliberate limits, said out loud in the UI: weekly/monthly/quarterly bars are
 * *derived* from stored sessions (there is no intraday data), the newest bucket is
 * usually still open, and long-period studies have nothing to say on 12 monthly
 * bars — those cells read `—` rather than a warm-up zero. Nothing here is a
 * forecast: the walk-forward gate on /predictions is what decides that.
 */

const TONE_TEXT: Record<ReadTone, string> = {
  bullish: "text-[var(--up)]",
  bearish: "text-[var(--down)]",
  neutral: "text-[var(--muted-foreground)]",
};

const TONE_LABEL: Record<ReadTone, string> = {
  bullish: "Bullish read",
  bearish: "Bearish read",
  neutral: "No clear read",
};

function num(value: number | null, digits = 1, suffix = ""): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${value >= 0 && suffix === "%" ? "+" : ""}${value.toFixed(digits)}${suffix}`;
}

/** A missing change gets no colour — "no data" is not a bearish vote. */
function toneOf(value: number | null): ReadTone {
  if (value === null || !Number.isFinite(value)) return "neutral";
  return value >= 0 ? "bullish" : "bearish";
}

function SignalPill({ tone }: { tone: ReadTone }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] font-medium",
        tone === "bullish" && "border-[var(--up)]/40 bg-[var(--up)]/10",
        tone === "bearish" && "border-[var(--down)]/40 bg-[var(--down)]/10",
        tone === "neutral" && "border-[var(--border)]",
        TONE_TEXT[tone],
      )}
    >
      <Activity className="size-3" />
      {TONE_LABEL[tone]}
    </span>
  );
}

export function TimeframeReadout({
  candles,
  symbol,
}: {
  candles: Candle[];
  symbol: string;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const rows = useMemo(() => multiTimeframeReadout(candles), [candles]);

  if (candles.length < 30) {
    return (
      <p className="text-[11px] text-[var(--muted-foreground)]">
        {candles.length} stored sessions for {symbol} — too few to build weekly and monthly bars
        that mean anything. Run jobs.update_prices with a longer window to fill this in.
      </p>
    );
  }

  const agrees = rows.filter((row) => row.signal === "bullish").length;
  const disagrees = rows.filter((row) => row.signal === "bearish").length;
  const mixed = rows.length - agrees - disagrees;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--muted-foreground)]">
        <span>
          {agrees} of {rows.length} timeframes read bullish, {disagrees} bearish, {mixed} mixed
        </span>
        <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[10px]">
          indicator tally, not a forecast
        </span>
      </div>

      <div className="-mx-1 overflow-x-auto">
        <table className="w-full min-w-[640px] text-[11px] tabular-nums">
          <thead>
            <tr className="text-left text-[var(--muted-foreground)]">
              <th className="px-1 py-1 font-medium">TF</th>
              <th className="px-1 py-1 font-medium">Bars</th>
              <th className="px-1 py-1 text-right font-medium">Close</th>
              <th className="px-1 py-1 text-right font-medium">Bar</th>
              <th className="px-1 py-1 text-right font-medium">Span</th>
              <th className="px-1 py-1 text-right font-medium">RSI</th>
              <th className="px-1 py-1 text-right font-medium">MACD</th>
              <th className="px-1 py-1 text-right font-medium">ADX</th>
              <th className="px-1 py-1 text-right font-medium">%K</th>
              <th className="px-1 py-1 text-right font-medium">ATR%</th>
              <th className="px-1 py-1 font-medium">Read</th>
              <th className="px-1 py-1" aria-label="Details" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <Row
                key={row.key}
                row={row}
                open={expanded === row.key}
                onToggle={() => setExpanded(expanded === row.key ? null : row.key)}
              />
            ))}
          </tbody>
        </table>
      </div>

      <p className="text-[10px] leading-relaxed text-[var(--muted-foreground)]">
        Weekly, monthly and quarterly bars are aggregated from the stored daily sessions (open of
        the first session, the extremes inside the bucket, close of the last, volume summed) and
        dated by that last session, so the newest bar is usually still open. `—` means the history
        at that granularity is too short for the study, not zero.
      </p>
    </div>
  );
}

function Row({
  row,
  open,
  onToggle,
}: {
  row: Readout;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <tr className="border-t border-[var(--border)]">
        <td className="px-1 py-1 font-medium">{row.label}</td>
        <td className="px-1 py-1 text-[var(--muted-foreground)]">{row.bars}</td>
        <td className="px-1 py-1 text-right">{num(row.close, 2)}</td>
        <td className={cn("px-1 py-1 text-right", TONE_TEXT[toneOf(row.barChangePct)])}>
          {row.barChangePct === null ? "—" : `${row.barChangePct >= 0 ? "+" : ""}${row.barChangePct.toFixed(2)}%`}
        </td>
        <td className={cn("px-1 py-1 text-right", TONE_TEXT[toneOf(row.spanChangePct)])}>
          {row.spanChangePct === null
            ? "—"
            : `${row.spanChangePct >= 0 ? "+" : ""}${row.spanChangePct.toFixed(1)}%`}
        </td>
        <td className="px-1 py-1 text-right">{num(row.rsi)}</td>
        <td className="px-1 py-1 text-right">{num(row.macd, 2)}</td>
        <td className="px-1 py-1 text-right">{num(row.adx)}</td>
        <td className="px-1 py-1 text-right">{num(row.stochastic)}</td>
        <td className="px-1 py-1 text-right">{num(row.atrPct, 2, "%")}</td>
        <td className="px-1 py-1">
          <SignalPill tone={row.signal} />
        </td>
        <td className="px-1 py-1 text-right">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-label={`${open ? "Hide" : "Show"} the indicator votes for ${row.label}`}
            className="text-[var(--muted-foreground)] hover:text-foreground"
          >
            {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </button>
        </td>
      </tr>
      {open && (
        <tr className="border-t border-[var(--border)]/60 bg-[var(--secondary)]/40">
          <td colSpan={12} className="px-1 py-2">
            <ul className="space-y-1">
              {row.reads.map((read) => (
                <li key={read.label} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="w-40 shrink-0 text-[var(--muted-foreground)]">{read.label}</span>
                  <span className={cn("w-32 shrink-0 font-medium", TONE_TEXT[read.tone])}>
                    {read.value}
                  </span>
                  <span className="text-[10px] text-[var(--muted-foreground)]">{read.why}</span>
                </li>
              ))}
              {row.unavailable.length > 0 && (
                <li className="text-[10px] text-[var(--muted-foreground)]">
                  Not computable on {row.bars} bars: {row.unavailable.join(", ")}.
                </li>
              )}
            </ul>
          </td>
        </tr>
      )}
    </>
  );
}
