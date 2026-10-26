"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SetupNotice } from "@/components/setup-notice";
import { getSupabase, supabaseConfigured } from "@/lib/supabase";
import type { Stock } from "@/lib/types";

interface WatchlistRow {
  watchlist_id: string;
  stock_id: number;
  stocks: Stock | null;
}

export default function WatchlistPage() {
  const [userId, setUserId] = useState<string | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [watchlistId, setWatchlistId] = useState<string | null>(null);
  const [rows, setRows] = useState<WatchlistRow[]>([]);
  const [symbolInput, setSymbolInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  const supabase = supabaseConfigured ? getSupabase() : null;

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getUser().then(({ data }) => {
      setUserId(data.user?.id ?? null);
      setAuthChecked(true);
    });
  }, [supabase]);

  const load = useCallback(async () => {
    if (!supabase || !userId) return;
    // Ensure a single default watchlist exists (RLS: only our own rows visible).
    const { data: lists } = await supabase
      .from("watchlists")
      .select("id")
      .eq("name", "My Watchlist")
      .limit(1);
    let listId = lists?.[0]?.id ?? null;
    if (!listId) {
      const { data: created, error: createError } = await supabase
        .from("watchlists")
        .insert({ name: "My Watchlist" })
        .select("id")
        .single();
      if (createError || !created) {
        setError(createError?.message ?? "Could not create watchlist.");
        return;
      }
      listId = created.id as string;
    }
    setWatchlistId(listId);

    const { data, error: fetchError } = await supabase
      .from("watchlist_stocks")
      .select("watchlist_id, stock_id, stocks(*)")
      .eq("watchlist_id", listId);
    if (fetchError) setError(fetchError.message);
    else setError(null);
    // PostgREST types the 1-1 embedding as an array; normalize at runtime.
    const normalized = ((data ?? []) as unknown as Array<Record<string, unknown>>).map((r) => ({
      watchlist_id: r.watchlist_id as string,
      stock_id: r.stock_id as number,
      stocks: (Array.isArray(r.stocks) ? r.stocks[0] : r.stocks) as Stock | null,
    }));
    setRows(normalized);
  }, [supabase, userId]);

  useEffect(() => {
    // Initial data fetch for the Supabase session — all setState happens after
    // awaits (external-system sync), which this rule flags conservatively.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function addSymbol() {
    if (!supabase || !watchlistId) return;
    const symbol = symbolInput.trim().toUpperCase();
    if (!symbol) return;
    const { data: stock } = await supabase.from("stocks").select("stock_id").eq("symbol", symbol).maybeSingle();
    if (!stock) {
      setError(`${symbol} is not in the stock master yet.`);
      return;
    }
    const { error: addError } = await supabase
      .from("watchlist_stocks")
      .upsert({ watchlist_id: watchlistId, stock_id: stock.stock_id }, { onConflict: "watchlist_id,stock_id" });
    if (addError) setError(addError.message);
    else {
      setSymbolInput("");
      setError(null);
      await load();
    }
  }

  async function removeStock(stockId: number) {
    if (!supabase || !watchlistId) return;
    await supabase
      .from("watchlist_stocks")
      .delete()
      .eq("watchlist_id", watchlistId)
      .eq("stock_id", stockId);
    await load();
  }

  async function signOut() {
    await supabase?.auth.signOut();
    setUserId(null);
    setRows([]);
    setWatchlistId(null);
  }

  if (!supabaseConfigured || !supabase) {
    return <SetupNotice reason="Supabase is not configured — sign in requires NEXT_PUBLIC_SUPABASE_* env vars." />;
  }
  if (!authChecked) return <p className="text-sm text-muted-foreground">Checking session…</p>;

  if (!userId) {
    return (
      <Card className="mx-auto max-w-sm">
        <CardHeader>
          <CardTitle>Your watchlist</CardTitle>
          <CardDescription>Sign in to manage a private watchlist (protected by RLS).</CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild className="w-full">
            <Link href="/login">Sign in</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">My Watchlist</h1>
        <Button variant="ghost" size="sm" onClick={signOut}>
          Sign out
        </Button>
      </div>

      <div className="flex gap-2">
        <Input
          placeholder="Add symbol, e.g. RELIANCE"
          value={symbolInput}
          onChange={(e) => setSymbolInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && addSymbol()}
          className="max-w-xs"
        />
        <Button onClick={addSymbol}>Add</Button>
      </div>
      {error && <p className="text-sm text-amber-600">{error}</p>}

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nothing tracked yet — add symbols above once the stock master is synced.
        </p>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => (
            <div key={r.stock_id} className="flex items-center justify-between rounded-lg border p-3 text-sm">
              <Link href={`/stocks/${r.stocks?.symbol ?? ""}`} className="font-medium hover:underline">
                {r.stocks?.symbol ?? `#${r.stock_id}`}
                <span className="ml-2 font-normal text-muted-foreground">{r.stocks?.company_name}</span>
              </Link>
              <Button variant="ghost" size="sm" onClick={() => removeStock(r.stock_id)}>
                Remove
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
