import type {
  GateThresholds,
  ResearchModel,
  ResearchPanelShape,
  ResearchReport,
  ResearchSignal,
  Verdict,
} from "@/lib/types";

/**
 * Reading rules for data/research/*.csv. Pure functions that take `now` from the
 * caller: whether a published signal is still usable depends on the current date,
 * so the judgement is made in the browser (same contract as lib/freshness.ts) and
 * the server pass only ever renders the absolute facts.
 */

export const VERDICT_LABEL: Record<Verdict, string> = {
  validated: "Validated",
  not_validated: "Not validated",
  baseline: "Baseline",
};

export const VERDICT_TONE: Record<Verdict, string> = {
  validated: "text-[var(--up)]",
  not_validated: "text-[#f59e0b]",
  baseline: "text-[var(--muted-foreground)]",
};

export const KIND_LABEL: Record<string, string> = {
  constant: "always the same answer",
  sign: "fixed rule, nothing fitted",
  ridge: "ridge regression",
  logistic: "logistic regression",
  unknown: "unknown",
};

/** Baselines are the bar to beat, never candidates for a signal. */
export function isBaseline(model: ResearchModel): boolean {
  return model.verdict === "baseline" || model.kind === "constant" || model.kind === "sign";
}

export function modelKey(model: string, horizon: number): string {
  return `${model}@${horizon}d`;
}

export function horizonsOf(models: ResearchModel[]): number[] {
  return [...new Set(models.map((row) => row.horizon))].sort((a, b) => a - b);
}

export function modelsFor(models: ResearchModel[], horizon: number): ResearchModel[] {
  return models
    .filter((row) => row.horizon === horizon)
    .sort((a, b) => (b.ic_mean ?? -9) - (a.ic_mean ?? -9) || a.model.localeCompare(b.model));
}

export function validatedSpecs(models: ResearchModel[]): ResearchModel[] {
  return models.filter((row) => row.verdict === "validated");
}

/**
 * The single row worth leading with. Ranking is by IC t-stat rather than raw IC so
 * a lucky week of 3 dates cannot outrank 120 dates of the same effect size.
 */
export function bestSpec(models: ResearchModel[]): ResearchModel | null {
  const scored = models.filter((row) => !isBaseline(row) && row.ic_tstat !== null);
  if (scored.length === 0) return null;
  return [...scored].sort(
    (a, b) => (b.ic_tstat ?? 0) - (a.ic_tstat ?? 0) || (b.ic_mean ?? 0) - (a.ic_mean ?? 0),
  )[0];
}

export function panelOf(models: ResearchModel[]): ResearchPanelShape | null {
  return models.find((row) => row.panel)?.panel ?? null;
}

export function gateOf(models: ResearchModel[]): GateThresholds | null {
  return models.find((row) => row.gate)?.gate ?? null;
}

export function evaluatedAt(models: ResearchModel[], report: ResearchReport | null): string | null {
  return report?.evaluated_at ?? models.find((row) => row.evaluated_at)?.evaluated_at ?? null;
}

/** The gate arrives as one string per row; the UI lists the criteria it missed. */
export function failedCriteria(model: ResearchModel): string[] {
  if (!model.failed_criteria) return [];
  return model.failed_criteria
    .split("; ")
    .map((part) => part.trim())
    .filter(Boolean);
}

export function daysSince(iso: string | null, now: Date): number | null {
  if (!iso) return null;
  const then = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso).getTime();
  if (Number.isNaN(then)) return null;
  return (now.getTime() - then) / 86_400_000;
}

/**
 * A signal is only a signal while the window it forecasts is still in front of us.
 * ageDays > limit means the file was never refreshed, not that the market moved.
 */
export function signalStale(
  asOf: string | null,
  maxAgeDays: number,
  now: Date,
): { stale: boolean; ageDays: number | null } {
  const ageDays = daysSince(asOf, now);
  if (ageDays === null) return { stale: true, ageDays: null };
  return { stale: ageDays > maxAgeDays, ageDays };
}

export interface GateCheck {
  label: string;
  bar: string;
  measured: string;
  ok: boolean;
  /** What the criterion actually protects against, in plain terms. */
  why: string;
}

/** Only used if a row somehow lost its embedded gate JSON; mirrors config.py. */
export const DEFAULT_GATE: GateThresholds = {
  min_folds: 3,
  min_ic: 0.03,
  min_ic_tstat: 2.5,
  min_hit_edge: 0.02,
  max_brier_ratio: 0.98,
  slope_min: 0.6,
  slope_max: 1.4,
};

/**
 * The pre-registered bar, checked line by line so a reader can repeat the maths.
 * Mirrors Gate.check in backend/services/research/evaluate.py — thresholds come
 * from config, never from what a run happened to produce.
 */
export function gateChecklist(model: ResearchModel, gate: GateThresholds | null): GateCheck[] {
  const g = gate ?? DEFAULT_GATE;
  const edge =
    model.hit_rate !== null && model.baseline_hit_rate !== null
      ? model.hit_rate - model.baseline_hit_rate
      : null;
  const ratio =
    model.brier !== null && model.baseline_brier !== null && model.baseline_brier > 0
      ? model.brier / model.baseline_brier
      : null;
  const slope = model.calibration_slope;

  return [
    {
      label: "Usable folds",
      bar: `≥ ${g.min_folds}`,
      measured: `${model.folds_usable} of ${model.folds_total}`,
      ok: model.folds_usable >= g.min_folds,
      why: "One good test window is a fluke; the effect has to repeat across separate periods.",
    },
    {
      label: "Mean rank IC",
      bar: `≥ ${g.min_ic}`,
      measured: fixed(model.ic_mean, 4),
      ok: model.ic_mean !== null && model.ic_mean >= g.min_ic,
      why: "How well the score ranks that day's winners above its losers, across symbols.",
    },
    {
      label: "IC t-stat",
      bar: `≥ ${g.min_ic_tstat}`,
      measured: fixed(model.ic_tstat, 2),
      ok: model.ic_tstat !== null && model.ic_tstat >= g.min_ic_tstat,
      why: "Whether the IC holds up across dates rather than resting on a few loud days.",
    },
    {
      label: "Hit-rate edge",
      bar: `≥ ${pct(g.min_hit_edge)} over baseline`,
      measured:
        edge === null
          ? "—"
          : `${signed(edge, 2, true)} · ${pct(model.hit_rate, 2)} vs ${pct(
              model.baseline_hit_rate,
              2,
            )}`,
      ok: edge !== null && edge >= g.min_hit_edge,
      why: "Beating 'always answer the more common outcome' is the minimum a model has to clear.",
    },
    {
      label: "Brier ratio",
      bar: `≤ ${g.max_brier_ratio} × baseline`,
      measured:
        ratio === null
          ? "—"
          : `${fixed(ratio, 3)} · ${fixed(model.brier, 4)} vs ${fixed(model.baseline_brier, 4)}`,
      ok: ratio !== null && ratio <= g.max_brier_ratio,
      why: "Penalises confident wrong probabilities, which a hit rate alone hides.",
    },
    {
      label: "Calibration slope",
      bar: `${g.slope_min} – ${g.slope_max}`,
      measured: slope === null ? "not estimable" : fixed(slope, 3),
      ok: slope !== null && slope >= g.slope_min && slope <= g.slope_max,
      why: "When the model says 70%, does it happen about 70% of the time? Slope 1 means yes.",
    },
  ];
}

export function fixed(value: number | null, digits: number): string {
  return value === null || Number.isNaN(value) ? "—" : value.toFixed(digits);
}

export function pct(value: number | null, digits = 0): string {
  return value === null || Number.isNaN(value) ? "—" : `${(value * 100).toFixed(digits)}%`;
}

export function signed(value: number | null, digits = 4, percent = false): string {
  if (value === null || Number.isNaN(value)) return "—";
  const shown = percent ? (value * 100).toFixed(digits) : value.toFixed(digits);
  return `${value >= 0 ? "+" : ""}${shown}${percent ? "%" : ""}`;
}

export function panelRange(panel: ResearchPanelShape | null): string {
  if (!panel || !panel.first_date || !panel.last_date) return "no panel";
  return `${panel.first_date} → ${panel.last_date}`;
}

export type PredictionState =
  | "never_ran"
  | "no_data"
  | "not_validated"
  | "validated"
  | "validated_stale";

export interface VerdictView {
  state: PredictionState;
  /** One line under the page title. Never claims a forecast that is not one. */
  headline: string;
  detail: string;
  /** The job the user has to run, when running something is the fix. */
  job: string | null;
  tone: "ok" | "warn" | "bad" | "muted";
}

/**
 * The state machine the board is built on. `never_ran` and `not_validated` are
 * different sentences on purpose: an empty signals.csv is a result, not a gap.
 */
export function describeVerdict(input: {
  models: ResearchModel[] | null;
  signals: ResearchSignal[] | null;
  report: ResearchReport | null;
  now: Date;
}): VerdictView {
  const { models, signals, report, now } = input;

  if (models === null || models.length === 0) {
    return {
      state: "never_ran",
      headline: "Prediction research has not run yet",
      detail:
        "Nothing here is a forecast because nothing has been tested. Run the walk-forward job to score the pre-registered specs against the store you have.",
      job: "python -m jobs.evaluate_predictions",
      tone: "muted",
    };
  }

  const scored = models.filter((row) => row.test_rows > 0);
  if (scored.length === 0) {
    const panel = panelOf(models);
    return {
      state: "no_data",
      headline: "The job ran, but the panel was too thin to score",
      detail:
        report?.best?.failed_criteria
          ? `Every fold was rejected before it could be measured — ${report.best.failed_criteria}.`
          : `No fold met the minimum train/test size (panel: ${panel?.sessions ?? 0} sessions, ${
              panel?.symbols ?? 0
            } symbols). Backfill more price history first.`,
      job: "python -m jobs.update_market_data",
      tone: "warn",
    };
  }

  const validated = validatedSpecs(models);
  const panel = panelOf(models);
  const span = `${panel?.sessions ?? 0} sessions (${panelRange(panel)}, ${panel?.symbols ?? 0} symbols)`;
  const best = bestSpec(models);

  if (validated.length === 0) {
    return {
      state: "not_validated",
      headline: "No spec passed the gate — signals.csv is empty on purpose",
      detail: best
        ? `Scored ${span}. Best out-of-sample evidence: ${best.model} at ${best.horizon} sessions ` +
          `(rank IC ${fixed(best.ic_mean, 4)}, t-stat ${fixed(best.ic_tstat, 2)}, ` +
          `hit rate ${pct(best.hit_rate, 2)} against a ${pct(best.baseline_hit_rate, 2)} baseline). ` +
          "That is not enough to publish, and the thresholds were fixed before the run."
        : `Scored ${span}. No spec produced a measurable out-of-sample ranking.`,
      job: null,
      tone: "warn",
    };
  }

  const count = signals?.length ?? 0;
  const asOf = report?.signals_as_of ?? signals?.[0]?.as_of ?? null;
  const limit = report?.max_signal_age_days ?? 7;
  const { stale, ageDays } = signalStale(asOf, limit, now);

  if (count === 0) {
    return {
      state: "not_validated",
      headline: `${validated.length} spec${validated.length === 1 ? "" : "s"} validated, but no signals are published`,
      detail: `Scored ${span}. The newest completed session has no row to score yet, or the signals file was written by a different run.`,
      job: "python -m jobs.evaluate_predictions",
      tone: "warn",
    };
  }

  if (stale) {
    return {
      state: "validated_stale",
      headline: `${validated.length} validated spec${validated.length === 1 ? "" : "s"} — signals are ${
        ageDays === null ? "undated" : `${Math.floor(ageDays)} days old`
      }`,
      detail: `The last published signal is dated ${asOf ?? "unknown"}, past the ${limit}-day limit. The ranking may have been real and simply gone stale; treat these as history until the job is re-run.`,
      job: "python -m jobs.evaluate_predictions",
      tone: "bad",
    };
  }

  return {
    state: "validated",
    headline: `${validated.length} spec${validated.length === 1 ? "" : "s"} validated — ${count} signals as of ${asOf ?? "unknown"}`,
    detail: `Cleared the pre-registered gate over ${span}: ${validated
      .map((row) => `${row.model} @ ${row.horizon}d`)
      .join(", ")}. Out-of-sample only; the numbers below are the evidence, not a promise.`,
    job: null,
    tone: "ok",
  };
}

/** How much of a probability to draw: used by the reliability bars. */
export function binGap(bin: { pred_mean: number; obs_rate: number }): number {
  return Math.abs(bin.obs_rate - bin.pred_mean);
}
