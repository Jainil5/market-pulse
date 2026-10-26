import { StockDirectory } from "@/components/stock-directory";
import { SetupNotice } from "@/components/setup-notice";
import { getStocks } from "@/lib/queries";


export default async function StocksPage() {
  const { data: stocks, error } = await getStocks();

  if (error) return <SetupNotice reason={error} />;
  if (!stocks || stocks.length === 0) {
    return <SetupNotice reason="Stock master is empty — run the pipeline with --sync." />;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Stock directory</h1>
        <p className="text-sm text-muted-foreground">
          {stocks.length} active NSE listings from the canonical stock master.
        </p>
      </div>
      <StockDirectory stocks={stocks} />
    </div>
  );
}

// Blocking route: data is fetched per request (see Next cacheComponents docs).
export const instant = false;
