"""Classification job: read data/news/articles.csv, write data/news/analyses.csv.

Usage (from the backend/ directory, with the venv active):

    python -m jobs.classify_news                  # only stories not yet analysed
    python -m jobs.classify_news --limit 50
    python -m jobs.classify_news --force          # re-read everything
    python -m jobs.classify_news --no-llm         # keyword rules only, no API call
    python -m jobs.classify_news --fail-on-error

Keyless by default: without ``NEWS_LLM_API_KEY`` the keyword classifier still
fills the store (``method="rules"``), so the frontend never shows an empty events
column just because nobody configured a model. Rows whose story has left the news
store (pruned by jobs.update_news) are dropped from analyses.csv on every run.
"""
from __future__ import annotations

import argparse
import logging
import sys
import time
from pathlib import Path

import pandas as pd

from config import NEWS_ANALYSIS_FILE, NEWS_FILE
from services.market_data.read import load_news
from services.market_data.status import update_status
from services.news.classify import ANALYSIS_COLUMNS, classify

logger = logging.getLogger("jobs.classify_news")

# Upper bound on how many stories one run reads; the store is pruned to 30 days.
MAX_STORIES = 10_000


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Classify news events into the CSV store")
    parser.add_argument(
        "--news-file", type=Path, default=NEWS_FILE, help="Story store to read (articles.csv)"
    )
    parser.add_argument(
        "--out", type=Path, default=NEWS_ANALYSIS_FILE, help="Where to write analyses.csv"
    )
    parser.add_argument(
        "--limit", type=int, default=None, help="Only classify the newest N stories"
    )
    parser.add_argument(
        "--force", action="store_true", help="Re-classify stories that already have a row"
    )
    parser.add_argument(
        "--no-llm", action="store_true", help="Skip the model call, use the keyword rules only"
    )
    parser.add_argument(
        "--batch-size", type=int, default=25, help="Stories per model request when an LLM is set"
    )
    parser.add_argument(
        "--fail-on-error", action="store_true", help="Exit 1 when no story could be classified"
    )
    parser.add_argument("--no-status", action="store_true", help="Skip rewriting data/status.json")
    return parser.parse_args(argv)


def already_analysed(path: Path) -> set[str]:
    """Hashes with a row in analyses.csv; a broken file just means re-classify."""
    if not path.exists():
        return set()
    try:
        frame = pd.read_csv(path, usecols=["canonical_hash"])
    except (OSError, ValueError) as error:
        logger.warning("%s unreadable (%s) — re-classifying from scratch", path, error)
        return set()
    return {str(value) for value in frame["canonical_hash"]}


def merge_analyses(path: Path, rows: list[dict], live_hashes: set[str]) -> int:
    """New rows win, untouched stories keep their row, dead hashes are pruned."""
    frame = pd.DataFrame(rows, columns=ANALYSIS_COLUMNS)
    if path.exists():
        try:
            previous = pd.read_csv(path)
        except (OSError, ValueError):
            previous = pd.DataFrame(columns=ANALYSIS_COLUMNS)
        if not previous.empty:
            fresh = set(frame["canonical_hash"])
            kept = previous[
                previous["canonical_hash"].isin(live_hashes)
                & ~previous["canonical_hash"].isin(fresh)
            ]
            frame = pd.concat([kept, frame], ignore_index=True)
    if frame.empty:
        return 0
    frame = frame.reindex(columns=ANALYSIS_COLUMNS).drop_duplicates(
        subset="canonical_hash", keep="last"
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(frame.to_csv(index=False), encoding="utf-8")
    return len(frame)


def summarize(rows: list) -> dict:
    events: dict[str, int] = {}
    for row in rows:
        events[row.event_type] = events.get(row.event_type, 0) + 1
    top = sorted(events.items(), key=lambda item: (-item[1], item[0]))[:5]
    return {
        "classified": len(rows),
        "methods": sorted({row.method for row in rows}),
        "top_events": dict(top),
    }


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
        stream=sys.stdout,
    )
    args = parse_args(argv)
    started = time.monotonic()

    news_path = Path(args.news_file)
    if not news_path.exists():
        logger.error("%s not found — run python -m jobs.update_news first", news_path)
        return 1

    articles = load_news(news_path, limit=args.limit or MAX_STORIES)
    live_hashes = {str(item["canonical_hash"]) for item in articles}
    seen = set() if args.force else already_analysed(args.out)
    pending = [item for item in articles if item["canonical_hash"] not in seen]

    if pending:
        logger.info("Classifying %s stories (%s already had a row)", len(pending), len(seen))
    rows = classify(pending, use_llm=not args.no_llm, batch_size=args.batch_size) if pending else []
    # Always rewrite: this is also what prunes analyses whose story aged out.
    total = merge_analyses(args.out, [row.as_dict() for row in rows], live_hashes)
    summary = {**summarize(rows), "skipped": len(seen), "rows": total}

    if rows:
        print(
            f"Classified {len(rows)} of {len(articles)} stories into {args.out} "
            f"({total} rows, {', '.join(summary['methods'])}): "
            + ", ".join(f"{name} {count}" for name, count in summary["top_events"].items())
        )
    else:
        print(f"Nothing new to classify — {len(articles)} stories in the store, "
              f"{total} already read.")

    if not args.no_status:
        _write_status(args, started, summary)
    return 1 if (args.fail_on_error and articles and not total) else 0


def _write_status(args: argparse.Namespace, started: float, summary: dict) -> None:
    update_status(
        {
            "classify_news": {
                "ok": True,
                "seconds": round(time.monotonic() - started, 1),
                "summary": summary,
            }
        },
        news_file=args.news_file,
    )


if __name__ == "__main__":
    raise SystemExit(main())
