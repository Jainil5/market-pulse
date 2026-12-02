"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Bell, Briefcase, Download, Layers, Plus, Trash2, X } from "lucide-react";
import { Panel, Pill, Sparkline, StatTile } from "@/components/ui-kit";
import {
  changeTone,
  formatAmount,
  formatCompactINR,
  formatINR,
  formatPct,
  formatSignedINR,
} from "@/lib/format";
import { PortfolioAnalytics } from "@/components/portfolio-analytics";
import { buildPositions, portfolioTotals, sectorExposure, topWeight } from "@/lib/portfolio";
import { STORAGE_KEYS, downloadJson, useLocalState } from "@/lib/storage";
import type { Holding, Quote } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Portfolio dashboard over the local snapshot: holdings live in this browser,
 * prices come from data/prices/*.csv, so every figure is "at last close".
 * Live marks belong to TradingView — hence the deep link on each row.
 */
export function PortfolioBoard({
  quotes,
  initialSymbol = "",
}: {
  quotes: Quote[];
  initialSymbol?: string;
}) {
  const { value: holdings, setValue: setHoldings, hydrated } = useLocalState<Holding[]>(
    STORAGE_KEYS.portfolio,
    [],
  );
  const [form, setForm] = useState({ symbol: initialSymbol.toUpperCase(), quantity: "", avgPrice: "" });
  const [note, setNote] = useState<string | null>(null);

  const quoteMap = useMemo(() => new Map(quotes.map((q) => [q.symbol, q])), [quotes]);
  const positions = useMemo(() => buildPositions(holdings, quoteMap), [holdings, quoteMap]);
  const totals = useMemo(() => portfolioTotals(positions), [positions]);
  const sectors = useMemo(() => sectorExposure(positions), [positions]);
  const concentration = topWeight(positions);

  function submit() {
    const symbol = form.symbol.trim().toUpperCase();
    const quantity = Number(form.quantity);
    const avgPrice = Number(form.avgPrice);
    if (!symbol) return setNote("Pick a symbol.");
    if (!Number.isFinite(quantity) || quantity <= 0) return setNote("Quantity must be positive.");
    if (!Number.isFinite(avgPrice) || avgPrice <= 0) return setNote("Average price must be positive.");
    const next = [
      ...holdings.filter((h) => h.symbol.toUpperCase() !== symbol),
      { symbol, quantity, avgPrice },
    ];
    setHoldings(next);
    setForm({ symbol: "", quantity: "", avgPrice: "" });
    setNote(`${symbol} saved · ${quantity} shares @ ${formatINR(avgPrice)}.`);
  }

  function seed() {
    const picks = [...quotes].sort((a, b) => b.volume - a.volume).slice(0, 5);
    setHoldings(
      picks.map((quote) => ({
        symbol: quote.symbol,
        quantity: Math.max(10, Math.round(200000 / quote.last / 10) * 10),
        avgPrice: Math.round(quote.last * 0.93 * 100) / 100,
      })),
    );
    setNote("Loaded a 5-line sample book at ~93% of last close — edit or clear any time.");
  }

  if (!hydrated) {
    return <p className="text-sm text-[var(--muted-foreground)]">Loading your book from this browser…</p>;
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <StatTile label="Invested" value={formatCompactINR(totals.invested)} hint={`${positions.length} lines`} />
        <StatTile
          label="Value at last close"
          value={formatCompactINR(totals.value)}
          hint={totals.unpriced ? `${totals.unpriced} unpriced` : "all priced"}
        />
        <StatTile
          label="Overall P&L"
          value={formatSignedINR(totals.pnl)}
          tone={totals.pnl >= 0 ? "up" : "down"}
          delta={<span className={cn("text-xs font-medium", changeTone(totals.pnlPct))}>{formatPct(totals.pnlPct)}</span>}
          hint={
            totals.unpriced > 0
              ? `${totals.unpriced} unpriced line${totals.unpriced === 1 ? "" : "s"} excluded`
              : undefined
          }
        />
        <StatTile
          label="Day P&L"
          value={formatSignedINR(totals.dayPnl)}
          tone={totals.dayPnl >= 0 ? "up" : "down"}
          delta={<span className={cn("text-xs font-medium", changeTone(totals.dayPnlPct))}>{formatPct(totals.dayPnlPct)}</span>}
          hint="close over close"
        />
      </div>

      <Panel
        title="Positions"
        subtitle="Stored in this browser · priced against the pipeline's latest session"
        actions={
          <>
            {holdings.length > 0 && (
              <button
                type="button"
                onClick={() => downloadJson("market-intelligence-portfolio.json", holdings)}
                className="rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
              >
                <Download className="mr-1 inline size-3" />
                export
              </button>
            )}
            {holdings.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setHoldings([]);
                  setNote("Book cleared.");
                }}
                className="rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--down)] hover:border-[var(--down)]"
              >
                <Trash2 className="size-3" />
              </button>
            )}
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={form.symbol}
            onChange={(event) => setForm((f) => ({ ...f, symbol: event.target.value.toUpperCase() }))}
            placeholder="SYMBOL"
            list="mi-symbol-options"
            className="w-32 rounded border border-[var(--input)] bg-[var(--secondary)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--brand)]"
          />
          <input
            value={form.quantity}
            onChange={(event) => setForm((f) => ({ ...f, quantity: event.target.value }))}
            placeholder="Qty"
            inputMode="numeric"
            className="w-24 rounded border border-[var(--input)] bg-[var(--secondary)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--brand)]"
          />
          <div className="flex items-center gap-1">
            <input
              value={form.avgPrice}
              onChange={(event) => setForm((f) => ({ ...f, avgPrice: event.target.value }))}
              placeholder="Avg buy ₹"
              inputMode="decimal"
              className="w-28 rounded border border-[var(--input)] bg-[var(--secondary)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--brand)]"
            />
            <button
              type="button"
              onClick={() => {
                const quote = quoteMap.get(form.symbol.trim().toUpperCase());
                if (quote) setForm((f) => ({ ...f, avgPrice: String(quote.last) }));
              }}
              className="rounded border border-[var(--border)] px-2 py-1.5 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)]"
              title="Fill with the last close from data/prices"
            >
              last
            </button>
          </div>
          <button
            type="button"
            onClick={submit}
            className="inline-flex items-center gap-1.5 rounded bg-[var(--brand)] px-3 py-1.5 text-xs font-medium text-white"
          >
            <Plus className="size-3.5" />
            Save position
          </button>
          {holdings.length === 0 && (
            <button
              type="button"
              onClick={seed}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
            >
              <Briefcase className="size-3.5" />
              Load a sample book
            </button>
          )}
        </div>
        {note && <p className="mt-2 text-xs text-amber-400">{note}</p>}
        {holdings.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--muted-foreground)]">
            No positions yet. Add a line manually, or load the sample book to see how allocation,
            P&amp;L and sector concentration render.
          </p>
        ) : (
          <div className="scrollbar-thin mt-3 max-h-[54vh] overflow-auto rounded border border-[var(--border)]">
            <table className="mi-table">
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th className="text-right">Qty</th>
                  <th className="text-right">Avg</th>
                  <th className="text-right">Last</th>
                  <th className="text-right">Value</th>
                  <th className="text-right">P&amp;L</th>
                  <th className="text-right">Day</th>
                  <th className="text-right">Weight</th>
                  <th className="hidden text-right md:table-cell">Trend</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {positions.map((position) => (
                  <tr key={position.holding.symbol}>
                    <td>
                      <Link
                        href={`/stocks/${position.holding.symbol}`}
                        className="font-semibold hover:text-[var(--brand)]"
                      >
                        {position.holding.symbol}
                      </Link>
                      <span className="block max-w-[170px] truncate text-xs text-[var(--muted-foreground)]">
                        {position.quote?.company ?? "not in data/prices"}
                      </span>
                    </td>
                    <td className="text-right tabular-nums">{position.holding.quantity}</td>
                    <td className="text-right tabular-nums text-[var(--muted-foreground)]">
                      {formatINR(position.holding.avgPrice)}
                    </td>
                    <td className="text-right tabular-nums">{formatINR(position.last)}</td>
                    <td className="text-right tabular-nums">{formatCompactINR(position.value)}</td>
                    <td className={cn("text-right tabular-nums", changeTone(position.pnl))}>
                      {formatSignedINR(position.pnl)}
                      <span className="block text-[10px] opacity-80">{formatPct(position.pnlPct)}</span>
                    </td>
                    <td className={cn("text-right text-xs tabular-nums", changeTone(position.dayPnl))}>
                      {formatSignedINR(position.dayPnl)}
                    </td>
                    <td className="text-right text-xs tabular-nums text-[var(--muted-foreground)]">
                      {position.weight.toFixed(1)}%
                    </td>
                    <td className="hidden text-right md:table-cell">
                      {position.quote ? (
                        <Sparkline points={position.quote.series.map((p) => p.close)} width={80} height={24} />
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="whitespace-nowrap text-right">
                      <Link
                        href={`/alerts?symbol=${encodeURIComponent(position.holding.symbol)}&kind=change_up&value=3`}
                        title="Alert if it moves 3%"
                        className="mr-1 inline-block text-[var(--muted-foreground)] hover:text-[var(--brand)]"
                      >
                        <Bell className="size-3.5" />
                      </Link>
                      <button
                        type="button"
                        onClick={() => setHoldings(holdings.filter((h) => h.symbol !== position.holding.symbol))}
                        className="text-[var(--muted-foreground)] hover:text-[var(--down)]"
                      >
                        <X className="size-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {positions.length > 0 && (
        <div className="grid gap-3 lg:grid-cols-2">
          <Panel title="Allocation" subtitle="Share of the book at last close">
            <div className="space-y-2">
              {positions.slice(0, 10).map((position) => (
                <div key={position.holding.symbol} className="text-xs">
                  <div className="flex items-center justify-between">
                    <Link
                      href={`/stocks/${position.holding.symbol}`}
                      className="font-medium hover:text-[var(--brand)]"
                    >
                      {position.holding.symbol}
                    </Link>
                    <span className="tabular-nums text-[var(--muted-foreground)]">
                      {formatCompactINR(position.value)} · {position.weight.toFixed(1)}%
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--secondary)]">
                    <div
                      className={cn("h-full", (position.pnlPct ?? 0) >= 0 ? "bg-[var(--up)]" : "bg-[var(--down)]")}
                      style={{ width: `${Math.min(position.weight, 100)}%` }}
                    />
                  </div>
                </div>
              ))}
              <p className="pt-1 text-[11px] text-[var(--muted-foreground)]">
                Largest position is {concentration.toFixed(1)}% of the book.
                {concentration > 35 ? " Concentrated — size the risk before it moves." : ""}
              </p>
            </div>
          </Panel>

          <Panel title="Sector exposure" subtitle="Grouped by the sector tag on data/stocks.csv">
            <div className="space-y-2">
              {sectors.map((entry) => (
                <div key={entry.sector} className="text-xs">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <Layers className="size-3 text-[var(--muted-foreground)]" />
                      {entry.sector}
                    </span>
                    <span className="tabular-nums text-[var(--muted-foreground)]">
                      {formatAmount(entry.value)} · {entry.weight.toFixed(1)}%
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--secondary)]">
                    <div className="h-full bg-[var(--brand)]" style={{ width: `${Math.min(entry.weight, 100)}%` }} />
                  </div>
                </div>
              ))}
              <p className="pt-1 text-[11px] text-[var(--muted-foreground)]">
                {sectors.length} sectors · holdings whose symbol has no price CSV are excluded from
                these weights.
              </p>
            </div>
          </Panel>
        </div>
      )}

      {positions.length > 0 && <PortfolioAnalytics holdings={holdings} positions={positions} totals={totals} />}

      {totals.unpriced > 0 && (
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
          <Pill tone="warn">{totals.unpriced} unpriced</Pill>
          {formatCompactINR(totals.unpricedInvested)} of cost has no rows in data/prices. Run{" "}
          <code>python -m jobs.update_prices</code> — meanwhile that money is left out of P&amp;L rather
          than assumed flat or assumed lost.
          <Link href="/stocks" className="text-[var(--brand)] hover:underline">
            Check the directory
          </Link>
        </p>
      )}
    </div>
  );
}
