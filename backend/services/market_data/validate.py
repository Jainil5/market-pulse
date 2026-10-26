"""OHLCV row-level validation.

Bad provider rows (negative prices, impossible OHLC relationships, future
dates) are dropped before persisting so charts and downstream features never
see garbage.
"""
from __future__ import annotations

from datetime import date

import pandas as pd

REQUIRED_COLUMNS = ["trading_date", "open", "high", "low", "close", "volume"]


def validate_ohlcv(df: pd.DataFrame, today: date | None = None) -> pd.DataFrame:
    """Return only rows that pass sanity checks.

    Checks: required columns present; OHLC values positive; ``high >= low``;
    ``high >= max(open, close)``; ``low <= min(open, close)``; volume >= 0;
    trading date not in the future.
    """
    missing = [c for c in REQUIRED_COLUMNS if c not in df.columns]
    if missing:
        raise ValueError(f"OHLCV frame missing required columns: {missing}")

    if df.empty:
        return df.copy()

    today = today or date.today()
    out = df.copy()
    dates = pd.to_datetime(out["trading_date"])
    numeric = {c: pd.to_numeric(out[c], errors="coerce") for c in REQUIRED_COLUMNS[1:]}

    positive = pd.Series(True, index=out.index)
    for name in ("open", "high", "low", "close"):
        positive &= numeric[name].notna() & (numeric[name] > 0)
    # Volume may legitimately be 0 (circuit-broken/suspended sessions).
    positive &= numeric["volume"].notna() & (numeric["volume"] >= 0)

    ohlc_sane = (
        (numeric["high"] >= numeric["low"])
        & (numeric["high"] >= numeric["open"].where(numeric["open"] > 0, 0))
        & (numeric["high"] >= numeric["close"].where(numeric["close"] > 0, 0))
        & (numeric["low"] <= numeric["open"].where(numeric["open"] > 0, float("inf")))
        & (numeric["low"] <= numeric["close"].where(numeric["close"] > 0, float("inf")))
    )

    not_future = dates.dt.date <= today

    valid = positive & ohlc_sane & not_future
    return out[valid].copy()


def count_dropped(original: pd.DataFrame, validated: pd.DataFrame) -> int:
    return len(original) - len(validated)
