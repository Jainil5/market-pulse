"""Out-of-sample metrics, with the definitions the gate depends on written down.

Everything here is a pure function of (predictions, outcomes, dates) so a test can
pin the behaviour instead of trusting a library:

* **IC** is the per-date Spearman correlation between the forecast and the outcome,
  averaged over dates. Averaging over dates — not pooling rows — is what stops one
  volatile week of 200 correlated symbols from standing in for 200 observations.
* **t-stat** is computed across dates for the same reason.
* **Hit rate** is only meaningful next to the majority-class baseline, which is
  already right whenever the market drifts up.
* **AUC** is likewise the mean of per-date AUCs. A pooled AUC over folds is a trap:
  a constant predictor scores exactly 0.5 within one date, but across folds whose
  base rates differ it drifts anywhere, which says nothing about ranking skill.
* **Calibration slope** comes from regressing the outcome on ``logit(p)``: 1.0 means
  a stated 60% happens 60% of the time, <1 means the model is too confident. It is
  measured inside each fold and averaged, because an expanding-window walk forward
  crosses regime changes and a pooled slope charges that drift to the model.
"""
from __future__ import annotations

from collections.abc import Sequence

import numpy as np
import pandas as pd

EPS = 1e-12


def _round(value: float | None, digits: int = 6) -> float | None:
    return None if value is None else round(float(value), digits)


def _mean(values: Sequence[float]) -> float | None:
    array = np.asarray(values, dtype=float)
    return None if array.size == 0 else round(float(array.mean()), 6)


def _ranks(values: np.ndarray) -> np.ndarray:
    """Average ranks with ties handled, matching pandas' ``rank(method="average")``."""
    return pd.Series(values).rank(method="average").to_numpy(dtype=float)


def per_date_ic(
    dates: Sequence[str], predictions: np.ndarray, outcomes: np.ndarray
) -> list[float]:
    """Spearman correlation per date; dates with too little spread are skipped."""
    frame = pd.DataFrame(
        {"date": list(dates), "pred": np.asarray(predictions, dtype=float),
         "out": np.asarray(outcomes, dtype=float)}
    ).dropna()
    values: list[float] = []
    for _, group in frame.groupby("date", sort=True):
        if len(group) < 8:
            continue
        x = _ranks(group["pred"].to_numpy(dtype=float))
        y = _ranks(group["out"].to_numpy(dtype=float))
        if np.std(x) < EPS or np.std(y) < EPS:
            continue
        values.append(float(np.corrcoef(x, y)[0, 1]))
    return values


def ic_summary(values: Sequence[float]) -> dict[str, float | int]:
    """Mean IC and its t-statistic across dates."""
    array = np.asarray(values, dtype=float)
    count = int(array.size)
    if count == 0:
        return {"ic_mean": None, "ic_std": None, "ic_tstat": None, "ic_dates": 0}
    mean = float(array.mean())
    if count < 2:
        return {"ic_mean": mean, "ic_std": None, "ic_tstat": None, "ic_dates": count}
    std = float(array.std(ddof=1))
    tstat = mean / (std / np.sqrt(count)) if std > EPS else None
    return {
        "ic_mean": round(mean, 4),
        "ic_std": round(std, 4),
        "ic_tstat": None if tstat is None else round(float(tstat), 2),
        "ic_dates": count,
    }


def hit_rate(predictions: np.ndarray, outcomes: np.ndarray) -> float | None:
    frame = pd.DataFrame({"pred": predictions, "out": outcomes}).dropna()
    if frame.empty:
        return None
    predicted_up = frame["pred"].to_numpy(dtype=float) >= 0.5
    actual_up = frame["out"].to_numpy(dtype=float) >= 0.5
    return float(np.mean(predicted_up == actual_up))


def majority_baseline(outcomes: np.ndarray) -> dict[str, float | None]:
    """Always guess the more common class: the bar every model has to clear."""
    values = np.asarray(outcomes, dtype=float)
    values = values[np.isfinite(values)]
    if values.size == 0:
        return {"majority_rate": None, "up_frequency": None}
    up_frequency = float(np.mean(values))
    return {
        "majority_rate": max(up_frequency, 1 - up_frequency),
        "up_frequency": up_frequency,
    }


def brier(predictions: np.ndarray, outcomes: np.ndarray) -> float | None:
    frame = pd.DataFrame({"pred": predictions, "out": outcomes}).dropna()
    if frame.empty:
        return None
    p = frame["pred"].to_numpy(dtype=float)
    y = frame["out"].to_numpy(dtype=float)
    return float(np.mean((p - y) ** 2))


def auc(outcomes: np.ndarray, predictions: np.ndarray) -> float | None:
    """Mann-Whitney AUC with ties counted as half — no sklearn needed."""
    frame = pd.DataFrame({"pred": predictions, "out": outcomes}).dropna()
    if frame.empty:
        return None
    y = frame["out"].to_numpy(dtype=float) >= 0.5
    positives, negatives = int(y.sum()), int((~y).sum())
    if positives == 0 or negatives == 0:
        return None
    ranks = _ranks(frame["pred"].to_numpy(dtype=float))
    rank_sum = float(ranks[y].sum())
    value = (rank_sum - positives * (positives + 1) / 2) / (positives * negatives)
    return float(value)


def per_date_auc(
    dates: Sequence[str], outcomes: np.ndarray, predictions: np.ndarray
) -> list[float]:
    """AUC within each date, so a level model scores 0.5 and only ranking counts."""
    frame = pd.DataFrame(
        {"date": list(dates), "pred": np.asarray(predictions, dtype=float),
         "out": np.asarray(outcomes, dtype=float)}
    ).dropna()
    values: list[float] = []
    for _, group in frame.groupby("date", sort=True):
        value = auc(group["out"].to_numpy(dtype=float), group["pred"].to_numpy(dtype=float))
        if value is not None:
            values.append(value)
    return values


def calibration_bins(
    predictions: np.ndarray, outcomes: np.ndarray, bins: int = 10
) -> list[dict[str, float | int]]:
    """Equal-count bins of predicted probability against realised frequency."""
    frame = pd.DataFrame({"pred": predictions, "out": outcomes}).dropna()
    if len(frame) < bins * 2:
        return []
    frame = frame.sort_values("pred", kind="stable")
    frame["bin"] = np.arange(len(frame)) * bins // len(frame)
    rows: list[dict[str, float | int]] = []
    for index, group in frame.groupby("bin", sort=True):
        rows.append(
            {
                "bin": int(index),
                "n": int(len(group)),
                "pred_lo": round(float(group["pred"].min()), 4),
                "pred_hi": round(float(group["pred"].max()), 4),
                "pred_mean": round(float(group["pred"].mean()), 4),
                "obs_rate": round(float(group["out"].mean()), 4),
            }
        )
    return rows


def calibration_slope(predictions: np.ndarray, outcomes: np.ndarray) -> float | None:
    """Logistic regression of the outcome on logit(p), unpenalised, few iterations.

    1.0 is calibrated; below 1 the spread of predictions is too wide (over-confident),
    above 1 too narrow. None when the predictions carry no information to regress on.
    """
    frame = pd.DataFrame({"pred": predictions, "out": outcomes}).dropna()
    if len(frame) < 50:
        return None
    p = np.clip(frame["pred"].to_numpy(dtype=float), 0.001, 0.999)
    y = frame["out"].to_numpy(dtype=float)
    logit = np.log(p / (1 - p))
    if float(np.std(logit)) < EPS:
        return None  # a level forecast has no slope to estimate, only an intercept
    x = np.column_stack([np.ones(len(p)), logit])
    weights = np.zeros(2)
    for _ in range(50):
        probability = 1.0 / (1.0 + np.exp(-np.clip(x @ weights, -30, 30)))
        gradient = x.T @ (y - probability)
        hessian = x.T @ (x * probability[:, None] * (1 - probability)[:, None])
        step = np.linalg.pinv(hessian) @ gradient
        weights = weights + step
        if float(np.max(np.abs(step))) < 1e-8:
            break
    slope = float(weights[1])
    return slope if np.isfinite(slope) else None


def regression_metrics(
    predicted_return: np.ndarray, actual_return: np.ndarray
) -> dict[str, float | None]:
    """MAE and RMSE for the return-forecast specs, on rows where both exist."""
    frame = pd.DataFrame({"pred": predicted_return, "act": actual_return}).dropna()
    if frame.empty:
        return {"mae_pct": None, "rmse_pct": None, "n_regression": 0}
    error = frame["pred"].to_numpy(dtype=float) - frame["act"].to_numpy(dtype=float)
    return {
        "mae_pct": round(float(np.mean(np.abs(error))), 4),
        "rmse_pct": round(float(np.sqrt(np.mean(error**2))), 4),
        "n_regression": int(len(frame)),
    }


def fold_metrics(
    dates: Sequence[str],
    outcomes: np.ndarray,
    probabilities: np.ndarray,
    predicted_returns: np.ndarray | None = None,
    actual_returns: np.ndarray | None = None,
) -> dict[str, float | int | None]:
    """Everything the gate reads for one fold, plus the baseline it is compared to."""
    outcomes = np.asarray(outcomes, dtype=float)
    probabilities = np.asarray(probabilities, dtype=float)
    ics = per_date_ic(dates, probabilities, outcomes)
    baseline = majority_baseline(outcomes)
    rows: dict[str, float | int | None] = {
        "rows": int(len(outcomes)),
        "dates": len(set(dates)),
        "hit_rate": _round(hit_rate(probabilities, outcomes)),
        "majority_rate": _round(baseline["majority_rate"]),
        "up_frequency": _round(baseline["up_frequency"]),
        "auc": _mean(per_date_auc(dates, outcomes, probabilities)),
        "brier": _round(brier(probabilities, outcomes)),
        "calibration_slope": _round(calibration_slope(probabilities, outcomes)),
    }
    rows.update(ic_summary(ics))
    if predicted_returns is not None and actual_returns is not None:
        rows.update(regression_metrics(predicted_returns, actual_returns))
    return rows
