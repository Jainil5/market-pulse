"""Tests for the incremental price pipeline (yfinance fully mocked)."""
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pandas as pd
import pytest

from services.market_data import fetch_prices
from services.market_data.fetch_prices import normalize_history, update_price_file, with_retries

IST = ZoneInfo("Asia/Kolkata")
TODAY = date(2026, 10, 26)

ROW = pd.Series(
    {
        "stock_id": 7,
        "company_name": "Test Stock",
        "yahoo_ticker": "TEST.NS",
    }
)


def yf_history(days: list[date], close: float = 100.0) -> pd.DataFrame:
    """Fake yfinance daily frame: tz-aware IST index, Open/High/Low/Close/Volume."""
    idx = pd.DatetimeIndex([datetime(d.year, d.month, d.day, 9, 30, tzinfo=IST) for d in days])
    return pd.DataFrame(
        {
            "Open": close,
            "High": close * 1.05,
            "Low": close * 0.95,
            "Close": close * 1.01,
            "Volume": 1000,
        },
        index=idx,
    )


@pytest.fixture
def fake_fetch(monkeypatch):
    """Patch fetch_history; tests set .queue to a list of frames to return in order."""
    calls: list = []
    queue: list = []

    def _fetch(yahoo_ticker, start=None):
        calls.append(start)
        return queue.pop(0) if queue else pd.DataFrame()

    monkeypatch.setattr(fetch_prices, "fetch_history", _fetch)
    fake_fetch.calls = calls  # type: ignore[attr-defined]
    fake_fetch.queue = queue  # type: ignore[attr-defined]
    return fake_fetch


def make_row(tmp_path):
    return ROW, tmp_path / "prices"


def test_backfill_on_first_run(tmp_path, fake_fetch):
    row, price_dir = make_row(tmp_path)
    days = [TODAY - timedelta(days=2), TODAY - timedelta(days=1)]
    fake_fetch.queue.append(yf_history(days))

    result = update_price_file(row, price_dir=price_dir, today=TODAY)
    assert result == "updated"
    assert fake_fetch.calls == [None]  # full backfill requested
    out = pd.read_csv(next(price_dir.glob("*.csv")))
    assert list(out["trading_date"].astype(str)) == [str(d) for d in days]
    assert set(out["stock_id"]) == {7}


def test_incremental_fetch_starts_after_last_date(tmp_path, fake_fetch):
    row, price_dir = make_row(tmp_path)
    fake_fetch.queue.append(yf_history([TODAY - timedelta(days=5)]))
    update_price_file(row, price_dir=price_dir, today=TODAY - timedelta(days=4))

    fake_fetch.queue.append(yf_history([TODAY - timedelta(days=3)], close=200))
    result = update_price_file(row, price_dir=price_dir, today=TODAY - timedelta(days=3))
    assert result == "updated"
    assert fake_fetch.calls[-1] == TODAY - timedelta(days=4)  # start = last_date + 1

    out = pd.read_csv(next(price_dir.glob("*.csv")))
    assert len(out) == 2


def test_skips_when_already_current(tmp_path, fake_fetch):
    row, price_dir = make_row(tmp_path)
    fake_fetch.queue.append(yf_history([TODAY]))
    update_price_file(row, price_dir=price_dir, today=TODAY)

    result = update_price_file(row, price_dir=price_dir, today=TODAY)
    assert result == "skipped"


def test_duplicate_dates_keep_last_and_invalid_rows_dropped(tmp_path, fake_fetch):
    row, price_dir = make_row(tmp_path)
    day = TODAY - timedelta(days=1)
    dup = pd.concat(
        [yf_history([day], close=100), yf_history([day], close=150)],
        axis=0,
    )  # keep the DatetimeIndex so both rows map to the same trading date
    dup.iloc[1, dup.columns.get_loc("Volume")] = 1500
    bad = yf_history([TODAY - timedelta(days=2)], close=100)
    bad["Open"] = -999.0  # invalid after normalize
    fake_fetch.queue.append(pd.concat([dup, bad]))

    update_price_file(row, price_dir=price_dir, today=TODAY)
    out = pd.read_csv(next(price_dir.glob("*.csv")))
    assert len(out) == 1  # bad row dropped
    assert out.iloc[0]["volume"] == 1500  # keep="last" won the dedup


def test_empty_history_skips(tmp_path, fake_fetch):
    row, price_dir = make_row(tmp_path)
    fake_fetch.queue.append(pd.DataFrame())
    assert update_price_file(row, price_dir=price_dir, today=TODAY) == "skipped"


def test_normalize_history_empty():
    out = normalize_history(pd.DataFrame(), stock_id=1)
    assert out.empty
    assert list(out.columns) == [
        "trading_date", "open", "high", "low", "close", "volume", "stock_id",
    ]


def test_with_retries_succeeds_eventually(monkeypatch):
    monkeypatch.setattr(fetch_prices.time, "sleep", lambda _s: None)
    attempts = {"n": 0}

    def flaky():
        attempts["n"] += 1
        if attempts["n"] < 3:
            raise RuntimeError("transient")
        return "ok"

    assert with_retries(flaky, attempts=3, base_delay=0) == "ok"


def test_with_retries_raises_after_exhausting(monkeypatch):
    monkeypatch.setattr(fetch_prices.time, "sleep", lambda _s: None)

    def always_fails():
        raise RuntimeError("down")

    with pytest.raises(RuntimeError):
        with_retries(always_fails, attempts=2, base_delay=0)
