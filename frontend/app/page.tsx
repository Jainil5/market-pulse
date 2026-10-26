import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { MoverTable } from "@/components/mover-table";
import { SetupNotice } from "@/components/setup-notice";
import { getTopMovers } from "@/lib/queries";


export default async function DashboardPage() {
  const { data: movers, error } = await getTopMovers();

  if (error) return <SetupNotice reason={error} />;
  if (!movers || movers.length === 0) {
    return <SetupNotice reason="No OHLCV data in Supabase yet." />;
  }

  const withChanges = movers.filter((m) => m.dayChangePct != null);
  const gainers = [...withChanges].sort((a, b) => b.dayChangePct! - a.dayChangePct!).slice(0, 10);
  const losers = [...withChanges].sort((a, b) => a.dayChangePct! - b.dayChangePct!).slice(0, 10);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Market dashboard</h1>
        <p className="text-sm text-muted-foreground">
          Daily movers across the active universe, from the latest synced candles.
        </p>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Top gainers</CardTitle>
            <CardDescription>Latest session close-over-close</CardDescription>
          </CardHeader>
          <CardContent><MoverTable movers={gainers} /></CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Top losers</CardTitle>
            <CardDescription>Latest session close-over-close</CardDescription>
          </CardHeader>
          <CardContent><MoverTable movers={losers} /></CardContent>
        </Card>
      </div>
    </div>
  );
}

// Blocking route: data is fetched per request (see Next cacheComponents docs).
export const instant = false;
