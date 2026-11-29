import Link from "next/link";
import { Bell } from "lucide-react";
import { AlertCenter } from "@/components/alert-center";
import { CloudSync } from "@/components/cloud-sync";
import { ResultsBoard } from "@/components/fundamentals";
import { SetupNotice } from "@/components/setup-notice";
import { Panel } from "@/components/ui-kit";
import { latestSession, RESULTS_WINDOW_DAYS, resultsRows, upcomingReports } from "@/lib/alerts";
import { getDataStatus, getEarningsSnapshot, getNews, getQuotes } from "@/lib/csv-store";

// Blocking route: the CSV store is read per request (see Next cacheComponents docs).
export const instant = false;

export default async function AlertsPage({
  searchParams,
}: {
  searchParams: Promise<{ symbol?: string; kind?: string; value?: string }>;
}) {
  const status = await getDataStatus();
  if (!status.ok) return <SetupNotice reason={status.reason ?? "Data unavailable."} />;

  const [params, quoteMap, news, earnings] = await Promise.all([
    searchParams,
    getQuotes(),
    getNews(400),
    getEarningsSnapshot(),
  ]);

  const session = latestSession(quoteMap);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Bell className="size-4 text-[var(--brand)]" />
            Alert centre
          </h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Price, move, volume-spike, news and results-day rules — evaluated against the
            snapshot the moment this page loads, and stored in this browser.
          </p>
        </div>
        <Link
          href="/news"
          className="rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium hover:border-[var(--brand)]"
        >
          News behind the rules
        </Link>
      </div>

      <AlertCenter
        quotes={[...quoteMap.values()]}
        news={news}
        earnings={earnings}
        initialSymbol={params.symbol ?? ""}
        initialKind={params.kind ?? ""}
        initialValue={params.value ?? ""}
      />

      <Panel
        title="Results window"
        subtitle={`Estimate vs actual from data/earnings.csv, against the ${RESULTS_WINDOW_DAYS}-day window the rules use · last close ${session ?? "n/a"}`}
      >
        <ResultsBoard
          reported={resultsRows(earnings, session)}
          upcoming={upcomingReports(earnings, session)}
          windowDays={RESULTS_WINDOW_DAYS}
        />
      </Panel>

      <CloudSync />

      <Panel
        title="From this board to your inbox"
        subtitle="What the export feeds, and what still needs a server"
      >
        <div className="grid gap-2 text-xs text-[var(--muted-foreground)] sm:grid-cols-3">
          <p>
            <span className="font-medium text-foreground">Worker.</span>{" "}
            <code>jobs.deliver_alerts</code> reads the exported rules (or Supabase{" "}
            <code>alert_rules</code>), evaluates them after each data refresh and records every fire
            by idempotency key, so a repeated run stays silent.
          </p>
          <p>
            <span className="font-medium text-foreground">Delivery.</span> Email now — the default{" "}
            <code>outbox</code> transport writes rendered messages to <code>data/alerts/outbox/</code>{" "}
            so the path is verifiable without credentials; set{" "}
            <code>ALERT_TRANSPORT=smtp</code> or <code>resend</code> to send for real. Telegram and
            webhook report themselves as unbuilt rather than pretending.
          </p>
          <p>
            <span className="font-medium text-foreground">Faster ticks.</span> Intraday checks need a
            live quote source; until then TradingView price alerts cover the minute-level case, and{" "}
            <code>jobs.send_digest</code> sends the close-of-day board.
          </p>
        </div>
      </Panel>
    </div>
  );
}
