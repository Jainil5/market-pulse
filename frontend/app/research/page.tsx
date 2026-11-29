import Link from "next/link";
import { Sparkles } from "lucide-react";
import { ResearchChat } from "@/components/research-chat";
import { SetupNotice } from "@/components/setup-notice";
import { NewsList } from "@/components/news-board";
import { getDataStatus, getFreshness, getNews, getStocks } from "@/lib/csv-store";
import { Panel } from "@/components/ui-kit";

// Blocking route: the CSV store is read per request (see Next cacheComponents docs).
export const instant = false;

export default async function ResearchPage({
  searchParams,
}: {
  searchParams: Promise<{ symbol?: string }>;
}) {
  const status = await getDataStatus();
  if (!status.ok) return <SetupNotice reason={status.reason ?? "Data unavailable."} />;

  const [{ symbol }, stocks, news, freshness] = await Promise.all([
    searchParams,
    getStocks(),
    getNews(40),
    getFreshness(),
  ]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Sparkles className="size-4 text-[var(--brand)]" />
            Research
          </h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Ask the snapshot questions you would otherwise answer by clicking through the board, the
            news desk and the filings — {stocks.length} listings, the latest {news.length} ingested
            items ({freshness.analysed} with an event read), fundamentals for {freshness.fundamentals}{" "}
            symbols and {freshness.earningsRows} estimate-vs-actual rows are in scope.
          </p>
        </div>
        <Link
          href="/news"
          className="rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium hover:border-[var(--brand)]"
        >
          Read the raw feed
        </Link>
      </div>

      <ResearchChat focusSymbol={(symbol ?? "").toUpperCase()} />

      <Panel title="Latest ingested items" subtitle="The same rows the assistant is given as context">
        <NewsList articles={news.slice(0, 5)} dense />
      </Panel>
    </div>
  );
}
