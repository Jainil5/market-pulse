import Link from "next/link";
import { Activity, ArrowUpRight, Newspaper, Radio } from "lucide-react";
import { BreadthStrip, SectorHeat } from "@/components/market-breadth";
import { NewsList } from "@/components/news-board";
import { MiniQuoteList } from "@/components/quotes-table";
import { EventsCalendar, IndexMarketWatch, OpenInTradingView } from "@/components/trading-view";
import { Panel, Pill, StatTile } from "@/components/ui-kit";
import { SetupNotice } from "@/components/setup-notice";
import { getDataStatus, getNews, getQuotes } from "@/lib/csv-store";
import { formatDayLabel, formatPct, formatVolume } from "@/lib/format";
import { breadth, latestSession, newsDigest, sectorStats, topByChange, volumeSpikes } from "@/lib/market";

// Blocking route: the CSV store is read per request (see Next cacheComponents docs).
export const instant = false;

export default async function OverviewPage() {
  const status = await getDataStatus();
  if (!status.ok) return <SetupNotice reason={status.reason ?? "Data unavailable."} />;

  const [quoteMap, news] = await Promise.all([getQuotes(), getNews(200)]);
  const quotes = [...quoteMap.values()];
  const stats = breadth(quotes);
  const sectors = sectorStats(quotes);
  const session = latestSession(quotes);
  const digest = newsDigest(news);
  const spikes = volumeSpikes(quotes, 8);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Market overview</h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            {quotes.length} symbols priced through{" "}
            <span className="text-foreground">{formatDayLabel(session)}</span> · {news.length}{" "}
            intelligence items ingested · live quotes and charts run in TradingView
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <OpenInTradingView symbol="NIFTY" label="Open index chart" />
          <Link
            href="/news"
            className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium hover:border-[var(--brand)]"
          >
            <Newspaper className="size-3.5" />
            News desk
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-3 xl:grid-cols-6">
        <StatTile
          label="Symbols priced"
          value={quotes.length}
          hint={session ? `as of ${formatDayLabel(session)}` : "no candles yet"}
        />
        <StatTile
          label="Advance / decline"
          value={`${stats.advancers} / ${stats.decliners}`}
          tone={stats.advancers >= stats.decliners ? "up" : "down"}
          hint={`${stats.unchanged} flat`}
        />
        <StatTile
          label="Mean move"
          value={formatPct(stats.avgMove)}
          tone={stats.avgMove >= 0 ? "up" : "down"}
          hint="equal weight, 1 session"
        />
        <StatTile label="Volume tracked" value={formatVolume(stats.turnover)} hint="shares" />
        <StatTile
          label="News items"
          value={digest.total}
          hint={`${digest.mapped} mapped to symbols`}
        />
        <StatTile
          label="Exchange filings"
          value={digest.withExchangeFiling}
          hint={digest.latest ? `newest ${formatDayLabel(digest.latest)}` : "no feed yet"}
          tone={digest.withExchangeFiling ? "up" : "neutral"}
        />
      </div>

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-3">
          <Panel title="Breadth" subtitle="Computed from the pipeline's own closes">
            <BreadthStrip stats={stats} />
          </Panel>

          <Panel
            title="Sector heat"
            subtitle="Average 1-session move per sector"
            actions={
              <Link href="/stocks" className="text-[11px] text-[var(--brand)] hover:underline">
                open directory
              </Link>
            }
          >
            <SectorHeat sectors={sectors} />
          </Panel>

          <div className="grid gap-3 md:grid-cols-2">
            <Panel title="Top gainers" subtitle="Latest session">
              <MiniQuoteList rows={topByChange(quotes, "up", 8)} />
            </Panel>
            <Panel title="Top losers" subtitle="Latest session">
              <MiniQuoteList rows={topByChange(quotes, "down", 8)} />
            </Panel>
          </div>

          <Panel
            title="Volume spikes"
            subtitle="Latest session against each stock's own 20-session average"
            actions={<Pill tone="muted">alertable</Pill>}
          >
            {spikes.length === 0 ? (
              <p className="py-3 text-center text-xs text-[var(--muted-foreground)]">
                Need at least 20 sessions of history per symbol — rerun the market-data job with a
                longer period.
              </p>
            ) : (
              <div className="grid gap-1.5 sm:grid-cols-2">
                {spikes.map((quote) => {
                  const multiple = quote.volume / (quote.avgVolume20 ?? 1);
                  return (
                    <Link
                      key={quote.symbol}
                      href={`/stocks/${quote.symbol}`}
                      className="flex items-center justify-between gap-2 rounded border border-[var(--border)]/70 px-2 py-1.5 text-xs hover:border-[var(--brand)]"
                    >
                      <span className="min-w-0">
                        <span className="font-semibold">{quote.symbol}</span>
                        <span className="ml-1.5 text-[var(--muted-foreground)]">
                          {formatVolume(quote.volume)} sh
                        </span>
                      </span>
                      <span className="flex items-center gap-2">
                        <span className="tabular-nums text-[var(--muted-foreground)]">
                          {formatPct(quote.dayChangePct)}
                        </span>
                        <Pill tone={multiple >= 3 ? "up" : "brand"}>{multiple.toFixed(1)}×</Pill>
                      </span>
                    </Link>
                  );
                })}
              </div>
            )}
          </Panel>

          <Panel
            title="Intelligence feed"
            subtitle="Deduplicated, stock-mapped news and exchange filings"
            actions={
              <Link href="/news" className="text-[11px] text-[var(--brand)] hover:underline">
                all {digest.total} items
              </Link>
            }
          >
            <NewsList articles={news.slice(0, 6)} dense />
          </Panel>
        </div>

        <div className="space-y-3">
          <Panel
            title="Index watch"
            subtitle="Live from TradingView — no feed to run here"
            actions={<Radio className="size-3.5 text-[var(--muted-foreground)]" />}
            bodyClassName="p-0"
          >
            <IndexMarketWatch
              symbols={["NSE:NIFTY", "NSE:NIFTY_BANK", "NSE:NIFTY_FIN_SERVICE", "NSE:INDIAVIX"]}
              height={340}
            />
          </Panel>

          <Panel
            title="Corporate events"
            subtitle="TradingView's India event stream"
            bodyClassName="p-0"
          >
            <EventsCalendar height={420} />
          </Panel>

          <Panel title="Why both apps" subtitle="Market Intelligence + TradingView">
            <ul className="space-y-2 text-xs text-[var(--muted-foreground)]">
              <li className="flex gap-2">
                <Activity className="mt-0.5 size-3.5 shrink-0 text-[var(--brand)]" />
                <span>
                  Here: NSE price history, deduplicated news with mapping evidence, alerts, watchlists
                  and a portfolio view from the pipeline&apos;s CSVs.
                </span>
              </li>
              <li className="flex gap-2">
                <ArrowUpRight className="mt-0.5 size-3.5 shrink-0 text-[var(--brand)]" />
                <span>
                  There: live ticks, indicators, layouts and alerts on the exchange feed. Every page
                  deep-links into your own TradingView chart.
                </span>
              </li>
            </ul>
          </Panel>

          <div className="panel panel-body text-xs text-[var(--muted-foreground)]">
            <p className="mb-1 font-medium text-foreground">Run the data</p>
            <p>
              <code>cd backend && python -m jobs.update_market_data</code> refreshes prices,
              <code className="ml-1">python -m jobs.update_news</code> refreshes the feed. The pages
              re-read the CSVs on each request.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
