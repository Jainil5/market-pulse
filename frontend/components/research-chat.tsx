"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Bot, ExternalLink, Loader2, RotateCcw, Send, Sparkles, Trash2, User } from "lucide-react";
import { Panel, Pill } from "@/components/ui-kit";
import { STORAGE_KEYS, useLocalState } from "@/lib/storage";
import type { ResearchMessage } from "@/lib/types";
import { cn } from "@/lib/utils";

interface ResearchResponse {
  mode?: "llm" | "local" | "error";
  reply?: string;
  citations?: { title: string; url: string; publisher: string | null }[];
  error?: string;
}

const SUGGESTIONS = [
  "Which stocks in the feed have the most news today?",
  "Summarise the latest exchange filings for TATASTEEL",
  "Which sectors are strongest in the last session?",
  "Any volume spikes worth checking?",
  "Did anyone beat or miss estimates in the last few days?",
  "How does RELIANCE's valuation compare with its earnings history?",
];

/**
 * Research assistant. The thread stays in this browser; each question is answered
 * by /api/research, which builds context from the same CSVs the UI shows and then
 * either calls the configured LLM or returns the grounded local digest. So the
 * panel is useful with no API key, and never presents a guess as a fact.
 */
export function ResearchChat({ focusSymbol = "" }: { focusSymbol?: string }) {
  const { value: messages, setValue: setMessages, reset, hydrated } = useLocalState<ResearchMessage[]>(
    STORAGE_KEYS.research,
    [],
  );
  const [input, setInput] = useState(focusSymbol ? `What's the story on ${focusSymbol}?` : "");
  const [pending, setPending] = useState(false);
  const [llm, setLlm] = useState<{ configured: boolean; model: string | null } | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (pending) endRef.current?.scrollIntoView({ block: "end" });
  }, [pending, messages.length]);

  // Which path the endpoint will take — reported by /api/research itself, so the
  // UI never has to guess whether a key is configured on the server.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/research")
      .then((response) => (response.ok ? (response.json() as Promise<{ configured: boolean; model: string | null }>) : Promise.reject(response)))
      .then((data) => !cancelled && setLlm({ configured: Boolean(data.configured), model: data.model }))
      .catch(() => !cancelled && setLlm({ configured: false, model: null }));
    return () => {
      cancelled = true;
    };
  }, []);

  const symbolCount = useMemo(() => new Set(messages.flatMap((m) => m.content.match(/[A-Z]{3,}/g) ?? [])).size, [messages]);

  async function ask(question: string) {
    const trimmed = question.trim();
    if (!trimmed || pending) return;
    const history = messages.slice(-8);
    setMessages((current) => [...current, { role: "user", content: trimmed }]);
    setInput("");
    setPending(true);
    try {
      const response = await fetch("/api/research", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: trimmed, history }),
      });
      const data = (await response.json()) as ResearchResponse;
      setMessages((current) => [
        ...current,
        {
          role: "assistant",
          content: data.reply ?? "",
          citations: data.citations,
          mode: data.mode ?? (response.ok ? "local" : "error"),
          error: data.error,
        },
      ]);
    } catch (error) {
      setMessages((current) => [
        ...current,
        {
          role: "assistant",
          content: "",
          mode: "error",
          error: `Could not reach /api/research (${error instanceof Error ? error.message : "network error"}).`,
        },
      ]);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid gap-3 lg:grid-cols-[1fr_300px]">
      <Panel
        title="Research assistant"
        subtitle="Answers are built from the local stock master, price snapshot and ingested news"
        actions={
          messages.length > 0 ? (
            <button
              type="button"
              onClick={reset}
              className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
            >
              <Trash2 className="size-3" />
              clear thread
            </button>
          ) : null
        }
        bodyClassName="flex flex-col gap-3"
      >
        {!hydrated ? (
          <p className="text-sm text-[var(--muted-foreground)]">Loading this thread from the browser…</p>
        ) : messages.length === 0 ? (
          <div className="space-y-2 py-2">
            <p className="flex items-center gap-2 text-sm">
              <Sparkles className="size-4 text-[var(--brand)]" />
              Ask about a symbol, a sector, or what the news flow is saying.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => ask(suggestion)}
                  className="rounded border border-[var(--border)] px-2 py-1 text-xs text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="max-h-[62vh] space-y-3 overflow-y-auto scrollbar-thin pr-1">
            {messages.map((message, index) => (
              <div key={index} className={cn("flex gap-2", message.role === "user" && "justify-end")}>
                <div
                  className={cn(
                    "max-w-[85%] rounded-md border px-3 py-2 text-sm leading-relaxed",
                    message.role === "user"
                      ? "border-[var(--brand)]/40 bg-[var(--brand)]/10"
                      : "border-[var(--border)] bg-[var(--background)]/50",
                  )}
                >
                  <p className="mb-1 flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-[var(--muted-foreground)]">
                    {message.role === "user" ? (
                      <User className="size-3" />
                    ) : (
                      <>
                        <Bot className="size-3" />
                        {message.mode === "llm" && <Pill tone="brand">LLM</Pill>}
                        {message.mode === "local" && <Pill tone="muted">local digest</Pill>}
                        {message.mode === "error" && <Pill tone="down">error</Pill>}
                      </>
                    )}
                  </p>
                  <p className="whitespace-pre-wrap">{message.content || "—"}</p>
                  {message.error && (
                    <p className="mt-1 text-xs text-[var(--down)]">{message.error}</p>
                  )}
                  {message.citations && message.citations.length > 0 && (
                    <div className="mt-2 space-y-1 border-t border-[var(--border)] pt-2">
                      <p className="text-[10px] uppercase tracking-wider text-[var(--muted-foreground)]">
                        Sources
                      </p>
                      {message.citations.map((citation) => (
                        <a
                          key={citation.url}
                          href={citation.url}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="block truncate text-xs text-[var(--brand)] hover:underline"
                        >
                          <ExternalLink className="mr-1 inline size-3" />
                          {citation.title}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {pending && (
              <p className="flex items-center gap-2 text-xs text-[var(--muted-foreground)]">
                <Loader2 className="size-3.5 animate-spin" />
                Reading the snapshot…
              </p>
            )}
            <div ref={endRef} />
          </div>
        )}

        <div className="flex gap-2">
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                ask(input);
              }
            }}
            rows={2}
            placeholder="Ask about a stock, a sector, or today's filings…"
            className="min-w-0 flex-1 resize-none rounded border border-[var(--input)] bg-[var(--secondary)] px-2.5 py-2 text-sm outline-none placeholder:text-[var(--muted-foreground)] focus:border-[var(--brand)]"
          />
          <button
            type="button"
            onClick={() => ask(input)}
            disabled={pending || !input.trim()}
            className="inline-flex items-center gap-1.5 self-end rounded bg-[var(--brand)] px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
          >
            <Send className="size-3.5" />
            Ask
          </button>
        </div>
      </Panel>

      <div className="space-y-3">
        <Panel title="What it can see">
          <ul className="space-y-1.5 text-xs text-[var(--muted-foreground)]">
            <li>Stock master: symbols, companies, sectors.</li>
            <li>Latest close, 1D/1W move, volume vs 20-session average.</li>
            <li>
              Ingested news with source links and how each item was mapped — including BSE/NSE
              filings, plus the keyword event read (type, sentiment, P1–P5 importance).
            </li>
            <li>
              Yahoo fundamentals snapshot (market cap, P/E, P/B, ROE, margins, cash vs debt) and
              estimate-vs-actual EPS for quarters already reported and the one ahead.
            </li>
            <li>Nothing live: intraday prices stay in TradingView.</li>
          </ul>
        </Panel>

        <Panel title="Configuration">
          <p className="mb-1.5 flex flex-wrap items-center gap-1.5 text-xs">
            {llm === null ? (
              <Pill tone="muted">checking…</Pill>
            ) : llm.configured ? (
              <Pill tone="up">model connected · {llm.model}</Pill>
            ) : (
              <Pill tone="warn">local digest mode</Pill>
            )}
          </p>
          <p className="text-xs text-[var(--muted-foreground)]">
            With <code>LLM_API_KEY</code> and <code>LLM_MODEL</code> set for the frontend, answers come
            from the model, grounded in that context. Without them the route returns a deterministic
            digest of the same data, so the panel still works — it just says which path answered.
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Link
              href="/news"
              className="rounded border border-[var(--border)] px-2 py-1 text-[11px] hover:border-[var(--brand)]"
            >
              News desk
            </Link>
            <Link
              href="/alerts"
              className="rounded border border-[var(--border)] px-2 py-1 text-[11px] hover:border-[var(--brand)]"
            >
              Set an alert
            </Link>
            <button
              type="button"
              onClick={() => ask("What changed for my watchlist symbols in the last session?")}
              className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1 text-[11px] hover:border-[var(--brand)]"
            >
              <RotateCcw className="size-3" />
              last-session recap
            </button>
          </div>
        </Panel>

        {symbolCount > 0 && (
          <p className="text-[11px] text-[var(--muted-foreground)]">
            {symbolCount} distinct symbol-shaped terms mentioned in this thread.
          </p>
        )}
      </div>
    </div>
  );
}
