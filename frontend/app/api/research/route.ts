import { connection } from "next/server";

import { dayGap, RESULTS_WINDOW_DAYS } from "@/lib/alerts";
import {
  getEarningsForSymbol,
  getEarningsSnapshot,
  getFundamentalsForSymbol,
  getNews,
  getQuotes,
  getStocks,
} from "@/lib/csv-store";
import { formatCompactINR, formatDate, formatDayLabel, formatINR, formatPct, formatVolume } from "@/lib/format";
import { breadth, sectorStats, topByChange, volumeSpikes } from "@/lib/market";
import { EVENT_LABELS, type EarningsRow, type Fundamentals, type NewsArticle, type Quote, type Stock } from "@/lib/types";

/**
 * Research endpoint.
 *
 * Grounding comes first: the context block below is built from the exact CSVs the
 * UI renders, so an answer (or the keyless fallback) always traces back to rows
 * the user can click. `connection()` keeps this request-time — under
 * cacheComponents a route handler without it would be prerendered at build.
 */

const SYSTEM_PROMPT = `You are the research layer of Market Intelligence, an Indian equity
intelligence app that pairs NSE prices, exchange disclosures, news and Yahoo fundamentals with
TradingView charts. Answer only from the LOCAL DATA block you are given — it carries last-close
board numbers, a dated valuation snapshot (market cap, P/E, P/B, ROE, margins, cash vs debt),
estimate-vs-actual EPS for recent and upcoming quarters, and keyword-classified news events with an
importance rating. Quote figures exactly as provided, name the field or source you used (for
fundamentals say "Yahoo snapshot, dated …"), and treat a P4/P5 event as material. If the data does
not answer the question, say so plainly and suggest which job would fill the gap. Never recommend
buying, selling or price targets; this is information, not investment advice. Be concise (under 200
words) and use short lines.`;

const HISTORY_LIMIT = 8;

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

function json(payload: unknown, status = 200) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

function isChatMessage(value: unknown): value is ChatMessage {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    (candidate.role === "user" || candidate.role === "assistant") &&
    typeof candidate.content === "string"
  );
}

/** "Tata Steel Ltd." → "Tata Steel", so plain-English questions still match. */
function coreName(company: string): string {
  return company.replace(/[\s,]+(?:ltd\.?|limited|co\.?|company|corp\.?|corporation)$/i, "").trim();
}

/**
 * Stocks the user actually named — by ticker token or by company name (full or
 * minus the legal suffix). Matching happens on the stock master, not the priced
 * subset, so a question about a symbol whose prices have not been backfilled
 * yet still finds its news rows instead of reporting "no symbol detected".
 */
function findMatches(text: string, stocks: Stock[]): Stock[] {
  const upper = text.toUpperCase();
  const tokens = new Set(upper.split(/[^A-Z0-9&._-]+/).filter(Boolean));
  const found = new Map<string, Stock>();
  for (const stock of stocks) {
    const symbol = stock.symbol.toUpperCase();
    const byToken = symbol.length >= 3 && tokens.has(symbol);
    const fullName = stock.company_name.toUpperCase();
    const core = coreName(stock.company_name).toUpperCase();
    const byName =
      (fullName.length > 8 && upper.includes(fullName)) || (core.length >= 6 && upper.includes(core));
    if (byToken || byName) found.set(symbol, stock);
  }
  return [...found.values()].slice(0, 6);
}

/** Yahoo sends margins, ROE and yields as fractions; the block below reads in percent. */
function ratio(value: number | null, digits = 1): string {
  return value === null || Number.isNaN(value) ? "n/a" : `${(value * 100).toFixed(digits)}%`;
}

function plain(value: number | null, digits = 1): string {
  return value === null || Number.isNaN(value) ? "n/a" : value.toFixed(digits);
}

/** dividendYield and debtToEquity already arrive in percent from Yahoo. */
function rawPct(value: number | null): string {
  return value === null || Number.isNaN(value) ? "n/a" : `${value.toFixed(2)}%`;
}

function eps(value: number | null): string {
  return value === null || Number.isNaN(value) ? "n/a" : `₹${value.toFixed(2)}`;
}

function describeQuote(quote: Quote, fundamentals: Fundamentals | null): string {
  const spike =
    quote.avgVolume20 && quote.avgVolume20 > 0
      ? ` · ${(quote.volume / quote.avgVolume20).toFixed(2)}× its 20-session average`
      : "";
  const lines = [
    `${quote.symbol} — ${quote.company}${quote.sector ? ` (${quote.sector})` : ""}`,
    `  last close ${formatINR(quote.last)} on ${quote.lastDate} · 1D ${formatPct(quote.dayChangePct)} · 1W ${formatPct(quote.weekChangePct)}`,
    `  volume ${formatVolume(quote.volume)} sh${spike}`,
    `  52w range ${formatINR(quote.low52w)} – ${formatINR(quote.high52w)}`,
  ];
  if (fundamentals) {
    lines.push(
      `  valuation (${fundamentals.source ?? "yfinance"} snapshot ${formatDate(fundamentals.fetchedAt)}): mcap ${formatCompactINR(fundamentals.marketCap)} · P/E ${plain(fundamentals.trailingPe)} · fwd P/E ${plain(fundamentals.forwardPe)} · P/B ${plain(fundamentals.priceToBook, 2)} · ROE ${ratio(fundamentals.returnOnEquity)} · div yield ${rawPct(fundamentals.dividendYield)} · D/E ${rawPct(fundamentals.debtToEquity)}`,
    );
    lines.push(
      `  P&L: revenue TTM ${formatCompactINR(fundamentals.totalRevenue)} (growth ${ratio(fundamentals.revenueGrowth)}) · FCF ${formatCompactINR(fundamentals.freeCashflow)} · cash ${formatCompactINR(fundamentals.totalCash)} vs debt ${formatCompactINR(fundamentals.totalDebt)} · net margin ${ratio(fundamentals.profitMargin)} · EPS ${eps(fundamentals.trailingEps)}`,
    );
  } else {
    lines.push("  valuation: no row in data/fundamentals.csv — run jobs.update_fundamentals");
  }
  return lines.join("\n");
}

/** Estimate vs actual, straight from data/earnings.csv (newest row first). */
function describeResults(rows: EarningsRow[], session: string | null): string {
  const reported = rows.find((row) => row.reported);
  const next = upcoming(rows, session);
  if (!reported && !next) {
    return "  results: no rows in data/earnings.csv — run jobs.update_fundamentals";
  }
  const parts: string[] = [];
  if (reported) {
    const surprise =
      reported.surprisePct !== null ? ` (${formatPct(reported.surprisePct)} vs estimate)` : "";
    parts.push(
      `last reported ${reported.reportDate}: EPS ${eps(reported.epsActual)} vs ${eps(reported.epsEstimate)} estimated${surprise}`,
    );
  }
  if (next) {
    parts.push(
      `next report ${next.reportDate}${next.epsEstimate !== null ? ` · consensus EPS ${eps(next.epsEstimate)}` : ""}`,
    );
  }
  return `  results: ${parts.join(" · ")}`;
}

/**
 * The next quarter still ahead of the newest close in the store. Yahoo leaves
 * old quarters with no printed actual, so `!reported` alone would surface a
 * 2023 date as if it were upcoming.
 */
function upcoming(rows: EarningsRow[], session: string | null): EarningsRow | undefined {
  return rows
    .filter((row) => !row.reported && (session === null || row.reportDate > session))
    .sort((a, b) => a.reportDate.localeCompare(b.reportDate))[0];
}

function describeNews(article: NewsArticle): string {
  const when = formatDayLabel(article.published_at ?? article.fetched_at);
  const symbols = article.symbols.slice(0, 4).join(",") || "unmapped";
  const event = article.analysis
    ? ` ${EVENT_LABELS[article.analysis.eventType] ?? article.analysis.eventType}${article.analysis.importance >= 4 ? ` P${article.analysis.importance}` : ""}`
    : "";
  return `  • ${when} [${article.source_id}/${article.mapping_method}] (${symbols})${event} ${article.title}`;
}

interface Grounding {
  context: string;
  citations: { title: string; url: string; publisher: string | null }[];
  mentioned: Quote[];
  unpriced: Stock[];
}

async function buildGrounding(
  question: string,
  quotes: Map<string, Quote>,
  news: NewsArticle[],
  stocks: Stock[],
): Promise<Grounding> {
  const quoteList = [...quotes.values()];
  const session = quoteList.map((q) => q.lastDate).filter(Boolean).sort().at(-1) ?? null;
  const mentioned: Quote[] = [];
  const unpriced: Stock[] = [];
  for (const stock of findMatches(question, stocks)) {
    const quote = quotes.get(stock.symbol.toUpperCase());
    if (quote) mentioned.push(quote);
    else unpriced.push(stock);
  }
  const lines: string[] = [];
  const citations: Grounding["citations"] = [];

  const seen = new Set<string>();
  function addCitations(items: NewsArticle[]) {
    for (const item of items) {
      if (seen.has(item.canonical_hash)) continue;
      seen.add(item.canonical_hash);
      citations.push({
        title: item.title,
        url: item.source_url,
        publisher: item.publisher,
      });
    }
  }

  if (mentioned.length > 0) {
    lines.push("SYMBOLS ASKED ABOUT (from data/prices + data/news):");
    for (const quote of mentioned) {
      const [fundamentals, earnings] = await Promise.all([
        getFundamentalsForSymbol(quote.symbol),
        getEarningsForSymbol(quote.symbol, 4),
      ]);
      lines.push(describeQuote(quote, fundamentals));
      lines.push(describeResults(earnings, session));
      const related = news
        .filter((article) => article.symbols.includes(quote.symbol))
        .slice(0, 4);
      if (related.length) {
        lines.push(`  mapped news: ${related.length}`);
        related.forEach((article) => lines.push(describeNews(article)));
        addCitations(related);
      } else {
        lines.push("  mapped news: none in the ingested feed");
      }
    }
  }

  if (unpriced.length > 0) {
    lines.push("ASKED ABOUT, NO PRICE ROWS YET (stock master + news only):");
    for (const stock of unpriced) {
      const symbol = stock.symbol.toUpperCase();
      const fundamentals = await getFundamentalsForSymbol(symbol);
      lines.push(
        `  ${symbol} — ${stock.company_name}${stock.sector ? ` (${stock.sector})` : ""}: ` +
          `listed in data/stocks.csv (stock_id ${stock.stock_id}), no rows in data/prices yet.`,
      );
      if (fundamentals) {
        lines.push(
          `  valuation (${formatDate(fundamentals.fetchedAt)}): mcap ${formatCompactINR(fundamentals.marketCap)} · P/E ${plain(fundamentals.trailingPe)} · ROE ${ratio(fundamentals.returnOnEquity)} · revenue TTM ${formatCompactINR(fundamentals.totalRevenue)}`,
        );
      }
      const related = news.filter((article) => article.symbols.includes(symbol)).slice(0, 4);
      if (related.length) {
        // No bullet prefix here: when a symbol has no prices these lines are the
        // whole answer, so the local digest must not filter them out.
        for (const article of related) {
          const when = formatDayLabel(article.published_at ?? article.fetched_at);
          lines.push(`  ${when} [${article.source_id}/${article.mapping_method}] ${article.title}`);
        }
        addCitations(related);
      } else {
        lines.push(`  ${symbol}: no mapped stories in the ingested feed.`);
      }
    }
  }

  const stats = breadth(quoteList);
  lines.push(
    `MARKET SNAPSHOT (last close ${session ?? "n/a"}, ${stats.measured} symbols priced): ` +
      `${stats.advancers} advancing / ${stats.decliners} declining / ${stats.unchanged} flat, ` +
      `mean move ${formatPct(stats.avgMove)}, volume ${formatVolume(stats.turnover)} sh.`,
  );

  const leaders = sectorStats(quoteList).slice(0, 5);
  if (leaders.length) {
    lines.push(
      `SECTOR MOVES: ${leaders
        .map((sector) => `${sector.sector} ${formatPct(sector.avg)} (${sector.count})`)
        .join(", ")}.`,
    );
  }

  const gainers = topByChange(quoteList, "up", 5);
  const losers = topByChange(quoteList, "down", 5);
  if (gainers.length) {
    lines.push(
      `TOP GAINERS: ${gainers.map((q) => `${q.symbol} ${formatPct(q.dayChangePct)}`).join(", ")}.`,
    );
    lines.push(
      `TOP LOSERS: ${losers.map((q) => `${q.symbol} ${formatPct(q.dayChangePct)}`).join(", ")}.`,
    );
  }
  const spikes = volumeSpikes(quoteList, 5);
  if (spikes.length) {
    lines.push(
      `VOLUME SPIKES: ${spikes
        .map((q) => `${q.symbol} ${(q.volume / q.avgVolume20!).toFixed(1)}×`)
        .join(", ")}.`,
    );
  }

  // Results-day context: mirrors the "Results in the last 4 days" block the alert
  // board and daily digest render, so a chat answer and an email cannot disagree.
  const earnings = await getEarningsSnapshot();
  if (earnings.length) {
    const reported = earnings
      .filter((row) => row.reported && row.epsEstimate !== null)
      .filter((row) => {
        const gap = dayGap(session, row.reportDate);
        return gap !== null && gap >= 0 && gap <= RESULTS_WINDOW_DAYS;
      })
      .sort((a, b) => Math.abs(b.surprisePct ?? 0) - Math.abs(a.surprisePct ?? 0))
      .slice(0, 6);
    lines.push(
      reported.length
        ? `REPORTED IN THE LAST ${RESULTS_WINDOW_DAYS} DAYS: ${reported
            .map(
              (row) =>
                `${row.symbol} ${row.reportDate} EPS ${eps(row.epsActual)} vs ${eps(row.epsEstimate)} (${formatPct(row.surprisePct)})`,
            )
            .join("; ")}.`
        : `REPORTED IN THE LAST ${RESULTS_WINDOW_DAYS} DAYS: nothing with an estimate to compare yet.`,
    );
    const upcoming = earnings
      .filter((row) => !row.reported && (session === null || row.reportDate > session))
      .sort((a, b) => a.reportDate.localeCompare(b.reportDate))
      .slice(0, 6);
    if (upcoming.length) {
      lines.push(
        `NEXT REPORTS: ${upcoming
          .map(
            (row) =>
              `${row.symbol} ${row.reportDate}${row.epsEstimate !== null ? ` est ${eps(row.epsEstimate)}` : ""}`,
          )
          .join(", ")}.`,
      );
    }
  } else {
    lines.push("RESULTS: data/earnings.csv is empty — run jobs.update_fundamentals.");
  }

  const analysed = news.filter((article) => article.analysis);
  if (analysed.length) {
    const mix = new Map<string, number>();
    for (const article of analysed) {
      const key = article.analysis!.eventType;
      mix.set(key, (mix.get(key) ?? 0) + 1);
    }
    lines.push(
      `EVENT READS (${analysed.length}/${news.length} stories classified): ` +
        [...mix.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([event, count]) => `${EVENT_LABELS[event] ?? event} ${count}`)
          .join(", ") +
        ".",
    );
    const important = analysed.filter((article) => article.analysis!.importance >= 4).slice(0, 5);
    if (important.length) {
      lines.push("HIGHEST-IMPORTANCE STORIES (rated P4+):");
      important.forEach((article) => lines.push(describeNews(article)));
      addCitations(important);
    }
  } else {
    lines.push("EVENT READS: none — data/news/analyses.csv is empty; run jobs.classify_news.");
  }

  const fresh = news.slice(0, 8);
  if (fresh.length) {
    lines.push("NEWEST INGESTED ITEMS:");
    fresh.forEach((article) => lines.push(describeNews(article)));
    addCitations(fresh);
  } else {
    lines.push("NEWEST INGESTED ITEMS: none — data/news/articles.csv is empty.");
  }

  return { context: lines.join("\n"), citations: citations.slice(0, 8), mentioned, unpriced };
}

/** Fallback when no model is configured: the same grounding, presented as-is. */
function localDigest(grounding: Grounding, newsCount: number): string {
  // Drop the news bullets (kept on the news desk with source links) but keep the
  // per-symbol numbers so the fallback is still a usable briefing.
  const briefing = grounding.context
    .split("\n")
    .filter(
      (line) =>
        !line.startsWith("  •") &&
        !line.startsWith("  mapped news") &&
        !line.startsWith("SYMBOLS ASKED") &&
        !line.startsWith("HIGHEST-IMPORTANCE"),
    )
    .join("\n");
  const lead = grounding.mentioned.length
    ? `Snapshot for ${grounding.mentioned.map((quote) => quote.symbol).join(", ")}.`
    : grounding.unpriced.length
      ? `${grounding.unpriced
          .map((stock) => stock.symbol)
          .join(", ")} is on the stock list but has no price rows yet, so the board numbers below are the whole market — its mapped stories are quoted from data/news/articles.csv.`
      : "No known symbol was detected in the question, so this is the whole-board read.";
  return [
    "No model is configured for the frontend (set LLM_API_KEY and LLM_MODEL in frontend/.env.local), " +
      "so this is the snapshot itself rather than written prose — every figure traces back to a CSV row.",
    lead,
    briefing,
    `Ingested news in scope: ${newsCount} items — the news desk lists them with source links.`,
    "Information only — not investment advice.",
  ].join("\n\n");
}

export async function GET() {
  await connection();
  return json({
    configured: Boolean(process.env.LLM_API_KEY?.trim() && process.env.LLM_MODEL?.trim()),
    model: process.env.LLM_MODEL?.trim() ?? null,
    baseUrl: process.env.LLM_BASE_URL?.trim() ?? "https://api.openai.com/v1",
  });
}

export async function POST(request: Request) {
  await connection();

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "Expected a JSON body with a question." }, 400);
  }

  const body = (payload ?? {}) as { question?: unknown; history?: unknown };
  const question = typeof body.question === "string" ? body.question.trim().slice(0, 600) : "";
  if (!question) return json({ error: "Ask a question first." }, 400);

  const history = Array.isArray(body.history) ? body.history.filter(isChatMessage).slice(-HISTORY_LIMIT) : [];

  const [quotes, news, stocks] = await Promise.all([getQuotes(), getNews(400), getStocks()]);
  const grounding = await buildGrounding(question, quotes, news, stocks);

  const apiKey = process.env.LLM_API_KEY?.trim();
  const model = process.env.LLM_MODEL?.trim();
  if (!apiKey || !model) {
    return json({
      mode: "local",
      reply: localDigest(grounding, news.length),
      citations: grounding.citations,
    });
  }

  const baseUrl = (process.env.LLM_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/+$/, "");
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 700,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          ...history.map((message) => ({ role: message.role, content: message.content.slice(0, 2000) })),
          {
            role: "user",
            content: `LOCAL DATA\n${grounding.context}\n\nQUESTION\n${question}`,
          },
        ],
      }),
      signal: AbortSignal.timeout(45000),
    });

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 400);
      return json(
        {
          mode: "error",
          reply: localDigest(grounding, news.length),
          citations: grounding.citations,
          error: `Model returned ${response.status}. Falling back to the local snapshot. ${detail}`,
        },
        200,
      );
    }

    const data = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = data.choices?.[0]?.message?.content?.trim();
    if (!content) {
      return json({
        mode: "error",
        reply: localDigest(grounding, news.length),
        citations: grounding.citations,
        error: "The model returned an empty answer, so the local snapshot is shown instead.",
      });
    }

    return json({ mode: "llm", reply: content, citations: grounding.citations });
  } catch (error) {
    return json({
      mode: "error",
      reply: localDigest(grounding, news.length),
      citations: grounding.citations,
      error: `Model call failed (${error instanceof Error ? error.message : "unknown error"}). Showing the local snapshot.`,
    });
  }
}
