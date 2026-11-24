"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Bell, BookmarkPlus, Download, Plus, Star, Trash2, X } from "lucide-react";
import { MiniQuoteList, QuotesTable } from "@/components/quotes-table";
import { Panel, Pill, StatTile } from "@/components/ui-kit";
import { formatPct } from "@/lib/format";
import { breadth, topByChange } from "@/lib/market";
import { STORAGE_KEYS, downloadJson, localId, useLocalState } from "@/lib/storage";
import type { Quote, Stock, Watchlist } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Multi-list watchlists, kept in this browser only (mirrors the Supabase
 * `watchlists` table so server sync later is a swap, not a rewrite).
 */
export function WatchlistBoard({
  quotes,
  stocks,
  newsCounts = {},
}: {
  quotes: Quote[];
  stocks: Stock[];
  newsCounts?: Record<string, number>;
}) {
  const { value: lists, setValue: setLists, hydrated } = useLocalState<Watchlist[]>(
    STORAGE_KEYS.watchlists,
    [],
  );
  const { value: storedActive, setValue: setActiveId } = useLocalState<string>(
    STORAGE_KEYS.activeWatchlist,
    "",
  );
  const [draft, setDraft] = useState("");
  const [newList, setNewList] = useState("");
  const [note, setNote] = useState<string | null>(null);

  const quoteMap = useMemo(() => new Map(quotes.map((q) => [q.symbol, q])), [quotes]);
  const active: Watchlist | undefined =
    lists.find((list) => list.id === storedActive) ?? lists[0];

  const rows = useMemo(
    () => (active?.symbols ?? []).map((symbol) => quoteMap.get(symbol)).filter((q): q is Quote => !!q),
    [active?.symbols, quoteMap],
  );

  const missing = useMemo(
    () => (active?.symbols ?? []).filter((symbol) => !quoteMap.has(symbol)),
    [active?.symbols, quoteMap],
  );

  const stats = useMemo(() => breadth(rows), [rows]);
  const best = rows.length ? topByChange(rows, "up", 1)[0] : undefined;
  const worst = rows.length ? topByChange(rows, "down", 1)[0] : undefined;

  function mutate(targetId: string, fn: (list: Watchlist) => Watchlist) {
    setLists((current) => current.map((list) => (list.id === targetId ? fn(list) : list)));
  }

  function addSymbol(raw: string) {
    const symbol = raw.trim().toUpperCase();
    if (!symbol || !active) return;
    if (!quoteMap.has(symbol) && !stocks.some((s) => s.symbol === symbol)) {
      setNote(`${symbol} is not in the stock master — check the spelling or rerun the pipeline.`);
      return;
    }
    if (active.symbols.includes(symbol)) {
      setNote(`${symbol} is already in ${active.name}.`);
      return;
    }
    mutate(active.id, (list) => ({ ...list, symbols: [...list.symbols, symbol] }));
    setDraft("");
    setNote(null);
  }

  function createList() {
    const name = newList.trim() || `Watchlist ${lists.length + 1}`;
    const created: Watchlist = {
      id: localId("wl"),
      name,
      symbols: [],
      createdAt: new Date().toISOString(),
    };
    setLists((current) => [...current, created]);
    setActiveId(created.id);
    setNewList("");
    setNote(`Created ${name}.`);
  }

  function deleteList(id: string) {
    const remaining = lists.filter((list) => list.id !== id);
    setLists(remaining);
    setActiveId(remaining[0]?.id ?? "");
  }

  const suggestions = draft.trim()
    ? stocks
        .filter(
          (stock) =>
            !active?.symbols.includes(stock.symbol) &&
            (stock.symbol.toLowerCase().includes(draft.trim().toLowerCase()) ||
              stock.company_name.toLowerCase().includes(draft.trim().toLowerCase())),
        )
        .slice(0, 6)
    : [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {lists.map((list) => (
          <button
            key={list.id}
            type="button"
            onClick={() => setActiveId(list.id)}
            className={cn(
              "flex items-center gap-1.5 rounded border px-2.5 py-1.5 text-xs transition-colors",
              active?.id === list.id
                ? "border-[var(--brand)] bg-[var(--brand)]/15 text-foreground"
                : "border-[var(--border)] text-[var(--muted-foreground)] hover:text-foreground",
            )}
          >
            <Star className="size-3.5" />
            {list.name}
            <span className="tabular-nums opacity-70">{list.symbols.length}</span>
          </button>
        ))}
        <input
          value={newList}
          onChange={(event) => setNewList(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && createList()}
          placeholder="New list name"
          className="w-40 rounded border border-[var(--input)] bg-[var(--secondary)] px-2 py-1.5 text-xs outline-none focus:border-[var(--brand)]"
        />
        <button
          type="button"
          onClick={createList}
          className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1.5 text-xs text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
        >
          <Plus className="size-3.5" />
          Add list
        </button>
      </div>

      {!hydrated ? (
        <p className="text-sm text-[var(--muted-foreground)]">Loading your lists from this browser…</p>
      ) : !active ? (
        <Panel title="No watchlist yet" subtitle="Lists live in this browser — nothing is uploaded.">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <button
              type="button"
              onClick={createList}
              className="inline-flex items-center gap-1.5 rounded bg-[var(--brand)] px-3 py-1.5 text-xs font-medium text-white"
            >
              <BookmarkPlus className="size-3.5" />
              Create “{newList.trim() || "Core watchlist"}”
            </button>
            <span className="text-xs text-[var(--muted-foreground)]">
              or open the <Link href="/stocks" className="text-[var(--brand)] hover:underline">stock directory</Link> and add symbols from a detail page.
            </span>
          </div>
        </Panel>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <StatTile label="Symbols tracked" value={active.symbols.length} hint={`${missing.length} without prices`} />
            <StatTile
              label="Breadth today"
              value={`${stats.advancers}↑ ${stats.decliners}↓`}
              tone={stats.advancers >= stats.decliners ? "up" : "down"}
              hint="last session"
            />
            <StatTile label="Mean move" value={formatPct(stats.avgMove)} tone={stats.avgMove >= 0 ? "up" : "down"} />
            <StatTile
              label="Best / worst"
              value={
                <span className="text-sm">
                  <span className="text-[var(--up)]">{best ? `${best.symbol} ${formatPct(best.dayChangePct)}` : "—"}</span>
                  <span className="mx-1 text-[var(--muted-foreground)]">/</span>
                  <span className="text-[var(--down)]">{worst ? `${worst.symbol} ${formatPct(worst.dayChangePct)}` : "—"}</span>
                </span>
              }
            />
          </div>

          <Panel
            title={active.name}
            subtitle="Add by symbol; click a row for the full TradingView page"
            actions={
              <>
                <button
                  type="button"
                  onClick={() =>
                    mutate(active.id, (list) => ({
                      ...list,
                      symbols: [
                        ...new Set([
                          ...list.symbols,
                          ...topByChange(quotes, "up", 5).map((q) => q.symbol),
                        ]),
                      ],
                    }))
                  }
                  className="rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
                >
                  + top gainers
                </button>
                <button
                  type="button"
                  onClick={() => downloadJson(`${active.name.replace(/\s+/g, "-").toLowerCase()}.json`, active)}
                  className="rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
                >
                  <Download className="mr-1 inline size-3" />
                  export
                </button>
                <button
                  type="button"
                  onClick={() => deleteList(active.id)}
                  className="rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--down)] hover:border-[var(--down)]"
                >
                  <Trash2 className="size-3" />
                </button>
              </>
            }
          >
            <div className="flex flex-wrap items-start gap-2">
              <div className="min-w-[220px] flex-1">
                <div className="flex gap-2">
                  <input
                    value={draft}
                    onChange={(event) => {
                      setDraft(event.target.value);
                      setNote(null);
                    }}
                    onKeyDown={(event) => event.key === "Enter" && addSymbol(draft)}
                    placeholder="Add symbol, e.g. RELIANCE"
                    list="mi-symbol-options"
                    className="min-w-0 flex-1 rounded border border-[var(--input)] bg-[var(--secondary)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--brand)]"
                  />
                  <button
                    type="button"
                    onClick={() => addSymbol(draft)}
                    className="rounded bg-[var(--brand)] px-3 py-1.5 text-xs font-medium text-white"
                  >
                    Add
                  </button>
                </div>
                <datalist id="mi-symbol-options">
                  {stocks.slice(0, 400).map((stock) => (
                    <option key={stock.stock_id} value={stock.symbol}>
                      {stock.company_name}
                    </option>
                  ))}
                </datalist>
                {note && <p className="mt-1.5 text-xs text-amber-400">{note}</p>}
                {suggestions.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {suggestions.map((stock) => (
                      <button
                        key={stock.stock_id}
                        type="button"
                        onClick={() => addSymbol(stock.symbol)}
                        className="rounded border border-[var(--border)] px-2 py-1 text-[11px] hover:border-[var(--brand)]"
                      >
                        <span className="font-semibold">{stock.symbol}</span>
                        <span className="ml-1 text-[var(--muted-foreground)]">
                          {stock.company_name.slice(0, 28)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex max-w-full flex-wrap gap-1.5">
                {active.symbols.map((symbol) => (
                  <span
                    key={symbol}
                    className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--secondary)] py-1 pl-2 pr-1 text-xs"
                  >
                    <Link href={`/stocks/${symbol}`} className="font-semibold hover:text-[var(--brand)]">
                      {symbol}
                    </Link>
                    {newsCounts[symbol] ? (
                      <Pill tone="brand">{newsCounts[symbol]} news</Pill>
                    ) : !quoteMap.has(symbol) ? (
                      <Pill tone="warn">no prices</Pill>
                    ) : null}
                    <Link
                      href={`/alerts?symbol=${encodeURIComponent(symbol)}`}
                      title="Alert on this symbol"
                      className="text-[var(--muted-foreground)] hover:text-[var(--brand)]"
                    >
                      <Bell className="size-3" />
                    </Link>
                    <button
                      type="button"
                      onClick={() => mutate(active.id, (list) => ({ ...list, symbols: list.symbols.filter((s) => s !== symbol) }))}
                      className="text-[var(--muted-foreground)] hover:text-[var(--down)]"
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
                {active.symbols.length === 0 && (
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Empty list — add a symbol above.
                  </p>
                )}
              </div>
            </div>
          </Panel>

          <Panel title="Board" subtitle="Prices are the pipeline's last close; TradingView shows the live quote">
            <QuotesTable
              rows={rows}
              initialSort="day"
              limit={25}
              emptyLabel="None of these symbols have price CSVs yet — run the market-data job."
            />
          </Panel>

          {(best || worst) && (
            <div className="grid gap-3 md:grid-cols-2">
              <Panel title="Weekly leaders in this list">
                <MiniQuoteList rows={[...rows].sort((a, b) => (b.weekChangePct ?? -99) - (a.weekChangePct ?? -99)).slice(0, 5)} meta="week" />
              </Panel>
              <Panel title="Weekly laggards in this list">
                <MiniQuoteList rows={[...rows].sort((a, b) => (a.weekChangePct ?? 99) - (b.weekChangePct ?? 99)).slice(0, 5)} meta="week" />
              </Panel>
            </div>
          )}

          {missing.length > 0 && (
            <p className="text-xs text-[var(--muted-foreground)]">
              {missing.join(", ")} — in the stock master but no rows in data/prices yet. TradingView
              charts still work for them on the detail page.
            </p>
          )}
        </>
      )}
    </div>
  );
}
