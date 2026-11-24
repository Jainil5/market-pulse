"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { Pill, Sparkline } from "@/components/ui-kit";
import { changeTone, formatINR, formatPct, formatVolume } from "@/lib/format";
import type { Quote } from "@/lib/types";
import { cn } from "@/lib/utils";

type SortKey = "symbol" | "last" | "day" | "week" | "volume";

const COLUMNS: { key: SortKey; label: string; numeric?: boolean }[] = [
  { key: "symbol", label: "Symbol" },
  { key: "last", label: "Last", numeric: true },
  { key: "day", label: "1D", numeric: true },
  { key: "week", label: "1W", numeric: true },
  { key: "volume", label: "Volume", numeric: true },
];

function sortQuotes(rows: Quote[], key: SortKey, asc: boolean): Quote[] {
  const dir = asc ? 1 : -1;
  const value = (q: Quote) =>
    key === "symbol"
      ? q.symbol
      : key === "last"
        ? q.last
        : key === "day"
          ? (q.dayChangePct ?? Number.NEGATIVE_INFINITY)
          : key === "week"
            ? (q.weekChangePct ?? Number.NEGATIVE_INFINITY)
            : q.volume;
  return [...rows].sort((a, b) => {
    const av = value(a);
    const bv = value(b);
    if (typeof av === "string" || typeof bv === "string") {
      return String(av).localeCompare(String(bv)) * dir;
    }
    return (av - bv) * dir;
  });
}

/**
 * The core board table: dense, sortable, sparkline per row. Every number comes
 * from the pipeline CSVs; the live equivalent is one click away in TradingView.
 */
export function QuotesTable({
  rows,
  initialSort = "volume",
  limit = 40,
  emptyLabel = "No rows match the current filters.",
}: {
  rows: Quote[];
  initialSort?: SortKey;
  limit?: number;
  emptyLabel?: string;
}) {
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({
    key: initialSort,
    asc: initialSort === "symbol",
  });
  const [visible, setVisible] = useState(limit);

  const sorted = useMemo(() => sortQuotes(rows, sort.key, sort.asc), [rows, sort]);
  const shown = sorted.slice(0, visible);

  function toggle(key: SortKey) {
    setSort((current) =>
      current.key === key ? { key, asc: !current.asc } : { key, asc: key === "symbol" },
    );
    setVisible(limit);
  }

  if (rows.length === 0) {
    return <p className="px-1 py-6 text-center text-sm text-[var(--muted-foreground)]">{emptyLabel}</p>;
  }

  return (
    <div className="space-y-2">
      <div className="scrollbar-thin max-h-[62vh] overflow-auto rounded border border-[var(--border)]">
        <table className="mi-table">
          <thead>
            <tr>
              {COLUMNS.map((column) => (
                <th key={column.key} className={cn(column.numeric && "text-right")}>
                  <button
                    type="button"
                    onClick={() => toggle(column.key)}
                    className="inline-flex items-center gap-1 uppercase tracking-wider text-[var(--muted-foreground)] hover:text-foreground"
                  >
                    {column.label}
                    {sort.key === column.key ? (
                      sort.asc ? (
                        <ArrowUp className="size-3 text-[var(--brand)]" />
                      ) : (
                        <ArrowDown className="size-3 text-[var(--brand)]" />
                      )
                    ) : (
                      <ArrowUpDown className="size-3 opacity-40" />
                    )}
                  </button>
                </th>
              ))}
              <th className="hidden text-right md:table-cell">Trend</th>
              <th className="hidden text-right lg:table-cell">Sector</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((quote) => (
              <tr key={quote.symbol}>
                <td>
                  <Link href={`/stocks/${quote.symbol}`} className="block min-w-0">
                    <span className="font-semibold text-foreground hover:text-[var(--brand)]">
                      {quote.symbol}
                    </span>
                    <span className="block max-w-[220px] truncate text-xs text-[var(--muted-foreground)]">
                      {quote.company}
                    </span>
                  </Link>
                </td>
                <td className="text-right tabular-nums">{formatINR(quote.last)}</td>
                <td className={cn("text-right tabular-nums", changeTone(quote.dayChangePct))}>
                  {formatPct(quote.dayChangePct)}
                </td>
                <td className={cn("hidden text-right tabular-nums sm:table-cell", changeTone(quote.weekChangePct))}>
                  {formatPct(quote.weekChangePct)}
                </td>
                <td className="text-right text-xs tabular-nums text-[var(--muted-foreground)]">
                  {formatVolume(quote.volume)}
                  {quote.avgVolume20 && quote.volume >= quote.avgVolume20 * 2 ? (
                    <Pill tone="warn" className="ml-1.5">
                      {Math.round(quote.volume / quote.avgVolume20)}×
                    </Pill>
                  ) : null}
                </td>
                <td className="hidden text-right md:table-cell">
                  <Sparkline points={quote.series.map((p) => p.close)} width={96} height={26} />
                </td>
                <td className="hidden text-xs text-[var(--muted-foreground)] lg:table-cell">
                  {quote.sector ?? "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between text-xs text-[var(--muted-foreground)]">
        <span>
          {shown.length} of {rows.length} rows · last close {rows[0]?.lastDate ?? "—"}
        </span>
        {visible < sorted.length && (
          <button
            type="button"
            onClick={() => setVisible((v) => v + limit)}
            className="rounded border border-[var(--border)] px-2 py-1 hover:border-[var(--brand)] hover:text-foreground"
          >
            Show {Math.min(limit, sorted.length - visible)} more
          </button>
        )}
      </div>
    </div>
  );
}

/** Compact one-line-per-symbol list used in side panels (gainers, losers, peers). */
export function MiniQuoteList({
  rows,
  emptyLabel = "No price history loaded for this bucket yet.",
  meta = "day",
}: {
  rows: Quote[];
  emptyLabel?: string;
  meta?: "day" | "week" | "volume";
}) {
  if (rows.length === 0) {
    return <p className="py-4 text-center text-xs text-[var(--muted-foreground)]">{emptyLabel}</p>;
  }
  return (
    <div className="divide-y divide-[var(--border)]/70">
      {rows.map((quote) => {
        const value =
          meta === "day" ? quote.dayChangePct : meta === "week" ? quote.weekChangePct : quote.volume;
        const display = meta === "volume" ? formatVolume(quote.volume) : formatPct(value);
        return (
          <Link
            key={quote.symbol}
            href={`/stocks/${quote.symbol}`}
            className="flex items-center justify-between gap-3 px-1 py-2 text-sm transition-colors hover:bg-[var(--accent)]/60"
          >
            <span className="min-w-0">
              <span className="font-semibold">{quote.symbol}</span>
              <span className="ml-2 hidden max-w-[180px] truncate text-xs text-[var(--muted-foreground)] sm:inline">
                {quote.company}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-3">
              <span className="hidden tabular-nums text-xs text-[var(--muted-foreground)] sm:inline">
                {formatINR(quote.last)}
              </span>
              <span
                className={cn(
                  "w-20 text-right text-xs font-medium tabular-nums",
                  meta === "volume" ? "text-[var(--muted-foreground)]" : changeTone(value),
                )}
              >
                {display}
              </span>
            </span>
          </Link>
        );
      })}
    </div>
  );
}
