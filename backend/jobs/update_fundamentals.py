"""Fundamentals job: valuation/quality snapshot + earnings history for the store.

Usage (from the backend/ directory, with the venv active):

    python -m jobs.update_fundamentals                # every active symbol
    python -m jobs.update_fundamentals --limit 10     # sanity check on 10 names
    python -m jobs.update_fundamentals --symbols RELIANCE,TCS
    python -m jobs.update_fundamentals --interval 0.6 # slower, extra polite
    python -m jobs.update_fundamentals --fail-on-error

Writes ``data/fundamentals.csv`` (one row per symbol) and ``data/earnings.csv``
(one row per symbol/report date), then rewrites ``data/status.json`` so the
frontend can say how deep — and how stale — the fundamentals board is.

Runs independently of ``jobs.update_market_data``: prices are the thing that
must be fresh every session, a valuation snapshot ages in weeks.
"""
from __future__ import annotations

import argparse
import logging
import sys
import time

from config import (
    EARNINGS_FILE,
    FUNDAMENTALS_FILE,
    FUNDAMENTALS_REQUEST_INTERVAL,
    NEWS_FILE,
    PRICE_DIR,
    STOCKS_FILE,
)
from services.market_data.fetch_fundamentals import update_fundamentals
from services.market_data.fetch_stocks import load_master, select_stocks, update_stock_master
from services.market_data.status import update_status

logger = logging.getLogger("jobs.update_fundamentals")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Update MarketPulse fundamentals + earnings")
    parser.add_argument(
        "--limit", type=int, default=None, help="Only fetch the first N active stocks"
    )
    parser.add_argument(
        "--symbols",
        default=None,
        help="Comma-separated symbols to restrict the run to (overrides --limit)",
    )
    parser.add_argument(
        "--interval",
        type=float,
        default=FUNDAMENTALS_REQUEST_INTERVAL,
        help="Seconds to wait between provider calls (0 disables the delay)",
    )
    parser.add_argument(
        "--fail-on-error",
        action="store_true",
        help="Exit 1 when any symbol fails, so cron/CI reports a partial run",
    )
    parser.add_argument("--no-status", action="store_true", help="Skip rewriting data/status.json")
    parser.add_argument(
        "--refresh-master",
        action="store_true",
        help="Update the stock master from NSE first (needed for newly added symbols)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
        stream=sys.stdout,
    )
    args = parse_args(argv)
    started = time.monotonic()
    symbols = [s.strip() for s in args.symbols.split(",") if s.strip()] if args.symbols else None

    stocks = (
        update_stock_master(stocks_file=STOCKS_FILE)
        if args.refresh_master
        else load_master(STOCKS_FILE)
    )
    selected = select_stocks(stocks, symbols, args.limit)
    if selected.empty:
        logger.error("No symbols selected — check --symbols against data/stocks.csv")
        return 1
    logger.info("Fetching fundamentals for %s symbols", len(selected))

    summary = update_fundamentals(
        selected.to_dict("records"),
        fundamentals_file=FUNDAMENTALS_FILE,
        earnings_file=EARNINGS_FILE,
        sleep=args.interval,
    )
    errors = summary.pop("errors", {})
    ok = not errors
    if errors:
        summary["error_examples"] = [
            f"{symbol}: {why}" for symbol, why in list(errors.items())[:10]
        ]
        logger.warning(
            "%s symbols had no fundamentals; rerun with --symbols to retry them", len(errors)
        )

    if not args.no_status:
        runs = {
            "update_fundamentals": {
                "ok": ok,
                "seconds": round(time.monotonic() - started, 1),
                "summary": summary,
            }
        }
        update_status(runs, stocks_file=STOCKS_FILE, price_dir=PRICE_DIR, news_file=NEWS_FILE)

    logger.info(
        "Fundamentals: %s updated, %s failed, store at %s symbols / %s earnings rows",
        summary["updated"],
        summary["failed"],
        summary["fundamentals_rows"],
        summary["earnings_rows"],
    )
    return 1 if (args.fail_on_error and not ok) else 0


if __name__ == "__main__":
    raise SystemExit(main())
