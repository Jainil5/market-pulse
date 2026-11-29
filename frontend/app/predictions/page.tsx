import Link from "next/link";
import { ArrowRight, FlaskConical } from "lucide-react";

import { PredictionsBoard } from "@/components/predictions-board";
import { SetupNotice } from "@/components/setup-notice";
import { Panel } from "@/components/ui-kit";
import {
  getCalibration,
  getDataStatus,
  getResearchModels,
  getSignals,
  getStatusReport,
  getWalkforward,
} from "@/lib/csv-store";

// Blocking route: the CSV store is read per request (see Next cacheComponents docs).
export const instant = false;

export const metadata = { title: "Prediction research" };

export default async function PredictionsPage({
  searchParams,
}: {
  searchParams: Promise<{ horizon?: string; model?: string }>;
}) {
  const status = await getDataStatus();
  if (!status.ok) return <SetupNotice reason={status.reason ?? "Data unavailable."} />;

  const [params, models, folds, calibration, signals, report] = await Promise.all([
    searchParams,
    getResearchModels(),
    getWalkforward(),
    getCalibration(),
    getSignals(),
    getStatusReport(),
  ]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <FlaskConical className="size-4 text-[var(--brand)]" />
            Prediction research
          </h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Walk-forward experiments on the local store, scored out of sample and judged against a
            gate fixed before the first run. A model appears here as evidence; it becomes a signal
            only if it wins.
          </p>
        </div>
        <Link
          href="/alerts"
          className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1 text-xs font-medium hover:border-[var(--brand)]"
        >
          Alert rules
          <ArrowRight className="size-3.5" />
        </Link>
      </div>

      <PredictionsBoard
        models={models}
        folds={folds}
        calibration={calibration}
        signals={signals}
        report={report?.research ?? null}
        initialHorizon={params.horizon}
        initialSpec={params.model}
      />

      <Panel
        title="How to read this page"
        subtitle="Three files, one job, no hand-wave"
      >
        <div className="grid gap-2 text-xs leading-relaxed text-[var(--muted-foreground)] sm:grid-cols-3">
          <p>
            <span className="font-medium text-foreground">models.csv</span> is one row per
            (spec, horizon): rank IC, its t-stat, AUC, hit rate and Brier next to the majority-class
            baseline, and the gate that decided the verdict.
          </p>
          <p>
            <span className="font-medium text-foreground">walkforward.csv</span> is the same score
            per fold, so a single lucky window is visible as exactly that.{" "}
            <span className="font-medium text-foreground">calibration.csv</span> is the predicted-vs-
            observed table behind the reliability bars.
          </p>
          <p>
            <span className="font-medium text-foreground">signals.csv</span> is written for validated
            specs only. An empty file with a header means the job ran and refused to publish — read
            it as a finding, not as a gap.
          </p>
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-[var(--muted-foreground)]">
          Reproduce it with <code>cd backend && python -m jobs.evaluate_predictions</code> (options:{" "}
          <code>--horizons 5,20</code>, <code>--folds 4</code>, <code>--embargo 5</code>), then{" "}
          <code>python -m jobs.update_status</code> so the verdict lands on the{" "}
          <Link href="/status" className="text-[var(--brand)] hover:underline">
            data page
          </Link>
          . Nothing on this page is a forecast until the gate says otherwise.
        </p>
      </Panel>
    </div>
  );
}
