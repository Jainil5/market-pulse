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
import { EmptyState } from "@/components/setup-notice";
import { StockChart } from "@/components/stock-chart";
import { getCandles, getStockBySymbol } from "@/lib/csv-store";
import { formatDate, formatINR, formatPct, formatVolume } from "@/lib/format";

// Blocking route: CSVs are read per request (see Next cacheComponents docs).
export const instant = false;

export default async function StockDetailPage({
  params,
}: {
  params: Promise<{ symbol: string }>;
}) {
  const { symbol } = await params;
  const stock = await getStockBySymbol(symbol);
  if (!stock) notFound();

  const candles = await getCandles(stock.stock_id, 60);
  const last = candles.length > 0 ? candles[candles.length - 1] : null;
  const prev = candles.length > 1 ? candles[candles.length - 2] : null;
  const dayChange =
    last && prev ? ((last.close - prev.close) / prev.close) * 100 : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">{stock.symbol}</h1>
            {stock.sector && <Badge variant="secondary">{stock.sector}</Badge>}
            {!stock.is_active && <Badge variant="outline">inactive</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">{stock.company_name}</p>
        </div>
        {last && (
          <div className="text-right">
            <div className="text-2xl font-semibold tabular-nums">{formatINR(last.close)}</div>
            <div
              className={
                dayChange == null
                  ? "text-sm text-muted-foreground"
                  : `text-sm font-medium tabular-nums ${dayChange >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`
              }
            >
              {formatPct(dayChange)} {prev ? "vs previous session" : "today"}
            </div>
          </div>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Price history</CardTitle>
          <CardDescription>
            {last
              ? `Daily closes through ${formatDate(last.trading_date)} · ${candles.length} sessions loaded`
              : "No candles for this stock yet."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {candles.length > 1 ? (
            <StockChart candles={candles} />
          ) : (
            <p className="text-sm text-muted-foreground">
              Run <code>python -m jobs.update_market_data</code> to populate this chart.
            </p>
          )}
        </CardContent>
      </Card>

      {last && (
        <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          {[
            { label: "Open", value: formatINR(last.open) },
            { label: "High", value: formatINR(last.high) },
            { label: "Low", value: formatINR(last.low) },
            { label: "Volume", value: formatVolume(last.volume) },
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
        <CardContent>
          <EmptyState
            title="No linked news yet"
            description="News ingestion is not running yet. Stock links will be traced to source evidence here."
          />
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
