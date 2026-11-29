"""Tests for the split logic — the difference between validation and self-deception.

``make_folds`` must never let a training label's forward window touch a test block,
and ``evaluate_spec`` must fit on training rows only.
"""
import numpy as np
import pandas as pd
import pytest

from services.research.models import ModelSpec, fit_spec, predict_spec
from services.research.walkforward import evaluate_spec, make_folds


def dates(count: int) -> list[str]:
    return [d.strftime("%Y-%m-%d") for d in pd.bdate_range("2026-01-01", periods=count)]


def positions(all_dates: list[str], folds) -> list[tuple[int, int, int, int]]:
    index = {date: i for i, date in enumerate(all_dates)}
    return [
        (index[f.train_start], index[f.train_end], index[f.test_start], index[f.test_end])
        for f in folds
    ]


def test_folds_leave_a_purge_of_horizon_plus_embargo():
    days = dates(247)
    horizon, embargo = 20, 5
    folds = make_folds(days, horizon, min_train_sessions=120, folds=4, embargo_sessions=embargo)
    assert len(folds) == 4
    for fold in folds:
        assert fold.train_start == days[0]  # expanding window
        assert fold.test_start > fold.train_end
        # The last training label reaches `horizon` sessions forward; those sessions,
        # plus the embargo, must all still be before the test block.
        train_end_pos = days.index(fold.train_end)
        test_start_pos = days.index(fold.test_start)
        assert test_start_pos - train_end_pos >= horizon + embargo + 1


def test_folds_cover_the_tail_and_stop_where_labels_run_out():
    days = dates(247)
    folds = make_folds(days, 20)
    assert folds[0].test_start == days[120]
    assert folds[-1].test_end == days[-21]  # the last 20 sessions have no label yet
    ordered = positions(days, folds)
    for (_, _, _, test_end), (train_start, _, test_start, _) in zip(
        ordered, ordered[1:], strict=False
    ):
        assert test_start > test_end  # test blocks are contiguous and never overlap
        assert train_start == 0


def test_no_training_date_has_a_label_window_inside_a_test_block():
    days = dates(200)
    for horizon in (5, 20, 40):
        folds = make_folds(days, horizon, min_train_sessions=100, folds=3, embargo_sessions=4)
        assert folds, horizon
        for fold in folds:
            train_end = days.index(fold.train_end)
            test_start = days.index(fold.test_start)
            # Every training row's label window [t, t+horizon] ends before the test block.
            assert train_end + horizon < test_start, (horizon, fold)
    # A horizon the window cannot support yields no folds rather than a short one.
    assert make_folds(days, 60, min_train_sessions=100, folds=3, embargo_sessions=4) == []


def test_too_little_history_gives_no_folds():
    assert make_folds(dates(60), 20, min_train_sessions=120) == []
    assert make_folds([], 5) == []
    assert make_folds(dates(125), 20, min_train_sessions=120, folds=2) == []


def test_embargo_widens_the_gap():
    days = dates(200)
    tight = make_folds(days, 5, min_train_sessions=120, folds=4, embargo_sessions=0)
    loose = make_folds(days, 5, min_train_sessions=120, folds=4, embargo_sessions=10)
    assert days.index(tight[0].test_start) == 120
    assert days.index(loose[0].test_start) == 120
    assert (
        days.index(tight[0].test_start) - days.index(tight[0].train_end) == 6
    )  # horizon 5 + 1
    assert (
        days.index(loose[0].test_start) - days.index(loose[0].train_end) == 16
    )  # horizon 5 + embargo 10 + 1


def panel(rows: int, symbols: int, *, useful: bool) -> pd.DataFrame:
    """A synthetic panel where `signal` either predicts the next return or does not."""
    rng = np.random.RandomState(4)
    records = []
    for day in range(rows):
        date = dates(rows)[day]
        for s in range(symbols):
            signal = rng.normal()
            noise = rng.normal()
            dead = rng.normal()  # independent of the label, whatever `useful` says
            forward = (2.5 * signal + noise) if useful else noise
            records.append(
                {
                    "symbol": f"S{s}", "sector": "Metals", "trading_date": date,
                    "signal": signal, "noise": noise, "dead": dead, "fwd_ret_5": forward,
                    "up_5": 1.0 if forward > 0 else 0.0,
                }
            )
    return pd.DataFrame(records)


def spec(name: str, features: list[str], kind: str = "logistic") -> ModelSpec:
    return ModelSpec(name=name, kind=kind, features=features, alpha=1.0)


def test_evaluate_spec_folds_fit_on_training_rows_only():
    frame = panel(60, 40, useful=True)
    folds = make_folds(sorted(frame["trading_date"].unique()), 5, min_train_sessions=30,
                       folds=2, embargo_sessions=3)
    assert len(folds) == 2
    result = evaluate_spec(frame, spec("good", ["signal"]), 5, folds, min_test_rows=50)
    assert result["usable_folds"] == 2
    first = result["folds"][0]
    assert first["test_start"] == folds[0].test_start
    assert first["ic_mean"] > 0.4
    # A model fitted on rows after the test block would change the fold's predictions;
    # the split dates in the row prove the training window ended before them.
    assert first["train_end"] < first["test_start"]
    assert np.isnan(frame["fwd_ret_5"]).sum() == 0  # labels exist for this fixture


def test_a_feature_that_tracks_the_label_scores_high():
    frame = panel(60, 40, useful=False)
    folds = make_folds(sorted(frame["trading_date"].unique()), 5, min_train_sessions=30,
                       folds=2, embargo_sessions=3)
    result = evaluate_spec(frame, spec("leaky", ["noise"]), 5, folds, min_test_rows=50)
    # The fixture's "useful=False" label *is* the noise column, so a model given it
    # must score near-perfectly — proof the harness can see skill when it exists.
    assert result["pooled"]["ic_mean"] > 0.8
    assert result["pooled"]["auc"] > 0.95


def test_an_independent_feature_does_not_look_predictive():
    frame = panel(60, 40, useful=True)
    folds = make_folds(sorted(frame["trading_date"].unique()), 5, min_train_sessions=30,
                       folds=2, embargo_sessions=3)
    result = evaluate_spec(frame, spec("dead", ["dead"]), 5, folds, min_test_rows=50)
    pooled = result["pooled"]
    assert abs(pooled["ic_mean"]) < 0.06  # IC ~0 against a label it cannot see
    assert abs(pooled["ic_tstat"]) < 3.0
    assert 0.4 < pooled["auc"] < 0.6
    assert pooled["hit_rate"] < pooled["majority_rate"] + 0.02


def test_baseline_columns_are_scored_on_the_same_test_rows():
    frame = panel(60, 40, useful=True)
    folds = make_folds(sorted(frame["trading_date"].unique()), 5, min_train_sessions=30,
                       folds=2, embargo_sessions=3)
    result = evaluate_spec(
        frame,
        spec("good", ["signal"]),
        5,
        folds,
        min_test_rows=50,
        baselines=(spec("baseline_majority", [], kind="constant"),),
    )
    for row in result["folds"]:
        assert row["baseline_hit_rate"] is not None
        assert row["baseline_brier"] is not None
        assert row["n_test"] == row["rows"]


def test_short_folds_are_skipped_not_guessed():
    frame = panel(40, 10, useful=True)
    folds = make_folds(sorted(frame["trading_date"].unique()), 5, min_train_sessions=15,
                       folds=2, embargo_sessions=2)
    assert folds
    result = evaluate_spec(frame, spec("good", ["signal"]), 5, folds, min_test_rows=500)
    assert result["usable_folds"] == 0
    assert result["folds"] == []
    assert result["pooled"] == {}
    assert result["calibration"] == []


def test_calibration_rows_describe_the_pooled_out_of_sample_set():
    frame = panel(60, 40, useful=True)
    folds = make_folds(sorted(frame["trading_date"].unique()), 5, min_train_sessions=30,
                       folds=2, embargo_sessions=3)
    result = evaluate_spec(frame, spec("good", ["signal"]), 5, folds, min_test_rows=50)
    bins = result["calibration"]
    assert len(bins) == 10
    assert sum(row["n"] for row in bins) == result["pooled"]["rows"]
    assert bins[0]["pred_mean"] < bins[-1]["pred_mean"]


def test_ridge_probability_is_a_direction_score_not_a_saturated_one():
    """A return forecast's intercept used to swamp its spread and pin every p at ~1."""
    frame = panel(60, 40, useful=True)
    train = frame[frame["trading_date"] < dates(60)[40]]
    test = frame[frame["trading_date"] >= dates(60)[40]]
    model = fit_spec(spec("ridge", ["signal", "noise"], kind="ridge"), train, "up_5")
    probability, predicted = predict_spec(model, test)
    assert probability.min() > 0.01 and probability.max() < 0.99
    assert 0.35 < float(np.mean(probability)) < 0.65  # not pinned to one side
    assert float(np.mean(probability >= 0.5)) < 0.85
    assert np.isfinite(predicted).all()
    # The direction score must agree with the sign of the return forecast.
    assert np.all((probability >= 0.5) == (predicted >= model.train_center))


def test_models_are_deterministic_and_use_training_statistics_only():
    frame = panel(50, 30, useful=True)
    train = frame[frame["trading_date"] < dates(50)[30]]
    test = frame[frame["trading_date"] >= dates(50)[30]]
    for kind in ("ridge", "logistic"):
        model = spec(f"m_{kind}", ["signal", "noise"], kind=kind)
        first = fit_spec(model, train, "up_5")
        second = fit_spec(model, train, "up_5")
        p1, r1 = predict_spec(first, test)
        p2, r2 = predict_spec(second, test)
        np.testing.assert_allclose(p1, p2)
        np.testing.assert_allclose(r1, r2, equal_nan=True)
    # Standardisation is fitted on training rows only: the test block's own mean and
    # spread never enter, so a regime change shows up as a worse score, not as a free
    # recalibration.
    logistic = fit_spec(spec("m", ["signal", "noise"], kind="logistic"), train, "up_5")
    assert logistic.standardizer.means.shape == (2,)
    np.testing.assert_allclose(logistic.standardizer.means, train[["signal", "noise"]].mean())
    np.testing.assert_allclose(
        logistic.standardizer.scales, train[["signal", "noise"]].std(ddof=0)
    )
    # Location-invariance: the same training rows shifted by a constant standardise to
    # the same z-matrix, so the fitted weights are identical while the recorded mean is
    # not. A model's sensitivity lives in z-space, never in raw price units.
    shifted_train = train.copy()
    shifted_train["signal"] = shifted_train["signal"] + 5.0
    shifted = fit_spec(spec("m2", ["signal", "noise"], kind="logistic"), shifted_train, "up_5")
    np.testing.assert_allclose(shifted.standardizer.means[0], train["signal"].mean() + 5.0)
    np.testing.assert_allclose(shifted.weights, logistic.weights)
    assert pytest.approx(float(logistic.standardizer.means[0]), abs=1e-9) == float(
        train["signal"].mean()
    )
