"""Tests for stock-master download/merge logic (no network)."""
import pandas as pd
import pytest

from services.market_data import fetch_stocks
from services.market_data.fetch_stocks import (
    clean_name,
    merge_stock_master,
    normalize_universe,
    update_stock_master,
)


def universe_df(symbols: list[str]) -> pd.DataFrame:
    raw = pd.DataFrame(
        {
            "Series": ["NIFTY 200"] * len(symbols),
            "CODE": symbols,
            "Symbol": symbols,
            "Company Name": [f"{s} Ltd" for s in symbols],
            "Industry": ["Financial Services"] * len(symbols),
        }
    )
    return normalize_universe(raw)


def test_normalize_universe_maps_columns():
    df = universe_df(["RELIANCE", "TCS"])
    assert list(df["ticker"]) == ["RELIANCE.NS", "TCS.NS"]
    assert list(df["yahoo_ticker"]) == ["RELIANCE.NS", "TCS.NS"]
    assert set(df["exchange"]) == {"NSE"}
    assert list(df["sector"]) == ["Financial Services", "Financial Services"]


def test_normalize_universe_rejects_bad_csv():
    with pytest.raises(ValueError, match="missing expected columns"):
        normalize_universe(pd.DataFrame({"foo": [1]}))


def test_first_merge_assigns_sequential_ids():
    out = merge_stock_master(None, universe_df(["A", "B", "C"]))
    assert list(out["stock_id"]) == [1, 2, 3]
    assert out["is_active"].all()


def test_existing_symbols_keep_ids_and_refresh_metadata():
    existing = merge_stock_master(None, universe_df(["A", "B"]))
    changed = universe_df(["A", "B"])
    changed.loc[changed["symbol"] == "A", "company_name"] = "A Renamed Ltd"

    out = merge_stock_master(existing, changed)
    row_a = out[out["symbol"] == "A"].iloc[0]
    assert row_a["stock_id"] == existing[existing["symbol"] == "A"].iloc[0]["stock_id"]
    assert row_a["company_name"] == "A Renamed Ltd"


def test_removed_symbol_deactivated_and_returning_symbol_reuses_id():
    original = merge_stock_master(None, universe_df(["A", "B", "C"]))

    after_removal = merge_stock_master(original, universe_df(["A", "C"]))
    dropped = after_removal[after_removal["symbol"] == "B"].iloc[0]
    assert not bool(dropped["is_active"])  # row kept, flagged inactive
    assert len(after_removal) == 3

    # B returns: it must reuse its old id, not get a new one.
    returned = merge_stock_master(after_removal, universe_df(["A", "B", "C"]))
    old_id = original[original["symbol"] == "B"].iloc[0]["stock_id"]
    new_id = returned[returned["symbol"] == "B"].iloc[0]["stock_id"]
    assert new_id == old_id
    assert bool(returned[returned["symbol"] == "B"].iloc[0]["is_active"])


def test_new_symbols_get_ids_after_max():
    existing = merge_stock_master(None, universe_df(["A", "B"]))
    out = merge_stock_master(existing, universe_df(["A", "B", "C", "D"]))
    ids = dict(zip(out["symbol"], out["stock_id"], strict=True))
    assert ids["C"] > 2 and ids["D"] > 2
    assert len(out) == 4


def test_clean_name():
    assert clean_name("Reliance Industries Ltd.") == "Reliance_Industries_Ltd_"


def test_update_stock_master_writes_file(tmp_path, monkeypatch):
    monkeypatch.setattr(
        fetch_stocks, "download_universe", lambda universe="nifty200": universe_df(["A", "B"])
    )
    stocks_file = tmp_path / "stocks.csv"

    out = update_stock_master(stocks_file=stocks_file)
    assert stocks_file.exists()
    assert len(pd.read_csv(stocks_file)) == len(out) == 2

    # Second run is idempotent: same ids, no duplicates.
    out2 = update_stock_master(stocks_file=stocks_file)
    assert list(out2["stock_id"]) == list(out["stock_id"])
