"""Tests for the point-in-time panel — the part a leak would silently ruin.

The important one is ``test_features_do_not_change_when_the_future_is_deleted``:
every feature at date t must be identical whether or not the rows after t exist.
"""
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from services.research.dataset import (
    FEATURE_COLUMNS,
    FEATURE_GROUPS,
    add_earnings_features,
    add_labels,
    add_price_features,
    build_panel,
    feature_frame,
    latest_complete_rows,
    load_price_panel,
    panel_summary,
)


def sessions(count: int) -> list[str]:
    return [d.strftime("%Y-%m-%d") for d in pd.bdate_range("2025-01-02", periods=count)]


def prices(count: int, seed: int, base: float = 500.0) -> list[float]:
    rng = np.random.RandomState(seed)
    steps = rng.normal(0.0004, 0.014, count)
    return list(np.round(base * np.exp(np.cumsum(steps)), 4))


def write_store(
    root: Path, symbols: dict[str, list[float]], sectors: dict[str, str] | None = None
) -> Path:
    """A miniature data/ directory: stocks.csv plus prices/{stock_id}_{symbol}.csv."""
    price_dir = root / "prices"
    price_dir.mkdir(parents=True, exist_ok=True)
    rows = []
    for index, (symbol, closes) in enumerate(symbols.items(), start=1):
        dates = sessions(len(closes))
        frame = pd.DataFrame(
            {
                "trading_date": dates,
                "open": [round(c * 0.998, 4) for c in closes],
                "high": [round(c * 1.008, 4) for c in closes],
                "low": [round(c * 0.989, 4) for c in closes],
                "close": closes,
                "volume": [100_000 + 7_331 * i for i in range(len(closes))],
                "stock_id": index,
            }
        )
        frame.to_csv(price_dir / f"{index}_{symbol}.csv", index=False)
        rows.append(
            {
                "stock_id": index,
                "symbol": symbol,
                "ticker": f"{symbol}.NS",
                "yahoo_ticker": f"{symbol}.NS",
                "company_name": f"{symbol} Ltd",
                "sector": (sectors or {}).get(symbol, "Metals"),
                "industry": "Test",
                "exchange": "NSE",
                "is_active": True,
            }
        )
    pd.DataFrame(rows).to_csv(root / "stocks.csv", index=False)
    return price_dir


def write_earnings(root: Path, rows: list[dict[str, object]]) -> Path:
    path = root / "earnings.csv"
    pd.DataFrame(rows).to_csv(path, index=False)
    return path


THREE = {"ALPHA": prices(120, 1), "BETA": prices(120, 2), "GAMMA": prices(120, 3)}


def test_feature_list_is_the_one_the_specs_use():
    # A reorder or a dropped name changes what every published spec means.
    assert len(FEATURE_COLUMNS) == len(set(FEATURE_COLUMNS))
    grouped = [name for group in FEATURE_GROUPS.values() for name in group]
    assert sorted(grouped) == sorted(FEATURE_COLUMNS)


def test_load_price_panel_reads_active_symbols_only(tmp_path: Path):
    root = tmp_path
    write_store(root, THREE)
    stocks = root / "stocks.csv"
    frame = pd.read_csv(stocks)
    frame.loc[frame["symbol"] == "BETA", "is_active"] = False
    frame.to_csv(stocks, index=False)
    panel = load_price_panel(root / "prices", stocks)
    assert set(panel["symbol"]) == {"ALPHA", "GAMMA"}
    assert panel["trading_date"].str.len().eq(10).all()


def test_load_price_panel_drops_symbols_with_too_short_history(tmp_path: Path):
    write_store(tmp_path, {"SHORT": prices(40, 4), "LONG": prices(120, 5)})
    panel = load_price_panel(tmp_path / "prices", tmp_path / "stocks.csv")
    assert set(panel["symbol"]) == {"LONG"}


def test_features_do_not_change_when_the_future_is_deleted(tmp_path: Path):
    write_store(tmp_path, THREE)
    full = build_panel(
        price_dir=tmp_path / "prices",
        stocks_file=tmp_path / "stocks.csv",
        earnings_file=tmp_path / "earnings.csv",
        horizons=(5, 20),
    )
    cut_at = sessions(120)[89]
    truncated = {
        symbol: closes[:90] for symbol, closes in THREE.items()
    }
    write_store(tmp_path / "past", truncated)
    past = build_panel(
        price_dir=tmp_path / "past" / "prices",
        stocks_file=tmp_path / "past" / "stocks.csv",
        earnings_file=tmp_path / "earnings.csv",
        horizons=(5, 20),
    )
    left = (
        full[full["trading_date"] == cut_at]
        .set_index("symbol")[FEATURE_COLUMNS]
        .sort_index()
        .astype(float)
    )
    right = (
        past[past["trading_date"] == cut_at]
        .set_index("symbol")[FEATURE_COLUMNS]
        .sort_index()
        .astype(float)
    )
    assert not left.empty
    pd.testing.assert_frame_equal(left, right)
    # The labels *must* differ, otherwise the comparison above proves nothing.
    assert full[full["trading_date"] == cut_at]["fwd_ret_5"].notna().all()
    assert past[past["trading_date"] == cut_at]["fwd_ret_5"].isna().all()


def test_returns_and_sma_are_backward_looking():
    closes = [100.0, 110.0, 105.0] + [120.0] * 30
    frame = pd.DataFrame(
        {
            "symbol": ["X"] * len(closes),
            "sector": ["Metals"] * len(closes),
            "trading_date": sessions(len(closes)),
            "open": closes,
            "high": [c * 1.01 for c in closes],
            "low": [c * 0.99 for c in closes],
            "close": closes,
            "volume": [1000.0] * len(closes),
        }
    )
    out = add_price_features(frame)
    assert out.loc[1, "ret_1"] == pytest.approx(10.0)
    assert out.loc[2, "ret_1"] == pytest.approx(-4.5454545, abs=1e-5)
    assert out.loc[2, "gap_1"] == pytest.approx(105.0 / 110.0 - 1, abs=1e-9)
    assert out.loc[0, "ret_5"] != out.loc[0, "ret_5"]  # NaN before the window fills
    assert out.loc[31, "dist_sma20"] == pytest.approx(
        (120.0 / np.mean(closes[12:32]) - 1) * 100, abs=1e-6
    )


def test_rsi_stays_in_range_and_macd_is_finite(tmp_path: Path):
    write_store(tmp_path, THREE)
    panel = load_price_panel(tmp_path / "prices", tmp_path / "stocks.csv")
    out = add_price_features(panel)
    filled = out.dropna(subset=["rsi_14", "macd_hist"])
    assert len(filled) > 0
    assert filled["rsi_14"].between(0, 100).all()
    assert np.isfinite(filled["macd_hist"].astype(float)).all()


def test_sector_momentum_is_cross_sectional_on_the_same_date():
    rows = []
    for index, (symbol, sector) in enumerate(
        (("UP", "Metals"), ("DOWN", "Metals"), ("ALONE", "IT"))
    ):
        closes = prices(80, 20 + index)
        if symbol == "DOWN":
            closes = list(reversed(closes))
        for date, close in zip(sessions(80), closes, strict=True):
            rows.append(
                {
                    "symbol": symbol, "sector": sector, "trading_date": date,
                    "open": close, "high": close * 1.01, "low": close * 0.99,
                    "close": close, "volume": 1000.0,
                }
            )
    out = add_price_features(pd.DataFrame(rows))
    same_day = out[out["trading_date"] == sessions(80)[-1]].set_index("symbol")
    metals = same_day[same_day["sector"] == "Metals"]
    for symbol in ("UP", "DOWN"):
        assert same_day.loc[symbol, "mom_sector_rel"] == pytest.approx(
            same_day.loc[symbol, "ret_20"] - metals["ret_20"].median(), abs=1e-9
        )
    # A symbol alone in its sector has no peer to be relative to.
    assert same_day.loc["ALONE", "mom_sector_rel"] == pytest.approx(0.0, abs=1e-9)
    # And it must not be measured against the other sector's median.
    assert same_day.loc["ALONE", "ret_20"] != pytest.approx(0.0)


def test_labels_are_forward_returns(tmp_path: Path):
    closes = prices(100, 11)
    write_store(tmp_path, {"X": closes})
    panel = add_labels(load_price_panel(tmp_path / "prices", tmp_path / "stocks.csv"), (5,))
    row = panel[panel["trading_date"] == sessions(100)[50]].iloc[0]
    assert row["fwd_ret_5"] == pytest.approx((closes[55] / closes[50] - 1) * 100, abs=1e-6)
    assert row["up_5"] == (1.0 if row["fwd_ret_5"] > 0 else 0.0)
    tail = panel.tail(5)
    assert tail["fwd_ret_5"].isna().all()  # no label exists yet for the last sessions
    assert tail["up_5"].isna().all()


def test_earnings_columns_exist_without_the_file(tmp_path: Path):
    write_store(tmp_path, {"X": prices(80, 12)})
    panel = add_earnings_features(
        load_price_panel(tmp_path / "prices", tmp_path / "stocks.csv"),
        tmp_path / "missing.csv",
    )
    for column in ("earn_days_since_report", "earn_last_surprise", "earn_surprise_ema"):
        assert panel[column].isna().all()
        # Numeric NaN, not pd.NA: a model turns the frame into a float matrix.
        assert panel[column].dtype.kind == "f"


def test_report_on_date_d_is_usable_from_session_d_plus_one(tmp_path: Path):
    closes = prices(90, 13)
    write_store(tmp_path, {"X": closes})
    dates = sessions(90)
    report = dates[60]
    write_earnings(tmp_path, [{"symbol": "X", "stock_id": 1, "report_date": report,
                               "eps_actual": 10.0, "surprise_pct": 4.0}])
    panel = add_earnings_features(
        load_price_panel(tmp_path / "prices", tmp_path / "stocks.csv"),
        tmp_path / "earnings.csv",
    )
    on_day = panel[panel["trading_date"] == report].iloc[0]
    after = panel[panel["trading_date"] == dates[61]].iloc[0]
    assert pd.isna(on_day["earn_last_surprise"])  # the close already knew otherwise
    assert after["earn_last_surprise"] == pytest.approx(4.0)
    assert after["earn_days_since_report"] == pytest.approx(1.0)


def test_earnings_surprise_ema_weighs_the_latest_report_heaviest(tmp_path: Path):
    closes = prices(90, 14)
    write_store(tmp_path, {"X": closes})
    dates = sessions(90)
    write_earnings(
        tmp_path,
        [
            {"symbol": "X", "report_date": dates[10], "eps_actual": 1.0, "surprise_pct": 0.0},
            {"symbol": "X", "report_date": dates[30], "eps_actual": 1.0, "surprise_pct": 10.0},
            {"symbol": "X", "report_date": dates[50], "eps_actual": 1.0, "surprise_pct": 20.0},
        ],
    )
    panel = add_earnings_features(
        load_price_panel(tmp_path / "prices", tmp_path / "stocks.csv"),
        tmp_path / "earnings.csv",
    )
    row = panel[panel["trading_date"] == dates[52]].iloc[0]
    assert row["earn_last_surprise"] == pytest.approx(20.0)
    # Newest report carries the biggest weight (0.5), the oldest 0.2.
    assert row["earn_surprise_ema"] == pytest.approx(0.2 * 0 + 0.3 * 10 + 0.5 * 20)
    # A future report cannot be known yet: at session 40 the 50-day report is invisible.
    earlier = panel[panel["trading_date"] == dates[40]].iloc[0]
    assert earlier["earn_last_surprise"] == pytest.approx(10.0)
    assert earlier["earn_surprise_ema"] == pytest.approx((0.3 * 0 + 0.5 * 10) / 0.8)


def test_earnings_for_one_symbol_never_leaks_into_another(tmp_path: Path):
    write_store(tmp_path, {"X": prices(90, 15), "Y": prices(90, 16)})
    dates = sessions(90)
    write_earnings(tmp_path, [{"symbol": "X", "report_date": dates[20], "eps_actual": 1.0,
                               "surprise_pct": 9.0}])
    panel = add_earnings_features(
        load_price_panel(tmp_path / "prices", tmp_path / "stocks.csv"),
        tmp_path / "earnings.csv",
    )
    row = panel[(panel["symbol"] == "Y") & (panel["trading_date"] == dates[40])].iloc[0]
    assert pd.isna(row["earn_last_surprise"])


def test_feature_frame_drops_incomplete_rows_and_rejects_unknown_names():
    frame = pd.DataFrame({"a": [1.0, np.nan, 3.0], "b": [1.0, 2.0, 3.0]})
    assert len(feature_frame(frame, ["a", "b"])) == 2
    assert len(feature_frame(frame, [])) == 3  # constant baseline needs no features
    with pytest.raises(ValueError, match="no feature column"):
        feature_frame(frame, ["ghost"])


def test_latest_complete_rows_is_one_row_per_symbol():
    frame = pd.DataFrame(
        {
            "symbol": ["A", "A", "B", "B", "B"],
            "trading_date": ["2025-01-02", "2025-01-03", "2025-01-02", "2025-01-03",
                             "2025-01-04"],
            "f": [1.0, 2.0, 3.0, np.nan, 4.0],
        }
    )
    out = latest_complete_rows(frame, ["f"])
    assert out.set_index("symbol")["trading_date"].to_dict() == {
        "A": "2025-01-03", "B": "2025-01-04",
    }


def test_panel_summary_describes_the_window(tmp_path: Path):
    write_store(tmp_path, {"X": prices(90, 17)})
    panel = build_panel(
        price_dir=tmp_path / "prices",
        stocks_file=tmp_path / "stocks.csv",
        earnings_file=tmp_path / "earnings.csv",
        horizons=(5,),
    )
    summary = panel_summary(panel)
    assert summary["symbols"] == 1
    assert summary["sessions"] == 90
    assert summary["first_date"] == sessions(90)[0]
    assert summary["last_date"] == sessions(90)[-1]
    assert panel_summary(pd.DataFrame())["rows"] == 0
