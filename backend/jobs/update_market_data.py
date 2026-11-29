"""Market data job: refresh stock master + OHLCV CSVs, optional Supabase sync.

Usage (from the backend/ directory, with the venv active):

    python -m jobs.update_market_data                     # every active symbol
    python -m jobs.update_market_data --limit 10          # first 10 only
    python -m jobs.update_market_data --symbols RELIANCE,TCS
    python -m jobs.update_market_data --skip-prices       # stock master only
    python -m jobs.update_market_data --fail-on-error     # for CI/cron
    python -m jobs.update_market_data --sync              # also push to Supabase

Every run ends by rewriting ``data/status.json`` (the freshness report the
frontend shows), so a partial or stale store is visible in the UI.
"""
from __future__ import annotations

import argparse
import logging
import sys
import time

import pandas as pd

from config import DEFAULT_UNIVERSE, NEWS_FILE, PRICE_DIR, STOCKS_FILE
from db.sync import run_sync
from services.market_data.fetch_prices import update_all_prices
from services.market_data.fetch_stocks import update_stock_master
from services.market_data.status import update_status

logger = logging.getLogger("jobs.update_market_data")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Update MarketPulse market data")
    parser.add_argument(
        "--universe", default=DEFAULT_UNIVERSE, help="Index universe (nifty200|nifty100)"
    )
    parser.add_argument(
        "--limit", type=int, default=None, help="Only fetch prices for the first N active stocks"
    )
    parser.add_argument(
        "--symbols",
        default=None,
        help="Comma-separated symbols to restrict the run to (overrides --limit)",
    )
    parser.add_argument(
        "--fail-on-error",
        action="store_true",
        help="Exit 1 when any symbol fails, so cron/CI reports a partial run",
    )
    parser.add_argument(
        "--no-status", action="store_true", help="Skip rewriting data/status.json"
    )
    parser.add_argument("--sync", action="store_true", help="Push CSVs to Supabase after fetching")
    return parser.parse_args(argv)


def _selected(stocks: pd.DataFrame, symbols: list[str] | None, limit: int | None) -> pd.DataFrame:
    active = stocks[stocks["is_active"] == True]  # noqa: E712
    if symbols:
        wanted = {symbol.strip().upper() for symbol in symbols}
        return active[active["symbol"].astype(str).str.upper().isin(wanted)]
    return active.head(limit) if limit else active


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
        stream=sys.stdout,
    )
    args = parse_args(argv)
    started = time.monotonic()
    symbols = [s.strip() for s in args.symbols.split(",") if s.strip()] if args.symbols else None
    runs: dict[str, dict] = {}

    stocks = update_stock_master(universe=args.universe, stocks_file=STOCKS_FILE)
    runs["update_market_data"] = {
        "ok": True,
        "summary": {"universe": args.universe, "stocks": int(len(stocks))},
    }

    if not args.skip_prices:
        selected = _selected(stocks, symbols, args.limit)
        summary = update_all_prices(selected, price_dir=PRICE_DIR)
        errors = summary.pop("errors", [])
        runs["update_market_data"]["summary"].update(summary)
        if errors:
            runs["update_market_data"]["summary"]["errors"] = errors[:10]
            runs["update_market_data"]["ok"] = False
            logger.warning("%s stocks failed; rerun the job to retry them", len(errors))

    if args.sync:
        run_sync(stocks_file=STOCKS_FILE, price_dir=PRICE_DIR)

    if not args.no_status:
        runs["update_market_data"]["seconds"] = round(time.monotonic() - started, 1)
        update_status(runs, stocks_file=STOCKS_FILE, price_dir=PRICE_DIR, news_file=NEWS_FILE)

    if args.fail_on_error and not runs["update_market_data"]["ok"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
