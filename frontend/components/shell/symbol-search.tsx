"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CornerDownLeft, Search } from "lucide-react";

interface SymbolHit {
  symbol: string;
  company_name: string;
  sector: string | null;
}

let cachedUniverse: SymbolHit[] | null = null;

/**
 * Global symbol search. The stock list comes from /api/symbols (the same CSVs
 * the pages read) and is fetched once per tab, so the top bar stays free of
 * server data reads.
 */
export function SymbolSearch() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [universe, setUniverse] = useState<SymbolHit[]>(cachedUniverse ?? []);
  const [status, setStatus] = useState<"idle" | "loading" | "error">(
    cachedUniverse ? "idle" : "loading",
  );
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (cachedUniverse) return;
    let cancelled = false;
    fetch("/api/symbols")
      .then((res) => (res.ok ? (res.json() as Promise<{ symbols: SymbolHit[] }>) : Promise.reject(res)))
      .then((data) => {
        if (cancelled) return;
        cachedUniverse = data.symbols;
        setUniverse(data.symbols);
        setStatus("idle");
      })
      .catch(() => !cancelled && setStatus("error"));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
      if (event.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const hits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return universe
      .filter(
        (s) =>
          s.symbol.toLowerCase().includes(q) ||
          s.company_name.toLowerCase().includes(q) ||
          (s.sector ?? "").toLowerCase().includes(q),
      )
      .slice(0, 8);
  }, [query, universe]);

  function go(symbol: string) {
    setOpen(false);
    setQuery("");
    router.push(`/stocks/${symbol}`);
  }

  return (
    <div className="relative w-full max-w-md">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--muted-foreground)]" />
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        placeholder="Search symbol, company or sector"
        aria-label="Search symbols"
        className="w-full rounded border border-[var(--input)] bg-[var(--secondary)] py-1.5 pl-8 pr-14 text-sm outline-none placeholder:text-[var(--muted-foreground)] focus:border-[var(--brand)]"
      />
      <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)]">
        ⌘K
      </kbd>

      {open && (query.trim() || status !== "idle") && (
        <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 overflow-hidden rounded-md border border-[var(--border)] bg-[var(--popover)] shadow-xl">
          {status === "loading" && (
            <p className="px-3 py-3 text-xs text-[var(--muted-foreground)]">Loading symbol list…</p>
          )}
          {status === "error" && (
            <p className="px-3 py-3 text-xs text-[var(--down)]">
              Could not read /api/symbols — run the market-data job to create data/stocks.csv.
            </p>
          )}
          {hits.length === 0 && status === "idle" && query.trim() && (
            <p className="px-3 py-3 text-xs text-[var(--muted-foreground)]">
              No match in the stock master for “{query.trim()}”.
            </p>
          )}
          <ul>
            {hits.map((hit) => (
              <li key={hit.symbol}>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => go(hit.symbol)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-[var(--sidebar-accent)]"
                >
                  <span className="min-w-0">
                    <span className="font-semibold">{hit.symbol}</span>
                    <span className="ml-2 truncate text-xs text-[var(--muted-foreground)]">
                      {hit.company_name}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2 text-[10px] text-[var(--muted-foreground)]">
                    {hit.sector}
                    <CornerDownLeft className="size-3" />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
