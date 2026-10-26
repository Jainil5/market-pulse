"""CSV -> Supabase upsert.

Activates only once the migrations in ``supabase/migrations/`` have been
applied and the service-role env vars are set. Every entry point degrades to
a logged skip (never a crash) so the local pipeline stays independent.
"""
from __future__ import annotations

import logging
from pathlib import Path

import pandas as pd

from config import PRICE_DIR, STOCKS_FILE
from db.supabase_client import get_supabase_client

logger = logging.getLogger(__name__)

BATCH_SIZE = 500

STOCK_FIELDS = [
    "stock_id",
    "exchange",
    "symbol",
    "company_name",
    "sector",
    "industry",
    "yahoo_ticker",
    "is_active",
]

OHLCV_FIELDS = [
    "stock_id",
    "trading_date",
    "open",
    "high",
    "low",
    "close",
    "volume",
    "source",
]


def _upsert_batched(client, table: str, rows: list[dict], on_conflict: str) -> int:
    for i in range(0, len(rows), BATCH_SIZE):
        client.table(table).upsert(rows[i : i + BATCH_SIZE], on_conflict=on_conflict).execute()
    return len(rows)


def sync_stocks(client, stocks: pd.DataFrame) -> int:
    rows = stocks[STOCK_FIELDS].to_dict(orient="records")
    return _upsert_batched(client, "stocks", rows, on_conflict="exchange,symbol")


def sync_ohlcv(
    client,
    stocks: pd.DataFrame,
    price_dir: Path = PRICE_DIR,
    tail_days: int = 5,
) -> int:
    """Upsert the most recent ``tail_days`` candles per stock (idempotent)."""
    id_by_ticker = dict(zip(stocks["yahoo_ticker"], stocks["stock_id"], strict=True))
    total = 0
    for path in sorted(Path(price_dir).glob("*.csv")):
        df = pd.read_csv(path)
        if df.empty:
            continue
        df = df.sort_values("trading_date").tail(tail_days)
        rows = df[["stock_id", "trading_date", "open", "high", "low", "close", "volume"]].copy()
        rows["source"] = "yfinance"
        # Guard against stock master drift.
        rows = rows[rows["stock_id"].isin(id_by_ticker.values())]
        total += _upsert_batched(client, "ohlcv_daily", rows.to_dict(orient="records"),
                                 on_conflict="stock_id,trading_date")
    return total


def run_sync(stocks_file: Path = STOCKS_FILE, price_dir: Path = PRICE_DIR) -> bool:
    """Full sync entrypoint. Returns True when data actually reached Supabase."""
    client = get_supabase_client()
    if client is None:
        return False

    if not Path(stocks_file).exists():
        logger.warning("No stock master at %s — run the pipeline first.", stocks_file)
        return False

    stocks = pd.read_csv(stocks_file)
    try:
        n_stocks = sync_stocks(client, stocks)
        n_candles = sync_ohlcv(client, stocks, price_dir=price_dir)
    except Exception as error:  # noqa: BLE001 - surface actionable guidance
        logger.error(
            "Supabase sync failed: %s — did you apply supabase/migrations/*.sql in the SQL editor?",
            error,
        )
        return False

    logger.info("Supabase sync complete: %s stocks, %s candles (recent tail)", n_stocks, n_candles)
    return True
