import Link from "next/link";
import { RefreshCw } from "lucide-react";

import { EmptyState, SetupNotice } from "@/components/setup-notice";
import { StatusDiagnosis } from "@/components/status-diagnosis";
import { Panel, StatTile } from "@/components/ui-kit";
import { formatDayLabel } from "@/lib/format";
import { getFreshness, getDataStatus, getStatusReport } from "@/lib/csv-store";
import { EVENT_LABELS } from "@/lib/types";

export const instant = false;

export const metadata = { title: "Data status" };

function summarizeValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (Array.isArray(value)) return String(value.length);
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    // One level deep is where the run logs actually nest (jobs record a panel
    // shape, not a flat count) — deeper than that belongs on the job's own page.
    return (
      entries
        .slice(0, 3)
        .map(([key, nested]) => `${key}=${summarizeValue(nested)}`)
        .join(" ") + (entries.length > 3 ? " …" : "")
    );
  }
  return String(value);
}

function summarize(summary: unknown): string {
  if (!summary || typeof summary !== "object") return summarizeValue(summary);
  return Object.entries(summary as Record<string, unknown>)
    .map(([key, value]) => `${key} ${summarizeValue(value)}`)
    .join(" · ");
}

export default async function StatusPage() {
  const [status, freshness, report] = await Promise.all([
    getDataStatus(),
    getFreshness(),
    getStatusReport(),
  ]);

  if (!status.ok) {
    return (
      <div className="space-y-4">
        <h1 className="text-lg font-semibold">Data status</h1>
        <SetupNotice reason={status.reason ?? "CSV store is unavailable."} />
      </div>
    );
  }

  // Absolute facts only: the age verdict is judged in the browser (see StatusDiagnosis
  // and the signals page), because the server pass must not read a clock.
  const research = report?.research ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">Data status</h1>
          <p className="text-xs text-[var(--muted-foreground)]">
            Everything the boards show comes from the local CSV store. This page says how current
            that store actually is —{" "}
            {freshness.source === "report"
              ? "read from data/status.json, written by the pipeline jobs."
              : "derived from the CSVs; run jobs.update_status to write data/status.json."}
          </p>
        </div>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] px-2.5 py-1.5 text-xs text-[var(--muted-foreground)] transition-colors hover:border-[var(--brand)] hover:text-foreground"
        >
          <RefreshCw className="size-3.5" />
          Back to the board
        </Link>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Universe coverage"
          value={`${freshness.coveragePct}%`}
          hint={`${freshness.priced} of ${freshness.stocksActive} active symbols`}
          tone={freshness.coveragePct >= 99.5 ? "up" : "neutral"}
        />
        <StatTile
          label="Last session"
          value={formatDayLabel(freshness.lastSession)}
          hint={`${freshness.behind} symbol(s) behind`}
        />
        <StatTile
          label="Price rows"
          value={freshness.priceRows ? freshness.priceRows.toLocaleString("en-IN") : "—"}
          hint={freshness.source === "report" ? "from status.json" : "not counted when derived"}
        />
        <StatTile
          label="News rows"
          value={freshness.newsRows.toLocaleString("en-IN")}
          hint={`${freshness.newsMapped} mapped · ${freshness.newsSymbols} symbols covered`}
        />
        <StatTile
          label="Fundamentals"
          value={`${freshness.fundamentalsPct}%`}
          hint={`${freshness.fundamentals} of ${freshness.stocksActive} symbols`}
          tone={freshness.fundamentalsPct >= 99.5 ? "up" : "neutral"}
        />
        <StatTile
          label="Classified news"
          value={freshness.analysed.toLocaleString("en-IN")}
          hint={freshness.analysed ? `${freshness.events.length} event types` : "run jobs.classify_news"}
        />
      </div>

      <Panel title="Verdict" subtitle="Judged in your browser against the current date">
        <StatusDiagnosis freshness={freshness} />
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title="Ingestion sources"
          subtitle="Rows per source in data/news/articles.csv"
        >
          {freshness.newsSources.length === 0 ? (
            <p className="text-sm text-[var(--muted-foreground)]">No news rows yet.</p>
          ) : (
            <table className="mi-table">
              <thead>
                <tr>
                  <th>Source</th>
                  <th className="text-right">Rows</th>
                  <th className="text-right">Share</th>
                </tr>
              </thead>
              <tbody>
                {freshness.newsSources.map((source) => (
                  <tr key={source.source}>
                    <td className="font-medium">{source.source}</td>
                    <td className="text-right tabular-nums">{source.rows.toLocaleString("en-IN")}</td>
                    <td className="text-right tabular-nums text-[var(--muted-foreground)]">
                      {freshness.newsRows
                        ? Math.round((source.rows / freshness.newsRows) * 100)
                        : 0}
                      %
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel title="Latest news" subtitle="Newest story and the newest ingest, separately">
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="mi-label">Newest published</dt>
              <dd className="mt-0.5">{formatDayLabel(freshness.newestPublished)}</dd>
            </div>
            <div>
              <dt className="mi-label">Newest ingested</dt>
              <dd className="mt-0.5">{formatDayLabel(freshness.newestIngested)}</dd>
            </div>
            <div>
              <dt className="mi-label">Mapped to symbols</dt>
              <dd className="mt-0.5 tabular-nums">
                {freshness.newsMapped} / {freshness.newsRows}
              </dd>
            </div>
            <div>
              <dt className="mi-label">Distinct symbols in news</dt>
              <dd className="mt-0.5 tabular-nums">{freshness.newsSymbols}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-[var(--muted-foreground)]">
            A gap between the two dates means the feed is being re-read rather than refreshed — the
            news job is not running on a schedule.
          </p>
        </Panel>
      </div>

      <Panel
        title="Depth"
        subtitle="How far past prices the store goes — fundamentals, results history and event reads"
      >
        <div className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <div className="mi-label">Valuation snapshots</div>
            <div className="mt-0.5 tabular-nums">
              {freshness.fundamentals} / {freshness.stocksActive} symbols
            </div>
            <div className="text-[11px] text-[var(--muted-foreground)]">
              {freshness.fundamentalsAge
                ? `newest fetch ${formatDayLabel(freshness.fundamentalsAge)}`
                : "jobs.update_fundamentals has not run"}
            </div>
          </div>
          <div>
            <div className="mi-label">Earnings rows</div>
            <div className="mt-0.5 tabular-nums">{freshness.earningsRows.toLocaleString("en-IN")}</div>
            <div className="text-[11px] text-[var(--muted-foreground)]">
              {freshness.nextReport
                ? `next scheduled report ${freshness.nextReport}`
                : "no scheduled reports"}
            </div>
          </div>
          <div>
            <div className="mi-label">Stories classified</div>
            <div className="mt-0.5 tabular-nums">
              {freshness.analysed.toLocaleString("en-IN")} / {freshness.newsRows.toLocaleString("en-IN")}
            </div>
            <div className="text-[11px] text-[var(--muted-foreground)]">
              {report?.analyses?.important
                ? `${report.analyses.important} rated importance 4+`
                : "no high-importance reads yet"}
            </div>
          </div>
          <div>
            <div className="mi-label">Method</div>
            <div className="mt-0.5">
              {Object.keys(report?.analyses?.methods ?? {}).length
                ? Object.entries(report?.analyses?.methods ?? {})
                    .map(([method, rows]) => `${method} ${rows}`)
                    .join(" · ")
                : "—"}
            </div>
            <div className="text-[11px] text-[var(--muted-foreground)]">
              rules = keyword layer (no key needed), llm = model-assisted
            </div>
          </div>
        </div>
        {freshness.events.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {freshness.events.map((entry) => (
              <Link
                key={entry.event}
                href={`/news?event=${encodeURIComponent(entry.event)}`}
                className="rounded border border-[var(--border)] px-1.5 py-0.5 text-[11px] hover:border-[var(--brand)]"
              >
                {EVENT_LABELS[entry.event] ?? entry.event}
                <span className="ml-1 tabular-nums text-[var(--muted-foreground)]">{entry.rows}</span>
              </Link>
            ))}
          </div>
        )}
      </Panel>

      {report && Object.keys(report.prices.sessions).length > 0 ? (
        <Panel title="Session spread" subtitle="How many symbols end on each date">
          <div className="flex flex-wrap gap-2">
            {Object.entries(report.prices.sessions).map(([day, count]) => (
              <span
                key={day}
                className="rounded border border-[var(--border)] bg-[var(--background)]/40 px-2 py-1 text-xs tabular-nums"
              >
                {formatDayLabel(day)} · {count}
              </span>
            ))}
          </div>
        </Panel>
      ) : null}

      {freshness.missing.length > 0 ? (
        <Panel
          title="Symbols without price history"
          subtitle={`${freshness.missing.length} shown — their detail pages still show disclosures, alerts and the TradingView chart`}
        >
          <div className="flex flex-wrap gap-1.5">
            {freshness.missing.map((symbol) => (
              <Link
                key={symbol}
                href={`/stocks/${symbol}`}
                className="rounded bg-[var(--background)]/60 px-2 py-1 text-xs text-[var(--muted-foreground)] transition-colors hover:text-foreground"
              >
                {symbol}
              </Link>
            ))}
          </div>
        </Panel>
      ) : null}

      <Panel
        title="Prediction research"
        subtitle="Out-of-sample verdict recorded by jobs.evaluate_predictions, read from data/research/"
        actions={
          <Link
            href="/predictions"
            className="rounded border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
          >
            Full evidence
          </Link>
        }
      >
        {!research || !research.ran ? (
          <EmptyState
            title="No walk-forward run yet"
            description="data/research/models.csv has not been written, so nothing here has been tested out of sample and no forecast is being made. From backend/, run python -m jobs.evaluate_predictions."
          />
        ) : (
          <div className="space-y-2">
            <div className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <div className="mi-label">Runs scored</div>
                <div className="mt-0.5 tabular-nums">{research.models}</div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  horizons {research.horizons.join(", ")} sessions
                </div>
              </div>
              <div>
                <div className="mi-label">Validated</div>
                <div
                  className={`mt-0.5 tabular-nums ${
                    research.validated.length ? "text-[var(--up)]" : ""
                  }`}
                >
                  {research.validated.length}
                </div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  {research.validated.length
                    ? research.validated.join(", ")
                    : "no spec may publish signals"}
                </div>
              </div>
              <div>
                <div className="mi-label">Panel</div>
                <div className="mt-0.5 tabular-nums">
                  {research.panel.sessions ?? 0} sessions
                </div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  {research.panel.symbols ?? 0} symbols ·{" "}
                  {research.panel.first_date ?? "—"} → {research.panel.last_date ?? "—"}
                </div>
              </div>
              <div>
                <div className="mi-label">Signals published</div>
                <div className="mt-0.5 tabular-nums">{research.signals}</div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  {research.signals_as_of
                    ? `as of ${research.signals_as_of}${
                        research.signals_stale
                          ? ` · ${research.signals_age_days ?? 0}d old, limit ${research.max_signal_age_days}d`
                          : ""
                      }`
                    : "signals.csv has a header and no rows"}
                </div>
              </div>
            </div>
            <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
              {research.best
                ? `Best row: ${research.best.model} @ ${research.best.horizon}d, rank IC ${
                    research.best.ic_mean ?? "—"
                  }. ${
                    research.best.verdict === "validated"
                      ? "Cleared the gate, so its signals are live."
                      : `Refused — ${research.best.failed_criteria || "did not clear the gate"}.`
                  }`
                : "No spec could be scored — check the panel size."}{" "}
              The gate (folds, IC, t-stat, hit-rate edge, Brier, calibration band) was fixed in
              config before the run; age judgements are made on the signals page in your browser.
            </p>
          </div>
        )}
      </Panel>

      <Panel title="Job history" subtitle="Written by the pipeline into status.json">
        {!report || report.run_log.length === 0 ? (
          <EmptyState
            title="No run history"
            description="The fetch jobs record their own outcome here. Run jobs.update_market_data or jobs.update_news once and reload."
          />
        ) : (
          <table className="mi-table">
            <thead>
              <tr>
                <th>Job</th>
                <th>Finished</th>
                <th>Outcome</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {[...report.run_log].reverse().map((entry, index) => (
                <tr key={`${entry.job}-${entry.ran_at}-${index}`}>
                  <td className="font-medium">{entry.job}</td>
                  <td className="tabular-nums text-[var(--muted-foreground)]">
                    {entry.ran_at ? `${entry.ran_at.slice(0, 10)} ${entry.ran_at.slice(11, 16)}` : "—"}
                  </td>
                  <td className={entry.ok ? "text-[var(--up)]" : "text-[var(--down)]"}>
                    {entry.ok ? "ok" : "failed"}
                    {entry.seconds != null ? ` · ${entry.seconds}s` : ""}
                  </td>
                  <td className="text-[var(--muted-foreground)]">{summarize(entry.summary)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      <Panel title="Keeping this current" subtitle="The commands behind the numbers">
        <div className="space-y-2 text-sm text-[var(--muted-foreground)]">
          <p>
            Daily refresh (post-market, after 15:30 IST) — one command per job; each rewrites
            <code className="mx-1">data/status.json</code>:
          </p>
          <pre className="overflow-x-auto rounded border border-[var(--border)] bg-[var(--background)]/60 p-3 text-xs leading-relaxed">
{`cd backend && source .venv/bin/activate
python -m jobs.update_market_data --fail-on-error
python -m jobs.update_news --fail-on-error
python -m jobs.update_fundamentals --fail-on-error   # weekly is enough
python -m jobs.classify_news --fail-on-error         # keyless keyword layer
python -m jobs.update_status --check --max-news-age-hours 36`}
          </pre>
          <p>
            GitHub Actions runs the same sequence on a schedule in
            <code className="mx-1">.github/workflows/data-refresh.yml</code>, uploads the
            resulting CSV store as a build artifact, then runs the delivery jobs below.
          </p>
          <pre className="overflow-x-auto rounded border border-[var(--border)] bg-[var(--background)]/60 p-3 text-xs leading-relaxed">
{`# rules the alert centre exported to data/alerts/rules.json
python -m jobs.deliver_alerts --dry-run   # what would go out
python -m jobs.send_digest                # close-of-day board`}
          </pre>
          <p>
            Both default to the <code className="mx-1">outbox</code> transport, which writes
            rendered messages to <code className="mx-1">data/alerts/outbox/</code> and remembers
            every fire in <code className="mx-1">data/alerts/delivered.json</code> — so a re-run
            stays silent until something actually new happens.
          </p>
        </div>
      </Panel>
    </div>
  );
}
