import { EmptyState } from "@/components/setup-notice";

export default function NewsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">News feed</h1>
        <p className="text-sm text-muted-foreground">
          Deduplicated, stock-mapped announcements with AI summaries. Source content stays linked —
          always verify at the original URL.
        </p>
      </div>

      <EmptyState
        title="No articles ingested yet"
        description="News runs through the Phase 3 ingestion pipeline. Until then, market data here comes straight from the local CSV store — no news source has been connected yet."
      />
    </div>
  );
}
