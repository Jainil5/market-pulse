import Link from "next/link";
import { Star } from "lucide-react";
import { SetupNotice } from "@/components/setup-notice";
import { WatchlistBoard } from "@/components/watchlist-board";
import { getDataStatus, getNews, getQuotes, getStocks } from "@/lib/csv-store";
import { latestSession, newsDigest } from "@/lib/market";
import { formatDayLabel } from "@/lib/format";

// Blocking route: the CSV store is read per request (see Next cacheComponents docs).
export const instant = false;

export default async function WatchlistPage() {
  const status = await getDataStatus();
  if (!status.ok) return <SetupNotice reason={status.reason ?? "Data unavailable."} />;

  const [quoteMap, stocks, news] = await Promise.all([getQuotes(), getStocks(), getNews(1500)]);
  const digest = newsDigest(news);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Star className="size-4 text-[var(--brand)]" />
            Watchlists
          </h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Several lists, kept in this browser. Numbers come from{" "}
            <code>data/prices</code> as of {formatDayLabel(latestSession([...quoteMap.values()]))};
            live marks stay one click away in TradingView.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Link
            href="/stocks"
            className="rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 font-medium hover:border-[var(--brand)]"
          >
            Browse the directory
          </Link>
          <Link
            href="/alerts"
            className="rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 font-medium hover:border-[var(--brand)]"
          >
            Alert these symbols
          </Link>
        </div>
      </div>

      <WatchlistBoard
        quotes={[...quoteMap.values()]}
        stocks={stocks}
        newsCounts={Object.fromEntries(digest.bySymbol)}
      />
    </div>
  );
}
