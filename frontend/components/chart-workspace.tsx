"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Bookmark, Download, FileUp, Layers, Plus, Search, X } from "lucide-react";

import { CandleChart, OVERLAY_COLORS, type ChartLevel, type ChartOverlay } from "@/components/candle-chart";
import { Panel } from "@/components/ui-kit";
import { TimeframeReadout } from "@/components/timeframe-readout";
import { VolumeProfilePanel } from "@/components/volume-profile";
import {
  CHART_TYPES,
  DEFAULT_SETTINGS,
  RANGES,
  alignOverlay,
  clampRange,
  containerHeight,
  isSymbolToken,
  normaliseLayouts,
  normaliseSettings,
  studyPanes,
  visibleCandles,
  type ChartLayout,
  type ChartSettings,
  type ChartType,
} from "@/lib/chart";
import {
  STUDIES,
  STUDY_CATEGORIES,
  STUDY_PRESETS,
  type StudyId,
} from "@/lib/studies";
import { TIMEFRAMES } from "@/lib/timeframes";
import { buildVolumeProfile, profileGap, profileLevels } from "@/lib/volume-profile";
import { downloadJson, localId, STORAGE_KEYS, useLocalState } from "@/lib/storage";
import { tvSymbolUrl } from "@/lib/tradingview";
import type { Candle } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * The in-house charting surface: symbol rail, chart types, study toggles and
 * saved layouts, all drawn from data/prices/*.csv through /api/candles.
 *
 * Everything here is browser state on purpose. Layouts and study settings belong
 * to the device (same rule as watchlists and alert rules), so the page server
 * renders as a deterministic shell and hydrates into whatever was saved.
 */

interface SeriesRow {
  symbol: string;
  company: string;
  candles: Candle[];
}

interface CandlesResponse {
  ok: boolean;
  series: SeriesRow[];
  /** In the stock master, but with no stored price rows. */
  missing: string[];
  /** Not in the stock master at all. */
  unknown: string[];
}

/** One /api/candles answer, tagged with the symbol set it belongs to. */
interface LoadState {
  query: string;
  series: SeriesRow[];
  missing: string[];
  unknown: string[];
  error: string | null;
}

/** Ask for the whole stored history once; the range buttons then need no refetch. */
const FETCH_SESSIONS = 1600;
const MAX_SYMBOLS = 12;

// Shared empty values, so a "not loaded yet" render keeps the same identity and
// does not re-run the chart's memos on every parent render.
const NO_SERIES: SeriesRow[] = [];
const NO_SYMBOLS: string[] = [];
const NO_CANDLES: Candle[] = [];
const NO_LEVELS: ChartLevel[] = [];

const TYPE_LABELS: Record<ChartType, string> = {
  candles: "Candles",
  bars: "Bars",
  line: "Line",
  area: "Area",
};

function clean(symbols: unknown): string[] {
  if (!Array.isArray(symbols)) return [];
  const out: string[] = [];
  for (const value of symbols) {
    if (typeof value !== "string") continue;
    const symbol = value.trim().toUpperCase();
    if (isSymbolToken(symbol) && !out.includes(symbol)) out.push(symbol);
    if (out.length >= MAX_SYMBOLS) break;
  }
  return out;
}

function ToolButton({
  active,
  onClick,
  children,
  title,
}: {
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cn(
        "rounded border px-2 py-1 text-[11px] transition-colors",
        active
          ? "border-[var(--brand)] bg-[var(--brand)]/15 text-foreground"
          : "border-[var(--border)] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/** Every study turned off; presets and "remove all" start from this. */
function allOff(): Record<StudyId, boolean> {
  const off = {} as Record<StudyId, boolean>;
  for (const id of Object.keys(STUDIES) as StudyId[]) off[id] = false;
  return off;
}

/**
 * The colour the chart draws each study with, so a chip matches its line.
 * Computed once from the registry against an empty candle array — the maths is
 * pure and returns an empty series, which is all the colour lookup needs.
 */
const STUDY_COLORS: Record<StudyId, string> = (() => {
  const out = {} as Record<StudyId, string>;
  for (const id of Object.keys(STUDIES) as StudyId[]) {
    let colour = "#8d99ae";
    try {
      const first = STUDIES[id].series([])[0];
      colour = first?.color ?? first?.bars?.up ?? colour;
    } catch {
      /* keep the neutral colour rather than break the toolbar */
    }
    out[id] = colour;
  }
  return out;
})();

/** 1-based position among the enabled panes, matching the stack order on screen. */
function paneIndexOf(id: StudyId, active: StudyId[]): number {
  const panes = active.filter((item) => STUDIES[item].place === "pane");
  return panes.indexOf(id) + 1;
}

/**
 * TradingView-style indicator picker: one button, a searchable list grouped by
 * what the study is for, and the caveat for each one right under its name.
 * Nothing here hardcodes a study — it reads the registry, so lib/studies.ts is
 * the only place to add an indicator.
 */
function IndicatorPicker({
  studies,
  onToggle,
  onPreset,
  onClear,
}: {
  studies: Record<StudyId, boolean>;
  onToggle: (id: StudyId) => void;
  onPreset: (studies: Partial<Record<StudyId, boolean>>) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const boxRef = useRef<HTMLDivElement | null>(null);
  const activeCount = (Object.keys(STUDIES) as StudyId[]).filter((id) => studies[id]).length;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const needle = term.trim().toLowerCase();
  const matches = (id: StudyId) => {
    if (!needle) return true;
    const def = STUDIES[id];
    return `${def.label} ${def.search}`.toLowerCase().includes(needle);
  };

  return (
    <div className="relative" ref={boxRef}>
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className={cn(
          "inline-flex items-center gap-1.5 rounded border px-2 py-1 text-[11px] transition-colors",
          open
            ? "border-[var(--brand)] text-foreground"
            : "border-[var(--border)] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground",
        )}
      >
        <Layers className="size-3.5" />
        Indicators
        <span className="tabular-nums">{activeCount}</span>
      </button>

      {open && (
        // Anchored to the toolbar button on wide screens. Below `sm` the button
        // sits too close to the right edge for that to stay inside the viewport,
        // so the same panel becomes a bottom sheet instead of widening the page.
        <div className="absolute left-0 top-[calc(100%+6px)] z-30 w-[min(92vw,380px)] max-w-[calc(100vw-3.5rem)] rounded border border-[var(--border)] bg-[var(--card)] p-2 shadow-xl max-sm:fixed max-sm:inset-x-2 max-sm:top-auto max-sm:bottom-2 max-sm:w-auto max-sm:max-w-none max-sm:max-h-[70dvh] max-sm:overflow-y-auto">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              autoFocus
              value={term}
              onChange={(event) => setTerm(event.target.value)}
              placeholder={`Search ${Object.keys(STUDIES).length} indicators`}
              aria-label="Search indicators"
              className="w-full rounded border border-[var(--input)] bg-[var(--secondary)] py-1.5 pl-7 pr-2 text-xs outline-none focus:border-[var(--brand)]"
            />
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-1 text-[10px]">
            <span className="text-[var(--muted-foreground)]">Presets:</span>
            {STUDY_PRESETS.map((preset) => (
              <button
                key={preset.name}
                type="button"
                title={preset.note}
                onClick={() => onPreset(preset.studies)}
                className="rounded border border-[var(--border)] px-1.5 py-0.5 text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
              >
                {preset.name}
              </button>
            ))}
            <button
              type="button"
              onClick={onClear}
              className="rounded border border-[var(--border)] px-1.5 py-0.5 text-[var(--muted-foreground)] hover:border-[var(--down)] hover:text-[var(--down)]"
            >
              none
            </button>
          </div>

          <div className="mt-2 max-h-[52vh] space-y-2 overflow-y-auto pr-1">
            {STUDY_CATEGORIES.map((category) => {
              const ids = (Object.keys(STUDIES) as StudyId[]).filter(
                (id) => STUDIES[id].category === category && matches(id),
              );
              if (ids.length === 0) return null;
              return (
                <div key={category}>
                  <p className="text-[10px] uppercase tracking-wide text-[var(--muted-foreground)]">
                    {category}
                  </p>
                  <ul className="mt-1 space-y-1">
                    {ids.map((id) => {
                      const def = STUDIES[id];
                      return (
                        <li key={id}>
                          <button
                            type="button"
                            onClick={() => onToggle(id)}
                            aria-pressed={studies[id]}
                            className={cn(
                              "flex w-full items-start gap-2 rounded border px-2 py-1.5 text-left transition-colors",
                              studies[id]
                                ? "border-[var(--brand)]/50 bg-[var(--brand)]/10"
                                : "border-[var(--border)] hover:border-[var(--brand)]/50",
                            )}
                          >
                            <span
                              aria-hidden
                              className={cn(
                                "mt-0.5 size-3 shrink-0 rounded border",
                                studies[id]
                                  ? "border-[var(--brand)] bg-[var(--brand)]"
                                  : "border-[var(--muted-foreground)]",
                              )}
                            />
                            <span className="min-w-0">
                              <span className="flex items-center gap-1.5 text-[11px] font-medium">
                                {def.label}
                                <span className="rounded bg-[var(--secondary)] px-1 text-[9px] text-[var(--muted-foreground)]">
                                  {def.place === "overlay" ? "on price" : "own pane"}
                                </span>
                              </span>
                              <span className="block text-[10px] leading-snug text-[var(--muted-foreground)]">
                                {def.note}
                              </span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
            {needle &&
              (Object.keys(STUDIES) as StudyId[]).filter(matches).length === 0 && (
                <p className="px-1 py-2 text-[11px] text-[var(--muted-foreground)]">
                  Nothing matches “{term}”. The registry lives in lib/studies.ts — adding an
                  indicator takes a formula from lib/indicators.ts and one entry there.
                </p>
              )}
          </div>
        </div>
      )}
    </div>
  );
}

export function ChartWorkspace({
  initialSymbols = [],
  height = 460,
  showLayouts = true,
  title = "Store chart",
}: {
  initialSymbols?: string[];
  height?: number;
  showLayouts?: boolean;
  title?: string;
}) {
  const [symbols, setSymbols] = useState<string[]>(() => clean(initialSymbols));
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [layoutName, setLayoutName] = useState("");
  const [fetched, setFetched] = useState<LoadState | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const {
    value: storedSettings,
    setValue: setStoredSettings,
    hydrated,
  } = useLocalState<unknown>(STORAGE_KEYS.chartSettings, DEFAULT_SETTINGS);
  const { value: storedLayouts, setValue: setStoredLayouts } = useLocalState<unknown>(
    STORAGE_KEYS.chartLayouts,
    [],
  );

  const settings = useMemo(() => normaliseSettings(storedSettings), [storedSettings]);
  const layouts = useMemo(() => normaliseLayouts(storedLayouts), [storedLayouts]);
  const query = symbols.join(",");

  useEffect(() => {
    if (!query) return;
    let cancelled = false;
    fetch(`/api/candles?symbols=${encodeURIComponent(query)}&days=${FETCH_SESSIONS}`)
      .then(async (response) => {
        const body = (await response.json()) as Partial<CandlesResponse> & { error?: string };
        if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
        return body;
      })
      .then(
        (body) => {
          if (!cancelled) {
            setFetched({
              query,
              series: body.series ?? [],
              missing: body.missing ?? [],
              unknown: body.unknown ?? [],
              error: null,
            });
          }
        },
        (cause: unknown) => {
          if (!cancelled) {
            setFetched({
              query,
              series: [],
              missing: [],
              unknown: [],
              error: cause instanceof Error ? cause.message : "candles request failed",
            });
          }
        },
      );
    return () => {
      cancelled = true;
    };
  }, [query]);

  // A response that belongs to an older symbol set is ignored rather than drawn:
  // showing yesterday's chart under a ticker the user just typed would be a lie.
  const state = fetched?.query === query ? fetched : null;
  const data = state?.series ?? NO_SERIES;
  const missing = state?.missing ?? NO_SYMBOLS;
  const unknown = state?.unknown ?? NO_SYMBOLS;
  const error = state?.error ?? null;
  const loading = query !== "" && state === null;

  const bySymbol = useMemo(() => new Map(data.map((row) => [row.symbol, row])), [data]);
  const primary = bySymbol.get(symbols[0] ?? "") ?? data[0] ?? null;

  // Overlays are trimmed to the sessions the primary symbol actually traded, so a
  // younger listing draws from where both histories exist instead of from zero.
  const overlays: ChartOverlay[] = useMemo(() => {
    if (!primary) return [];
    const dates = clampRange(primary.candles, settings.range).map((candle) => candle.trading_date);
    return symbols
      .slice(1)
      .map((symbol) => {
        const row = bySymbol.get(symbol);
        return {
          symbol,
          points: row ? alignOverlay(dates, row.candles) : [],
        };
      })
      // A symbol with no session in common with the primary has nothing to draw.
      .filter((overlay) => overlay.points.length > 1);
  }, [bySymbol, primary, settings.range, symbols]);

  // The profile is measured on the exact sessions the chart draws, so its POC/VAH/VAL
  // lines cannot describe a window wider than the one on screen.
  const windowCandles = useMemo(
    () => (primary ? visibleCandles(primary.candles, settings) : NO_CANDLES),
    [primary, settings],
  );
  const profile = useMemo(
    () =>
      settings.profile
        ? buildVolumeProfile(windowCandles, {
            bins: settings.profileBins,
            valueArea: settings.profileArea,
          })
        : null,
    [settings.profile, settings.profileBins, settings.profileArea, windowCandles],
  );
  const levels = useMemo<ChartLevel[]>(
    () => (profile ? profileLevels(profile) : NO_LEVELS),
    [profile],
  );
  const profileGapNote = useMemo(
    () => (profile ? "" : profileGap(windowCandles)),
    [profile, windowCandles],
  );

  const patch = (next: Partial<ChartSettings>) =>
    setStoredSettings({ ...settings, ...next } satisfies ChartSettings);
  const patchStudies = (key: StudyId) =>
    setStoredSettings({
      ...settings,
      studies: { ...settings.studies, [key]: !settings.studies[key] },
    } satisfies ChartSettings);
  /** A preset switches the study set wholesale — it is a starting point, not an append. */
  const applyPreset = (studies: Partial<Record<StudyId, boolean>>) =>
    setStoredSettings({
      ...settings,
      studies: { ...allOff(), ...studies },
    } satisfies ChartSettings);
  const clearStudies = () => setStoredSettings({ ...settings, studies: allOff() } satisfies ChartSettings);

  function addSymbol(value: string) {
    const symbol = value.trim().toUpperCase();
    if (!symbol) return;
    if (!isSymbolToken(symbol)) {
      setNotice("Use a plain NSE ticker (letters, digits, & . _ -).");
      return;
    }
    if (symbols.includes(symbol)) {
      setNotice(`${symbol} is already on the chart.`);
      return;
    }
    if (symbols.length >= MAX_SYMBOLS) {
      setNotice(`Layouts hold up to ${MAX_SYMBOLS} symbols — remove one first.`);
      return;
    }
    setNotice(null);
    setSymbols((current) => [...current, symbol]);
    setDraft("");
  }

  function removeSymbol(symbol: string) {
    setSymbols((current) => current.filter((item) => item !== symbol));
  }

  function saveLayout() {
    const name = layoutName.trim() || symbols.join(" · ").slice(0, 40);
    if (!symbols.length) {
      setNotice("Add a symbol before saving a layout.");
      return;
    }
    const entry: ChartLayout = { id: localId("layout"), name, symbols, settings };
    setStoredLayouts([entry, ...layouts.filter((item) => item.name !== name)].slice(0, 20));
    setLayoutName("");
    setNotice(hydrated ? `Saved “${name}” in this browser.` : "Saved for this session only — localStorage is unavailable.");
  }

  function applyLayout(layout: ChartLayout) {
    setSymbols(layout.symbols);
    setStoredSettings(layout.settings);
    setNotice(`Loaded “${layout.name}”.`);
  }

  function importLayouts(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = normaliseLayouts(JSON.parse(String(reader.result)));
        if (!parsed.length) {
          setNotice("That file has no readable chart layouts.");
          return;
        }
        const merged = [...parsed, ...layouts.filter((item) => !parsed.some((p) => p.id === item.id))].slice(0, 20);
        setStoredLayouts(merged);
        setNotice(`Imported ${parsed.length} layout(s).`);
      } catch {
        setNotice("Could not parse that file as a layout export.");
      }
    };
    reader.onerror = () => setNotice("Could not read that file.");
    reader.readAsText(file);
  }

  const loaded = primary?.candles.length ?? 0;
  const total = containerHeight(height, settings.studies);
  const activeStudies = useMemo(
    () => (Object.keys(STUDIES) as StudyId[]).filter((id) => settings.studies[id]),
    [settings.studies],
  );

  return (
    <Panel
      title={title}
      subtitle={
        primary
          ? `${primary.company} · ${loaded} sessions stored (${primary.candles[0]?.trading_date} → ${
              primary.candles[loaded - 1]?.trading_date
            })`
          : "Draws the pipeline's own OHLCV from data/prices — no TradingView request"
      }
      actions={
        <>
          <a
            href={tvSymbolUrl(primary?.symbol ?? symbols[0] ?? "RELIANCE")}
            target="_blank"
            rel="noreferrer noopener"
            className="rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
          >
            Draw on TradingView
          </a>
          <Link
            href="/chart"
            className="rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
          >
            Full workspace
          </Link>
        </>
      }
      bodyClassName="space-y-3"
    >
      {/* symbol rail */}
      <div className="flex flex-wrap items-center gap-1.5">
        {symbols.map((symbol, index) => (
          <span
            key={symbol}
            className={cn(
              "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium",
              index === 0
                ? "border-[var(--brand)]/50 bg-[var(--brand)]/10 text-foreground"
                : "border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]",
            )}
          >
            {index > 0 && (
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-full"
                style={{
                  background:
                    OVERLAY_COLORS[
                      Math.max(0, overlays.findIndex((overlay) => overlay.symbol === symbol)) %
                        OVERLAY_COLORS.length
                    ],
                }}
              />
            )}
            {symbol}
            {index === 0 && (
              <span className="text-[10px] text-[var(--muted-foreground)]">primary</span>
            )}
            <button
              type="button"
              onClick={() => removeSymbol(symbol)}
              aria-label={`Remove ${symbol}`}
              className="text-[var(--muted-foreground)] hover:text-[var(--down)]"
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
        <span className="inline-flex items-center gap-1">
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addSymbol(draft);
              }
            }}
            placeholder="+ add symbol"
            aria-label="Add a symbol to the chart"
            className="w-28 rounded border border-[var(--input)] bg-[var(--secondary)] px-2 py-1 text-[11px] outline-none focus:border-[var(--brand)]"
          />
          <button
            type="button"
            onClick={() => addSymbol(draft)}
            aria-label="Add symbol"
            className="rounded border border-[var(--border)] px-1.5 py-1 text-[11px] hover:border-[var(--brand)]"
          >
            <Plus className="size-3" />
          </button>
        </span>
      </div>

      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-1">
          {CHART_TYPES.map((type) => (
            <ToolButton
              key={type}
              active={settings.type === type}
              onClick={() => patch({ type })}
            >
              {TYPE_LABELS[type]}
            </ToolButton>
          ))}
        </div>
        <div className="flex items-center gap-1">
          {TIMEFRAMES.map((frame) => (
            <ToolButton
              key={frame.key}
              active={settings.timeframe === frame.key}
              onClick={() => patch({ timeframe: frame.key })}
              title={frame.note}
            >
              {frame.name}
            </ToolButton>
          ))}
        </div>
        <div className="flex items-center gap-1">
          {RANGES.map((range) => (
            <ToolButton
              key={range.key}
              active={settings.range === range.key}
              onClick={() => patch({ range: range.key })}
              title={`${range.sessions === Number.MAX_SAFE_INTEGER ? "All stored" : range.sessions} sessions`}
            >
              {range.label}
            </ToolButton>
          ))}
          <ToolButton active={settings.log} onClick={() => patch({ log: !settings.log })} title="Logarithmic price axis">
            Log
          </ToolButton>
          <ToolButton
            active={settings.profile}
            onClick={() => patch({ profile: !settings.profile })}
            title="Volume profile of the visible window, with POC / VAH / VAL lines on the price pane"
          >
            Profile
          </ToolButton>
        </div>
        <IndicatorPicker
          studies={settings.studies}
          onToggle={patchStudies}
          onPreset={applyPreset}
          onClear={clearStudies}
        />
      </div>

      {activeStudies.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-[var(--muted-foreground)]">On chart:</span>
          {activeStudies.map((id) => (
            <span
              key={id}
              className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--secondary)] px-1.5 py-0.5 text-[11px]"
            >
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-full"
                style={{ background: STUDY_COLORS[id] }}
              />
              {STUDIES[id].label}
              <span className="text-[10px] text-[var(--muted-foreground)]">
                {STUDIES[id].place === "overlay" ? "price" : `pane ${paneIndexOf(id, activeStudies)}`}
              </span>
              <button
                type="button"
                onClick={() => patchStudies(id)}
                aria-label={`Remove ${STUDIES[id].label}`}
                className="text-[var(--muted-foreground)] hover:text-[var(--down)]"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          <span className="text-[10px] text-[var(--muted-foreground)]">
            {studyPanes(settings.studies)} pane{studyPanes(settings.studies) === 1 ? "" : "s"}
            {" · "}
            <button
              type="button"
              onClick={clearStudies}
              className="underline decoration-dotted hover:text-foreground"
            >
              remove all
            </button>
          </span>
        </div>
      )}

      {error && (
        <p className="text-xs text-[var(--down)]">
          /api/candles failed: {error}. Check that data/prices/*.csv exists (jobs.update_prices).
        </p>
      )}
      {!error && missing.length > 0 && (
        <p className="text-xs text-amber-400">
          No stored price rows for {missing.join(", ")} — the symbol is in the master but its history
          has not been fetched (jobs.update_prices).
        </p>
      )}
      {!error && unknown.length > 0 && (
        <p className="text-xs text-amber-400">
          {unknown.join(", ")} is not in the stock master (data/stocks.csv) — refresh it with
          jobs.update_market_data, or check the ticker.
        </p>
      )}
      {notice && <p className="text-xs text-[var(--muted-foreground)]">{notice}</p>}

      {loading && data.length === 0 ? (
        <div style={{ height: total }} className="flex items-center justify-center rounded border border-[var(--border)] text-xs text-[var(--muted-foreground)]">
          Reading sessions from the store…
        </div>
      ) : symbols.length === 0 ? (
        <div style={{ height: total }} className="flex flex-col items-center justify-center gap-1 rounded border border-[var(--border)] text-center text-xs text-[var(--muted-foreground)]">
          <span>Type a ticker above to start a chart.</span>
          <Link href="/chart" className="text-[var(--brand)] hover:underline">
            Open the chart workspace
          </Link>
        </div>
      ) : data.length === 0 ? (
        <div style={{ height: total }} className="flex items-center justify-center rounded border border-[var(--border)] px-4 text-center text-xs text-[var(--muted-foreground)]">
          Nothing to draw yet — the note above says which job fills the gap.
        </div>
      ) : (
        <CandleChart
          candles={primary?.candles ?? []}
          settings={settings}
          overlays={overlays}
          levels={levels}
          height={height}
        />
      )}

      {settings.profile && (
        <VolumeProfilePanel
          profile={profile}
          gap={profileGapNote}
          bins={settings.profileBins}
          valueArea={settings.profileArea}
          onBins={(next) => patch({ profileBins: next })}
          onValueArea={(next) => patch({ profileArea: next })}
          className="border-t border-[var(--border)] pt-3"
        />
      )}

      {overlays.length > 0 && (
        <p className="text-[11px] text-[var(--muted-foreground)]">
          Compare lines are percent change since the first session in view and sit in the lower part
          of the price pane on their own scale — hover the chart to read each one in the legend.
        </p>
      )}

      {primary && primary.candles.length > 0 && (
        <div className="space-y-2 border-t border-[var(--border)] pt-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold">{primary.symbol} across timeframes</h3>
            <span className="text-[10px] text-[var(--muted-foreground)]">
              weekly / monthly / quarterly bars are aggregated from the stored daily sessions
            </span>
          </div>
          <TimeframeReadout candles={primary.candles} symbol={primary.symbol} />
        </div>
      )}

      {showLayouts && (
        <div className="grid gap-3 border-t border-[var(--border)] pt-3 md:grid-cols-[minmax(0,1fr)_auto]">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                value={layoutName}
                onChange={(event) => setLayoutName(event.target.value)}
                maxLength={40}
                placeholder="layout name (e.g. IT + banks, 6M)"
                aria-label="Layout name"
                className="w-56 rounded border border-[var(--input)] bg-[var(--secondary)] px-2.5 py-1.5 text-xs outline-none focus:border-[var(--brand)]"
              />
              <button
                type="button"
                onClick={saveLayout}
                className="inline-flex items-center gap-1.5 rounded bg-[var(--brand)] px-3 py-1.5 text-xs font-medium text-white"
              >
                <Bookmark className="size-3.5" />
                Save layout
              </button>
              <button
                type="button"
                onClick={() => downloadJson("market-pulse-chart-layouts.json", layouts)}
                disabled={layouts.length === 0}
                className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] px-2 py-1.5 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground disabled:opacity-50"
              >
                <Download className="size-3.5" />
                Export
              </button>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] px-2 py-1.5 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
              >
                <FileUp className="size-3.5" />
                Import
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="application/json"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) importLayouts(file);
                  event.target.value = "";
                }}
              />
            </div>
            <p className="text-[11px] text-[var(--muted-foreground)]">
              Layouts keep the symbol set, chart type, range and studies. They live in this browser
              only — export to move them to another device.
            </p>
          </div>

          <ul className="space-y-1 md:w-80">
            {layouts.length === 0 && (
              <li className="text-[11px] text-[var(--muted-foreground)]">No saved layouts yet.</li>
            )}
            {layouts.map((layout) => (
              <li
                key={layout.id}
                className="flex items-center justify-between gap-2 rounded border border-[var(--border)] px-2 py-1 text-[11px]"
              >
                <button
                  type="button"
                  onClick={() => applyLayout(layout)}
                  className="min-w-0 flex-1 truncate text-left hover:text-[var(--brand)]"
                  title={`${layout.symbols.join(", ")} · ${layout.settings.type} ${layout.settings.range}`}
                >
                  <span className="font-medium">{layout.name}</span>
                  <span className="ml-2 text-[var(--muted-foreground)]">
                    {layout.symbols.length} symbol{layout.symbols.length === 1 ? "" : "s"} ·{" "}
                    {layout.settings.range}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setStoredLayouts(layouts.filter((item) => item.id !== layout.id))}
                  aria-label={`Delete ${layout.name}`}
                  className="text-[var(--muted-foreground)] hover:text-[var(--down)]"
                >
                  <X className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}
