import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

/**
 * Shown when the pipeline CSVs are missing — tells the operator exactly what
 * to do instead of rendering a blank page.
 */
export function SetupNotice({ reason }: { reason: string }) {
  return (
    <Card className="border-dashed">
      <CardHeader>
        <CardTitle>No data yet</CardTitle>
        <CardDescription>{reason}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 text-sm text-muted-foreground">
        <p className="font-medium text-foreground">To populate the local CSV store:</p>
        <ol className="list-decimal space-y-1 pl-5">
          <li>
            Run the pipeline:{" "}
            <code>cd backend && python -m jobs.update_market_data</code>
          </li>
          <li>
            Output lands in <code>data/stocks.csv</code> and <code>data/prices/*.csv</code>.
          </li>
          <li>
            CSVs elsewhere? Set <code>MARKETPULSE_DATA_DIR</code> in{" "}
            <code>frontend/.env.local</code>.
          </li>
        </ol>
      </CardContent>
    </Card>
  );
}

export function EmptyState({ title, description }: { title: string; description: string }) {
  return (
    <Card className="border-dashed">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
    </Card>
  );
}
