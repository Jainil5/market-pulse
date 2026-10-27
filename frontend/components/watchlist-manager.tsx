"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Stock } from "@/lib/types";

const STORAGE_KEY = "marketpuls…list";

/**
 * Browser-local watchlist. No accounts and nothing leaves the device —
 * multi-device sync arrives with Supabase (migrations already in repo).
 */
function readStored(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function WatchlistManager({ stocks }: { stocks: Stock[] }) {
  const [symbols, setSymbols] = useState<string[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [query, setQuery] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    // One-time hydration of the browser-local watchlist; localStorage is only
    // available client-side, so this cannot run during the server render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSymbols(readStored());
    setHydrated(true);
  }, []);

  function persist(next: string[]) {
    setSymbols(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      setFeedback("Could not save to localStorage (private browsing?).");
    }
  }

  const stockBySymbol = new Map(stocks.map((s) => [s.symbol.toUpperCase(), s]));

  function addSymbol() {
    const symbol = query.trim().toUpperCase();
    if (!symbol) return;
    if (!stockBySymbol.has(symbol)) {
      setFeedback(`${symbol} is not in the stock master yet.`);
      return;
    }
    if (symbols.includes(symbol)) {
      setFeedback(`${symbol} is already on your watchlist.`);
      return;
    }
    persist([...symbols, symbol]);
    setQuery("");
    setFeedback(null);
  }

  const matches = query.trim()
    ? stocks
        .filter(
          (s) =>
            !symbols.includes(s.symbol) &&
            (s.symbol.toLowerCase().includes(query.toLowerCase()) ||
              s.company_name.toLowerCase().includes(query.toLowerCase())),
        )
        .slice(0, 6)
    : [];

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="flex gap-2">
          <Input
            placeholder="Add symbol, e.g. RELIANCE"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setFeedback(null);
            }}
            onKeyDown={(e) => e.key === "Enter" && addSymbol()}
            className="max-w-xs"
          />
          <Button onClick={addSymbol}>Add</Button>
        </div>
        {feedback && <p className="text-sm text-amber-600">{feedback}</p>}
        {matches.length > 0 && (
          <div className="flex max-w-xs flex-col gap-1 text-sm">
            {matches.map((s) => (
              <button
                key={s.stock_id}
                type="button"
                className="rounded border px-2 py-1 text-left hover:bg-muted/50"
                onClick={() => {
                  persist([...symbols, s.symbol]);
                  setQuery("");
                  setFeedback(null);
                }}
              >
                <span className="font-medium">{s.symbol}</span>{" "}
                <span className="text-muted-foreground">{s.company_name}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {!hydrated ? (
        <p className="text-sm text-muted-foreground">Loading your watchlist…</p>
      ) : symbols.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nothing tracked yet. Added symbols are stored locally in this browser.
        </p>
      ) : (
        <div className="space-y-2">
          {symbols.map((symbol) => {
            const stock = stockBySymbol.get(symbol);
            return (
              <div
                key={symbol}
                className="flex items-center justify-between rounded-lg border p-3 text-sm"
              >
                {stock ? (
                  <Link href={`/stocks/${stock.symbol}`} className="font-medium hover:underline">
                    {stock.symbol}
                    <span className="ml-2 font-normal text-muted-foreground">
                      {stock.company_name}
                    </span>
                  </Link>
                ) : (
                  <span className="font-medium">
                    {symbol}
                    <span className="ml-2 font-normal text-muted-foreground">
                      not in current stock master
                    </span>
                  </span>
                )}
                <Button variant="ghost" size="sm" onClick={() => persist(symbols.filter((s) => s !== symbol))}>
                  Remove
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
