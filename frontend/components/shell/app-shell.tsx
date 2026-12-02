import type { ReactNode } from "react";

import { IndexStrip } from "@/components/shell/index-strip";
import { NavRail } from "@/components/shell/nav-rail";
import { TopBar } from "@/components/shell/top-bar";

/**
 * Application frame: brand + search, live index tape, section rail, content.
 * The shell itself reads no data — pages own their CSV access, so the frame is
 * static and navigation never waits on the filesystem.
 */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <TopBar />
      <IndexStrip />
      {/* Rail beside the content on desktop; the mobile nav bar is a sibling, so
          it has to stack *above* the page rather than squeeze it into a column. */}
      <div className="mx-auto flex w-full max-w-[1800px] flex-1 flex-col items-start lg:flex-row">
        <NavRail />
        <main className="w-full min-w-0 flex-1 px-3 py-4 lg:px-4 xl:px-5">{children}</main>
      </div>
      <footer className="border-t border-[var(--border)] bg-[var(--panel)] px-4 py-3 text-[11px] text-[var(--muted-foreground)]">
        <div className="mx-auto flex max-w-[1800px] flex-wrap items-center justify-between gap-2">
          <span>
            Market Intelligence shows information and model-generated analysis, not investment
            advice. Verify against the exchange before acting.
          </span>
          <span>
            Prices: NSE/yfinance via the Python pipeline · Charts: our own candle engine on the CSV
            store, with TradingView widgets for live ticks and drawings · Watchlists, portfolio,
            chart layouts and alerts stay in this browser
          </span>
        </div>
      </footer>
    </div>
  );
}
