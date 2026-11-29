"""Tests for the status/freshness report — filesystem only, no network."""
from datetime import UTC, datetime

import pandas as pd
import pytest

from services.market_data.status import (
    build_status,
    freshness_problems,
    read_status,
    update_status,
)

STOCKS = [
    {
        "stock_id": 1, "symbol": "ONE", "company_name": "One Ltd.",
        "sector": "Metals", "is_active": True,
    },
    {
        "stock_id": 2, "symbol": "TWO", "company_name": "Two Ltd.",
        "sector": "Metals", "is_active": True,
    },
    {
        "stock_id": 3, "symbol": "THREE", "company_name": "Three Ltd.",
        "sector": "IT", "is_active": True,
    },
    {
        "stock_id": 4,
        "symbol": "GONE",
        "company_name": "Gone Ltd.",
        "sector": "IT",
        "is_active": False,  # delisted: never counted as coverage
    },
]

NEWS = [
    {
        "canonical_hash": "a",
        "source_id": "google_news",
        "published_at": "2026-11-27T10:00:00+00:00",
        "fetched_at": "2026-11-27T11:00:00+00:00",
        "symbols": "ONE|TWO",
        "mapping_method": "symbol_token",
    },
    {
        "canonical_hash": "b",
        "source_id": "bse_corporate",
        "published_at": "2026-11-26T09:00:00+00:00",
        "fetched_at": "2026-11-26T09:30:00+00:00",
        "symbols": "",
        "mapping_method": "none",
    },
    {
        "canonical_hash": "c",
        "source_id": "google_news",
        "published_at": "2026-11-25T09:00:00+00:00",
        "fetched_at": "2026-11-27T12:00:00+00:00",
        "symbols": "ONE",
        "mapping_method": "name_alias",
    },
]


@pytest.fixture
def store(tmp_path):
    """A miniature data/ directory; tests mutate it before calling build_status()."""
    data = tmp_path / "data"
    (data / "prices").mkdir(parents=True)
    (data / "news").mkdir()
    pd.DataFrame(STOCKS).to_csv(data / "stocks.csv", index=False)

    def price(stock_id: int, symbol: str, days: list[str]) -> None:
        pd.DataFrame(
            {
                "trading_date": days,
                "open": 100.0,
                "high": 101.0,
                "low": 99.0,
                "close": 100.5,
                "volume": 1000,
                "stock_id": stock_id,
            }
        ).to_csv(data / "prices" / f"{stock_id}_{symbol}.csv", index=False)

    price(1, "One_Ltd", ["2026-11-25", "2026-11-26", "2026-11-27"])
    price(2, "Two_Ltd", ["2026-11-25", "2026-11-26"])  # one session behind
    pd.DataFrame(NEWS).to_csv(data / "news" / "articles.csv", index=False)
    return {
        "dir": data,
        "stocks": data / "stocks.csv",
        "prices": data / "prices",
        "news": data / "news" / "articles.csv",
        "status": data / "status.json",
        "price": price,
    }


def scanned(store):
    return build_status(
        stocks_file=store["stocks"], price_dir=store["prices"], news_file=store["news"]
    )


def test_report_counts_universe_and_sessions(store):
    status = scanned(store)

    assert status["version"] == 1
    assert status["stocks"]["active"] == 3  # the inactive row is excluded
    assert status["stocks"]["sectors"] == 2

    prices = status["prices"]
    assert prices["files"] == 2
    assert prices["symbols"] == 2
    assert prices["last_session"] == "2026-11-27"
    assert prices["sessions"] == {"2026-11-27": 1, "2026-11-26": 1}
    assert prices["behind"] == [{"symbol": "TWO", "last": "2026-11-26"}]
    assert prices["missing"] == ["THREE"]
    # 2 of 3 active symbols priced
    assert prices["coverage_pct"] == pytest.approx(66.7)


def test_price_row_count_and_newest_news_dates(store):
    status = scanned(store)
    assert status["prices"]["rows"] == 5  # 3 + 2 data rows

    news = status["news"]
    assert news["rows"] == 3
    assert news["mapped"] == 2
    assert news["unmapped"] == 1
    assert news["symbols"] == 2  # ONE, TWO
    assert news["newest_published"].startswith("2026-11-27")
    # newest ingest is the row fetched last, not the newest story
    assert news["newest_ingested"].startswith("2026-11-27T12")
    assert {"source": "google_news", "rows": 2} in news["sources"]


def test_missing_files_degrade_to_zero_coverage(tmp_path):
    status = build_status(
        stocks_file=tmp_path / "stocks.csv",
        price_dir=tmp_path / "prices",
        news_file=tmp_path / "news" / "articles.csv",
    )
    assert status["stocks"]["active"] == 0
    assert status["prices"]["coverage_pct"] == 0.0
    assert status["news"]["rows"] == 0
    assert freshness_problems(status) == ["stock master is empty or missing"]


def test_empty_price_dir_reports_every_symbol_missing(store):
    for path in store["prices"].glob("*.csv"):
        path.unlink()
    prices = scanned(store)["prices"]
    assert prices["files"] == 0
    assert prices["last_session"] is None
    assert prices["missing_count"] == 3
    assert set(prices["missing"]) == {"ONE", "TWO", "THREE"}


def test_healthy_store_has_no_problems(store):
    store["price"](3, "Three_Ltd", ["2026-11-27"])
    status = scanned(store)
    assert status["prices"]["coverage_pct"] == 100.0
    assert freshness_problems(status, max_news_age_hours=24 * 400) == []


def test_freshness_problems_list_coverage_and_staleness(store):
    status = scanned(store)
    problems = freshness_problems(
        status, max_news_age_hours=24, now=datetime(2026, 11, 29, tzinfo=UTC)
    )

    assert any("coverage 66.7%" in problem for problem in problems)
    assert any("THREE" in problem for problem in problems)
    assert any("news is 36.0h old" in problem for problem in problems)


def test_update_status_writes_and_merges_run_history(store):
    first = update_status(
        {
            "update_market_data": {
                "ok": True, "seconds": 12.5, "summary": {"updated": 2, "failed": 0}
            }
        },
        path=store["status"],
        stocks_file=store["stocks"],
        price_dir=store["prices"],
        news_file=store["news"],
    )
    assert store["status"].exists()
    assert first["jobs"]["update_market_data"]["summary"]["updated"] == 2
    assert first["run_log"][-1]["job"] == "update_market_data"

    second = update_status(
        {"update_news": {"ok": False, "seconds": 3, "summary": {"failed": ["boom", "bang"]}}},
        path=store["status"],
        stocks_file=store["stocks"],
        price_dir=store["prices"],
        news_file=store["news"],
    )
    # the earlier job's entry survives, and a failed run is recorded as failed
    assert set(second["jobs"]) == {"update_market_data", "update_news"}
    assert second["jobs"]["update_news"]["ok"] is False
    assert second["run_log"][-1]["summary"] == {
        "failed": 2, "failed_examples": ["boom", "bang"]
    }
    assert len(second["run_log"]) == 2
    assert read_status(store["status"])["news"]["rows"] == 3


def test_run_log_is_capped(store):
    for index in range(30):
        update_status(
            {"update_news": {"ok": True, "seconds": 1, "summary": {"rows": index}}},
            path=store["status"],
            stocks_file=store["stocks"],
            price_dir=store["prices"],
            news_file=store["news"],
        )
    status = read_status(store["status"])
    assert len(status["run_log"]) == 25
    assert status["run_log"][-1]["summary"]["rows"] == 29


def test_read_status_tolerates_missing_or_broken_file(tmp_path):
    assert read_status(tmp_path / "nope.json") is None
    broken = tmp_path / "broken.json"
    broken.write_text("{not json", encoding="utf-8")
    assert read_status(broken) is None
