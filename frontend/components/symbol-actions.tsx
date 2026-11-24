"use client";

import { useState } from "react";
import Link from "next/link";
import { Bell, Briefcase, Check, Sparkles, Star } from "lucide-react";
import { addSymbolToActiveList } from "@/lib/browser-store";
import { formatINR } from "@/lib/format";

/**
 * Per-symbol actions. Watchlist membership writes straight to this browser's
 * store; the other three hand off to the page that owns that record, pre-filled.
 */
export function SymbolActions({
  symbol,
  last,
  changePct,
}: {
  symbol: string;
  last?: number | null;
  changePct?: number | null;
}) {
  const [note, setNote] = useState<string | null>(null);

  const alertHref = `/alerts?symbol=${encodeURIComponent(symbol)}${
    last != null ? `&kind=price_above&value=${Math.round(last * 1.05 * 100) / 100}` : ""
  }`;
  const changeHref = `/alerts?symbol=${encodeURIComponent(symbol)}&kind=${
    (changePct ?? 0) >= 0 ? "change_up" : "change_down"
  }&value=2`;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={() => setNote(addSymbolToActiveList(symbol).message)}
        className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--brand)]"
      >
        <Star className="size-3.5" />
        Watch
      </button>
      <Link
        href={alertHref}
        className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--brand)]"
      >
        <Bell className="size-3.5" />
        Alert{last != null ? ` near ${formatINR(last * 1.05)}` : ""}
      </Link>
      <Link
        href={changeHref}
        className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--brand)]"
      >
        <Bell className="size-3.5" />
        2% move
      </Link>
      <Link
        href={`/portfolio?symbol=${encodeURIComponent(symbol)}`}
        className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--brand)]"
      >
        <Briefcase className="size-3.5" />
        Add position
      </Link>
      <Link
        href={`/research?symbol=${encodeURIComponent(symbol)}`}
        className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium transition-colors hover:border-[var(--brand)]"
      >
        <Sparkles className="size-3.5" />
        Ask research
      </Link>
      {note && (
        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--up)]">
          <Check className="size-3" />
          {note}
        </span>
      )}
    </div>
  );
}
