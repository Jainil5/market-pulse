import { WatchlistManager } from "@/components/watchlist-manager";
import { SetupNotice } from "@/components/setup-notice";
import { getDataStatus, getStocks } from "@/lib/csv-store";

// Blocking route: CSVs are read per request (see Next cacheComponents docs).
export const instant = false;

export default async function WatchlistPage() {
  const status = await getDataStatus();
  if (!status.ok) return <SetupNotice reason={status.reason ?? "Data unavailable."} />;

  const stocks = await getStocks();

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">My Watchlist</h1>
        <p className="text-sm text-muted-foreground">
          Tracked symbols are stored locally in this browser — account sync arrives with
          Supabase later.
        </p>
      </div>
      <WatchlistManager stocks={stocks} />
    </div>
  );
}
