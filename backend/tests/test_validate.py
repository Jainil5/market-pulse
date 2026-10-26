"""Tests for OHLCV validation rules."""
from datetime import date, timedelta

import pandas as pd
import pytest

from services.market_data.validate import count_dropped, validate_ohlcv

TODAY = date(2026, 10, 26)


def frame(rows: list[dict]) -> pd.DataFrame:
    base = {
        "trading_date": TODAY, "open": 100, "high": 110,
        "low": 90, "close": 105, "volume": 1000,
    }
    return pd.DataFrame([{**base, **r} for r in rows])


def test_valid_rows_pass():
    df = frame([{}, {}, {}])
    assert len(validate_ohlcv(df, today=TODAY)) == 3


def test_empty_frame_passes():
    df = pd.DataFrame(columns=["trading_date", "open", "high", "low", "close", "volume"])
    assert validate_ohlcv(df, today=TODAY).empty


def test_missing_columns_raise():
    with pytest.raises(ValueError, match="missing required columns"):
        validate_ohlcv(pd.DataFrame({"open": [1]}), today=TODAY)


@pytest.mark.parametrize(
    "bad_row",
    [
        {"open": -5},                       # negative price
        {"close": 0},                       # zero price
        {"high": 80, "low": 95},            # high < low
        {"high": 100},                      # high below close (close=105)
        {"low": 106},                       # low above open and close
        {"volume": -1},                     # negative volume
        {"trading_date": TODAY + timedelta(days=3)},  # future date
    ],
)
def test_bad_rows_dropped(bad_row):
    df = frame([bad_row])
    assert validate_ohlcv(df, today=TODAY).empty


def test_high_equal_close_is_valid():
    df = frame([{"high": 105}])  # close is 105; high == close is legitimate
    assert len(validate_ohlcv(df, today=TODAY)) == 1


def test_zero_volume_allowed():
    df = frame([{"volume": 0}])
    assert len(validate_ohlcv(df, today=TODAY)) == 1


def test_nan_price_dropped():
    df = frame([{"close": None}])
    assert validate_ohlcv(df, today=TODAY).empty


def test_count_dropped():
    df = frame([{}, {"open": -1}])
    out = validate_ohlcv(df, today=TODAY)
    assert count_dropped(df, out) == 1
