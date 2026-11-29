"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Bell,
  CircleAlert,
  Download,
  Info,
  Pause,
  Play,
  Plus,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { Panel, Pill, StatTile } from "@/components/ui-kit";
import { ALERT_KINDS, describeKind, describeValue, evaluateAlerts, sortStatuses } from "@/lib/alerts";
import { formatDayShort, formatPct, formatVolume } from "@/lib/format";
import { topByChange, volumeSpikes } from "@/lib/market";
import { STORAGE_KEYS, downloadJson, localId, useLocalState } from "@/lib/storage";
import type {
  AlertChannel,
  AlertKind,
  AlertRule,
  AlertState,
  EarningsRow,
  NewsArticle,
  Quote,
} from "@/lib/types";
import { cn } from "@/lib/utils";

const STATE_META: Record<AlertState, { label: string; tone: "up" | "muted" | "warn"; icon: typeof Zap }> = {
  triggered: { label: "Triggered", tone: "up", icon: Zap },
  watching: { label: "Watching", tone: "muted", icon: CircleAlert },
  stale: { label: "Needs data", tone: "warn", icon: AlertTriangle },
};

const CHANNELS: { id: AlertChannel; label: string; ready: boolean }[] = [
  { id: "app", label: "In-app board", ready: true },
  { id: "email", label: "Email", ready: true },
  { id: "telegram", label: "Telegram", ready: false },
  { id: "webhook", label: "Webhook", ready: false },
];

/** A query-string `?kind=` can be anything; fall back to the default condition. */
function safeKind(value: string): AlertKind {
  return ALERT_KINDS.some((kind) => kind.kind === value) ? (value as AlertKind) : "price_above";
}

/**
 * Alert creation + evaluation. Rules persist in this browser and are checked
 * against the CSV snapshot on load, so the board is live without a server. The
 * same rules export as the JSON that ``backend/jobs/deliver_alerts.py`` reads,
 * which is what turns an "email" channel into an actual email.
 */
export function AlertCenter({
  quotes,
  news,
  earnings = [],
  initialSymbol = "",
  initialKind = "",
  initialValue = "",
}: {
  quotes: Quote[];
  news: NewsArticle[];
  /** Recent quarters per symbol, for the results_beat/results_miss kinds. */
  earnings?: EarningsRow[];
  initialSymbol?: string;
  initialKind?: string;
  initialValue?: string;
}) {
  const { value: rules, setValue: setRules, hydrated } = useLocalState<AlertRule[]>(
    STORAGE_KEYS.alerts,
    [],
  );
  const [form, setForm] = useState<{
    symbol: string;
    kind: AlertKind;
    value: string;
    channels: AlertChannel[];
    note: string;
  }>({
    symbol: initialSymbol.toUpperCase(),
    kind: safeKind(initialKind),
    value: initialValue,
    channels: ["app"],
    note: "",
  });
  const [note, setNote] = useState<string | null>(null);

  const kindMeta = ALERT_KINDS.find((k) => k.kind === form.kind)!;
  const statuses = useMemo(
    () =>
      sortStatuses(
        evaluateAlerts(rules, new Map(quotes.map((q) => [q.symbol, q])), news, earnings),
      ),
    [rules, quotes, news, earnings],
  );
  const counts = useMemo(() => {
    const base: Record<AlertState, number> = { triggered: 0, watching: 0, stale: 0 };
    for (const status of statuses) base[status.state] += 1;
    return base;
  }, [statuses]);

  function addRule() {
    const symbol = form.symbol.trim().toUpperCase();
    if (!symbol) return setNote("Pick a symbol for the alert.");
    const numeric = form.kind !== "news_keyword" && form.kind !== "news_source";
    const parsed = numeric ? Number(form.value) : form.value.trim();
    if (numeric && (!Number.isFinite(parsed) || Number(parsed) <= 0)) {
      return setNote(`${kindMeta.label} needs a positive number (${kindMeta.unit}).`);
    }
    if (!numeric && !parsed) return setNote("Type the keyword or source to watch for.");
    const rule: AlertRule = {
      id: localId("al"),
      symbol,
      kind: form.kind,
      value: parsed as number | string,
      channels: form.channels.length ? form.channels : ["app"],
      active: true,
      createdAt: new Date().toISOString(),
      note: form.note.trim() || undefined,
    };
    setRules((current) => [rule, ...current]);
    setForm((f) => ({ ...f, value: "", note: "" }));
    setNote(null);
  }

  function addBulk(kind: AlertKind, picks: Quote[], value: number | string) {
    const created: AlertRule[] = picks.map((quote) => ({
      id: localId("al"),
      symbol: quote.symbol,
      kind,
      value,
      channels: ["app"],
      active: true,
      createdAt: new Date().toISOString(),
    }));
    setRules((current) => [...created, ...current]);
    setNote(`Added ${created.length} rules from the board snapshot.`);
  }

  if (!hydrated) {
    return <p className="text-sm text-[var(--muted-foreground)]">Loading your alerts from this browser…</p>;
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <StatTile label="Rules" value={rules.length} hint={`${rules.filter((r) => r.active).length} active`} />
        <StatTile label="Triggered" value={counts.triggered} tone={counts.triggered ? "up" : "neutral"} hint="on the last snapshot" />
        <StatTile label="Watching" value={counts.watching} />
        <StatTile label="Needs data" value={counts.stale} tone={counts.stale ? "down" : "neutral"} />
      </div>

      <div className="grid gap-3 lg:grid-cols-[380px_1fr]">
        <Panel title="New alert rule" subtitle="Saved in this browser · exported JSON feeds the worker">
          <div className="space-y-2.5">
            <div>
              <label className="mi-label">Symbol</label>
              <input
                value={form.symbol}
                onChange={(event) => setForm((f) => ({ ...f, symbol: event.target.value.toUpperCase() }))}
                placeholder="RELIANCE"
                list="mi-symbol-options"
                className="mt-1 w-full rounded border border-[var(--input)] bg-[var(--secondary)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--brand)]"
              />
              <datalist id="mi-symbol-options">
                {quotes.map((quote) => (
                  <option key={quote.symbol} value={quote.symbol}>
                    {quote.company}
                  </option>
                ))}
              </datalist>
            </div>

            <div>
              <label className="mi-label">Condition</label>
              <select
                value={form.kind}
                onChange={(event) => setForm((f) => ({ ...f, kind: event.target.value as AlertKind }))}
                className="mt-1 w-full rounded border border-[var(--input)] bg-[var(--secondary)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--brand)]"
              >
                {ALERT_KINDS.map((kind) => (
                  <option key={kind.kind} value={kind.kind}>
                    {kind.label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">{kindMeta.hint}</p>
            </div>

            <div>
              <label className="mi-label">
                {kindMeta.unit === "text" ? "Keyword" : kindMeta.unit === "source" ? "Source id" : `Threshold (${kindMeta.unit})`}
              </label>
              <input
                value={form.value}
                onChange={(event) => setForm((f) => ({ ...f, value: event.target.value }))}
                inputMode={kindMeta.unit === "text" || kindMeta.unit === "source" ? "text" : "decimal"}
                placeholder={
                  form.kind === "news_source"
                    ? "bse_corporate"
                    : form.kind === "news_keyword"
                      ? "buyback"
                      : ""
                }
                className="mt-1 w-full rounded border border-[var(--input)] bg-[var(--secondary)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--brand)]"
              />
            </div>

            <div>
              <label className="mi-label">Delivery</label>
              <div className="mt-1 flex flex-wrap gap-2">
                {CHANNELS.map((channel) => {
                  const checked = form.channels.includes(channel.id);
                  return (
                    <button
                      key={channel.id}
                      type="button"
                      disabled={!channel.ready}
                      title={
                        channel.ready
                          ? "Delivered by jobs.deliver_alerts after each data run"
                          : "Transport not implemented in the worker yet — email is"
                      }
                      onClick={() =>
                        setForm((f) => ({
                          ...f,
                          channels: checked
                            ? f.channels.filter((c) => c !== channel.id)
                            : [...f.channels, channel.id],
                        }))
                      }
                      className={cn(
                        "rounded border px-2 py-1 text-xs transition-colors",
                        checked
                          ? "border-[var(--brand)] bg-[var(--brand)]/15 text-foreground"
                          : "border-[var(--border)] text-[var(--muted-foreground)]",
                        !channel.ready && "cursor-not-allowed opacity-40",
                      )}
                    >
                      {channel.label}
                      {!channel.ready && <span className="ml-1 text-[10px]">soon</span>}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="mi-label">Note (optional)</label>
              <input
                value={form.note}
                onChange={(event) => setForm((f) => ({ ...f, note: event.target.value }))}
                placeholder="why this level matters"
                className="mt-1 w-full rounded border border-[var(--input)] bg-[var(--secondary)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--brand)]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={addRule}
                className="inline-flex items-center gap-1.5 rounded bg-[var(--brand)] px-3 py-1.5 text-xs font-medium text-white"
              >
                <Plus className="size-3.5" />
                Create alert
              </button>
              <button
                type="button"
                onClick={() => addBulk("change_up", topByChange(quotes, "up", 3), 2)}
                className="rounded border border-[var(--border)] px-2 py-1.5 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
              >
                + 3 rules on today&apos;s gainers
              </button>
              <button
                type="button"
                onClick={() => addBulk("volume_spike", volumeSpikes(quotes, 3), 2)}
                className="rounded border border-[var(--border)] px-2 py-1.5 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
              >
                + 3 rules on volume spikes
              </button>
            </div>
            {note && <p className="text-xs text-amber-400">{note}</p>}
          </div>
        </Panel>

        <div className="space-y-3">
          {rules.length === 0 ? (
            <Panel title="No alert rules yet" subtitle="Create one on the left, or start from the board.">
              <p className="text-sm text-[var(--muted-foreground)]">
                Every rule is checked against the latest close and the ingested news the moment this
                page loads. Triggered rules also stay listed here after the session, and the same
                rules go to the delivery worker on export — so an email fire does not depend on this
                tab staying open.
              </p>
            </Panel>
          ) : (
            <Panel
              title="Alert board"
              subtitle={`Evaluated against ${quotes.length} priced symbols and ${news.length} ingested items`}
              actions={
                <>
                  <button
                    type="button"
                    title="Save the file to data/alerts/rules.json, then run jobs.deliver_alerts"
                    onClick={() =>
                      downloadJson("market-intelligence-alerts.json", {
                        exported_from: "Market Intelligence alert centre",
                        rules,
                      })
                    }
                    className="rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
                  >
                    <Download className="mr-1 inline size-3" />
                    rules for worker
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRules([]);
                      setNote("All rules removed.");
                    }}
                    className="rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--down)] hover:border-[var(--down)]"
                  >
                    <Trash2 className="size-3" />
                  </button>
                </>
              }
              bodyClassName="p-0"
            >
              <div className="divide-y divide-[var(--border)]/70">
                {statuses.map((status) => {
                  const meta = STATE_META[status.rule.active ? status.state : "stale"];
                  const Icon = meta.icon;
                  return (
                    <div key={status.rule.id} className="flex items-start gap-3 px-3 py-2.5">
                      <Icon
                        className={cn(
                          "mt-0.5 size-4 shrink-0",
                          status.state === "triggered" && "text-[var(--up)]",
                          status.state === "watching" && "text-[var(--muted-foreground)]",
                          status.state === "stale" && "text-[var(--down)]",
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={`/stocks/${status.rule.symbol}`}
                            className="text-sm font-semibold hover:text-[var(--brand)]"
                          >
                            {status.rule.symbol}
                          </Link>
                          <span className="text-sm text-[var(--muted-foreground)]">
                            {describeKind(status.rule.kind)} {describeValue(status.rule)}
                          </span>
                          <Pill tone={meta.tone}>{status.state}</Pill>
                          {!status.rule.active && <Pill tone="muted">paused</Pill>}
                        </div>
                        <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">{status.detail}</p>
                        {status.rule.note && (
                          <p className="mt-0.5 text-xs italic text-[var(--muted-foreground)]/80">
                            “{status.rule.note}”
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--muted-foreground)]">
                        <span className="hidden sm:inline">
                          {status.rule.channels.join(", ")} · {formatDayShort(status.rule.createdAt)}
                        </span>
                        <button
                          type="button"
                          title={status.rule.active ? "Pause" : "Resume"}
                          onClick={() =>
                            setRules((current) =>
                              current.map((rule) =>
                                rule.id === status.rule.id ? { ...rule, active: !rule.active } : rule,
                              ),
                            )
                          }
                          className="rounded border border-[var(--border)] p-1 hover:border-[var(--brand)] hover:text-foreground"
                        >
                          {status.rule.active ? <Pause className="size-3" /> : <Play className="size-3" />}
                        </button>
                        <button
                          type="button"
                          title="Delete rule"
                          onClick={() => setRules((current) => current.filter((rule) => rule.id !== status.rule.id))}
                          className="rounded border border-[var(--border)] p-1 hover:border-[var(--down)] hover:text-[var(--down)]"
                        >
                          <X className="size-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Panel>
          )}

          <Panel title="How alerts reach you" subtitle="This board is live; the worker is what sends">
            <div className="grid gap-2 text-xs sm:grid-cols-2">
              <div className="rounded border border-[var(--border)]/70 p-2.5">
                <p className="mb-1 flex items-center gap-1.5 font-medium">
                  <Bell className="size-3.5 text-[var(--brand)]" />
                  Working now
                </p>
                <ul className="space-y-1 text-[var(--muted-foreground)]">
                  <li>Price, % move and volume-spike checks against the last close.</li>
                  <li>
                    News keyword / source rules against ingested items — e.g. watch{" "}
                    <code>bse_corporate</code> for exchange filings on a symbol.
                  </li>
                  <li>Rules persist per browser and export as the worker&apos;s input.</li>
                  <li>
                    Email delivery with per-fire dedupe, so a re-run never sends the same alert
                    twice.
                  </li>
                </ul>
              </div>
              <div className="rounded border border-[var(--border)]/70 p-2.5">
                <p className="mb-1 flex items-center gap-1.5 font-medium">
                  <Info className="size-3.5 text-[var(--muted-foreground)]" />
                  Still ahead
                </p>
                <ul className="space-y-1 text-[var(--muted-foreground)]">
                  <li>Intraday ticks — this board reads daily closes from data/prices.</li>
                  <li>Telegram and webhook transports (the worker reports them as unbuilt).</li>
                  <li>
                    Cross-device rules once sign-in is wired to the <code>alert_rules</code> table.
                  </li>
                </ul>
              </div>
            </div>
            <div className="mt-2 rounded border border-[var(--border)]/70 bg-[var(--secondary)]/60 p-2.5">
              <p className="mi-label mb-1">Delivery worker</p>
              <pre className="overflow-x-auto text-[11px] leading-relaxed text-[var(--muted-foreground)]">
                {`# 1. press "rules for worker" and save the file as data/alerts/rules.json
# 2. after each data refresh, send whatever newly fired
python -m jobs.deliver_alerts --to you@example.com   # --dry-run to preview
python -m jobs.send_digest    --to you@example.com   # close-of-day board

# default transport writes data/alerts/outbox/; set ALERT_TRANSPORT=smtp or resend`}
              </pre>
            </div>
            {news.length > 0 && (
              <p className="mt-2 text-[11px] text-[var(--muted-foreground)]">
                Newest ingested item: {formatDayShort(news[0].published_at ?? news[0].fetched_at)} ·{" "}
                {news[0].source_id} · {news[0].title.slice(0, 80)}
              </p>
            )}
            {quotes[0] && (
              <p className="text-[11px] text-[var(--muted-foreground)]">
                Snapshot: {quotes.length} symbols priced through {quotes[0].lastDate} · total volume{" "}
                {formatVolume(quotes.reduce((sum, q) => sum + q.volume, 0))} sh · mean move{" "}
                {formatPct(
                  quotes.filter((q) => q.dayChangePct != null).reduce((sum, q) => sum + q.dayChangePct!, 0) /
                    Math.max(quotes.filter((q) => q.dayChangePct != null).length, 1),
                )}
              </p>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
