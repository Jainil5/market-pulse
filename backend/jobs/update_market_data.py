"""Market data job: refresh stock master + OHLCV CSVs, optional Supabase sync.

Usage (from the backend/ directory, with the venv active):

    python -m jobs.update_market_data [--universe nifty200] [--limit N]
                                      [--skip-prices] [--sync]
"""
from __future__ import annotations

import argparse
import logging
import sys

from config import DEFAULT_UNIVERSE, PRICE_DIR, STOCKS_FILE
from db.sync import run_sync
from services.market_data.fetch_prices import update_all_prices
from services.market_data.fetch_stocks import update_stock_master

logger = logging.getLogger("jobs.update_market_data")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Update MarketPulse market data")
    parser.add_argument(
        "--universe", default=DEFAULT_UNIVERSE, help="Index universe (nifty200|nifty100)"
    )
    parser.add_argument(
        "--limit", type=int, default=None, help="Only fetch prices for the first N active stocks"
    )
    parser.add_argument("--skip-prices", action="store_true", help="Refresh the stock master only")
    parser.add_argument("--sync", action="store_true", help="Push CSVs to Supabase after fetching")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
        stream=sys.stdout,
    )
    args = parse_args(argv)

    stocks = update_stock_master(universe=args.universe, stocks_file=STOCKS_FILE)

    if not args.skip_prices:
        summary = update_all_prices(stocks, price_dir=PRICE_DIR, limit=args.limit)
        if summary["failed"]:
            logger.warning("%s stocks failed; rerun the job to retry them", summary["failed"])

    if args.sync:
        run_sync(stocks_file=STOCKS_FILE, price_dir=PRICE_DIR)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
