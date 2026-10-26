"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import type { Stock } from "@/lib/types";

export function StockDirectory({ stocks }: { stocks: Stock[] }) {
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return stocks;
    return stocks.filter(
      (s) =>
        s.symbol.toLowerCase().includes(q) ||
        s.company_name.toLowerCase().includes(q) ||
        (s.sector ?? "").toLowerCase().includes(q)
    );
  }, [query, stocks]);

  return (
    <div className="space-y-4">
      <Input
        placeholder="Search symbol, company or sector…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className="max-w-sm"
      />
      <p className="text-xs text-muted-foreground">
        {filtered.length} of {stocks.length} stocks
      </p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {filtered.map((s) => (
          <Link
            key={s.stock_id}
            href={`/stocks/${s.symbol}`}
            className="rounded-lg border p-3 text-sm transition-colors hover:bg-muted/50"
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold">{s.symbol}</span>
              {s.sector && (
                <Badge variant="secondary" className="max-w-32 truncate text-[10px]">
                  {s.sector}
                </Badge>
              )}
            </div>
            <div className="mt-1 truncate text-xs text-muted-foreground">{s.company_name}</div>
          </Link>
        ))}
      </div>
    </div>
  );
}
