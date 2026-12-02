"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import {
  ALERT_KINDS,
  KIND_META,
  browserOnlyRules,
  defaultKindValue,
  describeKind,
  describeValue,
  evaluateAlerts,
  historySymbols,
  isBrowserOnly,
  sortStatuses,
} from "@/lib/alerts";
import { formatDayShort, formatPct, formatVolume } from "@/lib/format";
import { topByChange, volumeSpikes } from "@/lib/market";
import { STORAGE_KEYS, downloadJson, localId, useLocalState } from "@/lib/storage";
import type {
  AlertChannel,
  AlertCondition,
  AlertKind,
  AlertMatch,
  AlertRule,
  AlertState,
  Candle,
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

const CONDITION_STATE_TONE: Record<AlertState, "up" | "muted" | "warn"> = {
  triggered: "up",
  watching: "muted",
  stale: "warn",
};

const CHANNELS: { id: AlertChannel; label: string; ready: boolean }[] = [
  { id: "app", label: "In-app board", ready: true },
  { id: "email", label: "Email", ready: true },
  { id: "telegram", label: "Telegram", ready: false },
  { id: "webhook", label: "Webhook", ready: false },
];

/** How many sessions the indicator conditions are measured over. /api/candles caps
 * a request at 12 symbols and 1600 sessions. */
const HISTORY_SESSIONS = 400;
const CANDLES_CHUNK = 12;

/** A query-string `?kind=` can be anything; fall back to the default condition. */
function safeKind(value: string): AlertKind {
  return ALERT_KINDS.some((kind) => kind.kind === value) ? (value as AlertKind) : "price_above";
}

/** Grouped so the picker separates what the worker can deliver from what it cannot. */
const SOURCE_GROUPS: { id: string; label: string }[] = [
  { id: "quote", label: "Latest session" },
  { id: "history", label: "Indicator, over stored candles" },
  { id: "news", label: "News feed" },
  { id: "earnings", label: "Results day" },
];

function ConditionRow({
  condition,
  onChange,
  onRemove,
  removable,
}: {
  condition: AlertCondition;
  onChange: (next: AlertCondition) => void;
  onRemove: () => void;
  removable: boolean;
}) {
  const meta = KIND_META[condition.kind];
  return (
    <div className="space-y-1 rounded border border-[var(--border)] p-2">
      <div className="flex items-center gap-1.5">
        <select
          value={condition.kind}
          aria-label="Condition type"
          onChange={(event) => {
            const kind = event.target.value as AlertKind;
            onChange({ kind, value: defaultKindValue(kind) });
          }}
          className="min-w-0 flex-1 rounded border border-[var(--input)] bg-[var(--secondary)] px-2 py-1.5 text-xs outline-none focus:border-[var(--brand)]"
        >
          {SOURCE_GROUPS.map((group) => {
            const kinds = ALERT_KINDS.filter((kind) => kind.needs === group.id);
            if (!kinds.length) return null;
            return (
              <optgroup key={group.id} label={group.label}>
                {kinds.map((kind) => (
                  <option key={kind.kind} value={kind.kind}>
                    {kind.label}
                  </option>
                ))}
              </optgroup>
            );
          })}
        </select>
        {removable && (
          <button
            type="button"
            onClick={onRemove}
            aria-label="Remove condition"
            className="rounded border border-[var(--border)] p-1.5 text-[var(--muted-foreground)] hover:border-[var(--down)] hover:text-[var(--down)]"
          >
            <X className="size-3" />
          </button>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        <input
          value={String(condition.value)}
          onChange={(event) => onChange({ ...condition, value: event.target.value })}
          inputMode={meta?.unit === "text" || meta?.unit === "source" ? "text" : "decimal"}
          placeholder={meta?.optional ? "optional" : meta?.unit === "sessions" ? "252" : ""}
          aria-label={`Value for ${meta?.label ?? condition.kind}`}
          className="w-24 rounded border border-[var(--input)] bg-[var(--secondary)] px-2 py-1 text-xs outline-none focus:border-[var(--brand)]"
        />
        <span className="min-w-0 flex-1 text-[10px] leading-snug text-[var(--muted-foreground)]">
          {meta?.unit === "text" || meta?.unit === "source" ? meta.unit : `(${meta?.unit ?? ""})`}
          {!meta?.worker && <span className="ml-1 text-amber-400">browser-only</span>}
        </span>
      </div>
      <p className="text-[10px] leading-snug text-[var(--muted-foreground)]">{meta?.hint}</p>
    </div>
  );
}

/**
 * Alert creation + evaluation. Rules persist in this browser and are checked
 * against the CSV snapshot on load, so the board is live without a server. A rule
 * can hold several conditions (all/any) and indicator conditions are measured over
 * the stored candles the board fetches from /api/candles.
 *
 * The same rules export as the JSON ``backend/jobs/deliver_alerts.py`` reads, which
 * is what turns an "email" channel into an actual email — but only for the kinds
 * `engine.py` evaluates, and the board says how many rules are outside that set
 * instead of quietly exporting them.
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
    conditions: AlertCondition[];
    match: AlertMatch;
    channels: AlertChannel[];
    note: string;
  }>({
    symbol: initialSymbol.toUpperCase(),
    conditions: [
      {
        kind: safeKind(initialKind),
        value: initialValue || defaultKindValue(safeKind(initialKind)),
      },
    ],
    match: "all",
    channels: ["app"],
    note: "",
  });
  const [note, setNote] = useState<string | null>(null);

  const [history, setHistory] = useState<Map<string, Candle[]>>(new Map());
  const [historyNote, setHistoryNote] = useState<string | null>(null);
  const requested = useRef(new Set<string>());

  const quoteMap = useMemo(() => new Map(quotes.map((quote) => [quote.symbol, quote])), [quotes]);
  const statuses = useMemo(
    () => sortStatuses(evaluateAlerts(rules, quoteMap, news, earnings, history)),
    [rules, quoteMap, news, earnings, history],
  );
  const counts = useMemo(() => {
    const base: Record<AlertState, number> = { triggered: 0, watching: 0, stale: 0 };
    for (const status of statuses) base[status.state] += 1;
    return base;
  }, [statuses]);
  const multi = rules.filter((rule) => (rule.with?.length ?? 0) > 0).length;
  const workerGaps = useMemo(() => browserOnlyRules(rules), [rules]);

  // Indicator rules need more than the snapshot: pull the stored candles for exactly
  // the symbols that ask for them, 12 at a time (the endpoint's own cap).
  const wanted = useMemo(() => historySymbols(rules).filter((symbol) => quoteMap.has(symbol)), [rules, quoteMap]);
  const wantedKey = wanted.join(",");
  useEffect(() => {
    const pending = wantedKey ? wantedKey.split(",").filter((symbol) => !requested.current.has(symbol)) : [];
    if (pending.length === 0) return;
    let cancelled = false;
    pending.forEach((symbol) => requested.current.add(symbol));
    const chunks: string[][] = [];
    for (let index = 0; index < pending.length; index += CANDLES_CHUNK) {
      chunks.push(pending.slice(index, index + CANDLES_CHUNK));
    }
    void Promise.all(
      chunks.map(async (chunk) => {
        const response = await fetch(
          `/api/candles?symbols=${encodeURIComponent(chunk.join(","))}&days=${HISTORY_SESSIONS}`,
        );
        const body = (await response.json()) as {
          series?: { symbol: string; candles: Candle[] }[];
          missing?: string[];
          unknown?: string[];
          error?: string;
        };
        if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
        return body;
      }),
    ).then(
      (parts) => {
        if (cancelled) return;
        setHistory((current) => {
          const next = new Map(current);
          for (const part of parts) {
            for (const row of part.series ?? []) next.set(row.symbol, row.candles);
            for (const symbol of part.missing ?? []) next.set(symbol, []);
            for (const symbol of part.unknown ?? []) next.set(symbol, []);
          }
          return next;
        });
        const empty = parts.flatMap((part) => [...(part.missing ?? []), ...(part.unknown ?? [])]);
        setHistoryNote(
          empty.length
            ? `No stored candles for ${empty.join(", ")} — those indicator rules report "needs data" until jobs.update_prices fills data/prices.`
            : null,
        );
      },
      (cause: unknown) => {
        if (cancelled) return;
        setHistoryNote(
          `/api/candles could not fill the indicator history: ${
            cause instanceof Error ? cause.message : "request failed"
          }. Those rules report "needs data" rather than "not triggered".`,
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [wantedKey]);

  const patchCondition = useCallback((index: number, next: AlertCondition) => {
    setForm((f) => ({
      ...f,
      conditions: f.conditions.map((item, position) => (position === index ? next : item)),
    }));
  }, []);

  function addRule() {
    const symbol = form.symbol.trim().toUpperCase();
    if (!symbol) return setNote("Pick a symbol for the alert.");
    const cleaned: AlertCondition[] = [];
    for (const condition of form.conditions) {
      const meta = KIND_META[condition.kind];
      if (!meta) return setNote(`Unknown condition type "${condition.kind}".`);
      const textual = meta.unit === "text" || meta.unit === "source";
      if (textual) {
        const value = String(condition.value).trim();
        if (!value) return setNote(`${meta.label} needs the ${meta.unit === "text" ? "keyword" : "source id"} to watch for.`);
        cleaned.push({ kind: condition.kind, value });
        continue;
      }
      const numeric = meta.unit.includes(",")
        ? String(condition.value)
            .split(",")
            .map((part) => Number(part.trim()))
        : [Number(condition.value)];
      if (meta.optional && String(condition.value).trim() === "") {
        cleaned.push({ kind: condition.kind, value: defaultKindValue(condition.kind) });
        continue;
      }
      if (numeric.some((part) => !Number.isFinite(part) || part <= 0)) {
        return setNote(`${meta.label} needs a positive ${meta.unit === "%" ? "percentage" : meta.unit === "₹" ? "price" : "number"} (${meta.unit}).`);
      }
      cleaned.push({
        kind: condition.kind,
        value: meta.unit.includes(",") ? numeric.join(",") : numeric[0],
      });
    }
    if (cleaned.length === 0) return setNote("Add at least one condition.");
    const [first, ...rest] = cleaned;
    const rule: AlertRule = {
      id: localId("al"),
      symbol,
      kind: first.kind,
      value: first.value,
      channels: form.channels.length ? form.channels : ["app"],
      active: true,
      createdAt: new Date().toISOString(),
      note: form.note.trim() || undefined,
      with: rest.length ? rest : undefined,
      match: rest.length ? form.match : undefined,
    };
    setRules((current) => [rule, ...current]);
    setForm((f) => ({
      ...f,
      conditions: [{ kind: f.conditions[0].kind, value: defaultKindValue(f.conditions[0].kind) }],
      match: "all",
      note: "",
    }));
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

  const lastDate = quotes[0]?.lastDate ?? null;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
        <StatTile label="Rules" value={rules.length} hint={`${rules.filter((r) => r.active).length} active`} />
        <StatTile label="Triggered" value={counts.triggered} tone={counts.triggered ? "up" : "neutral"} hint="on the last snapshot" />
        <StatTile label="Watching" value={counts.watching} />
        <StatTile label="Needs data" value={counts.stale} tone={counts.stale ? "down" : "neutral"} />
        <StatTile
          label="Multi-condition"
          value={multi}
          tone={workerGaps.length ? "down" : "neutral"}
          hint={`${workerGaps.length} rule${workerGaps.length === 1 ? "" : "s"} use conditions the worker does not evaluate yet`}
        />
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[380px_minmax(0,1fr)]">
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
              <div className="mb-1 flex items-center justify-between">
                <label className="mi-label">
                  Condition{form.conditions.length > 1 ? "s" : ""}
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setForm((f) => ({
                      ...f,
                      conditions: [...f.conditions, { kind: "volume_spike", value: 2 }],
                    }))
                  }
                  className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
                >
                  <Plus className="size-3" />
                  add condition
                </button>
              </div>
              <div className="space-y-2">
                {form.conditions.map((condition, index) => (
                  <ConditionRow
                    key={index}
                    condition={condition}
                    onChange={(next) => patchCondition(index, next)}
                    onRemove={() =>
                      setForm((f) => ({
                        ...f,
                        conditions: f.conditions.filter((_, position) => position !== index),
                      }))
                    }
                    removable={form.conditions.length > 1}
                  />
                ))}
              </div>
              {form.conditions.length > 1 && (
                <div className="mt-2 flex items-center gap-2 text-[11px]">
                  <span className="text-[var(--muted-foreground)]">Fire when</span>
                  {(["all", "any"] as AlertMatch[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setForm((f) => ({ ...f, match: mode }))}
                      aria-pressed={form.match === mode}
                      className={cn(
                        "rounded border px-2 py-0.5",
                        form.match === mode
                          ? "border-[var(--brand)] bg-[var(--brand)]/15 text-foreground"
                          : "border-[var(--border)] text-[var(--muted-foreground)]",
                      )}
                    >
                      {mode === "all" ? "all are true" : "any is true"}
                    </button>
                  ))}
                </div>
              )}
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
            <p className="text-[10px] leading-snug text-[var(--muted-foreground)]">
              Indicator conditions are measured over {HISTORY_SESSIONS} stored sessions per symbol,
              fetched from /api/candles for the symbols this board needs.
            </p>
          </div>
        </Panel>

        <div className="space-y-3">
          {rules.length === 0 ? (
            <Panel title="No alert rules yet" subtitle="Create one on the left, or start from the board.">
              <p className="text-sm text-[var(--muted-foreground)]">
                Every rule is checked against the latest close and the ingested news the moment this
                page loads; indicator rules additionally read the stored candles. Triggered rules stay
                listed here after the session, and the same rules go to the delivery worker on export —
                so an email fire does not depend on this tab staying open.
              </p>
            </Panel>
          ) : (
            <Panel
              title="Alert board"
              subtitle={`Evaluated against ${quotes.length} priced symbols, ${news.length} ingested items and ${history.size} candle histories`}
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
              {workerGaps.length > 0 && (
                <p className="border-b border-[var(--border)] px-3 py-2 text-[11px] text-amber-400">
                  {workerGaps.length} rule{workerGaps.length === 1 ? "" : "s"} use condition
                  {workerGaps.length === 1 ? "" : "s"} the delivery worker does not evaluate yet (
                  {[...new Set(workerGaps.flatMap((gap) => gap.kinds))].map(describeKind).join(", ")}).
                  They fire on this board; export them only after
                  <code className="mx-1">backend/services/alerts/engine.py</code> learns the same checks.
                </p>
              )}
              {historyNote && (
                <p className="border-b border-[var(--border)] px-3 py-2 text-[11px] text-amber-400">
                  {historyNote}
                </p>
              )}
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
                          <Pill tone={meta.tone}>{status.state}</Pill>
                          {!status.rule.active && <Pill tone="muted">paused</Pill>}
                          {status.conditions.length > 1 && (
                            <Pill tone="muted">
                              {status.conditions.length} conditions · {status.rule.match ?? "all"}
                            </Pill>
                          )}
                        </div>
                        <ul className="mt-1 space-y-1">
                          {status.conditions.map((condition, index) => (
                            <li key={`${condition.kind}-${index}`} className="flex flex-wrap items-baseline gap-x-1.5 text-xs">
                              <span className="font-medium">
                                {describeKind(condition.kind)} {describeValue(condition)}
                              </span>
                              <Pill tone={CONDITION_STATE_TONE[condition.state]}>{condition.state}</Pill>
                              {isBrowserOnly(condition.kind) && (
                                <span className="text-[10px] text-amber-400">browser-only</span>
                              )}
                              <span className="min-w-0 flex-1 text-[var(--muted-foreground)]">
                                {condition.detail}
                              </span>
                            </li>
                          ))}
                        </ul>
                        {status.conditions.length > 1 && (
                          <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">{status.detail}</p>
                        )}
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
                  <li>
                    SMA, RSI, MACD, closing-extreme, pullback and ATR conditions over stored candles,
                    combinable with <code>all</code> / <code>any</code>.
                  </li>
                  <li>Rules persist per browser and export as the worker&apos;s input.</li>
                  <li>
                    Email delivery with per-fire dedupe, so a re-run never sends the same alert twice.
                  </li>
                </ul>
              </div>
              <div className="rounded border border-[var(--border)]/70 p-2.5">
                <p className="mb-1 flex items-center gap-1.5 font-medium">
                  <Info className="size-3.5 text-[var(--muted-foreground)]" />
                  Still ahead
                </p>
                <ul className="space-y-1 text-[var(--muted-foreground)]">
                  <li>
                    Intraday ticks — this board reads daily closes from data/prices, so a level is
                    checked at the close, not at the moment it is crossed.
                  </li>
                  <li>
                    Worker support for the indicator kinds (they are marked{" "}
                    <span className="text-amber-400">browser-only</span> until engine.py learns them).
                  </li>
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
                Snapshot: {quotes.length} symbols priced through {lastDate} · total volume{" "}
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
