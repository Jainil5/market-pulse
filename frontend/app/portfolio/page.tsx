import Link from "next/link";
import { Briefcase } from "lucide-react";
import { PortfolioBoard } from "@/components/portfolio-board";
import { SetupNotice } from "@/components/setup-notice";
import { Panel } from "@/components/ui-kit";
import { getDataStatus, getQuotes } from "@/lib/csv-store";
import { formatDayLabel } from "@/lib/format";
import { latestSession } from "@/lib/market";

// Blocking route: the CSV store is read per request (see Next cacheComponents docs).
export const instant = false;

export default async function PortfolioPage({
  searchParams,
}: {
  searchParams: Promise<{ symbol?: string }>;
}) {
  const status = await getDataStatus();
  if (!status.ok) return <SetupNotice reason={status.reason ?? "Data unavailable."} />;

  const [{ symbol }, quoteMap] = await Promise.all([searchParams, getQuotes()]);
  const quotes = [...quoteMap.values()];
  const session = latestSession(quotes);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Briefcase className="size-4 text-[var(--brand)]" />
            Portfolio
          </h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Holdings in this browser, priced at the last close in the CSV store
            {session ? ` (${formatDayLabel(session)})` : ""}. Cost basis is yours; live P&amp;L belongs
            to your broker and to TradingView.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Link
            href="/stocks"
            className="rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 font-medium hover:border-[var(--brand)]"
          >
            Add from the directory
          </Link>
          <Link
            href="/alerts"
            className="rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 font-medium hover:border-[var(--brand)]"
          >
            Risk alerts
          </Link>
        </div>
      </div>

      <PortfolioBoard quotes={quotes} initialSymbol={symbol ?? ""} />

      <Panel title="What this view is for" subtitle="Position awareness between sessions">
        <div className="grid gap-2 text-xs text-[var(--muted-foreground)] sm:grid-cols-3">
          <p>
            <span className="font-medium text-foreground">P&amp;L at last close.</span> Cost basis,
            current value, overall and single-session gain — computed from the same candles the board
            uses, so the numbers reconcile with the directory.
          </p>
          <p>
            <span className="font-medium text-foreground">Concentration.</span> Allocation and sector
            exposure bars show where one headline can move the whole book.
          </p>
          <p>
            <span className="font-medium text-foreground">Next actions.</span> Every line links to the
            symbol page, the news mapped to it, and a pre-filled alert rule.
          </p>
        </div>
      </Panel>
    </div>
  );
}
