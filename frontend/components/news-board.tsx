"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ExternalLink, Filter, Newspaper, Search, X } from "lucide-react";
import { TimeAgo } from "@/components/time-ago";
import { Pill, SymbolChip } from "@/components/ui-kit";
import { formatDayLabel } from "@/lib/format";
import {
  EVENT_LABELS,
  MAPPING_LABELS,
  type MappingMethod,
  type NewsArticle,
} from "@/lib/types";
import { cn } from "@/lib/utils";

const MAPPING_TONE: Record<MappingMethod, "brand" | "up" | "muted" | "warn"> = {
  exchange_filing: "up",
  exact_symbol: "brand",
  name_alias: "muted",
  unresolved: "warn",
};

function ArticleRow({ article, dense = false }: { article: NewsArticle; dense?: boolean }) {
  return (
    <article className="border-b border-[var(--border)]/70 px-1 py-2.5 last:border-b-0">
      <div className="flex items-start justify-between gap-3">
        <a
          href={article.source_url}
          target="_blank"
          rel="noreferrer noopener"
          className="min-w-0 text-sm font-medium leading-snug text-foreground hover:text-[var(--brand)]"
        >
          {article.title}
          <ExternalLink className="ml-1 inline size-3 text-[var(--muted-foreground)]" />
        </a>
        <span className="shrink-0 text-[11px] text-[var(--muted-foreground)]">
          <TimeAgo iso={article.published_at ?? article.fetched_at} />
        </span>
      </div>

      {!dense && article.content_excerpt && (
        <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--muted-foreground)]">
          {article.content_excerpt}
        </p>
      )}

      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <Pill tone="muted">{article.source_id}</Pill>
        <Pill tone={MAPPING_TONE[article.mapping_method] ?? "muted"}>
          {MAPPING_LABELS[article.mapping_method] ?? article.mapping_method}
        </Pill>
        {article.relevance > 0 && <Pill tone="brand">relevance {article.relevance}</Pill>}
        {article.analysis && (
          <Pill
            tone={
              article.analysis.sentiment === "positive"
                ? "up"
                : article.analysis.sentiment === "negative"
                  ? "down"
                  : "muted"
            }
            title={`${article.analysis.method} · ${article.analysis.rationale}`}
          >
            {EVENT_LABELS[article.analysis.eventType] ?? article.analysis.eventType}
            {article.analysis.importance >= 4 && ` · P${article.analysis.importance}`}
          </Pill>
        )}
        {article.symbols.slice(0, 4).map((symbol) => (
          <Link key={symbol} href={`/stocks/${symbol}`} className="hover:opacity-80">
            <SymbolChip symbol={symbol} size="xs" />
          </Link>
        ))}
        {article.symbols.length > 4 && (
          <span className="text-[10px] text-[var(--muted-foreground)]">
            +{article.symbols.length - 4}
          </span>
        )}
        {article.publisher && (
          <span className="text-[10px] text-[var(--muted-foreground)]">{article.publisher}</span>
        )}
      </div>
    </article>
  );
}

/** Plain newest-first list with day separators — used on the overview and detail pages. */
export function NewsList({
  articles,
  dense = false,
  emptyLabel = "Nothing ingested for this filter yet.",
}: {
  articles: NewsArticle[];
  dense?: boolean;
  emptyLabel?: string;
}) {
  if (articles.length === 0) {
    return (
      <p className="flex items-center gap-2 py-6 text-center text-xs text-[var(--muted-foreground)]">
        <Newspaper className="size-4" />
        {emptyLabel}
      </p>
    );
  }
  const groups: { day: string; items: NewsArticle[] }[] = [];
  for (const article of articles) {
    const day = (article.published_at ?? article.fetched_at ?? "").slice(0, 10);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.items.push(article);
    else groups.push({ day, items: [article] });
  }
  return (
    <div className="space-y-3">
      {groups.map((group) => (
        <div key={group.day}>
          <div className="sticky top-0 z-10 -mx-1 bg-[var(--panel)]/95 px-1 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)] backdrop-blur">
            {formatDayLabel(group.day)} · {group.items.length} item{group.items.length > 1 ? "s" : ""}
          </div>
          <div>
            {group.items.map((article) => (
              <ArticleRow key={article.canonical_hash} article={article} dense={dense} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * The news dashboard: same store the pipeline writes, filtered in the browser.
 * Mapping method is shown per row so a BSE filing is never confused with a
 * headline that only matched on company name.
 */
export function NewsBoard({
  articles,
  initialQuery = "",
  initialSource = "",
  initialSymbol = "",
  initialEvent = "",
}: {
  articles: NewsArticle[];
  initialQuery?: string;
  initialSource?: string;
  initialSymbol?: string;
  initialEvent?: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [source, setSource] = useState(initialSource);
  const [mapping, setMapping] = useState("");
  const [minRelevance, setMinRelevance] = useState(0);
  const [symbol, setSymbol] = useState(initialSymbol);
  const [event, setEvent] = useState(initialEvent);
  const [limit, setLimit] = useState(60);

  const sources = useMemo(() => {
    const counts = new Map<string, number>();
    for (const article of articles) counts.set(article.source_id, (counts.get(article.source_id) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [articles]);

  const events = useMemo(() => {
    const counts = new Map<string, number>();
    for (const article of articles) {
      const name = article.analysis?.eventType;
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [articles]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const wanted = symbol.trim().toUpperCase();
    return articles.filter((article) => {
      if (source && article.source_id !== source) return false;
      if (mapping && article.mapping_method !== mapping) return false;
      if (event && (article.analysis?.eventType ?? "other") !== event) return false;
      if (article.relevance < minRelevance) return false;
      if (wanted && !article.symbols.some((s) => s.includes(wanted))) return false;
      if (!needle) return true;
      return `${article.title} ${article.content_excerpt ?? ""}`.toLowerCase().includes(needle);
    });
  }, [articles, query, source, mapping, event, minRelevance, symbol]);

  const active =
    query.trim() || source || mapping || event || symbol.trim() || minRelevance > 0;

  return (
    <div className="space-y-3">
      <div className="panel p-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search headlines and excerpts"
              className="w-full rounded border border-[var(--input)] bg-[var(--secondary)] py-1.5 pl-8 pr-3 text-sm outline-none placeholder:text-[var(--muted-foreground)] focus:border-[var(--brand)]"
            />
          </div>
          <div className="relative">
            <Filter className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              value={symbol}
              onChange={(event) => setSymbol(event.target.value)}
              placeholder="symbol"
              className="w-28 rounded border border-[var(--input)] bg-[var(--secondary)] py-1.5 pl-7 pr-2 text-xs uppercase outline-none focus:border-[var(--brand)]"
            />
          </div>
          <select
            value={source}
            onChange={(event) => setSource(event.target.value)}
            className="rounded border border-[var(--input)] bg-[var(--secondary)] px-2 py-1.5 text-xs outline-none focus:border-[var(--brand)]"
          >
            <option value="">All sources ({sources.length})</option>
            {sources.map(([name, count]) => (
              <option key={name} value={name}>
                {name} · {count}
              </option>
            ))}
          </select>
          <select
            value={event}
            onChange={(eventField) => setEvent(eventField.target.value)}
            className="rounded border border-[var(--input)] bg-[var(--secondary)] px-2 py-1.5 text-xs outline-none focus:border-[var(--brand)]"
          >
            <option value="">All events ({events.length})</option>
            {events.map(([name, count]) => (
              <option key={name} value={name}>
                {EVENT_LABELS[name] ?? name} · {count}
              </option>
            ))}
          </select>
          <select
            value={mapping}
            onChange={(event) => setMapping(event.target.value)}
            className="rounded border border-[var(--input)] bg-[var(--secondary)] px-2 py-1.5 text-xs outline-none focus:border-[var(--brand)]"
          >
            <option value="">Any mapping</option>
            {(Object.keys(MAPPING_LABELS) as MappingMethod[]).map((method) => (
              <option key={method} value={method}>
                {MAPPING_LABELS[method]}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-xs text-[var(--muted-foreground)]">
            min relevance
            <input
              type="range"
              min={0}
              max={90}
              step={10}
              value={minRelevance}
              onChange={(event) => setMinRelevance(Number(event.target.value))}
              className="accent-[var(--brand)]"
            />
            <span className="w-6 tabular-nums text-foreground">{minRelevance}</span>
          </label>
          {active && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setSource("");
                setMapping("");
                setSymbol("");
                setEvent("");
                setMinRelevance(0);
              }}
              className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1 text-xs text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
            >
              <X className="size-3" />
              Clear
            </button>
          )}
        </div>
        <p className="mt-2 text-xs text-[var(--muted-foreground)]">
          {filtered.length} of {articles.length} ingested items
          {filtered.length > 0 &&
            ` · newest ${formatDayLabel(filtered[0].published_at ?? filtered[0].fetched_at)}`}
        </p>
      </div>

      <div className="panel panel-body">
        <NewsList articles={filtered.slice(0, limit)} />
        {filtered.length > limit && (
          <button
            type="button"
            onClick={() => setLimit((value) => value + 60)}
            className="mt-3 w-full rounded border border-[var(--border)] py-2 text-xs text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
          >
            Load 60 more ({filtered.length - limit} remaining)
          </button>
        )}
      </div>
    </div>
  );
}

/** Compact related-news block for a single symbol page. */
export function SymbolNews({
  articles,
  symbol,
  total,
}: {
  articles: NewsArticle[];
  symbol: string;
  total: number;
}) {
  return (
    <div className="space-y-2">
      {articles.length === 0 ? (
        <p className="py-4 text-xs text-[var(--muted-foreground)]">
          No ingested item is mapped to {symbol} yet. The pipeline matches provider tickers, BSE/NSE
          filing rows and company-name aliases — run{" "}
          <code>python -m jobs.update_news --limit 50</code> to widen coverage.
        </p>
      ) : (
        <div className={cn("max-h-[520px] overflow-y-auto scrollbar-thin pr-1")}>
          <NewsList articles={articles} dense />
        </div>
      )}
      <Link
        href={`/news?symbol=${encodeURIComponent(symbol)}`}
        className="inline-flex items-center gap-1 text-xs text-[var(--brand)] hover:underline"
      >
        <Newspaper className="size-3.5" />
        {total > articles.length ? `All ${total} items mapped to ${symbol}` : `Open the news desk`}
      </Link>
    </div>
  );
}
