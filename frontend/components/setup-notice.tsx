import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

/**
 * Shown when Supabase isn't configured or the tables are missing —
 * tells the operator exactly what to do instead of rendering a blank page.
 */
export function SetupNotice({ reason }: { reason: string }) {
  return (
    <Card className="border-dashed">
      <CardHeader>
        <CardTitle>No data yet</CardTitle>
        <CardDescription>{reason}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 text-sm text-muted-foreground">
        <p className="font-medium text-foreground">To see market data:</p>
        <ol className="list-decimal space-y-1 pl-5">
          <li>
            Apply <code>supabase/migrations/*.sql</code> in the Supabase SQL editor (see{" "}
            <code>supabase/README.md</code>).
          </li>
          <li>
            Run the pipeline: <code>cd backend && python -m jobs.update_market_data --sync</code>
          </li>
          <li>
            Set <code>NEXT_PUBLIC_SUPABASE_URL</code> and{" "}
            <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code> in <code>frontend/.env.local</code>.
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
