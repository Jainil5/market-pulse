import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { MoverTable } from "@/components/mover-table";
import { SetupNotice } from "@/components/setup-notice";
import { getDataStatus, getTopMovers } from "@/lib/csv-store";

// Blocking route: CSVs are read per request (see Next cacheComponents docs).
export const instant = false;

export default async function DashboardPage() {
  const status = await getDataStatus();
  if (!status.ok) return <SetupNotice reason={status.reason ?? "Data unavailable."} />;

  const movers = await getTopMovers();
  if (movers.length === 0) {
    return (
      <SetupNotice reason="No price CSVs in data/prices yet — run the pipeline without --skip-prices." />
    );
  }

  // Show which session the board reflects (candles share the latest date).
  const asOf = movers.map((m) => m.lastDate).sort().at(-1);

  const withChanges = movers.filter((m) => m.dayChangePct != null);
  const gainers = [...withChanges].sort((a, b) => b.dayChangePct! - a.dayChangePct!).slice(0, 10);
  const losers = [...withChanges].sort((a, b) => a.dayChangePct! - b.dayChangePct!).slice(0, 10);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Market dashboard</h1>
        <p className="text-sm text-muted-foreground">
          Daily movers from the local CSV store
          {asOf ? ` — latest session: ${asOf}` : ""}.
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
