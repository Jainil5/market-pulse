import Link from "next/link";
import { Newspaper } from "lucide-react";
import { NewsBoard } from "@/components/news-board";
import { SetupNotice } from "@/components/setup-notice";
import { NewsTimeline, OpenInTradingView } from "@/components/trading-view";
import { Panel, Pill, StatTile } from "@/components/ui-kit";
import { getDataStatus, getNews, getQuotes } from "@/lib/csv-store";
import { formatDayLabel } from "@/lib/format";
import { latestSession, newsDigest } from "@/lib/market";
import type { MappingMethod } from "@/lib/types";
import { MAPPING_LABELS } from "@/lib/types";

// Blocking route: the CSV store is read per request (see Next cacheComponents docs).
export const instant = false;

export default async function NewsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; symbol?: string; source?: string }>;
}) {
  const status = await getDataStatus();
  if (!status.ok) return <SetupNotice reason={status.reason ?? "Data unavailable."} />;

  const [params, quoteMap] = await Promise.all([searchParams, getQuotes()]);
  const news = await getNews(600);
  const digest = newsDigest(news);
  const session = latestSession([...quoteMap.values()]);

  const byMethod = news.reduce<Record<string, number>>((counts, article) => {
    counts[article.mapping_method] = (counts[article.mapping_method] ?? 0) + 1;
    return counts;
  }, {});
  const avgRelevance = news.length
    ? Math.round(news.reduce((sum, article) => sum + article.relevance, 0) / news.length)
    : 0;
  const topSymbols = [...digest.bySymbol.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Newspaper className="size-4 text-[var(--brand)]" />
            News desk
          </h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Deduplicated, stock-mapped items from the ingestion jobs. Every row links to its source —
            always verify a filing at the exchange. Board prices are the last close
            {session ? ` (${formatDayLabel(session)})` : ""}.
          </p>
        </div>
        <OpenInTradingView symbol="NIFTY" label="TradingView news" />
      </div>

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
        <StatTile label="Items in store" value={digest.total} hint="30-day retention" />
        <StatTile
          label="Mapped to a symbol"
          value={`${Math.round((digest.mapped / Math.max(digest.total, 1)) * 100)}%`}
          hint={`${digest.mapped} of ${digest.total}`}
          tone="up"
        />
        <StatTile
          label="Exchange filings"
          value={digest.withExchangeFiling}
          hint="BSE corporate announcements"
        />
        <StatTile label="Mean relevance" value={avgRelevance} hint="scoring at ingest" />
        <StatTile
          label="Newest item"
          value={digest.latest ? formatDayLabel(digest.latest) : "—"}
          hint={digest.sources.length ? `${digest.sources.length} sources` : "no sources"}
        />
      </div>

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_320px]">
        <NewsBoard
          articles={news}
          initialQuery={params.q ?? ""}
          initialSource={params.source ?? ""}
          initialSymbol={(params.symbol ?? "").toUpperCase()}
        />

        <div className="space-y-3">
          <Panel title="Sources" subtitle="What the ingestion jobs pulled">
            {digest.sources.length === 0 ? (
              <p className="text-xs text-[var(--muted-foreground)]">
                Nothing ingested yet — run <code>python -m jobs.update_news</code>.
              </p>
            ) : (
              <ul className="space-y-1.5 text-xs">
                {digest.sources.map((entry) => (
                  <li key={entry.source} className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[11px]">{entry.source}</span>
                    <span className="tabular-nums text-[var(--muted-foreground)]">{entry.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Mapping quality" subtitle="How each item was attached to a stock">
            <div className="space-y-1.5 text-xs">
              {(Object.keys(MAPPING_LABELS) as MappingMethod[]).map((method) => (
                <div key={method} className="flex items-center justify-between gap-2">
                  <Pill tone={method === "unresolved" ? "warn" : method === "exchange_filing" ? "up" : "muted"}>
                    {MAPPING_LABELS[method]}
                  </Pill>
                  <span className="tabular-nums text-[var(--muted-foreground)]">
                    {byMethod[method] ?? 0}
                  </span>
                </div>
              ))}
              <p className="pt-1 text-[11px] text-[var(--muted-foreground)]">
                Exchange filings are matched by the filing&apos;s own company/symbol fields, so they
                outrank headline keyword matches.
              </p>
            </div>
          </Panel>

          <Panel
            title="Most covered today"
            subtitle="Symbols named by the ingested feed"
            actions={
              <Link href="/stocks" className="text-[11px] text-[var(--brand)] hover:underline">
                directory
              </Link>
            }
          >
            {topSymbols.length === 0 ? (
              <p className="text-xs text-[var(--muted-foreground)]">No symbol matches yet.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {topSymbols.map(([symbol, count]) => (
                  <Link
                    key={symbol}
                    href={`/stocks/${symbol}`}
                    className="rounded border border-[var(--border)] px-1.5 py-0.5 text-[11px] hover:border-[var(--brand)]"
                  >
                    {symbol}
                    <span className="ml-1 tabular-nums text-[var(--muted-foreground)]">{count}</span>
                  </Link>
                ))}
              </div>
            )}
          </Panel>

          <Panel title="Provider stream" subtitle="TradingView's own news feed" bodyClassName="p-0">
            <NewsTimeline symbol="NIFTY" height={420} />
          </Panel>
        </div>
      </div>
    </div>
  );
}
