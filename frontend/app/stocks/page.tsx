import { StockDirectory } from "@/components/stock-directory";
import { SetupNotice } from "@/components/setup-notice";
import { getDataStatus, getStocks } from "@/lib/csv-store";

// Blocking route: CSVs are read per request (see Next cacheComponents docs).
export const instant = false;

export default async function StocksPage() {
  const status = await getDataStatus();
  if (!status.ok) return <SetupNotice reason={status.reason ?? "Data unavailable."} />;

  const stocks = await getStocks();
  if (stocks.length === 0) {
    return <SetupNotice reason="No active stocks in the stock master — rerun the pipeline." />;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Stock directory</h1>
        <p className="text-sm text-muted-foreground">
          {stocks.length} active NSE listings from <code>data/stocks.csv</code>.
        </p>
      </div>
      <StockDirectory stocks={stocks} />
    </div>
  );
}
