"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Search, Table2 } from "lucide-react";
import { MiniQuoteList, QuotesTable } from "@/components/quotes-table";
import { Pill } from "@/components/ui-kit";
import { sectorStats } from "@/lib/market";
import type { Quote, Stock } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Stock directory + board. The stock master (data/stocks.csv) decides what
 * exists; the price CSVs decide what has numbers. Listings without prices stay
 * visible so the directory never looks incomplete.
 */
export function StockBoard({
  quotes,
  stocks,
  initialSector = "",
  initialQuery = "",
}: {
  quotes: Quote[];
  stocks: Stock[];
  initialSector?: string;
  initialQuery?: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [sector, setSector] = useState(initialSector);
  const [showUnpriced, setShowUnpriced] = useState(false);

  const sectors = useMemo(() => sectorStats(quotes), [quotes]);
  const priced = useMemo(() => new Set(quotes.map((q) => q.symbol)), [quotes]);

  const needle = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    return quotes.filter((quote) => {
      if (sector && (quote.sector ?? "Unclassified") !== sector) return false;
      if (!needle) return true;
      return (
        quote.symbol.toLowerCase().includes(needle) ||
        quote.company.toLowerCase().includes(needle) ||
        (quote.sector ?? "").toLowerCase().includes(needle)
      );
    });
  }, [quotes, sector, needle]);

  const unpriced = useMemo(
    () =>
      stocks.filter(
        (stock) =>
          !priced.has(stock.symbol) &&
          (!sector || (stock.sector ?? "Unclassified") === sector) &&
          (!needle ||
            stock.symbol.toLowerCase().includes(needle) ||
            stock.company_name.toLowerCase().includes(needle) ||
            (stock.sector ?? "").toLowerCase().includes(needle)),
      ),
    [stocks, priced, sector, needle],
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--muted-foreground)]" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter symbol, company or sector"
            className="w-full rounded border border-[var(--input)] bg-[var(--secondary)] py-1.5 pl-8 pr-3 text-sm outline-none placeholder:text-[var(--muted-foreground)] focus:border-[var(--brand)]"
          />
        </div>
        {sector && (
          <button
            type="button"
            onClick={() => setSector("")}
            className="rounded border border-[var(--brand)]/50 bg-[var(--brand)]/15 px-2 py-1 text-xs text-[var(--brand)]"
          >
            {sector} ✕
          </button>
        )}
        <span className="text-xs text-[var(--muted-foreground)]">
          {filtered.length} priced · {unpriced.length} without prices
        </span>
      </div>

      <div className="scrollbar-thin flex gap-1.5 overflow-x-auto pb-1">
        <button
          type="button"
          onClick={() => setSector("")}
          className={cn(
            "shrink-0 rounded border px-2 py-1 text-xs transition-colors",
            sector
              ? "border-[var(--border)] text-[var(--muted-foreground)] hover:text-foreground"
              : "border-[var(--brand)] bg-[var(--brand)]/15 text-[var(--brand)]",
          )}
        >
          All sectors
        </button>
        {sectors.map((stat) => (
          <button
            key={stat.sector}
            type="button"
            onClick={() => setSector(stat.sector)}
            className={cn(
              "flex shrink-0 items-center gap-1.5 rounded border px-2 py-1 text-xs transition-colors",
              sector === stat.sector
                ? "border-[var(--brand)] bg-[var(--brand)]/15 text-foreground"
                : "border-[var(--border)] text-[var(--muted-foreground)] hover:border-[var(--input)] hover:text-foreground",
            )}
            title={`${stat.advancers} up / ${stat.decliners} down across ${stat.count} stocks`}
          >
            {stat.sector}
            <span
              className={cn(
                "tabular-nums",
                stat.avg >= 0 ? "text-[var(--up)]" : "text-[var(--down)]",
              )}
            >
              {stat.avg >= 0 ? "+" : ""}
              {stat.avg.toFixed(1)}%
            </span>
          </button>
        ))}
      </div>

      <QuotesTable rows={filtered} emptyLabel="No priced stock matches this filter — clear it, or check the directory below." />

      {unpriced.length > 0 && (
        <div className="rounded border border-dashed border-[var(--border)] p-3">
          <button
            type="button"
            onClick={() => setShowUnpriced((value) => !value)}
            className="flex w-full items-center justify-between gap-2 text-left"
          >
            <span className="flex items-center gap-2 text-sm font-medium">
              <Table2 className="size-4 text-[var(--muted-foreground)]" />
              {unpriced.length} listings in the stock master with no price CSV yet
            </span>
            <span className="text-xs text-[var(--muted-foreground)]">
              {showUnpriced ? "hide" : "show"}
            </span>
          </button>
          {showUnpriced && (
            <>
              <p className="mt-2 text-xs text-[var(--muted-foreground)]">
                Run <code>python -m jobs.update_market_data</code> to fetch history for the whole
                master. These still have TradingView charts — the deep link works for any NSE symbol.
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {unpriced.slice(0, 120).map((stock) => (
                  <Link
                    key={stock.stock_id}
                    href={`/stocks/${stock.symbol}`}
                    title={stock.company_name}
                    className="rounded border border-[var(--border)] px-1.5 py-0.5 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
                  >
                    {stock.symbol}
                  </Link>
                ))}
                {unpriced.length > 120 && <Pill tone="muted">+{unpriced.length - 120} more</Pill>}
              </div>
            </>
          )}
        </div>
      )}

      {filtered.length > 1 && (
        <div className="grid gap-3 md:grid-cols-2">
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">Biggest movers in this view</h3>
            </div>
            <div className="panel-body pt-1">
              <MiniQuoteList
                rows={[...filtered]
                  .filter((q) => q.dayChangePct != null)
                  .sort((a, b) => Math.abs(b.dayChangePct!) - Math.abs(a.dayChangePct!))
                  .slice(0, 6)}
              />
            </div>
          </div>
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">Most traded in this view</h3>
            </div>
            <div className="panel-body pt-1">
              <MiniQuoteList rows={[...filtered].sort((a, b) => b.volume - a.volume).slice(0, 6)} meta="volume" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
