import type { Metadata } from "next";
import Link from "next/link";
import { Filter, Table2 } from "lucide-react";

import { ScreenerBoard } from "@/components/screener-board";
import { SetupNotice } from "@/components/setup-notice";
import { Panel } from "@/components/ui-kit";
import { getDataStatus, getScreenerRows } from "@/lib/csv-store";
import { SCREENER_FIELDS, isSortField, type ScreenerFieldId } from "@/lib/screener";

// Blocking route: the whole price store is read per request (see app/page.tsx).
export const instant = false;

interface PageProps {
  searchParams: Promise<{ sector?: string; q?: string; sort?: string; dir?: string }>;
}

export async function generateMetadata({ searchParams }: PageProps): Promise<Metadata> {
  const { sector, sort } = await searchParams;
  const column = sort && isSortField(sort) ? SCREENER_FIELDS[sort as ScreenerFieldId].label : "last close";
  return {
    title: sector ? `${sector} screener` : "Screener",
    description: `Filter every stored NSE symbol on price, volume, computed indicators and fundamentals, sorted by ${column.toLowerCase()}.`,
  };
}

/**
 * Stock screener.
 *
 * The server reads the CSV store once and hands the board every symbol with price
 * history; the screen itself (conditions, sorting, saved screens, CSV export) runs
 * in the browser, so it needs no API. Deep links work:
 * /screener?sector=Information Technology&sort=rsi14&dir=asc — an unknown sector name
 * filters nothing and says so instead of showing an empty board.
 */
export default async function ScreenerPage({ searchParams }: PageProps) {
  const status = await getDataStatus();
  if (!status.ok) return <SetupNotice reason={status.reason ?? "Data unavailable."} />;

  const [{ sector, q, sort, dir }, rows] = await Promise.all([searchParams, getScreenerRows()]);

  const counts = new Map<string, number>();
  for (const row of rows) {
    const name = row.sector ?? "Unclassified";
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const allSectors = [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
  const sectors = allSectors.slice(0, 24);

  // A ?sector= link only filters when it names a sector the store actually has
  // (case-insensitive). Otherwise the board would show "0 matches" for a typo,
  // which reads like an empty market rather than an unknown word.
  const requested = (sector ?? "").trim();
  const resolvedSector =
    allSectors.find((item) => item.name.toLowerCase() === requested.toLowerCase())?.name ?? "";
  const sectorNotice =
    requested && !resolvedSector
      ? `?sector=${requested} does not match a sector in the store, so nothing was filtered on it. Known sectors: ${allSectors
          .map((item) => item.name)
          .join(", ")}.`
      : "";

  const session =
    rows.map((row) => row.lastDate).filter((value): value is string => !!value).sort().at(-1) ?? null;
  const withFundamentals = rows.filter((row) => row.trailingPe !== null).length;
  const initialSort =
    sort && isSortField(sort)
      ? { field: sort as ScreenerFieldId, dir: dir === "asc" ? ("asc" as const) : ("desc" as const) }
      : undefined;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Filter className="size-4 text-[var(--brand)]" />
            Screener
          </h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            {rows.length} symbols with stored price history
            {session ? `, latest session ${session}` : ""} — screened on price, volume, computed
            indicators and {withFundamentals > 0
              ? `${withFundamentals} fundamentals snapshots`
              : "no fundamentals file"}.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/stocks"
            className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium hover:border-[var(--brand)]"
          >
            <Table2 className="size-3.5" />
            Directory
          </Link>
          <Link
            href="/predictions"
            className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium hover:border-[var(--brand)]"
          >
            Signals (validated)
          </Link>
        </div>
      </div>

      <ScreenerBoard
        rows={rows}
        sectors={sectors}
        fundamentalsRows={withFundamentals}
        session={session}
        initialSector={resolvedSector}
        initialQuery={q ?? ""}
        initialSort={initialSort}
        sectorNotice={sectorNotice}
      />

      <Panel
        title="Where each number comes from"
        subtitle="A screen is only as good as its inputs, so they are listed rather than assumed."
        bodyClassName="space-y-2"
      >
        <dl className="grid gap-2 text-[11px] sm:grid-cols-3">
          <div className="rounded border border-[var(--border)] p-2">
            <dt className="font-medium">Price & volume</dt>
            <dd className="text-[var(--muted-foreground)]">
              data/prices/&lt;stock_id&gt;.csv, written by jobs.update_prices. Close, session change,
              volume and the stored 52-week range are read straight off those rows.
            </dd>
          </div>
          <div className="rounded border border-[var(--border)] p-2">
            <dt className="font-medium">Computed indicators</dt>
            <dd className="text-[var(--muted-foreground)]">
              RSI, ADX, ATR, MACD histogram, ROC, OBV, the moving averages and Supertrend come from
              lib/indicators.ts over the same rows — the identical functions the chart draws, checked
              by scripts/check-indicators.mjs.
            </dd>
          </div>
          <div className="rounded border border-[var(--border)] p-2">
            <dt className="font-medium">Fundamentals</dt>
            <dd className="text-[var(--muted-foreground)]">
              data/fundamentals.csv, written by jobs.update_fundamentals. It is a{" "}
              <em>snapshot of today&apos;s ratios</em>, not point-in-time history, so these columns
              are for narrowing a list — never for backtesting.
            </dd>
          </div>
        </dl>
        <p className="text-[11px] text-[var(--muted-foreground)]">
          A condition a symbol has no value for excludes that symbol and the board counts how many
          were dropped, so a screen narrowed by missing data is visible as such. Nothing on this page
          is a forecast — predictions live on{" "}
          <Link href="/predictions" className="text-[var(--brand)] hover:underline">
            /predictions
          </Link>{" "}
          and only appear there once the walk-forward gate passes.
        </p>
      </Panel>
    </div>
  );
}
