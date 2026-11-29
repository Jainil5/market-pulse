import type { Metadata } from "next";
import { ChartWorkspace } from "@/components/chart-workspace";
import { isSymbolToken } from "@/lib/chart";
import { getQuotes } from "@/lib/csv-store";

// The page reads the store to pick sensible starting symbols, so it must not be
// prerendered (see the cacheComponents note in app/page.tsx).
export const instant = false;

interface PageProps {
  searchParams: Promise<{ symbol?: string; compare?: string }>;
}

function tokens(...values: (string | undefined)[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    for (const part of (value ?? "").split(",")) {
      const symbol = part.trim().toUpperCase();
      if (isSymbolToken(symbol) && !out.includes(symbol)) out.push(symbol);
    }
  }
  return out.slice(0, 12);
}

export async function generateMetadata({
  searchParams,
}: PageProps): Promise<Metadata> {
  const { symbol, compare } = await searchParams;
  const requested = tokens(symbol, compare);
  if (requested.length > 0) {
    return {
      title: `${requested[0]} chart`,
      description: `Candles, volume and moving averages for ${requested.join(", ")}, drawn from the pipeline's own price store.`,
    };
  }
  return {
    title: "Chart workspace",
    description:
      "In-house charting on the pipeline's OHLCV: candles, bars, line and area, volume, RSI, MACD, Bollinger bands and saved layouts.",
  };
}

/**
 * The charting page. Symbols arrive in the URL (?symbol=RELIANCE&compare=TCS,HDFCBANK)
 * so a chart can be shared, and every preference (chart type, range, studies,
 * saved layouts) is read from this browser inside the client component.
 */
export default async function ChartPage({ searchParams }: PageProps) {
  const { symbol, compare } = await searchParams;
  const requested = tokens(symbol, compare);

  let starting = requested;
  if (starting.length === 0) {
    // Nothing in the URL: open on the day's biggest movers so the page is useful
    // on first visit instead of an empty frame.
    const quotes = await getQuotes();
    starting = [...quotes.values()]
      .filter((quote) => quote.dayChangePct !== null)
      .sort((a, b) => Math.abs(b.dayChangePct ?? 0) - Math.abs(a.dayChangePct ?? 0))
      .slice(0, 3)
      .map((quote) => quote.symbol);
  }

  return (
    <div className="space-y-3">
      <ChartWorkspace
        key={starting.join(",")}
        initialSymbols={starting}
        height={540}
        title="Chart workspace"
      />
      <p className="px-1 text-[11px] text-[var(--muted-foreground)]">
        Studies are computed in your browser from the stored daily sessions, so they cover exactly
        the history jobs.update_prices has written. TradingView&apos;s own advanced chart — with
        drawing tools and intraday data — stays on each stock page.
      </p>
    </div>
  );
}
