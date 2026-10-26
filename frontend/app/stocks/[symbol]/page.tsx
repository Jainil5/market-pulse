import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { SetupNotice, EmptyState } from "@/components/setup-notice";
import { StockChart } from "@/components/stock-chart";
import { formatDate, formatINR, formatPct, formatVolume } from "@/lib/format";
import { getCandles, getNewsForStock, getStockBySymbol } from "@/lib/queries";


export default async function StockDetailPage({
  params,
}: {
  params: Promise<{ symbol: string }>;
}) {
  const { symbol } = await params;
  const { data: stock, error } = await getStockBySymbol(symbol);
  if (error) return <SetupNotice reason={error} />;
  if (!stock) notFound();

  const [{ data: candles, error: candlesError }, { data: news, error: newsError }] =
    await Promise.all([getCandles(stock.stock_id, 60), getNewsForStock(stock.stock_id)]);

  const last = candles?.[candles.length - 1] ?? null;
  const prev = candles && candles.length > 1 ? candles[candles.length - 2] : null;
  const dayChange =
    last && prev ? ((Number(last.close) - Number(prev.close)) / Number(prev.close)) * 100 : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">{stock.symbol}</h1>
            {stock.sector && <Badge variant="secondary">{stock.sector}</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">{stock.company_name}</p>
        </div>
        {last && (
          <div className="text-right">
            <div className="text-2xl font-semibold tabular-nums">{formatINR(Number(last.close))}</div>
            <div
              className={
                dayChange == null
                  ? "text-sm text-muted-foreground"
                  : `text-sm font-medium tabular-nums ${dayChange >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`
              }
            >
              {formatPct(dayChange)} today
            </div>
          </div>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Price history</CardTitle>
          <CardDescription>
            {candlesError
              ? "Could not load candles."
              : last
                ? `Daily closes through ${formatDate(last.trading_date)} · source: ${last.source}`
                : "No candles synced for this stock yet."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {candles && candles.length > 1 ? (
            <StockChart candles={candles} />
          ) : (
            <p className="text-sm text-muted-foreground">
              Run <code>python -m jobs.update_market_data --sync</code> to populate charts.
            </p>
          )}
        </CardContent>
      </Card>

      {last && (
        <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          {[
            { label: "Open", value: formatINR(Number(last.open)) },
            { label: "High", value: formatINR(Number(last.high)) },
            { label: "Low", value: formatINR(Number(last.low)) },
            { label: "Volume", value: formatVolume(Number(last.volume)) },
          ].map((item) => (
            <Card key={item.label}>
              <CardContent className="py-3">
                <div className="text-xs text-muted-foreground">{item.label}</div>
                <div className="font-medium tabular-nums">{item.value}</div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>News & analysis</CardTitle>
          <CardDescription>
            AI-assisted coverage will appear here once the news pipeline (Phase 3–4) is live.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {newsError || !news || news.length === 0 ? (
            <EmptyState
              title="No linked news yet"
              description="News ingestion is not running yet. Stock links will be traced to source evidence here."
            />
          ) : (
            news.map((row: Record<string, unknown>, i: number) => {
              const article = row.news_articles as Record<string, unknown> | null;
              const analysis = (article?.news_analyses as Record<string, unknown>) ?? null;
              return (
                <a
                  key={String(article?.id ?? i)}
                  href={String(article?.source_url ?? "#")}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block rounded-lg border p-3 transition-colors hover:bg-muted/50"
                >
                  <div className="text-sm font-medium">{String(article?.title ?? "")}</div>
                  <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                    <span>{String(article?.publisher ?? "Unknown")}</span>
                    <span>·</span>
                    <span>{formatDate(article?.published_at as string | null)}</span>
                    {Boolean(analysis?.sentiment) && (
                      <Badge variant="outline">{String(analysis!.sentiment)}</Badge>
                    )}
                  </div>
                  {Boolean(analysis?.summary) && (
                    <p className="mt-2 text-sm text-muted-foreground">{String(analysis!.summary)}</p>
                  )}
                </a>
              );
            })
          )}
        </CardContent>
      </Card>

      <div className="text-sm">
        <Link href="/stocks" className="text-muted-foreground underline-offset-4 hover:underline">
          ← Back to stock directory
        </Link>
      </div>
    </div>
  );
}

// Blocking route: data is fetched per request (see Next cacheComponents docs).
export const instant = false;
