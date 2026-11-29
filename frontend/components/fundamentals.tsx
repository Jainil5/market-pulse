import Link from "next/link";
import { Landmark, TriangleAlert } from "lucide-react";
import { Pill } from "@/components/ui-kit";
import { formatPct } from "@/lib/format";
import { EVENT_LABELS, type EarningsRow, type Fundamentals, type NewsArticle } from "@/lib/types";

/** Crore/Lakh formatting keeps Indian scale readable instead of 1.87e13. */
function formatCrore(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const crore = value / 1e7;
  if (Math.abs(crore) >= 1e5) return `₹${(crore / 1e5).toFixed(2)} lakh cr`;
  if (Math.abs(crore) >= 1) return `₹${crore.toLocaleString("en-IN", { maximumFractionDigits: 0 })} cr`;
  return `₹${crore.toFixed(2)} cr`;
}

function formatRatio(value: number | null | undefined, digits = 1): string {
  return value === null || value === undefined || Number.isNaN(value) ? "—" : value.toFixed(digits);
}

/** Yahoo returns margins/ROE as fractions; the board shows percents. */
function asPct(value: number | null | undefined): string {
  return value === null || value === undefined || Number.isNaN(value) ? "—" : `${(value * 100).toFixed(1)}%`;
}

/** …but dividendYield and debtToEquity already arrive in percent (10.54 = 10.54%). */
function asRawPct(value: number | null | undefined): string {
  return value === null || value === undefined || Number.isNaN(value) ? "—" : `${value.toFixed(2)}%`;
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded border border-[var(--border)] px-2.5 py-2">
      <div className="mi-label">{label}</div>
      <div className="mt-0.5 text-sm font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-[10px] text-[var(--muted-foreground)]">{hint}</div>}
    </div>
  );
}

/**
 * The next quarter the store is waiting on. Yahoo keeps old rows with no printed
 * actual, so "unreported" alone is not enough — it has to be later than the
 * newest row that actually reported. No clock: the data decides.
 */
function nextScheduled(rows: EarningsRow[]): EarningsRow | null {
  const lastReported =
    rows
      .filter((row) => row.reported)
      .map((row) => row.reportDate)
      .sort()
      .at(-1) ?? null;
  const pending = rows
    .filter((row) => !row.reported && (lastReported === null || row.reportDate > lastReported))
    .sort((a, b) => a.reportDate.localeCompare(b.reportDate));
  return pending[0] ?? null;
}

/**
 * Valuation + quality snapshot from data/fundamentals.csv.
 * Every cell is Yahoo's, dated by `fetched_at`; a missing field renders "—"
 * rather than a zero, because a blank is information too.
 */
export function FundamentalsPanel({
  data,
  earnings,
}: {
  data: Fundamentals | null;
  earnings: EarningsRow[];
}) {
  if (!data) {
    return (
      <div className="flex items-start gap-2 text-xs text-[var(--muted-foreground)]">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-amber-400" />
        <span>
          No fundamentals row for this symbol yet — run <code>python -m jobs.update_fundamentals</code>{" "}
          to fill <code>data/fundamentals.csv</code>. Prices, news and charts still work without it.
        </span>
      </div>
    );
  }

  const next = nextScheduled(earnings);
  const surprise = data.lastSurprisePct;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Metric label="Market cap" value={formatCrore(data.marketCap)} hint={data.source ?? ""} />
        <Metric
          label="P/E (trailing)"
          value={formatRatio(data.trailingPe, 1)}
          hint={data.forwardPe !== null ? `fwd ${formatRatio(data.forwardPe, 1)}` : "no forward estimate"}
        />
        <Metric label="Price / book" value={formatRatio(data.priceToBook, 2)} hint={data.bookValue !== null ? `book ₹${formatRatio(data.bookValue, 2)}` : undefined} />
        <Metric label="ROE" value={asPct(data.returnOnEquity)} hint={`D/E ${asRawPct(data.debtToEquity)}`} />
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
        <Metric label="Revenue (TTM)" value={formatCrore(data.totalRevenue)} hint={data.revenueGrowth !== null ? `growth ${asPct(data.revenueGrowth)}` : undefined} />
        <Metric label="Free cash flow" value={formatCrore(data.freeCashflow)} hint={data.totalCash !== null ? `cash ${formatCrore(data.totalCash)}` : undefined} />
        <Metric label="Profit margin" value={asPct(data.profitMargin)} hint={data.operatingMargin !== null ? `operating ${asPct(data.operatingMargin)}` : undefined} />
        <Metric label="Dividend yield" value={asRawPct(data.dividendYield)} hint={data.beta !== null ? `beta ${formatRatio(data.beta, 2)}` : undefined} />
      </div>

      <div className="rounded border border-[var(--border)] bg-[var(--secondary)]/40 px-2.5 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <Landmark className="size-3.5 text-[var(--brand)]" />
          <span className="font-medium">Last reported quarter</span>
          <span className="text-[var(--muted-foreground)]">{data.lastReportDate ?? "unknown"}</span>
          {surprise !== null && (
            <Pill tone={surprise >= 0 ? "up" : "down"}>
              EPS surprise {formatPct(surprise)}
            </Pill>
          )}
          {data.lastEpsActual !== null && (
            <span className="text-[var(--muted-foreground)]">
              actual ₹{formatRatio(data.lastEpsActual, 2)} vs est{" "}
              {data.lastEpsEstimate !== null ? `₹${formatRatio(data.lastEpsEstimate, 2)}` : "—"}
            </span>
          )}
        </div>
        {next && (
          <div className="mt-1.5 text-[var(--muted-foreground)]">
            Next report {next.reportDate}
            {next.epsEstimate !== null ? ` · consensus EPS ₹${formatRatio(next.epsEstimate, 2)}` : ""}
          </div>
        )}
        <div className="mt-1.5 text-[10px] text-[var(--muted-foreground)]">
          Snapshot taken {data.fetchedAt ? data.fetchedAt.slice(0, 10) : "recently"} from{" "}
          {data.source ?? "yfinance"} — Yahoo data, not an exchange filing.
        </div>
      </div>
    </div>
  );
}

/** Estimate vs actual, quarter by quarter — the results-day comparison. */
export function EarningsHistory({ rows }: { rows: EarningsRow[] }) {
  if (rows.length === 0) {
    return (
      <p className="text-xs text-[var(--muted-foreground)]">
        No rows in <code>data/earnings.csv</code> for this symbol yet.
      </p>
    );
  }
  const lastReported =
    rows
      .filter((row) => row.reported)
      .map((row) => row.reportDate)
      .sort()
      .at(-1) ?? null;
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="text-left text-[10px] uppercase tracking-wide text-[var(--muted-foreground)]">
          <th className="py-1 font-medium">Quarter</th>
          <th className="py-1 text-right font-medium">Estimate</th>
          <th className="py-1 text-right font-medium">Actual</th>
          <th className="py-1 text-right font-medium">Surprise</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.reportDate} className="border-t border-[var(--border)]">
            <td className="py-1.5 tabular-nums">
              {row.reportDate}
              {!row.reported && (
                <span className="ml-1 text-[10px] text-[var(--muted-foreground)]">
                  {lastReported !== null && row.reportDate <= lastReported
                    ? "no actual"
                    : "scheduled"}
                </span>
              )}
            </td>
            <td className="py-1.5 text-right tabular-nums">
              {row.epsEstimate === null ? "—" : `₹${row.epsEstimate.toFixed(2)}`}
            </td>
            <td className="py-1.5 text-right tabular-nums">
              {row.epsActual === null ? "—" : `₹${row.epsActual.toFixed(2)}`}
            </td>
            <td
              className={
                row.surprisePct === null
                  ? "py-1.5 text-right text-[var(--muted-foreground)]"
                  : `py-1.5 text-right font-medium tabular-nums ${
                      row.surprisePct >= 0 ? "text-[var(--up)]" : "text-[var(--down)]"
                    }`
              }
            >
              {row.surprisePct === null ? "—" : formatPct(row.surprisePct)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Event chips for the news desk: what the classifier thinks a headline is. */
export function EventChips({ articles }: { articles: NewsArticle[] }) {
  const counts = new Map<string, number>();
  for (const article of articles) {
    const event = article.analysis?.eventType ?? "other";
    counts.set(event, (counts.get(event) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked.length === 0) {
    return <span className="text-xs text-[var(--muted-foreground)]">no stories in range</span>;
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {ranked.map(([event, rows]) => (
        <a
          key={event}
          href={`/news?event=${encodeURIComponent(event)}`}
          className="rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] hover:border-[var(--brand)]"
        >
          {EVENT_LABELS[event] ?? event}
          <span className="ml-1 text-[var(--muted-foreground)] tabular-nums">{rows}</span>
        </a>
      ))}
    </div>
  );
}

function rupees(value: number | null): string {
  return value === null || Number.isNaN(value) ? "—" : `₹${value.toFixed(2)}`;
}

/**
 * Results-day board — the same two sections the emailed digest renders, straight
 * from data/earnings.csv. Beat and miss are measured against the consensus
 * estimate, never against the price.
 */
export function ResultsBoard({
  reported,
  upcoming,
  windowDays,
}: {
  reported: EarningsRow[];
  upcoming: EarningsRow[];
  windowDays: number;
}) {
  if (reported.length === 0 && upcoming.length === 0) {
    return (
      <p className="text-xs text-[var(--muted-foreground)]">
        Nothing to compare yet — <code>data/earnings.csv</code> has no estimate-vs-actual rows. Run{" "}
        <code>python -m jobs.update_fundamentals</code>.
      </p>
    );
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <div className="mi-label">Reported in the last {windowDays} days</div>
        {reported.length === 0 ? (
          <p className="text-xs text-[var(--muted-foreground)]">
            No company in the store reported against an estimate inside the window.
          </p>
        ) : (
          <ul className="space-y-1 text-xs">
            {reported.slice(0, 8).map((row) => (
              <li key={`${row.symbol}:${row.reportDate}`} className="flex flex-wrap items-baseline gap-1.5">
                <Link href={`/stocks/${row.symbol}`} className="font-medium hover:underline">
                  {row.symbol}
                </Link>
                <span className="tabular-nums text-[var(--muted-foreground)]">
                  {row.reportDate} · actual {rupees(row.epsActual)} vs est {rupees(row.epsEstimate)}
                </span>
                <Pill tone={(row.surprisePct ?? 0) >= 0 ? "up" : "down"}>
                  {formatPct(row.surprisePct)}
                </Pill>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="space-y-1.5">
        <div className="mi-label">Next on the calendar</div>
        {upcoming.length === 0 ? (
          <p className="text-xs text-[var(--muted-foreground)]">
            No future report dates in the store — the fundamentals job has not seen a calendar.
          </p>
        ) : (
          <ul className="space-y-1 text-xs">
            {upcoming.map((row) => (
              <li key={`${row.symbol}:${row.reportDate}`} className="flex flex-wrap items-baseline gap-1.5">
                <Link href={`/stocks/${row.symbol}`} className="font-medium hover:underline">
                  {row.symbol}
                </Link>
                <span className="tabular-nums text-[var(--muted-foreground)]">{row.reportDate}</span>
                <span className="text-[10px] text-[var(--muted-foreground)]">
                  consensus {rupees(row.epsEstimate)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
