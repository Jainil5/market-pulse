"""Fundamentals + earnings history via yfinance, stored as two flat CSVs.

Gate C of the "depth" plan: prices answer *what happened*, fundamentals answer
*whether it matters*. Two files, because they age differently:

    data/fundamentals.csv  one row per symbol — valuation, quality, leverage
    data/earnings.csv      one row per (symbol, report date) — estimate vs actual

The earnings rows are what make a results day comparable: an alert can say
"EPS 11.34 vs 12.30 estimated (-7.8%)" instead of just "the stock fell 4%".

Everything here is a Yahoo snapshot (keyless, rate-limited, occasionally
incomplete). Missing fields are written as empty cells rather than invented, and
``source`` records where the row came from so a later paid provider can be
swapped in without pretending the numbers were always ours.
"""
from __future__ import annotations

import logging
import time
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

import pandas as pd
import yfinance as yf

from config import (
    EARNINGS_FILE,
    FETCH_BACKOFF_BASE_SECONDS,
    FETCH_MAX_RETRIES,
    FUNDAMENTALS_FILE,
    FUNDAMENTALS_REQUEST_INTERVAL,
)
from services.market_data.fetch_prices import with_retries

logger = logging.getLogger(__name__)

FUNDAMENTALS_COLUMNS = [
    "symbol", "stock_id", "company_name", "fetched_at", "source",
    "market_cap", "current_price", "trailing_pe", "forward_pe", "price_to_book",
    "book_value", "trailing_eps", "forward_eps", "return_on_equity",
    "debt_to_equity", "gross_margin", "operating_margin", "profit_margin",
    "revenue_growth", "earnings_growth", "total_revenue", "free_cashflow",
    "total_cash", "total_debt", "dividend_yield", "beta",
    "high_52w", "low_52w", "held_insiders",
    "last_report_date", "last_eps_estimate", "last_eps_actual", "last_surprise_pct",
    "next_report_date", "next_eps_estimate",
]

EARNINGS_COLUMNS = [
    "symbol", "stock_id", "report_date", "eps_estimate", "eps_actual",
    "surprise_pct", "source",
]

_INFO_FIELDS = {
    "market_cap": "marketCap",
    "current_price": "currentPrice",
    "trailing_pe": "trailingPE",
    "forward_pe": "forwardPE",
    "price_to_book": "priceToBook",
    "book_value": "bookValue",
    "trailing_eps": "trailingEps",
    "forward_eps": "forwardEps",
    "return_on_equity": "returnOnEquity",
    "debt_to_equity": "debtToEquity",
    "gross_margin": "grossMargins",
    "operating_margin": "operatingMargins",
    "profit_margin": "profitMargins",
    "revenue_growth": "revenueGrowth",
    "earnings_growth": "earningsGrowth",
    "total_revenue": "totalRevenue",
    "free_cashflow": "freeCashflow",
    "total_cash": "totalCash",
    "total_debt": "totalDebt",
    "dividend_yield": "dividendYield",
    "beta": "beta",
    "high_52w": "fiftyTwoWeekHigh",
    "low_52w": "fiftyTwoWeekLow",
    "held_insiders": "heldPercentInsiders",
}


def _num(value: Any) -> float | None:
    """Coerce to float, treating NaN/None/garbage as missing."""
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return None if number != number else number


def _date(value: Any) -> str | None:
    """Any of: ISO string, datetime, epoch seconds -> YYYY-MM-DD."""
    if value in (None, "") or (isinstance(value, float) and value != value):
        return None
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(value, UTC).date().isoformat()
    if isinstance(value, (datetime, date)):
        return value.strftime("%Y-%m-%d")
    text = str(value)[:10]
    return text if len(text) == 10 else None


def earnings_rows(stock: dict, frame: pd.DataFrame | None) -> list[dict]:
    """Normalise yfinance ``earnings_dates`` into one row per report."""
    if frame is None or frame.empty:
        return []
    rows = []
    for index, row in frame.iterrows():
        report = _date(index)
        if not report:
            continue
        estimate = _num(row.get("EPS Estimate"))
        actual = _num(row.get("Reported EPS"))
        surprise = _num(row.get("Surprise(%)"))
        if surprise is None and estimate and actual is not None:
            surprise = round((actual - estimate) / abs(estimate) * 100, 2)
        rows.append(
            {
                "symbol": stock["symbol"],
                "stock_id": stock["stock_id"],
                "report_date": report,
                "eps_estimate": estimate,
                "eps_actual": actual,
                "surprise_pct": surprise,
                "source": "yfinance",
            }
        )
    return sorted(rows, key=lambda r: r["report_date"], reverse=True)


def snapshot_row(stock: dict, info: dict, earnings: list[dict]) -> dict:
    """One fundamentals row, with the last/next report folded in for the UI."""
    today = date.today().isoformat()
    reported = [row for row in earnings if row["eps_actual"] is not None]
    upcoming = sorted(
        (row for row in earnings if row["eps_actual"] is None and row["report_date"] >= today),
        key=lambda r: r["report_date"],
    )
    row = {
        "symbol": stock["symbol"],
        "stock_id": stock["stock_id"],
        "company_name": stock.get("company_name") or "",
        "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "source": "yfinance",
        "last_report_date": reported[0]["report_date"] if reported else None,
        "last_eps_estimate": reported[0]["eps_estimate"] if reported else None,
        "last_eps_actual": reported[0]["eps_actual"] if reported else None,
        "last_surprise_pct": reported[0]["surprise_pct"] if reported else None,
        "next_report_date": upcoming[0]["report_date"] if upcoming else None,
        "next_eps_estimate": upcoming[0]["eps_estimate"] if upcoming else None,
    }
    for column, key in _INFO_FIELDS.items():
        row[column] = _num(info.get(key))
    return {column: row.get(column) for column in FUNDAMENTALS_COLUMNS}


def fetch_symbol(stock: dict) -> tuple[dict, list[dict]]:
    """Pull one symbol's info + earnings calendar. Raises on provider failure."""
    ticker = stock.get("yahoo_ticker") or f"{stock['symbol']}.NS"
    handle = yf.Ticker(ticker)
    info = handle.info or {}
    if not info.get("currentPrice") and not info.get("marketCap"):
        raise ValueError(f"{ticker} returned no usable fundamentals")
    try:
        frame = handle.earnings_dates
    except Exception as error:  # noqa: BLE001 - calendar is optional per symbol
        logger.warning("%s: earnings calendar unavailable (%s)", ticker, error)
        frame = None
    earnings = earnings_rows(stock, frame)
    return snapshot_row(stock, info, earnings), earnings


def _read(path) -> pd.DataFrame | None:
    if not Path(path).exists():
        return None
    try:
        return pd.read_csv(path)
    except (OSError, ValueError) as error:
        logger.warning("%s unreadable (%s) — rewriting from this run", path, error)
        return None


def _write(path, frame: pd.DataFrame) -> int:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(frame.to_csv(index=False), encoding="utf-8")
    return len(frame)


def _merge_snapshots(path, rows: list[dict]) -> int:
    """One row per symbol: the fetched symbols replace their previous snapshot."""
    frame = pd.DataFrame(rows, columns=FUNDAMENTALS_COLUMNS)
    existing = _read(path)
    if existing is not None and not existing.empty:
        kept = existing[~existing["symbol"].isin(set(frame["symbol"]))]
        frame = pd.concat([kept, frame], ignore_index=True)
    return _write(path, frame.sort_values("symbol").reindex(columns=FUNDAMENTALS_COLUMNS))


def _merge_earnings(path, rows: list[dict]) -> int:
    """One row per (symbol, report date): newest fetch wins, history is kept."""
    frame = pd.DataFrame(rows, columns=EARNINGS_COLUMNS)
    existing = _read(path)
    if existing is not None and not existing.empty:
        symbols = set(frame["symbol"])
        untouched = existing[~existing["symbol"].isin(symbols)]
        previous = existing[existing["symbol"].isin(symbols)]
        refreshed = pd.concat([previous, frame], ignore_index=True)
        refreshed = refreshed.drop_duplicates(subset=["symbol", "report_date"], keep="last")
        frame = pd.concat([untouched, refreshed], ignore_index=True)
    frame = frame.sort_values(["symbol", "report_date"], ascending=[True, False])
    return _write(path, frame.reindex(columns=EARNINGS_COLUMNS))


def update_fundamentals(
    stocks: list[dict],
    *,
    fundamentals_file: Path | None = None,
    earnings_file: Path | None = None,
    sleep: float | None = None,
    attempts: int = FETCH_MAX_RETRIES,
    base_delay: float = FETCH_BACKOFF_BASE_SECONDS,
) -> dict:
    """Fetch every stock, write both CSVs, and report what could not be had.

    Paths default to the configured store so tests can point the run at a temp
    directory without monkeypatching the whole config module.
    """
    fundamentals_file = Path(fundamentals_file or FUNDAMENTALS_FILE)
    earnings_file = Path(earnings_file or EARNINGS_FILE)
    if sleep is None:
        sleep = FUNDAMENTALS_REQUEST_INTERVAL
    snapshots: list[dict] = []
    earnings: list[dict] = []
    errors: dict[str, str] = {}
    started = time.monotonic()

    for position, stock in enumerate(stocks, start=1):
        symbol = str(stock["symbol"])
        try:
            row, rows = with_retries(lambda stock=stock: fetch_symbol(stock), attempts=attempts,
                                     base_delay=base_delay, log=logger)
        except Exception as error:  # noqa: BLE001 - one symbol must not stop the run
            errors[symbol] = str(error)[:200]
            logger.warning("%s fundamentals failed: %s", symbol, str(error)[:120])
        else:
            snapshots.append(row)
            earnings.extend(rows)
            if sleep:
                time.sleep(sleep)
        if position % 25 == 0:
            logger.info(
                "Fundamentals %s/%s (%s ok, %s failed)",
                position, len(stocks), len(snapshots), len(errors),
            )

    totals = {
        "fundamentals": _merge_snapshots(fundamentals_file, snapshots) if snapshots
        else _existing_count(fundamentals_file),
        "earnings": _merge_earnings(earnings_file, earnings) if earnings
        else _existing_count(earnings_file),
    }
    logger.info(
        "Fundamentals run: %s/%s symbols fetched in %.1fs, %s failures; store now %s rows / %s "
        "earnings rows",
        len(snapshots), len(stocks), time.monotonic() - started, len(errors),
        totals["fundamentals"], totals["earnings"],
    )
    return {
        "updated": len(snapshots),
        "failed": len(errors),
        "errors": errors,
        "fundamentals_rows": totals["fundamentals"],
        "earnings_rows": totals["earnings"],
    }


def _existing_count(path) -> int:
    if not path.exists():
        return 0
    try:
        return len(pd.read_csv(path))
    except (OSError, ValueError):
        return 0
