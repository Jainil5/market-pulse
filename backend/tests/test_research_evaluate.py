"""Tests for the registry, the gate, the signals and the job.

The gate has to be both things: impossible to pass by accident, and possible to pass
at all. The first two tests pin exactly that pair.
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from jobs import evaluate_predictions
from services.research import evaluate as evaluate_module
from services.research.dataset import build_panel
from services.research.evaluate import (
    BASELINE_NAME,
    CALIBRATION_COLUMNS,
    MODEL_COLUMNS,
    MODEL_SPECS,
    SIGNAL_COLUMNS,
    WALKFORWARD_COLUMNS,
    Gate,
    build_signals,
    run_evaluation,
    spec_hash,
)
from services.research.models import ModelSpec
from services.research.walkforward import evaluate_spec, make_folds

REVERSAL_FEATURES = ["ret_1", "gap_1", "rsi_14", "range_pos_60", "macd_hist"]
LENIENT = Gate(
    min_folds=1,
    min_ic=-1.0,
    min_ic_tstat=-100.0,
    min_hit_edge=-1.0,
    max_brier_ratio=100.0,
    slope_min=-1000.0,
    slope_max=1000.0,
)


def date_list(count: int) -> list[str]:
    return [d.strftime("%Y-%m-%d") for d in pd.bdate_range("2025-01-01", periods=count)]


def control_panel(days: int = 220, symbols: int = 25, link: float = 1.5) -> pd.DataFrame:
    """A panel whose ret_1 genuinely predicts the next 5 sessions, plus dead features."""
    rng = np.random.RandomState(11)
    rows = []
    for date in date_list(days):
        for index in range(symbols):
            signal = rng.normal()
            forward = link * signal + rng.normal()
            rows.append(
                {
                    "symbol": f"S{index}", "sector": "Metals", "trading_date": date,
                    "ret_1": signal, "gap_1": rng.normal(), "rsi_14": rng.uniform(0, 100),
                    "range_pos_60": rng.uniform(), "macd_hist": rng.normal(),
                    "fwd_ret_5": forward, "up_5": 1.0 if forward > 0 else 0.0,
                }
            )
    return pd.DataFrame(rows)


def reversal_spec(alpha: float = 3.0) -> ModelSpec:
    return ModelSpec(
        name="logistic_reversal", kind="logistic", features=list(REVERSAL_FEATURES), alpha=alpha
    )


def baseline_spec() -> ModelSpec:
    return ModelSpec(name=BASELINE_NAME, kind="constant", features=[])


def pooled_for(panel: pd.DataFrame, spec: ModelSpec) -> tuple[dict, dict, int]:
    days = sorted(panel["trading_date"].unique())
    folds = make_folds(days, 5, min_train_sessions=120, folds=4, embargo_sessions=5)
    result = evaluate_spec(
        panel, spec, 5, folds, min_test_rows=200, baselines=(baseline_spec(),)
    )
    control = evaluate_spec(panel, baseline_spec(), 5, folds, min_test_rows=200)
    return result["pooled"], control["pooled"], result["usable_folds"]


def test_the_gate_can_be_passed_by_a_real_signal():
    gate = Gate()
    pooled, baseline, folds_usable = pooled_for(control_panel(), reversal_spec())
    assert gate.check(pooled, folds_usable, baseline) == []
    assert pooled["ic_mean"] > gate.min_ic
    assert pooled["brier"] < baseline["brier"]


def test_the_gate_refuses_a_feature_with_no_relationship():
    panel = control_panel(link=0.0)  # the outcome is now independent of every feature
    pooled, baseline, folds_usable = pooled_for(panel, reversal_spec())
    failures = Gate().check(pooled, folds_usable, baseline)
    assert failures
    assert any("mean IC" in line for line in failures)
    assert any("majority-class baseline" in line for line in failures)
    # Reasons are written for a reader, not for a log file.
    assert all(len(line) > 20 and any(char.isdigit() for char in line) for line in failures)


def test_gate_names_every_criterion_it_checked():
    gate = Gate()
    good = {
        "ic_mean": 0.1, "ic_tstat": 4.0, "hit_rate": 0.6, "brier": 0.2,
        "calibration_slope": 1.0,
    }
    base = {"hit_rate": 0.5, "brier": 0.25}
    assert gate.check(good, gate.min_folds, base) == []
    assert gate.check(good, 1, base) == [
        f"only 1 usable out-of-sample folds (needs {gate.min_folds})"
    ]
    broken = {
        "ic_mean": None, "ic_tstat": None, "hit_rate": None, "brier": None,
        "calibration_slope": None,
    }
    failures = gate.check(broken, gate.min_folds, base)
    assert len(failures) == 5  # IC, t-stat, hit rate, Brier and slope are all reported
    assert any("could not be estimated" in line for line in failures)


def write_store(root: Path, sessions: int = 240, symbols: int = 12) -> dict[str, object]:
    rng = np.random.RandomState(21)
    price_dir = root / "prices"
    price_dir.mkdir(parents=True, exist_ok=True)
    master = []
    days = date_list(sessions)
    for index in range(1, symbols + 1):
        closes = list(np.round(400 * np.exp(np.cumsum(rng.normal(0.0003, 0.013, sessions))), 4))
        pd.DataFrame(
            {
                "trading_date": days,
                "open": [round(c * 0.999, 4) for c in closes],
                "high": [round(c * 1.01, 4) for c in closes],
                "low": [round(c * 0.99, 4) for c in closes],
                "close": closes,
                "volume": [100_000 + 977 * i for i in range(sessions)],
                "stock_id": index,
            }
        ).to_csv(price_dir / f"{index}_SYM{index}.csv", index=False)
        master.append(
            {
                "stock_id": index, "symbol": f"SYM{index}", "ticker": f"SYM{index}.NS",
                "yahoo_ticker": f"SYM{index}.NS", "company_name": f"Sym {index} Ltd",
                "sector": "Metals" if index % 2 else "IT", "industry": "Test",
                "exchange": "NSE", "is_active": True,
            }
        )
    stocks_file = root / "stocks.csv"
    pd.DataFrame(master).to_csv(stocks_file, index=False)
    earnings = []
    report_days = [int(sessions * fraction) for fraction in (0.2, 0.45, 0.7)]
    for index in range(1, symbols + 1):
        for day in report_days:
            earnings.append(
                {
                    "symbol": f"SYM{index}", "stock_id": index, "report_date": days[day],
                    "eps_estimate": 5.0, "eps_actual": round(5.0 + float(rng.normal(0, 0.3)), 3),
                    "surprise_pct": round(float(rng.normal(0, 6.0)), 2), "source": "test",
                }
            )
    earnings_file = root / "earnings.csv"
    pd.DataFrame(earnings).to_csv(earnings_file, index=False)
    return {
        "price_dir": price_dir, "stocks_file": stocks_file, "earnings_file": earnings_file,
        "days": days,
    }


@pytest.fixture
def store(tmp_path: Path) -> dict[str, object]:
    return write_store(tmp_path)


def outputs(tmp_path: Path) -> dict[str, Path]:
    folder = tmp_path / "research"
    return {
        "out_models": folder / "models.csv",
        "out_walkforward": folder / "walkforward.csv",
        "out_calibration": folder / "calibration.csv",
        "out_signals": folder / "signals.csv",
    }


def run(store: dict[str, object], **kwargs):
    return run_evaluation(
        price_dir=store["price_dir"],
        stocks_file=store["stocks_file"],
        earnings_file=store["earnings_file"],
        horizons=kwargs.pop("horizons", (5,)),
        folds=kwargs.pop("folds", 3),
        min_train_sessions=kwargs.pop("min_train_sessions", 120),
        embargo_sessions=kwargs.pop("embargo_sessions", 5),
        min_test_rows=kwargs.pop("min_test_rows", 100),
        **kwargs,
    )


def test_nothing_validated_still_writes_all_four_evidence_files(store, tmp_path):
    paths = outputs(tmp_path)
    summary = run(store, gate=Gate(min_ic=0.9), **paths)
    assert summary["validated"] == []
    assert summary["signals"] == 0
    for path in paths.values():
        assert path.exists()
    models = pd.read_csv(paths["out_models"])
    assert list(models.columns) == MODEL_COLUMNS
    assert len(models) == len(MODEL_SPECS) * len(summary["horizons"])
    assert set(models["verdict"]) == {"not_validated", "baseline"}
    baselines = set(models.loc[models["verdict"] == "baseline", "model"])
    assert baselines == {name for name in models["model"] if name.startswith("baseline_")}
    lines = paths["out_signals"].read_text(encoding="utf-8").strip().splitlines()
    assert lines == [",".join(SIGNAL_COLUMNS)]  # header only: ran, found nothing to publish
    walkforward = pd.read_csv(paths["out_walkforward"])
    assert list(walkforward.columns) == WALKFORWARD_COLUMNS
    assert walkforward["fold"].nunique() >= 1


def test_every_published_spec_and_threshold_lands_in_the_registry(store, tmp_path):
    paths = outputs(tmp_path)
    gate = Gate()
    summary = run(store, gate=gate, **paths)
    models = pd.read_csv(paths["out_models"])
    assert set(models["model"]) == {spec.name for spec in MODEL_SPECS}
    # The thresholds are published next to the verdict they produced.
    assert json.loads(models["gate"].iloc[0]) == gate.as_dict()
    assert summary["gate"] == gate.as_dict()
    assert summary["panel"]["symbols"] == 12
    assert summary["panel"]["sessions"] == 240
    assert summary["folds_planned"][5] >= 1
    assert models["spec_hash"].notna().all()
    assert models["note"].astype(str).str.len().gt(10).all()
    # Every model row carries the baseline it was measured against.
    assert models["baseline_hit_rate"].notna().all()
    assert models["baseline_brier"].notna().all()


def test_a_validated_spec_is_the_only_one_that_produces_signals(tmp_path, monkeypatch):
    store = write_store(tmp_path, sessions=240, symbols=12)
    paths = outputs(tmp_path)
    monkeypatch.setattr(
        evaluate_module, "MODEL_SPECS", (baseline_spec(), reversal_spec(), _ridge_spec())
    )
    summary = run(store, gate=LENIENT, **paths)
    assert summary["validated"] == ["logistic_reversal@5", "ridge_returns@5"]
    models = pd.read_csv(paths["out_models"])
    assert set(models.loc[models["verdict"] == "validated", "model"]) == {
        "logistic_reversal", "ridge_returns",
    }
    assert set(models.loc[models["verdict"] == "baseline", "model"]) == {BASELINE_NAME}
    signals = pd.read_csv(paths["out_signals"])
    assert list(signals.columns) == SIGNAL_COLUMNS
    assert set(signals["model"]) == {"logistic_reversal", "ridge_returns"}  # never the baseline
    assert signals.groupby("model").size().eq(12).all()  # one row per symbol
    assert (signals["probability"] > 0).all() and (signals["probability"] < 1).all()
    assert (signals["direction"] == np.where(signals["probability"] >= 0.5, "up", "down")).all()
    assert sorted(signals["signal_id"].unique()) == ["logistic_reversal:5", "ridge_returns:5"]
    # A return-forecasting spec may state a number; a classifier may not invent one.
    assert signals.loc[signals["model"] == "ridge_returns", "expected_return_pct"].notna().all()
    assert signals.loc[signals["model"] == "logistic_reversal", "expected_return_pct"].isna().all()


def _ridge_spec() -> ModelSpec:
    return ModelSpec(name="ridge_returns", kind="ridge", features=["ret_20", "ret_60"], alpha=5.0)


def test_signals_are_only_issued_for_sessions_whose_outcome_is_still_unknown(
    tmp_path, monkeypatch
):
    store = write_store(tmp_path, sessions=240, symbols=8)
    paths = outputs(tmp_path)
    monkeypatch.setattr(evaluate_module, "MODEL_SPECS", (baseline_spec(), reversal_spec()))
    summary = run(store, gate=LENIENT, **paths)
    signals = pd.read_csv(paths["out_signals"])
    assert summary["signals"] == len(signals) == 8
    # The newest session is the one being scored, so its label cannot exist yet.
    assert set(signals["as_of"]) == {store["days"][-1]}
    assert summary["signals_as_of"] == store["days"][-1]


def test_calibration_table_covers_the_scored_rows(store, tmp_path):
    paths = outputs(tmp_path)
    run(store, **paths)
    calibration = pd.read_csv(paths["out_calibration"])
    assert list(calibration.columns) == CALIBRATION_COLUMNS
    assert set(calibration["model"]) <= {spec.name for spec in MODEL_SPECS}
    assert calibration["obs_rate"].between(0, 1).all()
    for _, group in calibration.groupby(["model", "horizon"]):
        assert list(group["bin"]) == list(range(len(group)))
        assert group.iloc[0]["pred_mean"] < group.iloc[-1]["pred_mean"]


def test_registry_is_deterministic_for_the_same_store(store, tmp_path):
    first = outputs(tmp_path)
    run(store, **first)
    second = {key: Path(str(value) + ".b") for key, value in first.items()}
    run(store, **second)
    left = pd.read_csv(first["out_models"]).drop(columns=["evaluated_at"])
    right = pd.read_csv(second["out_models"]).drop(columns=["evaluated_at"])
    pd.testing.assert_frame_equal(left, right)
    pd.testing.assert_frame_equal(
        pd.read_csv(first["out_walkforward"]), pd.read_csv(second["out_walkforward"])
    )


def test_empty_store_reports_the_job_to_run_and_still_writes_headers(tmp_path):
    paths = outputs(tmp_path)
    summary = run_evaluation(
        price_dir=tmp_path / "nothing",
        stocks_file=tmp_path / "nothing" / "stocks.csv",
        earnings_file=tmp_path / "nothing" / "earnings.csv",
        horizons=(5,),
        **paths,
    )
    assert "jobs.update_prices" in summary["reason"]
    assert summary["models"] == []
    assert summary["validated"] == []
    assert paths["out_models"].read_text(encoding="utf-8").strip().splitlines() == [
        ",".join(MODEL_COLUMNS)
    ]
    assert paths["out_signals"].read_text(encoding="utf-8").strip().splitlines() == [
        ",".join(SIGNAL_COLUMNS)
    ]


def test_build_signals_never_scores_a_row_it_could_have_trained_on(store):
    panel = build_panel(
        price_dir=store["price_dir"],
        stocks_file=store["stocks_file"],
        earnings_file=store["earnings_file"],
        horizons=(5,),
    )
    spec = reversal_spec()
    original = evaluate_module.MODEL_SPECS
    evaluate_module.MODEL_SPECS = (spec,)
    try:
        signals = build_signals(
            panel,
            [{"model": spec.name, "horizon": 5, "ic_mean": 0.1, "hit_rate": 0.6}],
            {"evaluated_at": "2026-11-27T00:00:00+00:00"},
        )
    finally:
        evaluate_module.MODEL_SPECS = original
    assert len(signals) == panel["symbol"].nunique()
    labelled = panel.set_index(["symbol", "trading_date"])["up_5"]
    for row in signals.to_dict(orient="records"):
        assert np.isnan(labelled.loc[(row["symbol"], row["as_of"])])


def test_spec_hash_identifies_the_experiment_not_the_run(store):
    panel = build_panel(
        price_dir=store["price_dir"], stocks_file=store["stocks_file"],
        earnings_file=store["earnings_file"], horizons=(5, 20),
    )
    gate = Gate()
    spec = MODEL_SPECS[0]
    same = spec_hash(spec, 5, gate, panel)
    assert same == spec_hash(spec, 5, gate, panel)
    assert same != spec_hash(spec, 20, gate, panel)  # different horizon
    assert same != spec_hash(spec, 5, Gate(min_ic=0.5), panel)  # different bar
    other = ModelSpec(name="x", kind="logistic", features=["ret_1"], alpha=2.0)
    assert same != spec_hash(other, 5, gate, panel)


def test_job_writes_status_and_reports_the_verdict(store, tmp_path, monkeypatch, capsys):
    out_dir = tmp_path / "research"
    written: list[dict] = []
    monkeypatch.setattr(evaluate_predictions, "PRICE_DIR", store["price_dir"])
    monkeypatch.setattr(evaluate_predictions, "STOCKS_FILE", store["stocks_file"])
    monkeypatch.setattr(evaluate_predictions, "EARNINGS_FILE", store["earnings_file"])
    monkeypatch.setattr(
        evaluate_predictions, "update_status", lambda payload: written.append(payload)
    )
    code = evaluate_predictions.main(
        ["--horizons", "5", "--folds", "3", "--min-test-rows", "100",
         "--out-dir", str(out_dir), "--json"]
    )
    assert code == 0
    assert (out_dir / "models.csv").exists()
    assert (out_dir / "signals.csv").exists()
    printed = capsys.readouterr().out
    assert "No spec passed the gate" in printed or "Validated:" in printed
    assert '"horizons": [' in printed  # --json really emitted the summary
    entry = written[0]["evaluate_predictions"]
    assert entry["ok"] is True
    assert entry["summary"]["horizons"] == [5]
    assert entry["summary"]["panel"]["symbols"] == 12


def test_job_exits_nonzero_when_no_fold_could_be_scored(tmp_path, monkeypatch, capsys):
    write_store(tmp_path, sessions=80, symbols=6)  # too short for a train/test split
    monkeypatch.setattr(evaluate_predictions, "PRICE_DIR", tmp_path / "prices")
    monkeypatch.setattr(evaluate_predictions, "STOCKS_FILE", tmp_path / "stocks.csv")
    monkeypatch.setattr(evaluate_predictions, "EARNINGS_FILE", tmp_path / "earnings.csv")
    monkeypatch.setattr(evaluate_predictions, "update_status", lambda payload: None)
    code = evaluate_predictions.main(
        ["--horizons", "5", "--out-dir", str(tmp_path / "research"), "--fail-on-error"]
    )
    assert code == 1
    assert "no fold could be scored" in capsys.readouterr().out.lower()


def test_job_refuses_to_run_without_a_store(tmp_path, monkeypatch):
    monkeypatch.setattr(evaluate_predictions, "PRICE_DIR", tmp_path / "gone")
    monkeypatch.setattr(evaluate_predictions, "STOCKS_FILE", tmp_path / "gone.csv")
    assert evaluate_predictions.main(["--out-dir", str(tmp_path / "r")]) == 1


def test_horizon_argument_parsing():
    assert evaluate_predictions._horizons("5,20") == (5, 20)
    assert evaluate_predictions._horizons(" 20 , 5 ") == (5, 20)
    assert evaluate_predictions._horizons("5,5") == (5,)
    assert evaluate_predictions._horizons("abc,-3") == evaluate_module.PREDICTION_HORIZONS
