"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CircleCheck, CircleX, FlaskConical, TriangleAlert } from "lucide-react";

import { Panel, Pill, StatTile } from "@/components/ui-kit";
import { EmptyState } from "@/components/setup-notice";
import type {
  CalibrationBin,
  ResearchFold,
  ResearchModel,
  ResearchReport,
  ResearchSignal,
} from "@/lib/types";
import {
  KIND_LABEL,
  VERDICT_LABEL,
  bestSpec,
  describeVerdict,
  evaluatedAt,
  fixed,
  gateChecklist,
  gateOf,
  horizonsOf,
  isBaseline,
  modelKey,
  modelsFor,
  panelOf,
  panelRange,
  pct,
  signalStale,
  validatedSpecs,
} from "@/lib/research";
import { cn } from "@/lib/utils";

const TONE_CLASS = {
  ok: "border-[var(--up)]/40 bg-[var(--up)]/10",
  warn: "border-amber-500/40 bg-amber-500/10",
  bad: "border-[var(--down)]/40 bg-[var(--down)]/10",
  muted: "border-[var(--border)] bg-[var(--secondary)]/60",
} as const;

/**
 * The Phase 7 board: what was tested, how it scored, and what the pre-registered
 * gate decided. Every number here came out of data/research/*.csv; the only thing
 * computed in the browser is how old it is.
 */
export function PredictionsBoard({
  models,
  folds,
  calibration,
  signals,
  report,
  initialHorizon,
  initialSpec,
}: {
  models: ResearchModel[] | null;
  folds: ResearchFold[] | null;
  calibration: CalibrationBin[] | null;
  signals: ResearchSignal[] | null;
  report: ResearchReport | null;
  initialHorizon?: string;
  initialSpec?: string;
}) {
  const rows = useMemo(() => models ?? [], [models]);
  const horizons = useMemo(() => horizonsOf(rows), [rows]);
  const [horizon, setHorizon] = useState<number | null>(null);
  const [specKey, setSpecKey] = useState<string | null>(null);
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    // The verdict depends on today's date, so it is judged after mount —
    // the server pass never renders a clock-dependent string.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNow(new Date());
  }, []);

  const activeHorizon = useMemo(() => {
    if (horizon !== null && horizons.includes(horizon)) return horizon;
    const wanted = Number(initialHorizon);
    if (horizons.includes(wanted)) return wanted;
    // Prefer the horizon with any validated spec, else the longest one.
    const winner = validatedSpecs(rows)[0];
    return winner?.horizon ?? horizons.at(-1) ?? 0;
  }, [horizon, horizons, initialHorizon, rows]);

  const scored = useMemo(() => modelsFor(rows, activeHorizon), [rows, activeHorizon]);
  const gate = gateOf(rows);
  const selected = useMemo(() => {
    const wanted = specKey ?? initialSpec;
    const picked = scored.find(
      (row) => modelKey(row.model, row.horizon) === wanted || row.model === wanted,
    );
    return picked ?? bestSpec(scored) ?? scored[0] ?? null;
  }, [scored, specKey, initialSpec]);

  const view = now
    ? describeVerdict({ models, signals, report, now })
    : {
        state: "pending" as const,
        headline: "Reading the walk-forward evidence",
        detail: rows.length
          ? `models.csv holds ${rows.length} scored runs. The verdict below is judged in your browser against the current date.`
          : "The verdict below is judged in your browser against the current date.",
        job: null as string | null,
        tone: "muted" as const,
      };

  const foldRows = useMemo(
    () =>
      (folds ?? []).filter(
        (fold) => fold.model === selected?.model && fold.horizon === selected?.horizon,
      ),
    [folds, selected],
  );
  const bins = useMemo(
    () =>
      (calibration ?? []).filter(
        (bin) => bin.model === selected?.model && bin.horizon === selected?.horizon,
      ),
    [calibration, selected],
  );

  const validated = validatedSpecs(rows);
  const panel = panelOf(rows);
  const best = bestSpec(rows);
  const signalRows = signals ?? [];
  const stale = signalStale(
    report?.signals_as_of ?? signalRows[0]?.as_of ?? null,
    report?.max_signal_age_days ?? 7,
    now ?? new Date(0),
  );

  return (
    <div className="space-y-3">
      <StatTileRow
        rows={rows}
        validated={validated.length}
        panel={panel}
        signalCount={signalRows.length}
        ran={rows.length > 0}
        evaluated={evaluatedAt(rows, report)}
      />

      <section className={cn("rounded-md border px-3 py-2.5", TONE_CLASS[view.tone])}>
        <div className="flex items-start gap-2">
          {view.tone === "ok" ? (
            <CircleCheck className="mt-0.5 size-4 shrink-0 text-[var(--up)]" />
          ) : view.tone === "bad" ? (
            <CircleX className="mt-0.5 size-4 shrink-0 text-[var(--down)]" />
          ) : (
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-400" />
          )}
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-medium">{view.headline}</p>
            <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">{view.detail}</p>
            {view.job && (
              <p className="text-xs text-[var(--muted-foreground)]">
                Fix: <code className="text-foreground">{view.job}</code>
              </p>
            )}
            {rows.length > 0 && (
              <p className="text-[11px] text-[var(--muted-foreground)]">
                Evaluated {report?.evaluated_at ?? "at an unknown time"} · signals file{" "}
                {signals === null
                  ? "absent"
                  : `${signalRows.length} row${signalRows.length === 1 ? "" : "s"}`}
                {signalRows.length > 0 &&
                  ` (as of ${report?.signals_as_of ?? signalRows[0].as_of}${
                    stale.stale ? ", past the age limit" : ""
                  })`}
              </p>
            )}
          </div>
        </div>
      </section>

      {rows.length === 0 ? (
        <EmptyState
          title="No walk-forward run to show"
          description="data/research/models.csv does not exist yet, so there is no out-of-sample evidence either way. From backend/, run python -m jobs.evaluate_predictions — it writes models.csv, walkforward.csv, calibration.csv and signals.csv, then jobs.update_status records the verdict."
        />
      ) : (
        <>
          <Panel
            title="The gate, line by line"
            subtitle={
              selected
                ? `${selected.model} @ ${selected.horizon} sessions · ${KIND_LABEL[selected.kind] ?? selected.kind}`
                : "nothing to grade"
            }
            actions={
              horizons.length > 1 ? (
                <div className="flex items-center gap-1">
                  {horizons.map((h) => (
                    <button
                      key={h}
                      type="button"
                      onClick={() => {
                        setHorizon(h);
                        setSpecKey(null);
                      }}
                      className={cn(
                        "rounded border px-2 py-0.5 text-[11px] transition-colors",
                        h === activeHorizon
                          ? "border-[var(--brand)] bg-[var(--brand)]/15 text-[var(--brand)]"
                          : "border-[var(--border)] text-[var(--muted-foreground)] hover:text-foreground",
                      )}
                    >
                      {h}d
                    </button>
                  ))}
                </div>
              ) : null
            }
          >
            {!selected ? (
              <p className="text-xs text-[var(--muted-foreground)]">
                No spec was scored at this horizon.
              </p>
            ) : (
              <div className="space-y-2">
                <div className="grid gap-1.5 lg:grid-cols-2">
                  {gateChecklist(selected, gate).map((check) => (
                    <div
                      key={check.label}
                      className="flex items-start gap-2 rounded border border-[var(--border)] bg-[var(--background)]/40 px-2.5 py-1.5"
                    >
                      {check.ok ? (
                        <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-[var(--up)]" />
                      ) : (
                        <CircleX className="mt-0.5 size-3.5 shrink-0 text-[var(--down)]" />
                      )}
                      <div className="min-w-0 text-xs">
                        <span className="font-medium">{check.label}</span>{" "}
                        <span className="text-[var(--muted-foreground)]">{check.bar}</span>
                        <span className="mx-1 text-[var(--muted-foreground)]">·</span>
                        <span className="tabular-nums">{check.measured}</span>
                        <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted-foreground)]">
                          {check.why}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
                {selected.verdict !== "baseline" && (
                  <p className="text-[11px] leading-relaxed text-[var(--muted-foreground)]">
                    {selected.verdict === "validated"
                      ? "Passed on every line above, which is the only reason a signal exists for it."
                      : `Refused: ${selected.failed_criteria || "see the crossed lines above"}.`}
                  </p>
                )}
                <details className="text-xs text-[var(--muted-foreground)]">
                  <summary className="cursor-pointer">
                    Fold layout, purge and embargo for this run
                  </summary>
                  <p className="mt-1.5 leading-relaxed">
                    Expanding window, {selected.folds_total} test blocks, horizon{" "}
                    {selected.horizon} sessions. Each fold trains on everything up to its cut, then
                    skips {selected.horizon} + embargo sessions before scoring, so no outcome used
                    as a label is also inside the training set. Spec hash {selected.spec_hash}.
                  </p>
                </details>
              </div>
            )}
          </Panel>

          <Panel
            title="Model registry"
            subtitle={`Every spec that was scored, ranked by rank IC within ${activeHorizon} sessions · baselines shown as the bar, not as candidates`}
            bodyClassName="p-0 overflow-x-auto"
          >
            <table className="mi-table">
              <thead>
                <tr>
                  <th>Spec</th>
                  <th className="text-right">Folds</th>
                  <th className="text-right">IC</th>
                  <th className="text-right">t-stat</th>
                  <th className="text-right">AUC</th>
                  <th className="text-right">Hit vs baseline</th>
                  <th className="text-right">Brier ratio</th>
                  <th className="text-right">Cal. slope</th>
                  <th>Verdict</th>
                </tr>
              </thead>
              <tbody>
                {scored.map((row) => {
                  const ratio =
                    row.brier !== null && row.baseline_brier && row.baseline_brier > 0
                      ? row.brier / row.baseline_brier
                      : null;
                  const active = selected && row.model === selected.model;
                  return (
                    <tr
                      key={row.model}
                      onClick={() => setSpecKey(modelKey(row.model, row.horizon))}
                      className={cn(
                        "cursor-pointer",
                        active && "bg-[var(--accent)]/60",
                        isBaseline(row) && "text-[var(--muted-foreground)]",
                      )}
                    >
                      <td>
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium">{row.model}</span>
                          {row.verdict === "validated" && <Pill tone="up">ships</Pill>}
                        </div>
                        <p className="text-[11px] text-[var(--muted-foreground)]">{row.note}</p>
                      </td>
                      <td className="text-right tabular-nums text-xs">
                        {row.folds_usable}/{row.folds_total}
                      </td>
                      <td className="text-right tabular-nums">{fixed(row.ic_mean, 4)}</td>
                      <td className="text-right tabular-nums">{fixed(row.ic_tstat, 2)}</td>
                      <td className="text-right tabular-nums">{fixed(row.auc, 4)}</td>
                      <td className="text-right tabular-nums text-xs">
                        {pct(row.hit_rate, 2)}
                        <span className="text-[var(--muted-foreground)]">
                          {" "}
                          / {pct(row.baseline_hit_rate, 2)}
                        </span>
                      </td>
                      <td className="text-right tabular-nums">{fixed(ratio, 3)}</td>
                      <td className="text-right tabular-nums">{fixed(row.calibration_slope, 3)}</td>
                      <td>
                        <span
                          className={cn(
                            "text-xs",
                            row.verdict === "validated" && "text-[var(--up)]",
                            row.verdict === "not_validated" && "text-amber-400",
                            row.verdict === "baseline" && "text-[var(--muted-foreground)]",
                          )}
                        >
                          {VERDICT_LABEL[row.verdict]}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Panel>

          <div className="grid gap-3 lg:grid-cols-2">
            <Panel
              title="Walk-forward folds"
              subtitle={
                selected
                  ? `${selected.model} @ ${selected.horizon}d — each row is scored on data the model never saw`
                  : "select a spec above"
              }
              bodyClassName="p-0 overflow-x-auto"
            >
              {foldRows.length === 0 ? (
                <p className="px-3 py-4 text-xs text-[var(--muted-foreground)]">
                  No fold rows in walkforward.csv for this spec.
                </p>
              ) : (
                <table className="mi-table">
                  <thead>
                    <tr>
                      <th>Fold</th>
                      <th>Train window</th>
                      <th>Test window</th>
                      <th className="text-right">Test rows</th>
                      <th className="text-right">IC</th>
                      <th className="text-right">Hit</th>
                      <th className="text-right">Brier</th>
                    </tr>
                  </thead>
                  <tbody>
                    {foldRows.map((fold) => (
                      <tr key={`${fold.model}-${fold.fold}`}>
                        <td className="tabular-nums">{fold.fold}</td>
                        <td className="text-xs text-[var(--muted-foreground)] tabular-nums">
                          {fold.train_start} → {fold.train_end}
                        </td>
                        <td className="text-xs tabular-nums">
                          {fold.test_start} → {fold.test_end}
                        </td>
                        <td className="text-right tabular-nums text-xs">
                          {fold.n_test.toLocaleString("en-IN")}
                        </td>
                        <td className="text-right tabular-nums">{fixed(fold.ic_mean, 4)}</td>
                        <td className="text-right tabular-nums text-xs">
                          {pct(fold.hit_rate, 1)}
                          <span className="text-[var(--muted-foreground)]">
                            /{pct(fold.majority_rate, 1)}
                          </span>
                        </td>
                        <td className="text-right tabular-nums text-xs">
                          {fixed(fold.brier, 4)}
                          <span className="text-[var(--muted-foreground)]">
                            /{fixed(fold.baseline_brier, 4)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Panel>

            <Panel
              title="Reliability"
              subtitle={
                selected
                  ? `${selected.model} @ ${selected.horizon}d — left is what the model said, right is what happened`
                  : "select a spec above"
              }
            >
              {bins.length === 0 ? (
                <p className="text-xs text-[var(--muted-foreground)]">
                  No bins in calibration.csv for this spec.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {bins.map((bin) => (
                    <div key={`${bin.model}-${bin.horizon}-${bin.bin}`} className="space-y-0.5">
                      <div className="flex items-baseline justify-between text-[11px] tabular-nums text-[var(--muted-foreground)]">
                        <span>
                          bin {bin.bin + 1} · said {pct(bin.pred_mean, 1)}
                        </span>
                        <span>
                          saw {pct(bin.obs_rate, 1)} · n {bin.n.toLocaleString("en-IN")}
                        </span>
                      </div>
                      <div className="relative h-3 rounded bg-[var(--secondary)]">
                        <div
                          className="absolute inset-y-0 left-0 rounded bg-[var(--brand)]/45"
                          style={{ width: `${Math.min(100, bin.pred_mean * 100)}%` }}
                        />
                        <div
                          className={cn(
                            "absolute top-0 h-3 w-0.5",
                            Math.abs(bin.obs_rate - bin.pred_mean) > 0.08
                              ? "bg-[var(--down)]"
                              : "bg-[var(--up)]",
                          )}
                          style={{ left: `calc(${Math.min(100, bin.obs_rate * 100)}% - 1px)` }}
                        />
                      </div>
                    </div>
                  ))}
                  <p className="pt-1 text-[11px] leading-relaxed text-[var(--muted-foreground)]">
                    A honest model puts the tick on the edge of the bar. Slope{" "}
                    {fixed(selected?.calibration_slope, 3)} means the spread between the bars is{" "}
                    {selected && selected.calibration_slope !== null && selected.calibration_slope < 1
                      ? "narrower than the model claims — its confidence is inflated"
                      : "wider than claimed — the model undersells itself"}
                    .
                  </p>
                </div>
              )}
            </Panel>
          </div>

          <Panel
            title="Published signals"
            subtitle="Written by the job for validated specs only — the file exists to prove what was refused"
            bodyClassName="p-0"
          >
            {validated.length === 0 ? (
              <div className="space-y-2 px-3 py-3">
                <p className="text-sm">Nothing ships.</p>
                <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
                  {rows.length} runs were scored over {panelRange(panel)} and none cleared all{" "}
                  {gate ? Object.keys(gate).length : 6} pre-registered criteria, so signals.csv was
                  written with a header and no rows. That is the result of the experiment, not a
                  missing step — the gate was fixed before the run and has not been moved since.
                </p>
                <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
                  What the evidence does say: {best ? describeBest(best) : "nothing yet."}
                </p>
              </div>
            ) : signalRows.length === 0 ? (
              <div className="space-y-2 px-3 py-3">
                <p className="text-sm">
                  {validated.length} spec{validated.length === 1 ? "" : "s"} validated, but no row
                  has been scored for the newest session.
                </p>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Re-run <code>python -m jobs.evaluate_predictions</code> after the price job — a
                  signal is only issued for a session whose outcome is still unknown.
                </p>
              </div>
            ) : (
              <div className="p-3">
                <div className="scrollbar-thin overflow-x-auto">
                  <table className="mi-table">
                    <thead>
                      <tr>
                        <th>As of</th>
                        <th>Symbol</th>
                        <th>Sector</th>
                        <th>Spec</th>
                        <th className="text-right">Horizon</th>
                        <th className="text-right">P(up)</th>
                        <th className="text-right">Expected</th>
                        <th className="text-right">Out-of-sample hit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {signalRows.slice(0, 100).map((signal) => (
                        <tr key={signal.signal_id || `${signal.as_of}-${signal.symbol}-${signal.model}`}>
                          <td className="text-xs tabular-nums">{signal.as_of}</td>
                          <td>
                            <Link
                              href={`/stocks/${signal.symbol}`}
                              className="font-medium text-[var(--brand)] hover:underline"
                            >
                              {signal.symbol}
                            </Link>
                          </td>
                          <td className="text-xs text-[var(--muted-foreground)]">
                            {signal.sector ?? "—"}
                          </td>
                          <td className="text-xs">
                            {signal.model}{" "}
                            <span className="text-[var(--muted-foreground)]">
                              ({fixed(signal.ic_mean, 3)} IC)
                            </span>
                          </td>
                          <td className="text-right tabular-nums text-xs">{signal.horizon}d</td>
                          <td className="text-right tabular-nums">
                            <span
                              className={cn(
                                signal.direction === "up" ? "text-[var(--up)]" : "text-[var(--down)]",
                              )}
                            >
                              {pct(signal.probability, 1)}
                            </span>
                          </td>
                          <td className="text-right tabular-nums text-xs">
                            {signal.expected_return_pct === null
                              ? "—"
                              : `${signal.expected_return_pct >= 0 ? "+" : ""}${signal.expected_return_pct.toFixed(2)}%`}
                          </td>
                          <td className="text-right tabular-nums text-xs">
                            {pct(signal.hit_rate, 1)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {signalRows.length > 100 && (
                  <p className="mt-2 text-[11px] text-[var(--muted-foreground)]">
                    Showing the first 100 of {signalRows.length} published rows — the full set is in{" "}
                    <code>data/research/signals.csv</code>.
                  </p>
                )}
              </div>
            )}
          </Panel>
        </>
      )}

      <Panel
        title="What this test deliberately left out"
        subtitle="So that a number here is not a number from the future"
      >
        <div className="grid gap-2 text-xs leading-relaxed text-[var(--muted-foreground)] sm:grid-cols-3">
          <p>
            <span className="font-medium text-foreground">Fundamentals.</span> fundamentals.csv is a
            snapshot of today&apos;s ratios with no history, so using it as a feature would hand every
            fold the future. It stays on the detail pages as context only.
          </p>
          <p>
            <span className="font-medium text-foreground">News.</span> The corpus is pruned to the
            last 30 days (<code>NEWS_MAX_AGE_DAYS</code>), far too short a window to walk forward.
            No text feature is in any spec.
          </p>
          <p>
            <span className="font-medium text-foreground">Survivorship.</span> Every symbol traded
            today is scored across the whole window, including names that joined the index after it.
            Realisable skill is therefore stated as an upper bound.
          </p>
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-[var(--muted-foreground)]">
          Earnings are the one forward-looking input, and only in the past tense: a report dated{" "}
          <code>d</code> becomes a feature from session <code>d+1</code> onwards, never on{" "}
          <code>d</code> itself.
        </p>
      </Panel>
    </div>
  );
}

function describeBest(best: ResearchModel): string {
  return `the strongest ranking was ${best.model} at ${best.horizon} sessions (rank IC ${fixed(
    best.ic_mean,
    4,
  )} over ${best.ic_dates ?? 0} dates, t-stat ${fixed(best.ic_tstat, 2)}, AUC ${fixed(
    best.auc,
    4,
  )}) — ${best.failed_criteria || "which still did not clear the bar"}.`;
}

function StatTileRow({
  rows,
  validated,
  panel,
  signalCount,
  ran,
  evaluated,
}: {
  rows: ResearchModel[];
  validated: number;
  panel: ReturnType<typeof panelOf>;
  signalCount: number;
  ran: boolean;
  evaluated: string | null;
}) {
  const specs = new Set(rows.map((row) => row.model)).size;
  const testRows = rows.reduce((max, row) => Math.max(max, row.test_rows), 0);
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <StatTile
        label="Runs scored"
        value={ran ? `${specs} specs × ${horizonsOf(rows).length} horizons` : "—"}
        hint={evaluated ? `evaluated ${evaluated.slice(0, 16)}Z` : "jobs.evaluate_predictions"}
      />
      <StatTile
        label="Out-of-sample rows"
        value={ran ? testRows.toLocaleString("en-IN") : "—"}
        hint={`${panel?.sessions ?? 0} sessions · ${panel?.symbols ?? 0} symbols`}
      />
      <StatTile
        label="Validated"
        value={validated}
        tone={validated > 0 ? "up" : "neutral"}
        hint={validated > 0 ? "cleared every criterion" : "no spec may publish"}
      />
      <StatTile
        label="Signals published"
        value={signalCount}
        tone={signalCount > 0 ? "up" : "neutral"}
        delta={
          <span className="inline-flex items-center gap-1 text-xs text-[var(--muted-foreground)]">
            <FlaskConical className="size-3.5" />
            {signalCount > 0 ? "from validated specs" : "empty file is a result"}
          </span>
        }
      />
    </div>
  );
}
