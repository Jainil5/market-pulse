"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  Download,
  Filter,
  Plus,
  Save,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react";

import { Panel } from "@/components/ui-kit";
import { addSymbolToActiveList } from "@/lib/browser-store";
import { localId, downloadText, STORAGE_KEYS, useLocalState } from "@/lib/storage";
import {
  EMPTY_SCREEN,
  FIELD_GROUPS,
  OP_LABELS,
  SCREEN_PRESETS,
  SCREENER_FIELDS,
  applyScreen,
  normaliseSaved,
  normaliseScreen,
  opsFor,
  toCsv,
  type Condition,
  type SavedScreen,
  type Screen,
  type ScreenerFieldId,
  type ScreenerRow,
} from "@/lib/screener";
import { cn } from "@/lib/utils";

/**
 * Stock screener over the store's own numbers.
 *
 * The page hands this component every symbol with price history; filtering,
 * sorting, column choice, saved screens and the CSV export all happen in the
 * browser, which is why the same board works offline and needs no API.
 *
 * Honesty rules it is built to:
 *  - every column names where its number comes from (price rows, fundamentals
 *    snapshot, or a computed study);
 *  - a condition on a field a symbol does not have *excludes* it and is counted,
 *    so "12 symbols dropped for having no P/E" is stated, not silently applied;
 *  - with no fundamentals file, the valuation columns say so and point at
 *    jobs.update_fundamentals instead of showing blanks.
 */

const COLUMNS: ScreenerFieldId[] = [
  "dayChangePct",
  "last",
  "volumeRatio",
  "rangePosition",
  "rsi14",
  "adx14",
  "roc20",
  "macdHist",
  "atr14Pct",
  "supertrendLong",
  "goldCross",
  "marketCap",
  "trailingPe",
  "returnOnEquity",
  "profitMargin",
  "debtToEquity",
];

const FUNDAMENTAL_COLUMNS = new Set<ScreenerFieldId>([
  "marketCap",
  "trailingPe",
  "returnOnEquity",
  "profitMargin",
  "debtToEquity",
]);

function formatCell(row: ScreenerRow, id: ScreenerFieldId): string {
  const field = SCREENER_FIELDS[id];
  const value = field.get(row);
  if (value === null) return "—";
  switch (field.kind) {
    case "price":
      return value.toFixed(2);
    case "pct":
      return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
    case "index":
      return value.toFixed(1);
    case "ratio":
      return `${value.toFixed(2)}×`;
    case "crore":
      return value >= 1e4 ? `${(value / 1e3).toFixed(1)}k Cr` : value.toFixed(0);
    case "shares":
      return value >= 1e7
        ? `${(value / 1e7).toFixed(2)} Cr`
        : value >= 1e5
          ? `${(value / 1e5).toFixed(2)} L`
          : Math.round(value).toLocaleString("en-IN");
    case "flag":
      return value === 1 ? "yes" : "no";
  }
}

function toneOf(row: ScreenerRow, id: ScreenerFieldId): string | undefined {
  if (id !== "dayChangePct" && id !== "roc20") return undefined;
  const value = SCREENER_FIELDS[id].get(row);
  if (value === null) return undefined;
  return value >= 0 ? "text-[var(--up)]" : "text-[var(--down)]";
}

export function ScreenerBoard({
  rows,
  sectors,
  fundamentalsRows,
  session,
  initialSector = "",
  initialQuery = "",
  initialSort,
  sectorNotice = "",
}: {
  rows: ScreenerRow[];
  sectors: { name: string; count: number }[];
  /** How many symbols data/fundamentals.csv actually covers. */
  fundamentalsRows: number;
  session: string | null;
  initialSector?: string;
  initialQuery?: string;
  initialSort?: { field: ScreenerFieldId; dir: "asc" | "desc" };
  /** Shown when a ?sector= link named a sector the store does not have. */
  sectorNotice?: string;
}) {
  const [screen, setScreen] = useState<Screen>(() => ({
    ...EMPTY_SCREEN,
    search: initialQuery,
    sectors: initialSector ? [initialSector] : [],
    sort: initialSort ?? EMPTY_SCREEN.sort,
  }));
  const [selected, setSelected] = useState<string[]>([]);
  const [showFundamentals, setShowFundamentals] = useState(fundamentalsRows > 0);
  const [notice, setNotice] = useState<string | null>(null);
  const [screenName, setScreenName] = useState("");

  const {
    value: storedSaved,
    setValue: setStoredSaved,
    hydrated,
  } = useLocalState<unknown>(STORAGE_KEYS.screener, []);
  const saved = useMemo(() => normaliseSaved(storedSaved), [storedSaved]);

  const visibleColumns = useMemo(
    () => (showFundamentals ? COLUMNS : COLUMNS.filter((id) => !FUNDAMENTAL_COLUMNS.has(id))),
    [showFundamentals],
  );

  const result = useMemo(() => applyScreen(rows, screen), [rows, screen]);
  const droppedForUnknown = result.unknown.reduce((sum, item) => sum + item.count, 0);
  const limit = 120;
  const shown = result.rows.slice(0, limit);

  function setPatch(patch: Partial<Screen>) {
    setScreen((current) => ({ ...current, ...patch }));
  }

  function toggleSector(name: string) {
    setScreen((current) => ({
      ...current,
      sectors: current.sectors.includes(name)
        ? current.sectors.filter((item) => item !== name)
        : [...current.sectors, name],
    }));
  }

  function addCondition() {
    setScreen((current) => ({
      ...current,
      conditions: [...current.conditions, { field: "rsi14", op: "gte", value: 50 } satisfies Condition].slice(
        0,
        8,
      ),
    }));
  }

  function patchCondition(index: number, patch: Partial<Condition>) {
    setScreen((current) => {
      const conditions = current.conditions.map((condition, position) => {
        if (position !== index) return condition;
        const next = { ...condition, ...patch };
        // Changing the field can invalidate the operator (flags only take `is`).
        if (!opsFor(SCREENER_FIELDS[next.field]).includes(next.op)) {
          next.op = opsFor(SCREENER_FIELDS[next.field])[0];
        }
        return next;
      });
      return { ...current, conditions };
    });
  }

  function sortBy(id: ScreenerFieldId | "symbol") {
    setScreen((current) => ({
      ...current,
      sort:
        current.sort.field === id
          ? { field: id, dir: current.sort.dir === "desc" ? "asc" : "desc" }
          : { field: id, dir: id === "symbol" ? "asc" : "desc" },
    }));
  }

  function applyPreset(index: number) {
    const preset = SCREEN_PRESETS[index];
    setScreen(normaliseScreen({ ...preset.screen, sectors: [] }, EMPTY_SCREEN));
    setNotice(`Preset “${preset.name}”: ${preset.note}`);
  }

  function saveScreen() {
    const name = screenName.trim() || `${screen.conditions.length} conditions`;
    const entry: SavedScreen = {
      id: localId("screen"),
      name,
      screen,
      // Event handler, not render — a clock is allowed here.
      createdAt: new Date().toISOString(),
    };
    setStoredSaved([entry, ...saved.filter((item) => item.name !== name)].slice(0, 20));
    setScreenName("");
    setNotice(
      hydrated ? `Saved “${name}” in this browser.` : "Saved for this session only — localStorage is unavailable.",
    );
  }

  function watchSelected() {
    const symbols = selected.length > 0 ? selected : shown.map((row) => row.symbol);
    let added = 0;
    let last = "";
    for (const symbol of symbols.slice(0, 40)) {
      const outcome = addSymbolToActiveList(symbol);
      last = outcome.message;
      if (outcome.ok && !/already/.test(outcome.message)) added += 1;
    }
    setNotice(`${added} symbol(s) added to your active watchlist. ${last}`);
  }

  const chartSymbols = (selected.length > 0 ? selected : shown.map((row) => row.symbol)).slice(0, 12);
  const chartHref = chartSymbols.length
    ? `/chart?symbol=${encodeURIComponent(chartSymbols[0])}${
        chartSymbols.length > 1 ? `&compare=${encodeURIComponent(chartSymbols.slice(1).join(","))}` : ""
      }`
    : "/chart";

  return (
    <div className="space-y-3">
      <Panel
        title="Screen"
        subtitle={`${rows.length} symbols with stored price history${
          session ? `, latest session ${session}` : ""
        }. Everything below runs in your browser.`}
        actions={
          <button
            type="button"
            onClick={() => setShowFundamentals((current) => !current)}
            className="rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
          >
            {showFundamentals ? "Hide" : "Show"} fundamentals
          </button>
        }
        bodyClassName="space-y-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              value={screen.search}
              onChange={(event) => setPatch({ search: event.target.value })}
              placeholder="Symbol, company or sector"
              aria-label="Search symbols"
              className="w-full rounded border border-[var(--input)] bg-[var(--secondary)] py-1.5 pl-8 pr-8 text-sm outline-none placeholder:text-[var(--muted-foreground)] focus:border-[var(--brand)]"
            />
            {screen.search && (
              <button
                type="button"
                onClick={() => setPatch({ search: "" })}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)] hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[11px] text-[var(--muted-foreground)]">Presets:</span>
            {SCREEN_PRESETS.map((preset, index) => (
              <button
                key={preset.name}
                type="button"
                title={preset.note}
                onClick={() => applyPreset(index)}
                className="rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
              >
                {preset.name}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-[var(--muted-foreground)]">Sectors:</span>
          {sectors.map((sector) => (
            <button
              key={sector.name}
              type="button"
              onClick={() => toggleSector(sector.name)}
              className={cn(
                "rounded border px-1.5 py-0.5 text-[11px]",
                screen.sectors.includes(sector.name)
                  ? "border-[var(--brand)] bg-[var(--brand)]/15 text-foreground"
                  : "border-[var(--border)] text-[var(--muted-foreground)] hover:border-[var(--brand)]",
              )}
            >
              {sector.name} <span className="tabular-nums opacity-70">{sector.count}</span>
            </button>
          ))}
          {screen.sectors.length > 0 && (
            <button
              type="button"
              onClick={() => setPatch({ sectors: [] })}
              className="text-[11px] text-[var(--brand)] hover:underline"
            >
              clear
            </button>
          )}
        </div>

        {sectorNotice && (
          <p className="text-[11px] text-[var(--muted-foreground)]">{sectorNotice}</p>
        )}

        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <Filter className="size-3.5 text-[var(--muted-foreground)]" />
            <span className="text-[11px] font-medium text-[var(--muted-foreground)]">
              Conditions ({screen.conditions.length}/8)
            </span>
            <button
              type="button"
              onClick={addCondition}
              className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-1.5 py-0.5 text-[11px] hover:border-[var(--brand)]"
            >
              <Plus className="size-3" />
              Add
            </button>
            {screen.conditions.length > 0 && (
              <button
                type="button"
                onClick={() => setPatch({ conditions: [] })}
                className="text-[11px] text-[var(--muted-foreground)] hover:text-[var(--down)]"
              >
                remove all
              </button>
            )}
          </div>

          {screen.conditions.length === 0 && (
            <p className="text-[11px] text-[var(--muted-foreground)]">
              No conditions — showing every symbol. A condition reads the same number the chart and
              the tables show, so you can click through to check it.
            </p>
          )}

          {screen.conditions.map((condition, index) => {
            const field = SCREENER_FIELDS[condition.field];
            return (
              <div key={index} className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <select
                  value={condition.field}
                  onChange={(event) =>
                    patchCondition(index, { field: event.target.value as ScreenerFieldId })
                  }
                  aria-label="Field"
                  className="rounded border border-[var(--input)] bg-[var(--secondary)] px-1.5 py-1 outline-none focus:border-[var(--brand)]"
                >
                  {FIELD_GROUPS.map((group) => (
                    <optgroup key={group.group} label={group.group}>
                      {group.fields.map((id) => (
                        <option key={id} value={id}>
                          {SCREENER_FIELDS[id].label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <select
                  value={condition.op}
                  onChange={(event) =>
                    patchCondition(index, { op: event.target.value as Condition["op"] })
                  }
                  aria-label="Operator"
                  className="rounded border border-[var(--input)] bg-[var(--secondary)] px-1.5 py-1 outline-none focus:border-[var(--brand)]"
                >
                  {opsFor(field).map((op) => (
                    <option key={op} value={op}>
                      {OP_LABELS[op]}
                    </option>
                  ))}
                </select>
                {field.kind === "flag" ? (
                  <select
                    value={condition.value}
                    onChange={(event) => patchCondition(index, { value: Number(event.target.value) })}
                    aria-label="Value"
                    className="rounded border border-[var(--input)] bg-[var(--secondary)] px-1.5 py-1 outline-none focus:border-[var(--brand)]"
                  >
                    <option value={1}>true</option>
                    <option value={0}>false</option>
                  </select>
                ) : (
                  <input
                    type="number"
                    step="any"
                    value={condition.value}
                    onChange={(event) => patchCondition(index, { value: Number(event.target.value) })}
                    aria-label="Value"
                    className="w-24 rounded border border-[var(--input)] bg-[var(--secondary)] px-1.5 py-1 tabular-nums outline-none focus:border-[var(--brand)]"
                  />
                )}
                <span className="text-[var(--muted-foreground)]" title={field.note}>
                  {field.note}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setScreen((current) => ({
                      ...current,
                      conditions: current.conditions.filter((_, position) => position !== index),
                    }))
                  }
                  aria-label="Remove condition"
                  className="text-[var(--muted-foreground)] hover:text-[var(--down)]"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-2 text-[11px]">
          <span className="font-medium">
            {result.rows.length} match{result.rows.length === 1 ? "" : "es"}
          </span>
          {screen.conditions.length > 0 && (
            <span className="text-[var(--muted-foreground)]">
              of {rows.length}
              {droppedForUnknown > 0
                ? ` · ${droppedForUnknown} dropped for having no value on a filtered field`
                : ""}
            </span>
          )}
          {fundamentalsRows === 0 && (
            <span className="text-amber-400">
              No data/fundamentals.csv — valuation and quality columns are empty until
              jobs.update_fundamentals runs.
            </span>
          )}
          <span className="ml-auto flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={watchSelected}
              className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1 hover:border-[var(--brand)]"
            >
              <Star className="size-3.5" />
              Watchlist {selected.length > 0 ? `(${selected.length})` : `(${Math.min(shown.length, 40)} in view)`}
            </button>
            <Link
              href={chartHref}
              className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1 hover:border-[var(--brand)]"
            >
              <BarChart3 className="size-3.5" />
              Chart {chartSymbols.length}
            </Link>
            <button
              type="button"
              onClick={() =>
                downloadText(
                  "market-pulse-screener.csv",
                  toCsv(result.rows, visibleColumns),
                )
              }
              className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1 hover:border-[var(--brand)]"
            >
              <Download className="size-3.5" />
              CSV ({result.rows.length})
            </button>
          </span>
        </div>

        {notice && <p className="text-[11px] text-[var(--muted-foreground)]">{notice}</p>}

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-2">
          <input
            value={screenName}
            onChange={(event) => setScreenName(event.target.value)}
            maxLength={40}
            placeholder="name this screen"
            aria-label="Screen name"
            className="w-48 rounded border border-[var(--input)] bg-[var(--secondary)] px-2 py-1 text-[11px] outline-none focus:border-[var(--brand)]"
          />
          <button
            type="button"
            onClick={saveScreen}
            className="inline-flex items-center gap-1.5 rounded bg-[var(--brand)] px-2.5 py-1 text-[11px] font-medium text-white"
          >
            <Save className="size-3.5" />
            Save screen
          </button>
          {saved.length > 0 && (
            <span className="flex flex-wrap items-center gap-1">
              {saved.map((item) => (
                <span
                  key={item.id}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--secondary)] px-1.5 py-0.5 text-[11px]"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setScreen(item.screen);
                      setNotice(`Loaded “${item.name}”.`);
                    }}
                    title={`${item.screen.conditions.length} conditions`}
                    className="hover:text-[var(--brand)]"
                  >
                    {item.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => setStoredSaved(saved.filter((each) => each.id !== item.id))}
                    aria-label={`Delete ${item.name}`}
                    className="text-[var(--muted-foreground)] hover:text-[var(--down)]"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </span>
          )}
        </div>
      </Panel>

      <Panel
        title={`${shown.length} of ${result.rows.length} matching symbols`}
        subtitle="Click a column header to sort. Fundamentals come from the snapshot file; the rest is computed from stored sessions."
        bodyClassName="p-0"
      >
        {result.rows.length === 0 ? (
          <div className="space-y-1 p-4 text-sm text-[var(--muted-foreground)]">
            <p>
              {screen.conditions.length > 0
                ? `No symbol in the store passes all ${screen.conditions.length} conditions.`
                : `No symbol matches “${screen.search}” in ${screen.sectors.join(", ") || "these sectors"}.`}
            </p>
            {screen.conditions.some((condition) => FUNDAMENTAL_COLUMNS.has(condition.field)) &&
              fundamentalsRows === 0 && (
                <p>
                  At least one condition reads fundamentals, and data/fundamentals.csv has no rows —
                  run jobs.update_fundamentals, then reload.
                </p>
              )}
            <button
              type="button"
              onClick={() => setScreen({ ...EMPTY_SCREEN, search: screen.search, sectors: screen.sectors })}
              className="mt-1 rounded border border-[var(--border)] px-2 py-1 text-[11px] hover:border-[var(--brand)]"
            >
              Clear conditions
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[11px] tabular-nums">
              <thead>
                <tr className="text-left text-[var(--muted-foreground)]">
                  <th className="sticky left-0 z-10 bg-[var(--card)] px-2 py-1.5">
                    <input
                      type="checkbox"
                      aria-label="Select all rows in view"
                      checked={shown.length > 0 && selected.length === shown.length}
                      onChange={(event) =>
                        setSelected(event.target.checked ? shown.map((row) => row.symbol) : [])
                      }
                      className="accent-[var(--brand)]"
                    />
                  </th>
                  <th className="px-2 py-1.5">
                    <HeaderButton
                      label="Symbol"
                      active={screen.sort.field === "symbol"}
                      dir={screen.sort.dir}
                      onClick={() => sortBy("symbol")}
                    />
                  </th>
                  <th className="px-2 py-1.5">Sector</th>
                  {visibleColumns.map((id) => (
                    <th key={id} className="px-2 py-1.5 text-right" title={SCREENER_FIELDS[id].note}>
                      <HeaderButton
                        label={SCREENER_FIELDS[id].column}
                        active={screen.sort.field === id}
                        dir={screen.sort.dir}
                        onClick={() => sortBy(id)}
                        align="right"
                      />
                    </th>
                  ))}
                  <th className="px-2 py-1.5 text-right" title="Sessions behind the computed numbers">
                    Bars
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <tr key={row.symbol} className="border-t border-[var(--border)] hover:bg-[var(--secondary)]/60">
                    <td className="sticky left-0 z-10 bg-[var(--card)] px-2 py-1">
                      <input
                        type="checkbox"
                        aria-label={`Select ${row.symbol}`}
                        checked={selected.includes(row.symbol)}
                        onChange={(event) =>
                          setSelected((current) =>
                            event.target.checked
                              ? [...current, row.symbol]
                              : current.filter((symbol) => symbol !== row.symbol),
                          )
                        }
                        className="accent-[var(--brand)]"
                      />
                    </td>
                    <td className="px-2 py-1">
                      <Link
                        href={`/stocks/${row.symbol}`}
                        className="font-medium text-foreground hover:text-[var(--brand)]"
                        title={row.company}
                      >
                        {row.symbol}
                      </Link>
                    </td>
                    <td className="max-w-[140px] truncate px-2 py-1 text-[var(--muted-foreground)]">
                      {row.sector ?? "Unclassified"}
                    </td>
                    {visibleColumns.map((id) => (
                      <td
                        key={id}
                        className={cn("px-2 py-1 text-right", toneOf(row, id))}
                      >
                        {formatCell(row, id)}
                      </td>
                    ))}
                    <td className="px-2 py-1 text-right text-[var(--muted-foreground)]">{row.sessions}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {result.rows.length > shown.length && (
              <p className="border-t border-[var(--border)] px-3 py-2 text-[11px] text-[var(--muted-foreground)]">
                Showing the first {limit} of {result.rows.length} matches — export the CSV for all of
                them.
              </p>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}

function HeaderButton({
  label,
  active,
  dir,
  onClick,
  align = "left",
}: {
  label: string;
  active: boolean;
  dir: "asc" | "desc";
  onClick: () => void;
  align?: "left" | "right";
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1 font-medium hover:text-foreground",
        active ? "text-[var(--brand)]" : "text-[var(--muted-foreground)]",
        align === "right" && "flex-row-reverse",
      )}
    >
      {label}
      {active &&
        (dir === "desc" ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
    </button>
  );
}
