"""Tests for the metric definitions the gate depends on.

Each metric is pinned with a hand-checkable case: a level forecast must score AUC
0.5, a perfect ranking 1.0, an inverted one 0.0, and a calibrated probability must
give a slope of about 1 while an over-confident one gives less.
"""
import numpy as np
import pytest

from services.research.metrics import (
    auc,
    brier,
    calibration_bins,
    calibration_slope,
    fold_metrics,
    hit_rate,
    ic_summary,
    majority_baseline,
    per_date_auc,
    per_date_ic,
    regression_metrics,
)

DATES = (["2026-01-02"] * 12) + (["2026-01-03"] * 12)


def test_per_date_ic_averages_within_dates_not_across_them():
    outcomes = np.array([0, 1] * 12, dtype=float)
    perfect = outcomes.copy()
    values = per_date_ic(DATES, perfect, outcomes)
    assert len(values) == 2
    assert all(v == pytest.approx(1.0) for v in values)
    # Two days with opposite signals must not cancel into a pooled zero.
    flipped = np.array([1, 0] * 12, dtype=float)
    mixed = per_date_ic(DATES, np.concatenate([perfect[:12], flipped[12:]]), outcomes)
    assert mixed[0] == pytest.approx(1.0)
    assert mixed[1] == pytest.approx(-1.0)


def test_per_date_ic_skips_thin_dates_and_flat_forecasts():
    outcomes = np.array([0, 1] * 12, dtype=float)
    assert per_date_ic(["2026-01-02"] * 5 + ["2026-01-03"] * 5, outcomes[:10], outcomes[:10]) == []
    flat = per_date_ic(DATES, np.full(24, 0.4), outcomes)
    assert flat == []  # no spread to correlate


def test_ic_summary_reports_the_t_stat_across_dates():
    values = [0.1, 0.2, 0.3, 0.4]
    summary = ic_summary(values)
    mean = float(np.mean(values))
    std = float(np.std(values, ddof=1))
    assert summary["ic_mean"] == pytest.approx(round(mean, 4))
    assert summary["ic_tstat"] == pytest.approx(round(mean / (std / np.sqrt(4)), 2))
    assert summary["ic_dates"] == 4
    assert ic_summary([])["ic_mean"] is None
    assert ic_summary([0.1])["ic_tstat"] is None  # one date gives no variance


def test_hit_rate_and_majority_baseline():
    outcomes = np.array([1, 1, 1, 0, 1, 0, 1, 0, 1, 1], dtype=float)
    assert hit_rate(np.full(10, 0.6), outcomes) == pytest.approx(0.7)
    assert hit_rate(np.full(10, 0.4), outcomes) == pytest.approx(0.3)  # 0.4 < 0.5 → all "down"
    baseline = majority_baseline(outcomes)
    assert baseline["up_frequency"] == pytest.approx(0.7)
    assert baseline["majority_rate"] == pytest.approx(0.7)
    assert majority_baseline(np.array([]))["majority_rate"] is None


def test_brier_rewards_honest_probabilities():
    outcomes = np.array([1, 0, 1, 0], dtype=float)
    assert brier(np.array([0.5, 0.5, 0.5, 0.5]), outcomes) == pytest.approx(0.25)
    assert brier(np.array([1.0, 0.0, 1.0, 0.0]), outcomes) == pytest.approx(0.0)
    assert brier(np.array([1.0, 1.0, 0.0, 0.0]), outcomes) == pytest.approx(0.5)


def test_auc_counts_ties_as_half_and_needs_both_classes():
    outcomes = np.array([1, 0, 1, 0], dtype=float)
    assert auc(outcomes, np.full(4, 0.5)) == pytest.approx(0.5)
    assert auc(outcomes, outcomes) == pytest.approx(1.0)
    assert auc(outcomes, 1 - outcomes) == pytest.approx(0.0)
    # Three wins and one tie out of four pos/neg pairs: 3.5 / 4.
    assert auc(np.array([1, 1, 0, 0], dtype=float), np.array([0.8, 0.5, 0.5, 0.2])) == (
        pytest.approx(0.875)
    )
    assert auc(np.ones(4), np.linspace(0, 1, 4)) is None
    assert auc(np.array([np.nan, np.nan]), np.array([0.2, 0.8])) is None


def test_per_date_auc_ignores_a_level_shift_between_blocks():
    # Two blocks, each scored by a constant that only differs between them. Per date
    # that is no skill at all (0.5); pooling it into one AUC invents skill out of the
    # base-rate difference — the artifact that made the first walk-forward numbers lie.
    dates = ["2026-01-02"] * 8 + ["2026-01-03"] * 8
    outcomes = np.array([1, 1, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0], dtype=float)
    predictions = np.array([0.6] * 8 + [0.4] * 8)
    assert per_date_auc(dates, outcomes, predictions) == [0.5, 0.5]
    assert abs(auc(outcomes, predictions) - 0.5) > 0.1


def test_calibration_bins_run_low_to_high():
    rng = np.random.RandomState(3)
    p = np.clip(rng.normal(0.5, 0.2, 500), 0.02, 0.98)
    y = (rng.uniform(size=500) < p).astype(float)
    rows = calibration_bins(p, y, bins=5)
    assert [row["bin"] for row in rows] == [0, 1, 2, 3, 4]
    assert sum(row["n"] for row in rows) == 500
    assert rows[0]["pred_hi"] <= rows[-1]["pred_lo"]
    assert rows[0]["obs_rate"] < rows[-1]["obs_rate"]


def test_calibration_slope_is_one_when_calibrated_and_low_when_puffed_up():
    rng = np.random.RandomState(5)
    p = np.clip(rng.uniform(0.15, 0.85, 6000), 0.02, 0.98)
    y = (rng.uniform(size=6000) < p).astype(float)
    assert calibration_slope(p, y) == pytest.approx(1.0, abs=0.15)
    # Same ranking, stretched logit → the model is too sure of itself.
    logit = np.log(p / (1 - p))
    stretched = 1 / (1 + np.exp(-2 * logit))
    assert calibration_slope(stretched, y) == pytest.approx(0.5, abs=0.15)
    assert calibration_slope(np.full(6000, 0.4), y) is None  # level forecast: no slope
    assert calibration_slope(p[:20], y[:20]) is None  # too few rows to fit


def test_regression_metrics():
    predicted = np.array([1.0, -1.0, 2.0])
    actual = np.array([1.5, -1.0, 1.0])
    out = regression_metrics(predicted, actual)
    assert out["mae_pct"] == pytest.approx(round((0.5 + 0.0 + 1.0) / 3, 4))
    assert out["rmse_pct"] == pytest.approx(round(float(np.sqrt((0.25 + 0 + 1) / 3)), 4))
    assert out["n_regression"] == 3
    empty = regression_metrics(np.array([np.nan]), np.array([np.nan]))
    assert empty == {"mae_pct": None, "rmse_pct": None, "n_regression": 0}


def test_fold_metrics_returns_every_key_the_gate_reads():
    rng = np.random.RandomState(9)
    dates = [f"2026-02-{day:02d}" for day in range(1, 13) for _ in range(10)]
    signal = rng.uniform(size=len(dates))
    outcomes = (rng.uniform(size=len(dates)) < 1 / (1 + np.exp(-6 * (signal - 0.5)))).astype(
        float
    )
    rows = fold_metrics(dates, outcomes, 1 / (1 + np.exp(-6 * (signal - 0.5))))
    for key in ("rows", "dates", "hit_rate", "majority_rate", "up_frequency", "auc", "brier",
                "calibration_slope", "ic_mean", "ic_tstat", "ic_dates"):
        assert key in rows, key
    assert rows["dates"] == 12  # distinct sessions, not rows
    assert rows["ic_mean"] > 0.5  # the ranking is known to be good, by construction
    assert rows["auc"] > 0.75
    assert rows["brier"] < 0.22  # better than always saying 50%


def test_fold_metrics_handles_nan_predictions_without_crashing():
    dates = ["2026-01-02"] * 10
    outcomes = np.array([1, 0, 1, 0, 1, 1, 0, 0, 1, 0], dtype=float)
    predictions = np.array([0.6, 0.4, np.nan, 0.3, 0.7, 0.8, 0.2, np.nan, 0.55, 0.45])
    rows = fold_metrics(dates, outcomes, predictions)
    assert rows["rows"] == 10
    assert rows["brier"] is not None
    assert rows["auc"] is not None
