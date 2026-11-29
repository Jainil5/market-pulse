"use client";

import Link from "next/link";
import { Activity, Radio } from "lucide-react";
import { FreshnessBar } from "@/components/freshness-bar";
import { SymbolSearch } from "@/components/shell/symbol-search";

/** Brand + global search + data freshness. Deliberately data-free: the chip fetches. */
export function TopBar() {
  return (
    <header className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--background)]/95 backdrop-blur">
      <div className="mx-auto flex w-full max-w-[1800px] items-center gap-3 px-3 py-2">
        <Link href="/" className="flex shrink-0 items-center gap-2">
          <span className="grid size-7 place-items-center rounded bg-[var(--brand)] text-white">
            <Activity className="size-4" />
          </span>
          <span className="leading-tight">
            <span className="block text-sm font-semibold tracking-tight">Market Intelligence</span>
            <span className="hidden text-[10px] text-[var(--muted-foreground)] sm:block">
              NSE data, disclosures &amp; alerts — charted on TradingView
            </span>
          </span>
        </Link>

        <div className="ml-auto flex flex-1 justify-end gap-3 lg:justify-center">
          <SymbolSearch />
        </div>

        <div className="hidden shrink-0 items-center gap-2 md:flex">
          <FreshnessBar />
          <Link
            href="/alerts"
            className="rounded border border-[var(--border)] px-2 py-1 text-xs text-[var(--muted-foreground)] transition-colors hover:border-[var(--brand)] hover:text-foreground"
          >
            My alerts
          </Link>
          <a
            href="https://www.tradingview.com/markets/stocks-india/"
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1.5 rounded bg-[var(--secondary)] px-2 py-1 text-xs text-foreground transition-colors hover:bg-[var(--brand)] hover:text-white"
          >
            <Radio className="size-3.5" />
            TradingView
          </a>
        </div>
      </div>
    </header>
  );
}
