"""Incremental daily OHLCV fetch via yfinance, stored as per-stock CSVs.

Follows portfolio-advisor's ``fetch_price_single`` pattern (incremental
updates, IST-date dedup with keep=last) with validation, retry/backoff, and
structured logging added.
"""
from __future__ import annotations

import logging
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd
import yfinance as yf

from config import (
    FETCH_BACKOFF_BASE_SECONDS,
    FETCH_MAX_RETRIES,
    IST_TIMEZONE,
    PRICE_BACKFILL_YEARS,
    PRICE_DIR,
)
from services.market_data.fetch_stocks import clean_name
from services.market_data.validate import count_dropped, validate_ohlcv

logger = logging.getLogger(__name__)

OHLCV_COLUMNS = ["trading_date", "open", "high", "low", "close", "volume", "stock_id"]


def with_retries(
    fn,
    *,
    attempts: int = FETCH_MAX_RETRIES,
    base_delay: float = FETCH_BACKOFF_BASE_SECONDS,
    log: logging.Logger | None = None,
):
    """Call ``fn`` with exponential backoff; raise the last error.

    ``log`` lets other services (news providers) attribute retries to their own
    logger instead of this module's.
    """
    last_error: Exception | None = None
    for attempt in range(attempts):
        try:
            return fn()
        except Exception as error:  # noqa: BLE001 - provider errors are heterogeneous
            last_error = error
            if attempt < attempts - 1:
                delay = base_delay * (2**attempt)
                (log or logger).warning(
                    "Transient failure (attempt %s/%s): %s — retrying in %.1fs",
                    attempt + 1, attempts, error, delay,
                )
                time.sleep(delay)
    raise last_error  # type: ignore[misc]


def price_file_path(stock_id: int, company_name: str, price_dir: Path = PRICE_DIR) -> Path:
    return Path(price_dir) / f"{stock_id}_{clean_name(company_name)}.csv"


def normalize_history(history: pd.DataFrame, stock_id: int) -> pd.DataFrame:
    """Convert a yfinance history frame to the canonical OHLCV schema."""
    if history is None or history.empty:
        return pd.DataFrame(columns=OHLCV_COLUMNS)

    df = history.reset_index()
    date_col = df.columns[0]  # "Date" for daily data
    tz = ZoneInfo(IST_TIMEZONE)
    dates = pd.to_datetime(df[date_col], utc=True).dt.tz_convert(tz).dt.date

    out = pd.DataFrame(
        {
            "trading_date": dates,
            "open": pd.to_numeric(df["Open"], errors="coerce"),
            "high": pd.to_numeric(df["High"], errors="coerce"),
            "low": pd.to_numeric(df["Low"], errors="coerce"),
            "close": pd.to_numeric(df["Close"], errors="coerce"),
            "volume": pd.to_numeric(df["Volume"], errors="coerce"),
            "stock_id": int(stock_id),
        }
    )
    return out


def fetch_history(yahoo_ticker: str, start: date | None = None) -> pd.DataFrame:
    """Fetch daily candles; full backfill when ``start`` is None."""
    ticker = yf.Ticker(yahoo_ticker)
    if start is not None:
        return ticker.history(start=start.strftime("%Y-%m-%d"))
    return ticker.history(period=f"{PRICE_BACKFILL_YEARS}y")


def update_price_file(
    row: pd.Series,
    price_dir: Path = PRICE_DIR,
    today: date | None = None,
) -> str:
    """Incrementally update one stock's price CSV.

    Returns ``"updated"``, ``"skipped"`` (already current / no new data) or
    raises on unrecoverable provider errors after retries.
    """
    today = today or datetime.now(ZoneInfo(IST_TIMEZONE)).date()
    stock_id = int(row["stock_id"])
    path = price_file_path(stock_id, row["company_name"], price_dir)
    Path(price_dir).mkdir(parents=True, exist_ok=True)

    existing = pd.DataFrame()
    start: date | None = None
    if path.exists():
        existing = pd.read_csv(path)
        if not existing.empty:
            last_date = pd.to_datetime(existing["trading_date"], errors="coerce").max().date()
            if last_date >= today:
                return "skipped"
            start = last_date + timedelta(days=1)

    history = with_retries(lambda: fetch_history(row["yahoo_ticker"], start=start))
    new_rows = normalize_history(history, stock_id)
    if new_rows.empty:
        return "skipped"

    combined = pd.concat([existing, new_rows], ignore_index=True)
    combined["trading_date"] = pd.to_datetime(combined["trading_date"], errors="coerce").dt.date
    combined = combined.dropna(subset=["trading_date"])
    # Stable sort keeps file order for equal dates, so freshly fetched rows win dedup.
    combined = combined.drop_duplicates(subset=["trading_date"], keep="last").sort_values(
        "trading_date", kind="stable"
    )

    validated = validate_ohlcv(combined, today=today)
    dropped = count_dropped(combined, validated)
    if dropped:
        logger.warning("Dropped %s invalid OHLCV rows for %s", dropped, row["yahoo_ticker"])

    validated.to_csv(path, index=False)
    return "updated" if not new_rows.empty else "skipped"


def update_all_prices(
    stocks: pd.DataFrame,
    price_dir: Path = PRICE_DIR,
    limit: int | None = None,
) -> dict[str, int]:
    """Fetch prices for every active stock (or a pre-filtered frame).

    Per-stock failures are collected instead of stopping the batch, so a partial
    run still writes what it got — and the caller can fail a cron job on it.
    """
    active = stocks[stocks["is_active"] == True]  # noqa: E712
    if limit:
        active = active.head(limit)

    summary = {"updated": 0, "skipped": 0, "failed": 0, "errors": []}
    for _, row in active.iterrows():
        try:
            summary[update_price_file(row, price_dir=price_dir)] += 1
        except Exception as error:  # noqa: BLE001 - keep the batch alive
            summary["failed"] += 1
            summary["errors"].append(f"{row.get('yahoo_ticker', '?')}: {error}")
            logger.error("Price fetch failed for %s: %s", row.get("yahoo_ticker", "?"), error)

    logger.info(
        "Price fetch summary: %s updated / %s skipped / %s failed of %s",
        summary["updated"], summary["skipped"], summary["failed"], len(active),
    )
    return summary
