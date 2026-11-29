"""Status job: rebuild ``data/status.json`` and (optionally) gate on freshness.

Usage (from the backend/ directory, with the venv active):

    python -m jobs.update_status                 # rewrite the report
    python -m jobs.update_status --check         # exit 1 if the store is unhealthy
    python -m jobs.update_status --check --max-news-age-hours 36 --min-coverage 100
    python -m jobs.update_status --check --min-fundamentals-coverage 90 \
        --max-fundamentals-age-days 14
    python -m jobs.update_status --check --max-signals-age-days 7

Designed for cron/GitHub Actions: run the fetch jobs (each rewrites the report
itself), then call this with --check as the health gate.
"""
from __future__ import annotations

import argparse
import logging
import sys

from config import NEWS_FILE, PRICE_DIR, STOCKS_FILE
from services.market_data.status import (
    STATUS_FILE,
    freshness_problems,
    update_status,
)

logger = logging.getLogger("jobs.update_status")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Rebuild the pipeline status report")
    parser.add_argument(
        "--check", action="store_true", help="Fail (exit 1) when freshness limits are breached"
    )
    parser.add_argument(
        "--max-news-age-hours",
        type=float,
        default=None,
        help="Complain when the newest news ingest is older than this",
    )
    parser.add_argument(
        "--min-coverage",
        type=float,
        default=100.0,
        help="Required share of active symbols with price CSVs",
    )
    parser.add_argument(
        "--min-fundamentals-coverage",
        type=float,
        default=None,
        help="Optional depth gate: required share of symbols with a fundamentals snapshot",
    )
    parser.add_argument(
        "--max-fundamentals-age-days",
        type=float,
        default=None,
        help="Optional depth gate: complain when the snapshot is older than this",
    )
    parser.add_argument(
        "--max-signals-age-days",
        type=float,
        default=None,
        help=(
            "Optional research gate: require jobs.evaluate_predictions to have run, and "
            "complain when published signals are older than this. Off by default, because "
            "a store with no validated spec is healthy - it just has nothing to publish."
        ),
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
        stream=sys.stdout,
    )
    args = parse_args(argv)

    status = update_status(
        {"update_status": {"ok": True, "summary": {"check": args.check}}},
        stocks_file=STOCKS_FILE,
        price_dir=PRICE_DIR,
        news_file=NEWS_FILE,
    )
    prices, news, stocks = status["prices"], status["news"], status["stocks"]
    fundamentals = status.get("fundamentals", {})
    logger.info(
        "%s active symbols / %s priced (%.1f%%, last session %s) / %s news rows (%s mapped)"
        " / %s with fundamentals (%s earnings rows)",
        stocks["active"],
        prices["symbols"],
        prices["coverage_pct"],
        prices["last_session"] or "none",
        news["rows"],
        news["mapped"],
        fundamentals.get("symbols", 0),
        fundamentals.get("earnings_rows", 0),
    )
    logger.info("Report written to %s", STATUS_FILE)

    if not args.check:
        return 0

    problems = freshness_problems(
        status,
        max_news_age_hours=args.max_news_age_hours,
        min_coverage_pct=args.min_coverage,
        min_fundamentals_pct=args.min_fundamentals_coverage,
        max_fundamentals_age_days=args.max_fundamentals_age_days,
        max_signals_age_days=args.max_signals_age_days,
    )
    for problem in problems:
        logger.warning("Freshness: %s", problem)
    if problems:
        logger.error("Data store failed the freshness check (%s problems)", len(problems))
        return 1
    logger.info("Freshness check passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
