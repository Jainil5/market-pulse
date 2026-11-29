"""News job: fetch open-source headlines and BSE disclosures into data/news/.

Usage (from the backend/ directory, with the venv active):

    python -m jobs.update_news                        # full stock list, default sources
    python -m jobs.update_news --limit 10             # first 10 stocks only
    python -m jobs.update_news --symbols RELIANCE,TCS # specific tickers
    python -m jobs.update_news --sources yfinance,google_news,gdelt --hours 48

    # BSE corporate announcements for every stock (one pull, needs the [news]
    # extra and an IP BSE's Akamai edge does not block — see services/news/bse_corporate)
    python -m jobs.update_news --sources bse_corporate --market-limit 300
"""
from __future__ import annotations

import argparse
import logging
import sys
import time

from config import (
    DEFAULT_STOCKS_FILE,
    NEWS_DIR,
    NEWS_FILE,
    NEWS_LOOKBACK_HOURS,
    NEWS_MARKET_LIMIT,
    NEWS_MAX_AGE_DAYS,
    NEWS_MAX_PER_QUERY,
    NEWS_REQUEST_INTERVAL,
    STOCKS_FILE,
)
from services.market_data.status import update_status
from services.news.fetch_news import load_stock_list, update_news
from services.news.providers import DEFAULT_PROVIDERS, PROVIDERS

logger = logging.getLogger("jobs.update_news")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Update MarketPulse news store")
    parser.add_argument(
        "--sources",
        default=",".join(DEFAULT_PROVIDERS),
        help=f"Comma-separated sources ({','.join(sorted(PROVIDERS))})",
    )
    parser.add_argument(
        "--limit", type=int, default=None, help="Only fetch news for the first N stocks"
    )
    parser.add_argument(
        "--symbols", default=None, help="Comma-separated symbols to restrict the run to"
    )
    parser.add_argument(
        "--hours", type=int, default=NEWS_LOOKBACK_HOURS, help="Lookback window in hours"
    )
    parser.add_argument(
        "--max-per-stock", type=int, default=NEWS_MAX_PER_QUERY, help="Article cap per source"
    )
    parser.add_argument(
        "--market-limit",
        type=int,
        default=NEWS_MARKET_LIMIT,
        help="Rows pulled per run from market-wide sources such as BSE disclosures",
    )
    parser.add_argument(
        "--stocks-file", default=str(STOCKS_FILE), help="Stock list CSV (default: data/stocks.csv)"
    )
    parser.add_argument("--news-file", default=str(NEWS_FILE), help="Output news CSV")
    parser.add_argument(
        "--dry-run", action="store_true", help="Resolve the stock list without fetching"
    )
    parser.add_argument(
        "--fail-on-error",
        action="store_true",
        help="Exit 1 when any provider call fails, so cron/CI reports a partial run",
    )
    parser.add_argument(
        "--no-status", action="store_true", help="Skip rewriting data/status.json"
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
    records = load_stock_list(
        stocks_file=args.stocks_file,
        fallback_file=DEFAULT_STOCKS_FILE,
        limit=args.limit,
        symbols=symbols,
    )
    if args.dry_run:
        logger.info(
            "Stock list resolved: %s symbols (%s)",
            len(records),
            ", ".join(record["symbol"] for record in records[:10]) or "empty",
        )
        return 0

    sources = [s.strip() for s in args.sources.split(",") if s.strip()]
    summary = update_news(
        records,
        sources=sources,
        hours=args.hours,
        max_per_query=args.max_per_stock,
        market_limit=args.market_limit,
        news_file=args.news_file,
        max_age_days=NEWS_MAX_AGE_DAYS,
        request_interval=NEWS_REQUEST_INTERVAL,
    )

    ok = not summary["failed"]
    if not ok:
        logger.warning(
            "%s provider calls failed; rerun the job to retry them", len(summary["failed"])
        )

    if not args.no_status:
        update_status(
            {
                "update_news": {
                    "ok": ok,
                    "seconds": round(time.monotonic() - started, 1),
                    "summary": summary,
                }
            },
            stocks_file=STOCKS_FILE,
            price_dir=NEWS_DIR.parent / "prices",
            news_file=args.news_file,
        )

    return 0 if ok or not args.fail_on_error else 1


if __name__ == "__main__":
    raise SystemExit(main())
