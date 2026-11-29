"""Tests for the fundamentals/earnings ingestion — no network, no Yahoo calls.

``fetch_symbol`` is the only function that touches yfinance, and every test here
replaces it, so the suite proves the coercion, merging and reporting around the
provider call rather than the provider itself.
"""
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pandas as pd
import pytest

from services.market_data import fetch_fundamentals as ff
from services.market_data.status import scan_fundamentals

STOCKS = [
    {"stock_id": 1, "symbol": "ONE", "company_name": "One Ltd.", "yahoo_ticker": "ONE.NS"},
    {"stock_id": 2, "symbol": "TWO", "company_name": "Two Ltd.", "yahoo_ticker": "TWO.NS"},
    {"stock_id": 3, "symbol": "THREE", "company_name": "Three Ltd.", "yahoo_ticker": None},
]


def calendar(rows: list[tuple[str, float | None, float | None, float | None]]) -> pd.DataFrame:
    """A stand-in for ``Ticker.earnings_dates`` (index = report date)."""
    index = pd.to_datetime([row[0] for row in rows])
    return pd.DataFrame(
        {
            "EPS Estimate": [row[1] for row in rows],
            "Reported EPS": [row[2] for row in rows],
            "Surprise(%)": [row[3] for row in rows],
        },
        index=index,
    )


def test_num_rejects_nan_bools_and_garbage():
    assert ff._num(22.5) == 22.5
    assert ff._num("1.5e3") == 1500.0
    assert ff._num(float("nan")) is None
    assert ff._num(True) is None
    assert ff._num("n/a") is None
    assert ff._num(None) is None


def test_date_accepts_the_shapes_yahoo_hands_back():
    epoch = datetime(2026, 10, 30, tzinfo=UTC).timestamp()
    assert ff._date(epoch) == "2026-10-30"
    assert ff._date(datetime(2026, 10, 30, tzinfo=UTC)) == "2026-10-30"
    assert ff._date("2026-01-05T00:00:00Z") == "2026-01-05"
    assert ff._date(None) is None
    assert ff._date(float("nan")) is None


def test_earnings_rows_normalises_and_sorts_newest_first():
    frame = calendar(
        [
            ("2026-01-05", 40.1, 38.9, -2.99),
            ("2026-10-30", 42.0, None, None),  # upcoming: no actual yet
            ("2025-07-01", 30.0, 33.0, None),  # surprise missing -> computed
        ]
    )
    rows = ff.earnings_rows(STOCKS[0], frame)
    assert [row["report_date"] for row in rows] == ["2026-10-30", "2026-01-05", "2025-07-01"]
    assert rows[0]["eps_actual"] is None
    assert rows[1]["surprise_pct"] == -2.99
    assert rows[2]["surprise_pct"] == 10.0  # (33 - 30) / 30
    assert all(row["symbol"] == "ONE" and row["stock_id"] == 1 for row in rows)
    assert all(row["source"] == "yfinance" for row in rows)


def test_earnings_rows_handles_missing_calendar():
    assert ff.earnings_rows(STOCKS[0], None) == []
    assert ff.earnings_rows(STOCKS[0], pd.DataFrame()) == []


def test_snapshot_row_folds_last_and_next_report_and_keeps_gaps_none():
    today = datetime.now(UTC).date()
    recent = (today - timedelta(days=20)).isoformat()
    ahead = (today + timedelta(days=25)).isoformat()
    earnings = [
        {"report_date": recent, "eps_estimate": 40.0, "eps_actual": 44.0, "surprise_pct": 10.0},
        {"report_date": ahead, "eps_estimate": 46.0, "eps_actual": None, "surprise_pct": None},
        {
            "report_date": "2024-01-01", "eps_estimate": 20.0, "eps_actual": 19.0,
            "surprise_pct": -5.0,
        },
    ]
    row = ff.snapshot_row(STOCKS[0], {"marketCap": 1000, "trailingPE": 20}, earnings)
    assert row["last_report_date"] == recent
    assert row["next_report_date"] == ahead
    assert row["next_eps_estimate"] == 46.0
    assert row["market_cap"] == 1000
    # Fields Yahoo did not return stay empty cells, never zero.
    assert row["return_on_equity"] is None
    assert row["forward_pe"] is None
    assert list(row) == ff.FUNDAMENTALS_COLUMNS


def test_snapshot_row_without_earnings_has_no_report_dates():
    row = ff.snapshot_row(STOCKS[2], {"currentPrice": 10}, [])
    assert row["last_report_date"] is None
    assert row["next_report_date"] is None
    assert row["current_price"] == 10


def test_update_fundamentals_writes_both_files_and_survives_one_failure(tmp_path, monkeypatch):
    calls = []

    def spy(stock):
        calls.append(stock["symbol"])
        return _fake_fetch(stock)

    monkeypatch.setattr(ff, "fetch_symbol", spy)
    fundamentals = tmp_path / "fundamentals.csv"
    earnings = tmp_path / "earnings.csv"

    summary = ff.update_fundamentals(
        STOCKS, fundamentals_file=fundamentals, earnings_file=earnings, sleep=0, attempts=1
    )
    assert summary["updated"] == 2
    assert summary["failed"] == 1
    assert "THREE" in summary["errors"]  # Yahoo-side gap, not a crash
    assert summary["fundamentals_rows"] == 2
    assert summary["earnings_rows"] == 4  # two reports per successful symbol

    snap = pd.read_csv(fundamentals)
    assert list(snap["symbol"]) == ["ONE", "TWO"]
    assert snap["market_cap"].tolist() == [1000.0, 2000.0]
    history = pd.read_csv(earnings)
    assert history["report_date"].nunique() == 2
    assert set(history["symbol"]) == {"ONE", "TWO"}
    assert calls == ["ONE", "TWO", "THREE"]


def test_update_fundamentals_keeps_previous_symbols_on_partial_rerun(tmp_path, monkeypatch):
    monkeypatch.setattr(ff, "fetch_symbol", _fake_fetch)
    fundamentals = tmp_path / "fundamentals.csv"
    earnings = tmp_path / "earnings.csv"
    ff.update_fundamentals(
        STOCKS[:2], fundamentals_file=fundamentals, earnings_file=earnings, sleep=0, attempts=1
    )

    # Second run touches ONE only: TWO's rows must survive untouched.
    monkeypatch.setattr(ff, "fetch_symbol", lambda stock: (_changed(stock), _calendar_for(stock)))
    summary = ff.update_fundamentals(
        [STOCKS[0]], fundamentals_file=fundamentals, earnings_file=earnings, sleep=0, attempts=1
    )
    snap = pd.read_csv(fundamentals)
    assert list(snap["symbol"]) == ["ONE", "TWO"]
    assert snap.loc[snap["symbol"] == "ONE", "market_cap"].item() == 9999
    assert summary["fundamentals_rows"] == 2

    history = pd.read_csv(earnings)
    # The refreshed report date is updated, not duplicated.
    one = history[history["symbol"] == "ONE"]
    assert len(one) == one["report_date"].nunique()


def test_update_fundamentals_reports_existing_store_when_nothing_fetched(tmp_path, monkeypatch):
    monkeypatch.setattr(ff, "fetch_symbol", _fake_fetch)
    fundamentals = tmp_path / "fundamentals.csv"
    earnings = tmp_path / "earnings.csv"
    ff.update_fundamentals(
        STOCKS[:2], fundamentals_file=fundamentals, earnings_file=earnings, sleep=0, attempts=1
    )
    summary = ff.update_fundamentals(
        [], fundamentals_file=fundamentals, earnings_file=earnings, sleep=0
    )
    assert summary["updated"] == 0
    assert summary["fundamentals_rows"] == 2  # store is still what the UI sees


def _fake_fetch(stock: dict) -> tuple[dict, list[dict]]:
    if stock["symbol"] == "THREE":
        raise ValueError("360THREE.NS returned no usable fundamentals")
    cap = 1000 if stock["symbol"] == "ONE" else 2000
    info = {"marketCap": cap, "currentPrice": 100, "trailingPE": 20, "returnOnEquity": 0.08}
    return ff.snapshot_row(stock, info, _calendar_for(stock)), _calendar_for(stock)


def _changed(stock: dict) -> dict:
    row = _fake_fetch(stock)[0]
    row["market_cap"] = 9999
    return row


def _calendar_for(stock: dict) -> list[dict]:
    return ff.earnings_rows(
        stock,
        calendar([("2026-01-05", 40.0, 44.0, 10.0), ("2025-10-30", 38.0, 37.0, -2.63)]),
    )


def _snapshot_row(symbol, stock_id, fetched_at, **overrides):
    row = {column: None for column in ff.FUNDAMENTALS_COLUMNS}
    row.update(symbol=symbol, stock_id=stock_id,
               fetched_at=fetched_at.isoformat(timespec="seconds"))
    row.update(overrides)
    return row


def test_scan_fundamentals_counts_coverage_fields_and_earnings(tmp_path):
    fresh = datetime.now(UTC) - timedelta(days=1)
    stale = datetime.now(UTC) - timedelta(days=90)
    fundamentals = tmp_path / "fundamentals.csv"
    pd.DataFrame(
        [
            _snapshot_row("ONE", 1, fresh, market_cap=1e12, trailing_pe=22.5,
                          next_report_date="2027-01-15"),
            _snapshot_row("TWO", 2, stale, market_cap=2e11),
        ]
    ).to_csv(fundamentals, index=False)
    earnings = tmp_path / "earnings.csv"
    pd.DataFrame(
        [
            {"symbol": "ONE", "report_date": "2026-01-05", "eps_estimate": 40, "eps_actual": 44},
            {"symbol": "ONE", "report_date": "2027-01-15", "eps_estimate": 46, "eps_actual": None},
        ]
    ).to_csv(earnings, index=False)

    stocks = {"active": 4, "symbols": ["ONE", "TWO", "THREE", "FOUR"]}
    report = scan_fundamentals(fundamentals, earnings, stocks)
    assert report["rows"] == 2
    assert report["coverage_pct"] == 50.0
    assert report["fields"]["market_cap"] == 2
    assert report["fields"]["next_report_date"] == 1
    assert report["stale"] == 1  # the 90-day-old row
    assert report["earnings_rows"] == 2
    assert report["last_report"] == "2026-01-05"
    assert report["next_report"] == "2027-01-15"


def test_scan_fundamentals_without_a_store(tmp_path):
    report = scan_fundamentals(tmp_path / "nope.csv", tmp_path / "also-nope.csv", {"active": 3})
    assert report["rows"] == 0
    assert report["coverage_pct"] == 0.0
    assert report["fields"]["market_cap"] == 0


def write_master(path: Path) -> None:
    pd.DataFrame(
        [
            {"stock_id": 1, "symbol": "ONE", "company_name": "One Ltd.", "yahoo_ticker": "ONE.NS",
             "is_active": True},
            {"stock_id": 2, "symbol": "TWO", "company_name": "Two Ltd.", "yahoo_ticker": "TWO.NS",
             "is_active": True},
            {"stock_id": 3, "symbol": "THREE", "company_name": "Three Ltd.",
             "yahoo_ticker": "THREE.NS", "is_active": True},
            {"stock_id": 4, "symbol": "GONE", "company_name": "Gone Ltd.",
             "yahoo_ticker": "GONE.NS", "is_active": False},
        ]
    ).to_csv(path, index=False)


@pytest.fixture
def job_env(tmp_path, monkeypatch):
    """jobs.update_fundamentals pointed at a temp store with a stubbed provider."""
    from jobs import update_fundamentals as job

    write_master(tmp_path / "stocks.csv")
    monkeypatch.setattr(job, "STOCKS_FILE", tmp_path / "stocks.csv")
    monkeypatch.setattr(job, "FUNDAMENTALS_FILE", tmp_path / "fundamentals.csv")
    monkeypatch.setattr(job, "EARNINGS_FILE", tmp_path / "earnings.csv")
    monkeypatch.setattr(job, "PRICE_DIR", tmp_path / "prices")
    monkeypatch.setattr(job, "NEWS_FILE", tmp_path / "news" / "articles.csv")
    monkeypatch.setattr(ff, "fetch_symbol", _fake_fetch)
    return job, tmp_path


def test_job_writes_store_and_skips_inactive_symbols(job_env):
    job, root = job_env
    assert job.main(["--interval", "0", "--no-status"]) == 0

    snap = pd.read_csv(root / "fundamentals.csv")
    # THREE fails the provider check, GONE is inactive: only ONE and TWO land.
    assert list(snap["symbol"]) == ["ONE", "TWO"]
    assert (root / "earnings.csv").exists()


def test_job_restricts_to_requested_symbols(job_env):
    job, root = job_env
    assert job.main(["--interval", "0", "--no-status", "--symbols", "ONE"]) == 0
    assert list(pd.read_csv(root / "fundamentals.csv")["symbol"]) == ["ONE"]


def test_job_fail_on_error_reports_a_partial_run(job_env):
    job, _ = job_env
    assert job.main(["--interval", "0", "--no-status", "--symbols", "ONE,THREE"]) == 0
    assert job.main(
        ["--interval", "0", "--no-status", "--fail-on-error", "--symbols", "THREE"]
    ) == 1


def test_job_refuses_an_unknown_symbol(job_env):
    job, _ = job_env
    assert job.main(["--no-status", "--symbols", "NOTLISTED"]) == 1


def test_job_writes_the_status_report(job_env, monkeypatch):
    job, root = job_env
    monkeypatch.setattr(job, "update_status", lambda runs, **kwargs: captured.append(runs) or {})
    captured: list = []
    assert job.main(["--interval", "0", "--symbols", "ONE"]) == 0
    run = captured[0]["update_fundamentals"]
    assert run["ok"] is True
    assert run["summary"]["fundamentals_rows"] == 1


def test_load_master_errors_clearly_without_a_store(tmp_path):
    from services.market_data.fetch_stocks import load_master

    with pytest.raises(FileNotFoundError, match="update_market_data"):
        load_master(tmp_path / "missing.csv")
