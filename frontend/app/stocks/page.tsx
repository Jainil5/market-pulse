import Link from "next/link";
import { Bell, Filter, Table2 } from "lucide-react";
import { StockBoard } from "@/components/stock-board";
import { SetupNotice } from "@/components/setup-notice";
import { getDataStatus, getQuotes, getStocks } from "@/lib/csv-store";
import { latestSession } from "@/lib/market";

// Blocking route: the CSV store is read per request (see Next cacheComponents docs).
export const instant = false;

export default async function StocksPage({
  searchParams,
}: {
  searchParams: Promise<{ sector?: string; q?: string }>;
}) {
  const status = await getDataStatus();
  if (!status.ok) return <SetupNotice reason={status.reason ?? "Data unavailable."} />;

  const [{ sector, q }, stocks, quoteMap] = await Promise.all([
    searchParams,
    getStocks(),
    getQuotes(),
  ]);
  const quotes = [...quoteMap.values()];
  const session = latestSession(quotes);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Table2 className="size-4 text-[var(--brand)]" />
            Stock directory
          </h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            {stocks.length} active NSE listings from <code>data/stocks.csv</code>, {quotes.length}{" "}
            with price history
            {session ? ` through ${session}` : ""}. Search, filter by sector and sort any column.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={sector ? `/screener?sector=${encodeURIComponent(sector)}` : "/screener"}
            className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium hover:border-[var(--brand)]"
          >
            <Filter className="size-3.5" />
            Screen{sector ? ` ${sector}` : ""}
          </Link>
          <Link
            href="/alerts"
            className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium hover:border-[var(--brand)]"
          >
            <Bell className="size-3.5" />
            Alert the board
          </Link>
          <a
            href="https://www.tradingview.com/markets/stocks-india/market-tables/"
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium hover:border-[var(--brand)]"
          >
            TradingView screener
          </a>
        </div>
      </div>

      <StockBoard
        quotes={quotes}
        stocks={stocks}
        initialSector={sector ?? ""}
        initialQuery={q ?? ""}
      />
    </div>
  );
}
