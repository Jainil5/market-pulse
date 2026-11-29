"""Walk-forward splits: train on the past, predict the next block of dates.

The purge is the point. A label at date ``t`` is the return from ``t`` to
``t + horizon``, so any training row whose label window reaches into the test
block has already seen test prices. Cutting the training set ``horizon`` sessions
before the test block starts removes those rows; ``embargo`` adds a small margin
for the sessions in between that are still partly informed by the gap.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from services.research.dataset import feature_frame
from services.research.metrics import calibration_bins, fold_metrics
from services.research.models import ModelSpec, fit_spec, predict_spec


@dataclass(slots=True)
class Fold:
    index: int
    train_start: str
    train_end: str
    test_start: str
    test_end: str

    def as_row(self) -> dict[str, object]:
        return {
            "fold": self.index,
            "train_start": self.train_start,
            "train_end": self.train_end,
            "test_start": self.test_start,
            "test_end": self.test_end,
        }


def make_folds(
    dates: list[str],
    horizon: int,
    *,
    min_train_sessions: int = 120,
    folds: int = 4,
    embargo_sessions: int = 5,
) -> list[Fold]:
    """Contiguous out-of-sample blocks over the tail of the date list."""
    ordered = sorted(set(dates))
    total = len(ordered)
    gap = horizon + embargo_sessions
    first_test = min_train_sessions
    last_test_start = total - horizon - 1  # a label needs `horizon` sessions ahead
    if total <= first_test + gap + horizon or last_test_start <= first_test:
        return []
    # The test region must also leave `gap` sessions of training before it.
    first_test = max(first_test, gap + 1)
    span = last_test_start - first_test + 1
    if span < folds:
        folds = max(span, 1)
    width = span // folds
    if width < 1:
        return []

    splits: list[Fold] = []
    for index in range(folds):
        start = first_test + index * width
        end = total - horizon - 1 if index == folds - 1 else start + width - 1
        if end < start:
            continue
        train_end = start - gap - 1
        if train_end < 1:
            continue
        splits.append(
            Fold(
                index=index + 1,
                train_start=ordered[0],
                train_end=ordered[train_end],
                test_start=ordered[start],
                test_end=ordered[end],
            )
        )
    return splits


def _labeled(frame: pd.DataFrame, horizon: int) -> pd.DataFrame:
    return frame[frame[f"fwd_ret_{horizon}"].notna() & frame[f"up_{horizon}"].notna()]


def evaluate_spec(
    panel: pd.DataFrame,
    spec: ModelSpec,
    horizon: int,
    folds: list[Fold],
    *,
    min_test_rows: int = 200,
    baselines: tuple[ModelSpec, ...] = (),
) -> dict[str, object]:
    """Score one spec on every fold, plus the pooled out-of-sample evidence.

    Returns ``{"folds": [row, ...], "pooled": {...}, "calibration": [...],
    "usable_folds": n}`` where a fold row already carries the baseline numbers for
    the same test rows, so the comparison is always like-for-like.
    """
    target = f"up_{horizon}"
    rows: list[dict[str, object]] = []
    pooled_pred: list[np.ndarray] = []
    pooled_out: list[np.ndarray] = []
    pooled_dates: list[str] = []
    fold_slopes: list[float] = []
    usable = 0

    complete = feature_frame(panel, spec.features)
    for fold in folds:
        train = complete[
            (complete["trading_date"] >= fold.train_start)
            & (complete["trading_date"] <= fold.train_end)
        ]
        test = complete[
            (complete["trading_date"] >= fold.test_start)
            & (complete["trading_date"] <= fold.test_end)
        ]
        train, test = _labeled(train, horizon), _labeled(test, horizon)
        if len(train) < 500 or len(test) < min_test_rows:
            continue

        model = fit_spec(spec, train, target)
        probability, predicted_return = predict_spec(model, test)
        outcomes = test[target].to_numpy(dtype=float)
        actual_returns = test[f"fwd_ret_{horizon}"].to_numpy(dtype=float)
        dates = test["trading_date"].tolist()

        metrics = fold_metrics(
            dates,
            outcomes,
            probability,
            predicted_returns=predicted_return if spec.kind == "ridge" else None,
            actual_returns=actual_returns if spec.kind == "ridge" else None,
        )
        for baseline in baselines:
            baseline_model = fit_spec(baseline, train, target)
            baseline_prob, _ = predict_spec(baseline_model, test)
            scored = fold_metrics(dates, outcomes, baseline_prob)
            # Fixed column names: the gate compares against one baseline per fold,
            # and the CSV schema must not depend on what that baseline is called.
            metrics["baseline_hit_rate"] = scored["hit_rate"]
            metrics["baseline_brier"] = scored["brier"]
        metrics["mean_predicted_return_pct"] = (
            round(float(np.nanmean(predicted_return)), 4) if spec.kind == "ridge" else None
        )
        metrics["mean_probability"] = round(float(np.mean(probability)), 4)
        metrics.update(fold.as_row())
        metrics["n_train"] = int(len(train))
        metrics["n_test"] = int(len(test))
        metrics["model"] = spec.name
        metrics["horizon"] = horizon
        rows.append(metrics)
        if metrics["calibration_slope"] is not None:
            fold_slopes.append(float(metrics["calibration_slope"]))

        usable += 1
        pooled_pred.append(probability)
        pooled_out.append(outcomes)
        pooled_dates.extend(dates)

    pooled: dict[str, object] = {}
    calibration: list[dict[str, float | int]] = []
    if pooled_pred:
        predictions = np.concatenate(pooled_pred)
        outcomes = np.concatenate(pooled_out)
        # Pooled over every scored test row, with IC and AUC still computed per date.
        pooled = dict(fold_metrics(pooled_dates, outcomes, predictions))
        pooled["rows"] = int(len(outcomes))
        # The gated number is the within-fold slope; the pooled one stays published so
        # a reader can see how much of the miscalibration is base-rate drift between
        # folds rather than over-confident spread inside one fold.
        pooled["calibration_slope_pooled"] = pooled["calibration_slope"]
        pooled["calibration_slope"] = (
            round(float(np.mean(fold_slopes)), 6) if fold_slopes else None
        )
        calibration = calibration_bins(predictions, outcomes)
    return {
        "folds": rows,
        "pooled": pooled,
        "calibration": calibration,
        "usable_folds": usable,
        "total_folds": len(folds),
    }
