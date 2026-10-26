import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState, SetupNotice } from "@/components/setup-notice";
import { formatDate } from "@/lib/format";
import { getLatestNews } from "@/lib/queries";


const sentimentStyles: Record<string, string> = {
  positive: "bg-emerald-600 text-white hover:bg-emerald-600",
  negative: "bg-red-600 text-white hover:bg-red-600",
  mixed: "bg-amber-500 text-white hover:bg-amber-500",
};

export default async function NewsPage() {
  const { data: articles, error } = await getLatestNews();

  if (error) return <SetupNotice reason={error} />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">News feed</h1>
        <p className="text-sm text-muted-foreground">
          Deduplicated, stock-mapped announcements with AI summaries. Source content stays linked —
          always verify at the original URL.
        </p>
      </div>

      {!articles || articles.length === 0 ? (
        <EmptyState
          title="No articles ingested yet"
          description="The news worker (Phase 3) has not run. Once it ingests and classifies stories, they appear here with sentiment and summaries labelled as model-generated analysis."
        />
      ) : (
        <div className="space-y-3">
          {articles.map((a) => (
            <Card key={a.id}>
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center gap-2">
                  {a.event_type && <Badge variant="outline">{a.event_type}</Badge>}
                  {a.sentiment && (
                    <Badge variant={a.sentiment in sentimentStyles ? "default" : "secondary"} className={sentimentStyles[a.sentiment]}>
                      {a.sentiment}
                    </Badge>
                  )}
                  <span className="text-xs text-muted-foreground">
                    {a.publisher ?? "Unknown"} · {formatDate(a.published_at)}
                  </span>
                </div>
                <CardTitle className="text-base">
                  <a
                    href={a.source_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline-offset-4 hover:underline"
                  >
                    {a.title}
                  </a>
                </CardTitle>
              </CardHeader>
              {a.summary && (
                <CardContent>
                  <CardDescription>AI summary: {a.summary}</CardDescription>
                </CardContent>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

// Blocking route: data is fetched per request (see Next cacheComponents docs).
export const instant = false;
