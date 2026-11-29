"""Run the pre-registered experiments, apply the gate, write the evidence.

The order matters: every spec is scored, the gate is applied afterwards with
thresholds that came from config (not from what the run happened to produce), and
signals exist only for specs that cleared it. A run where nothing passes is a
successful run — it wrote down that nothing passes.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from config import (
    CALIBRATION_FILE,
    EARNINGS_FILE,
    GATE_CALIBRATION_SLOPE_MAX,
    GATE_CALIBRATION_SLOPE_MIN,
    GATE_MAX_BRIER_RATIO,
    GATE_MIN_FOLDS,
    GATE_MIN_HIT_RATE_EDGE,
    GATE_MIN_IC,
    GATE_MIN_IC_TSTAT,
    MODELS_FILE,
    PREDICTION_HORIZONS,
    PRICE_DIR,
    RESEARCH_EMBARGO_SESSIONS,
    RESEARCH_FOLDS,
    RESEARCH_MIN_TEST_ROWS,
    RESEARCH_MIN_TRAIN_SESSIONS,
    SIGNALS_FILE,
    STOCKS_FILE,
    WALKFORWARD_FILE,
)
from services.research.dataset import (
    FEATURE_COLUMNS,
    FEATURE_GROUPS,
    build_panel,
    feature_frame,
    latest_complete_rows,
    panel_summary,
)
from services.research.models import ModelSpec, fit_spec, predict_spec
from services.research.walkforward import evaluate_spec, make_folds

BASELINE_NAME = "baseline_majority"


def _num(value: float | None, digits: int = 4) -> str:
    """Gate messages are read by humans; 0.4669448612153038 is not readable."""
    return "none" if value is None else f"{round(float(value), digits):.{digits}f}"

MODEL_COLUMNS = [
    "model", "horizon", "kind", "features", "alpha", "note",
    "folds_usable", "folds_total", "test_rows",
    "ic_mean", "ic_tstat", "ic_dates", "hit_rate", "majority_rate", "up_frequency",
    "auc", "brier", "calibration_slope", "calibration_slope_pooled",
    "mae_pct", "rmse_pct",
    "baseline_hit_rate", "baseline_brier",
    "verdict", "failed_criteria", "spec_hash", "gate", "panel", "evaluated_at",
]

WALKFORWARD_COLUMNS = [
    "model", "horizon", "fold", "train_start", "train_end", "test_start", "test_end",
    "n_train", "n_test", "dates", "hit_rate", "majority_rate", "up_frequency",
    "ic_mean", "ic_tstat", "auc", "brier", "calibration_slope",
    "mean_probability", "mean_predicted_return_pct",
    "baseline_hit_rate", "baseline_brier",
]

CALIBRATION_COLUMNS = ["model", "horizon", "bin", "n", "pred_lo", "pred_hi", "pred_mean",
                       "obs_rate"]

SIGNAL_COLUMNS = [
    "as_of", "symbol", "sector", "model", "horizon", "probability", "direction",
    "expected_return_pct", "signal_id", "evaluated_at", "ic_mean", "hit_rate",
]


@dataclass(slots=True)
class Gate:
    """The pre-registered bar. Every field is published with the verdict."""

    min_folds: int = GATE_MIN_FOLDS
    min_ic: float = GATE_MIN_IC
    min_ic_tstat: float = GATE_MIN_IC_TSTAT
    min_hit_edge: float = GATE_MIN_HIT_RATE_EDGE
    max_brier_ratio: float = GATE_MAX_BRIER_RATIO
    slope_min: float = GATE_CALIBRATION_SLOPE_MIN
    slope_max: float = GATE_CALIBRATION_SLOPE_MAX

    def as_dict(self) -> dict[str, float]:
        return {
            "min_folds": self.min_folds,
            "min_ic": self.min_ic,
            "min_ic_tstat": self.min_ic_tstat,
            "min_hit_edge": self.min_hit_edge,
            "max_brier_ratio": self.max_brier_ratio,
            "slope_min": self.slope_min,
            "slope_max": self.slope_max,
        }

    def check(
        self, pooled: dict[str, Any], folds_usable: int, baseline: dict[str, Any]
    ) -> list[str]:
        """Every criterion that failed, in words a reader can check by hand."""
        failures: list[str] = []
        ic = pooled.get("ic_mean")
        tstat = pooled.get("ic_tstat")
        hit = pooled.get("hit_rate")
        brier = pooled.get("brier")
        slope = pooled.get("calibration_slope")
        baseline_hit = baseline.get("hit_rate")
        baseline_brier = baseline.get("brier")

        if folds_usable < self.min_folds:
            failures.append(
                f"only {folds_usable} usable out-of-sample folds (needs {self.min_folds})"
            )
        if ic is None or ic < self.min_ic:
            failures.append(f"mean IC {_num(ic)} below {self.min_ic}")
        if tstat is None or tstat < self.min_ic_tstat:
            failures.append(f"IC t-stat {_num(tstat, 2)} below {self.min_ic_tstat}")
        if hit is None or baseline_hit is None or hit - baseline_hit < self.min_hit_edge:
            failures.append(
                f"hit rate {_num(hit)} is not {self.min_hit_edge:.0%} above the "
                f"{_num(baseline_hit)} majority-class baseline"
            )
        if brier is None or baseline_brier is None or baseline_brier <= 0:
            failures.append(
                f"Brier score {_num(brier)} cannot be compared to {_num(baseline_brier)}"
            )
        elif brier > self.max_brier_ratio * baseline_brier:
            failures.append(
                f"Brier score {_num(brier)} not at least "
                f"{round(100 - self.max_brier_ratio * 100, 1)}% better than "
                f"{_num(baseline_brier)}"
            )
        if slope is None:
            failures.append("calibration slope could not be estimated")
        elif not self.slope_min <= slope <= self.slope_max:
            failures.append(
                f"calibration slope {_num(slope)} outside "
                f"{self.slope_min}-{self.slope_max}"
            )
        return failures


# Pre-registered before the first run, from the feature groups in dataset.py.
# Nothing here was chosen after seeing a number.
MODEL_SPECS: tuple[ModelSpec, ...] = (
    ModelSpec(
        name=BASELINE_NAME,
        kind="constant",
        features=[],
        note="Always predicts the training period's up-frequency. The bar, not a model.",
    ),
    ModelSpec(
        name="baseline_momentum_sign",
        kind="sign",
        features=["ret_20"],
        alpha=10.0,
        baseline_column="ret_20",
        note="Naive rule: up if the last 20 sessions were up. No fitting at all.",
    ),
    ModelSpec(
        name="baseline_reversal_sign",
        kind="sign",
        features=["ret_1"],
        alpha=20.0,
        baseline_column="ret_1",
        invert=True,
        note="Naive rule: bet against yesterday's move. The classic one-day reversal.",
    ),
    ModelSpec(
        name="ridge_all_features",
        kind="ridge",
        features=list(FEATURE_COLUMNS),
        alpha=50.0,
        note="Ridge on every point-in-time feature; forecasts the forward return itself.",
    ),
    ModelSpec(
        name="logistic_trend",
        kind="logistic",
        features=FEATURE_GROUPS["trend"],
        alpha=20.0,
        note="Momentum and trend only.",
    ),
    ModelSpec(
        name="logistic_reversal",
        kind="logistic",
        features=FEATURE_GROUPS["reversal"],
        alpha=20.0,
        note="Short-horizon reversal, RSI, range position, MACD histogram.",
    ),
    ModelSpec(
        name="logistic_trend_risk",
        kind="logistic",
        features=FEATURE_GROUPS["trend"] + FEATURE_GROUPS["risk"],
        alpha=20.0,
        note="Trend features with volatility and volume context.",
    ),
    ModelSpec(
        name="logistic_all_features",
        kind="logistic",
        features=list(FEATURE_COLUMNS),
        alpha=50.0,
        note="Every feature, stronger penalty.",
    ),
    ModelSpec(
        name="logistic_trend_earnings",
        kind="logistic",
        features=FEATURE_GROUPS["trend"] + FEATURE_GROUPS["earnings"],
        alpha=20.0,
        note="Trend plus the last reported earnings surprise, as known on the date.",
    ),
)

def spec_hash(spec: ModelSpec, horizon: int, gate: Gate, panel: pd.DataFrame) -> str:
    """Identity of an experiment: spec + horizon + gate + the window it saw."""
    payload = json.dumps(
        {
            "spec": spec.describe(),
            "horizon": horizon,
            "gate": gate.as_dict(),
            "window": panel_summary(panel),
        },
        sort_keys=True,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def _write(path: Path, frame: pd.DataFrame) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(frame.to_csv(index=False), encoding="utf-8")


def run_evaluation(
    *,
    price_dir: Path = PRICE_DIR,
    stocks_file: Path = STOCKS_FILE,
    earnings_file: Path = EARNINGS_FILE,
    horizons: tuple[int, ...] = PREDICTION_HORIZONS,
    folds: int = RESEARCH_FOLDS,
    min_train_sessions: int = RESEARCH_MIN_TRAIN_SESSIONS,
    embargo_sessions: int = RESEARCH_EMBARGO_SESSIONS,
    min_test_rows: int = RESEARCH_MIN_TEST_ROWS,
    gate: Gate | None = None,
    write: bool = True,
    out_models: Path = MODELS_FILE,
    out_walkforward: Path = WALKFORWARD_FILE,
    out_calibration: Path = CALIBRATION_FILE,
    out_signals: Path = SIGNALS_FILE,
) -> dict[str, Any]:
    """Evaluate every spec, apply the gate, and write the four research CSVs."""
    gate = gate or Gate()
    panel = build_panel(
        price_dir=price_dir,
        stocks_file=stocks_file,
        earnings_file=earnings_file,
        horizons=tuple(sorted(set(horizons))),
    )
    summary: dict[str, Any] = {
        "panel": panel_summary(panel),
        "horizons": sorted(set(horizons)),
        "gate": gate.as_dict(),
        "evaluated_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "folds_planned": {},
        "models": [],
        "validated": [],
        "signals": 0,
        "reason": None,
    }
    if panel.empty:
        summary["reason"] = "no price history — run jobs.update_prices"
        if write:
            _write(out_models, pd.DataFrame(columns=MODEL_COLUMNS))
            _write(out_walkforward, pd.DataFrame(columns=WALKFORWARD_COLUMNS))
            _write(out_calibration, pd.DataFrame(columns=CALIBRATION_COLUMNS))
            _write(out_signals, pd.DataFrame(columns=SIGNAL_COLUMNS))
        return summary

    results: dict[tuple[str, int], dict[str, Any]] = {}
    folds_planned: dict[int, int] = {}
    fold_rows: list[dict[str, Any]] = []
    calibration_rows: list[dict[str, Any]] = []

    for horizon in summary["horizons"]:
        dates = sorted(set(panel["trading_date"]))
        splits = make_folds(
            dates,
            horizon,
            min_train_sessions=min_train_sessions,
            folds=folds,
            embargo_sessions=embargo_sessions,
        )
        folds_planned[horizon] = len(splits)
        for spec in MODEL_SPECS:
            result = evaluate_spec(
                panel,
                spec,
                horizon,
                splits,
                min_test_rows=min_test_rows,
                baselines=(next(s for s in MODEL_SPECS if s.name == BASELINE_NAME),),
            )
            results[(spec.name, horizon)] = result
            fold_rows.extend(result["folds"])
            for bin_row in result["calibration"]:
                calibration_rows.append({**bin_row, "model": spec.name, "horizon": horizon})

    registry: list[dict[str, Any]] = []
    for horizon in summary["horizons"]:
        baseline_pooled = results[(BASELINE_NAME, horizon)]["pooled"]
        for spec in MODEL_SPECS:
            result = results[(spec.name, horizon)]
            pooled = dict(result["pooled"])
            row: dict[str, Any] = {
                "model": spec.name,
                "horizon": horizon,
                "kind": spec.kind,
                "features": ";".join(spec.features),
                "alpha": spec.alpha,
                "note": spec.note,
                "folds_usable": result["usable_folds"],
                "folds_total": result["total_folds"],
                "test_rows": pooled.get("rows"),
                "ic_mean": pooled.get("ic_mean"),
                "ic_tstat": pooled.get("ic_tstat"),
                "ic_dates": pooled.get("ic_dates"),
                "hit_rate": pooled.get("hit_rate"),
                "majority_rate": pooled.get("majority_rate"),
                "up_frequency": pooled.get("up_frequency"),
                "auc": pooled.get("auc"),
                "brier": pooled.get("brier"),
                "calibration_slope": pooled.get("calibration_slope"),
                "calibration_slope_pooled": pooled.get("calibration_slope_pooled"),
                "mae_pct": pooled.get("mae_pct"),
                "rmse_pct": pooled.get("rmse_pct"),
                "baseline_hit_rate": baseline_pooled.get("hit_rate"),
                "baseline_brier": baseline_pooled.get("brier"),
                "spec_hash": spec_hash(spec, horizon, gate, panel),
                "gate": json.dumps(gate.as_dict()),
                "panel": json.dumps(summary["panel"]),
                "evaluated_at": summary["evaluated_at"],
            }
            if spec.name.startswith("baseline_"):
                row["verdict"] = "baseline"
                row["failed_criteria"] = ""
            else:
                failures = gate.check(pooled, result["usable_folds"], baseline_pooled)
                row["verdict"] = "validated" if not failures else "not_validated"
                row["failed_criteria"] = "; ".join(failures)
                if not failures:
                    summary["validated"].append(f"{spec.name}@{horizon}")
            registry.append(row)

    signals = pd.DataFrame(columns=SIGNAL_COLUMNS)
    validated = [row for row in registry if row["verdict"] == "validated"]
    if validated:
        signals = build_signals(panel, validated, summary)

    if write:
        _write(out_models, pd.DataFrame(registry, columns=MODEL_COLUMNS))
        _write(out_walkforward, pd.DataFrame(fold_rows, columns=WALKFORWARD_COLUMNS))
        _write(
            out_calibration,
            pd.DataFrame(calibration_rows, columns=CALIBRATION_COLUMNS),
        )
        _write(out_signals, signals)

    summary["models"] = [
        {
            "model": row["model"],
            "horizon": row["horizon"],
            "verdict": row["verdict"],
            "ic_mean": row["ic_mean"],
            "ic_tstat": row["ic_tstat"],
            "hit_rate": row["hit_rate"],
            "baseline_hit_rate": row["baseline_hit_rate"],
            "brier": row["brier"],
            "calibration_slope": row["calibration_slope"],
            "folds_usable": row["folds_usable"],
            "failed_criteria": row["failed_criteria"],
        }
        for row in registry
    ]
    summary["folds_planned"] = folds_planned
    summary["signals"] = int(len(signals))
    summary["signals_as_of"] = str(signals["as_of"].max())[:10] if len(signals) else None
    return summary


def build_signals(
    panel: pd.DataFrame, validated_rows: list[dict[str, Any]], summary: dict[str, Any]
) -> pd.DataFrame:
    """Fit each validated spec on all history and score the newest session.

    Training uses every row with a known label; the rows being scored are the ones
    whose label does not exist yet, so a signal is always a genuine next step.
    """
    specs = {spec.name: spec for spec in MODEL_SPECS}
    out: list[dict[str, Any]] = []
    for row in validated_rows:
        spec = specs[row["model"]]
        horizon = int(row["horizon"])
        target = f"up_{horizon}"
        complete = feature_frame(panel, spec.features) if spec.features else panel.copy()
        train = complete[complete[target].notna()]
        if len(train) < 500:
            continue
        model = fit_spec(spec, train, target)
        latest = latest_complete_rows(complete, spec.features) if spec.features else (
            complete.sort_values("trading_date").groupby("symbol").tail(1)
        )
        if latest.empty:
            continue
        probability, predicted_return = predict_spec(model, latest)
        for position, record in enumerate(latest.to_dict(orient="records")):
            out.append(
                {
                    "as_of": str(record["trading_date"])[:10],
                    "symbol": record["symbol"],
                    "sector": record.get("sector"),
                    "model": spec.name,
                    "horizon": horizon,
                    "probability": round(float(probability[position]), 4),
                    "direction": "up" if probability[position] >= 0.5 else "down",
                    "expected_return_pct": (
                        None
                        if not np.isfinite(predicted_return[position])
                        else round(float(predicted_return[position]), 3)
                    ),
                    "signal_id": f"{spec.name}:{horizon}",
                    "evaluated_at": summary["evaluated_at"],
                    "ic_mean": row["ic_mean"],
                    "hit_rate": row["hit_rate"],
                }
            )
    return pd.DataFrame(out, columns=SIGNAL_COLUMNS)
