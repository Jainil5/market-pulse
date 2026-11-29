import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  Building2,
  ChartCandlestick,
  ClipboardList,
  Gauge,
  Newspaper,
} from "lucide-react";
import { ChartWorkspace } from "@/components/chart-workspace";
import { EarningsHistory, FundamentalsPanel } from "@/components/fundamentals";
import { SymbolNews } from "@/components/news-board";
import { MiniQuoteList } from "@/components/quotes-table";
import { SymbolActions } from "@/components/symbol-actions";
import { StockChart } from "@/components/stock-chart";
import {
  AdvancedChart,
  NewsTimeline,
  OpenInTradingView,
  SymbolInfo,
  TechnicalGauge,
} from "@/components/trading-view";
import { Panel, Pill, StatTile } from "@/components/ui-kit";
import { EmptyState } from "@/components/setup-notice";
import {
  getCandles,
  getEarningsForSymbol,
  getFundamentalsForSymbol,
  getNews,
  getQuote,
  getQuotes,
  getStockBySymbol,
} from "@/lib/csv-store";
import { changeTone, formatDayLabel, formatINR, formatPct, formatVolume } from "@/lib/format";
import { tvSymbolUrl } from "@/lib/tradingview";
import { cn } from "@/lib/utils";

// Blocking route: the CSV store is read per request (see Next cacheComponents docs).
export const instant = false;

interface PageProps {
  params: Promise<{ symbol: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { symbol } = await params;
  const stock = await getStockBySymbol(symbol);
  if (!stock) return { title: "Unknown symbol" };
  const quote = await getQuote(stock.symbol);
  return {
    title: `${stock.symbol} — ${stock.company_name}`,
    description: quote
      ? `${stock.symbol} at last close ${formatINR(quote.last)} (${formatPct(quote.dayChangePct)} on the session), with mapped news, filings, alerts and a TradingView chart.`
      : `${stock.company_name} (${stock.symbol}) on the NSE — intelligence page with a TradingView chart.`,
  };
}

export default async function StockDetailPage({ params }: PageProps) {
  const { symbol } = await params;
  const stock = await getStockBySymbol(symbol);
  if (!stock) notFound();

  const key = stock.symbol.toUpperCase();
  const [quote, quoteMap, candles, news, fundamentals, earnings] = await Promise.all([
    getQuote(stock.symbol),
    getQuotes(),
    getCandles(stock.stock_id, 260),
    getNews(1500),
    getFundamentalsForSymbol(stock.symbol),
    getEarningsForSymbol(stock.symbol, 8),
  ]);
  const mapped = news.filter((article) => article.symbols.includes(key));
  const filings = mapped.filter((article) => article.mapping_method === "exchange_filing").length;
  const peers = [...quoteMap.values()]
    .filter((other) => other.symbol !== key && stock.sector && other.sector === stock.sector)
    .sort((a, b) => b.volume - a.volume)
    .slice(0, 6);

  const rows: { label: string; value: string; tone?: string }[] = quote
    ? [
        { label: "Last close", value: formatINR(quote.last) },
        {
          label: "1-session change",
          value: formatPct(quote.dayChangePct),
          tone: changeTone(quote.dayChangePct),
        },
        {
          label: "1-week change",
          value: formatPct(quote.weekChangePct),
          tone: changeTone(quote.weekChangePct),
        },
        { label: "Session volume", value: `${formatVolume(quote.volume)} sh` },
        { label: "20-session avg volume", value: `${formatVolume(quote.avgVolume20)} sh` },
        { label: "52-week high", value: formatINR(quote.high52w) },
        { label: "52-week low", value: formatINR(quote.low52w) },
        { label: "Sessions loaded", value: String(quote.series.length) },
      ]
    : [];

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-xs text-[var(--muted-foreground)]">
        <Link href="/stocks" className="hover:text-foreground">
          Stocks
        </Link>
        <span>/</span>
        <span className="text-foreground">{stock.symbol}</span>
        {!stock.is_active && <Pill tone="warn">inactive listing</Pill>}
      </div>

      <div className="panel p-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight">{stock.symbol}</h1>
              {stock.sector && <Pill tone="brand">{stock.sector}</Pill>}
              {stock.industry && <Pill tone="muted">{stock.industry}</Pill>}
              <span className="text-[11px] text-[var(--muted-foreground)]">
                {stock.exchange} · stock_id {stock.stock_id}
              </span>
            </div>
            <p className="truncate text-sm text-[var(--muted-foreground)]">{stock.company_name}</p>
            {quote && (
              <div className="mt-1.5 flex flex-wrap items-baseline gap-3">
                <span className="text-2xl font-semibold tabular-nums">{formatINR(quote.last)}</span>
                <span className={cn("text-sm font-medium tabular-nums", changeTone(quote.dayChangePct))}>
                  {formatPct(quote.dayChangePct)}
                </span>
                <span className="text-[11px] text-[var(--muted-foreground)]">
                  last close {formatDayLabel(quote.lastDate)} from data/prices — live tick sits in
                  TradingView
                </span>
              </div>
            )}
          </div>
          <div className="flex flex-col items-start gap-2 lg:items-end">
            <SymbolActions symbol={stock.symbol} last={quote?.last} changePct={quote?.dayChangePct} />
            <OpenInTradingView symbol={stock.symbol} />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
        <StatTile label="Last close" value={quote ? formatINR(quote.last) : "—"} hint={formatDayLabel(quote?.lastDate)} />
        <StatTile
          label="1-session"
          value={formatPct(quote?.dayChangePct)}
          tone={(quote?.dayChangePct ?? 0) >= 0 ? "up" : "down"}
          hint={quote ? `prev ${formatINR(quote.prev)}` : "no candles"}
        />
        <StatTile
          label="Volume vs 20d"
          value={
            quote && quote.avgVolume20
              ? `${(quote.volume / quote.avgVolume20).toFixed(2)}×`
              : "—"
          }
          hint={quote ? `${formatVolume(quote.volume)} sh` : undefined}
          tone={quote && quote.avgVolume20 && quote.volume > quote.avgVolume20 * 1.5 ? "up" : "neutral"}
        />
        <StatTile
          label="Mapped news"
          value={mapped.length}
          hint={filings > 0 ? `${filings} exchange filings` : "no filings in feed"}
        />
        <StatTile
          label="52-week range"
          value={quote ? `${formatINR(quote.low52w)} – ${formatINR(quote.high52w)}` : "—"}
          hint="from our candle history"
        />
      </div>

      <Panel
        title="Live quote strip"
        subtitle="TradingView's symbol info, sitting next to our last close above"
        bodyClassName="p-0"
      >
        <SymbolInfo
          symbol={stock.symbol}
          fallback={
            <p className="p-3 text-xs text-[var(--muted-foreground)]">
              TradingView is unreachable from this browser — the local quote sheet below still has
              the pipeline&apos;s numbers.
            </p>
          }
        />
      </Panel>

      <ChartWorkspace
        key={stock.symbol}
        initialSymbols={[stock.symbol]}
        height={430}
        showLayouts={false}
      />

      <Panel
        title="TradingView advanced chart"
        subtitle="Live ticks, drawing tools and their indicator library — optional; the chart above runs on our own store"
        bodyClassName="p-0"
      >
        <AdvancedChart
          symbol={stock.symbol}
          interval="D"
          height={520}
          studies={["Volume@tv-basicstudies", "RSI@tv-basicstudies"]}
          fallback={
            candles.length > 1 ? (
              <div className="p-3">
                <p className="mb-2 text-xs text-[var(--muted-foreground)]">
                  TradingView is unreachable from this browser — showing the pipeline&apos;s own closes.
                </p>
                <StockChart candles={candles} />
              </div>
            ) : (
              <div className="p-3">
                <EmptyState
                  title="No chart data"
                  description="Neither TradingView nor local candles are available. Run python -m jobs.update_market_data to populate data/prices."
                />
              </div>
            )
          }
        />
      </Panel>

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-3">
          <Panel
            title="Fundamentals"
            subtitle="Valuation, quality and the last reported quarter — data/fundamentals.csv"
            actions={
              fundamentals ? (
                <Pill tone="muted">{fundamentals.source ?? "provider"}</Pill>
              ) : (
                <Pill tone="warn">not fetched</Pill>
              )
            }
          >
            <FundamentalsPanel data={fundamentals} earnings={earnings} />
          </Panel>

          <Panel
            title="Results vs estimates"
            subtitle="EPS consensus against the reported number — data/earnings.csv"
            actions={
              <Link
                href={`/alerts?symbol=${key}&kind=results_miss&value=5`}
                className="text-[11px] text-[var(--brand)] hover:underline"
              >
                alert on a 5% miss
              </Link>
            }
          >
            <EarningsHistory rows={earnings} />
          </Panel>

          <Panel
            title={`News mapped to ${stock.symbol}`}
            subtitle="Deduplicated rows from data/news/articles.csv — provider tickers, exchange filings and name matches"
            actions={
              <Link href={`/news?symbol=${key}`} className="text-[11px] text-[var(--brand)] hover:underline">
                open in news desk
              </Link>
            }
          >
            <SymbolNews articles={mapped.slice(0, 12)} symbol={stock.symbol} total={mapped.length} />
          </Panel>

          {peers.length > 0 && (
            <Panel
              title={`Peers in ${stock.sector}`}
              subtitle="Same sector tag, ranked by the latest session's volume"
              actions={<Building2 className="size-3.5 text-[var(--muted-foreground)]" />}
            >
              <MiniQuoteList rows={peers} />
            </Panel>
          )}

          <Panel
            title="Provider news (TradingView)"
            subtitle="Their feed for this symbol, in parallel with ours"
            bodyClassName="p-0"
          >
            <NewsTimeline symbol={stock.symbol} height={380} />
          </Panel>
        </div>

        <div className="space-y-3">
          <Panel
            title="Quote sheet"
            subtitle="Numbers from the local snapshot"
            actions={<ClipboardList className="size-3.5 text-[var(--muted-foreground)]" />}
          >
            {quote ? (
              <dl className="space-y-1.5 text-sm">
                {rows.map((row) => (
                  <div key={row.label} className="flex items-baseline justify-between gap-3">
                    <dt className="text-xs text-[var(--muted-foreground)]">{row.label}</dt>
                    <dd className={cn("mi-value", row.tone)}>{row.value}</dd>
                  </div>
                ))}
                <div className="flex items-baseline justify-between gap-3 border-t border-[var(--border)] pt-1.5">
                  <dt className="text-xs text-[var(--muted-foreground)]">Yahoo mapping</dt>
                  <dd className="text-xs text-[var(--muted-foreground)]">
                    {stock.yahoo_ticker ?? "symbol as-is"}
                  </dd>
                </div>
              </dl>
            ) : (
              <p className="text-sm text-[var(--muted-foreground)]">
                No rows in <code>data/prices</code> for {stock.symbol} yet. The TradingView chart and
                technicals above still work — they read the exchange feed, not our CSVs.
              </p>
            )}
          </Panel>

          <Panel
            title="Technicals"
            subtitle="TradingView's gauge on their data"
            actions={<Gauge className="size-3.5 text-[var(--muted-foreground)]" />}
            bodyClassName="p-0"
          >
            <TechnicalGauge symbol={stock.symbol} height={280} />
          </Panel>

          <Panel title="Live pages" subtitle="Everything TradingView keeps better">
            <div className="space-y-2 text-xs">
              <a
                href={tvSymbolUrl(stock.symbol)}
                target="_blank"
                rel="noreferrer noopener"
                className="flex items-center justify-between gap-2 rounded border border-[var(--border)] px-2.5 py-2 hover:border-[var(--brand)]"
              >
                <span className="flex items-center gap-1.5">
                  <Newspaper className="size-3.5" />
                  NSE:{stock.symbol} on TradingView
                </span>
                <span className="text-[var(--muted-foreground)]">financials, ratings, news</span>
              </a>
              <a
                href="https://www.bseindia.com/corporateannouncement/"
                target="_blank"
                rel="noreferrer noopener"
                className="flex items-center justify-between gap-2 rounded border border-[var(--border)] px-2.5 py-2 hover:border-[var(--brand)]"
              >
                <span className="flex items-center gap-1.5">
                  <ChartCandlestick className="size-3.5" />
                  BSE corporate announcements
                </span>
                <span className="text-[var(--muted-foreground)]">exchange filings</span>
              </a>
              <p className="text-[11px] text-[var(--muted-foreground)]">
                Filings for this symbol land in our feed when the BSE job runs from a residential or
                India IP — Akamai blocks datacenter ranges.
              </p>
            </div>
          </Panel>

          <Panel title="Watch / alert this" subtitle="Saved in this browser">
            <div className="flex flex-wrap gap-1.5">
              <Link
                href={`/alerts?symbol=${key}&kind=volume_spike&value=2`}
                className="rounded border border-[var(--border)] px-2 py-1 text-xs hover:border-[var(--brand)]"
              >
                2× volume spike
              </Link>
              <Link
                href={`/alerts?symbol=${key}&kind=news_source&value=bse_corporate`}
                className="rounded border border-[var(--border)] px-2 py-1 text-xs hover:border-[var(--brand)]"
              >
                new exchange filing
              </Link>
              <Link
                href={`/alerts?symbol=${key}&kind=news_keyword&value=result`}
                className="rounded border border-[var(--border)] px-2 py-1 text-xs hover:border-[var(--brand)]"
              >
                headline says “result”
              </Link>
              <Link
                href={`/research?symbol=${key}`}
                className="rounded border border-[var(--border)] px-2 py-1 text-xs hover:border-[var(--brand)]"
              >
                ask research
              </Link>
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
