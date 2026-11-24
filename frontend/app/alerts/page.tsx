import Link from "next/link";
import { Bell } from "lucide-react";
import { AlertCenter } from "@/components/alert-center";
import { SetupNotice } from "@/components/setup-notice";
import { Panel } from "@/components/ui-kit";
import { getDataStatus, getNews, getQuotes } from "@/lib/csv-store";

// Blocking route: the CSV store is read per request (see Next cacheComponents docs).
export const instant = false;

export default async function AlertsPage({
  searchParams,
}: {
  searchParams: Promise<{ symbol?: string; kind?: string; value?: string }>;
}) {
  const status = await getDataStatus();
  if (!status.ok) return <SetupNotice reason={status.reason ?? "Data unavailable."} />;

  const [params, quoteMap, news] = await Promise.all([
    searchParams,
    getQuotes(),
    getNews(400),
  ]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Bell className="size-4 text-[var(--brand)]" />
            Alert centre
          </h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Price, move, volume-spike and news rules — evaluated against the snapshot the moment this
            page loads, and stored in this browser.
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
        initialSymbol={params.symbol ?? ""}
        initialKind={params.kind ?? ""}
        initialValue={params.value ?? ""}
      />

      <Panel title="Roadmap for this screen" subtitle="What turns these rules into push notifications">
        <div className="grid gap-2 text-xs text-[var(--muted-foreground)] sm:grid-cols-3">
          <p>
            <span className="font-medium text-foreground">Worker.</span> A scheduled job re-reads the
            exported rule JSON, evaluates it after each market-data run and records fires in Supabase
            (<code>alert_rules</code> / <code>alert_events</code> migrations are already in the repo).
          </p>
          <p>
            <span className="font-medium text-foreground">Delivery.</span> Email, Telegram and webhook
            channels, each with a per-user throttle so one volatile stock cannot flood the feed.
          </p>
          <p>
            <span className="font-medium text-foreground">Faster ticks.</span> Intraday checks need a
            live quote source; until then TradingView price alerts cover the minute-level case.
          </p>
        </div>
      </Panel>
    </div>
  );
}
