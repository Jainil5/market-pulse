"""End-of-day digest job: one email per owner with the session's board.

Complements ``jobs.deliver_alerts``: alerts are event-driven, the digest is the
"nothing fired, here's the market" message that gives a reason to open the app
every evening. Like alerts it dedupes on an idempotency key
(``digest:<owner>:<session>``) so a repeated cron run does not send twice.

Usage (from the backend/ directory, with the venv active):

    python -m jobs.send_digest                       # local store -> outbox
    python -m jobs.send_digest --watch RELIANCE,TCS  # focus rows
    python -m jobs.send_digest --to me@x.com --dry-run
    python -m jobs.send_digest --from-db             # one digest per Supabase user
    python -m jobs.send_digest --force               # ignore the "already sent" memory

Without ``--watch`` the focus section uses the symbols the alert rules cover, so
an export from the alert centre is enough to personalise the digest.
"""
from __future__ import annotations

import argparse
import logging
import time
from pathlib import Path

from config import (
    ALERT_RULES_FILE,
    ALERT_TO_EMAIL,
    EARNINGS_FILE,
    NEWS_FILE,
    PRICE_DIR,
    STOCKS_FILE,
)
from db.supabase_client import get_supabase_client
from services.alerts import delivery
from services.alerts.board import build_board
from services.alerts.recipients import owner_email, watchlist_symbols
from services.alerts.rules import load_rules_file, load_rules_supabase
from services.alerts.templates import digest_html, digest_text
from services.market_data.read import load_earnings, load_news, load_quotes

logger = logging.getLogger("jobs.send_digest")

LOCAL_OWNER = ""
DIGEST_SUBJECT = "Market Intelligence — close of {session}"


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Send the Market Intelligence daily digest")
    parser.add_argument("--to", default=None, help="Override recipient")
    parser.add_argument(
        "--watch",
        default=None,
        help="Comma-separated symbols for the focus section (default: alert-rule symbols)",
    )
    parser.add_argument(
        "--rules-file",
        type=Path,
        default=ALERT_RULES_FILE,
        help=f"Read rule symbols from this export (default {ALERT_RULES_FILE})",
    )
    parser.add_argument(
        "--from-db",
        action="store_true",
        help="Send one digest per Supabase user with their watchlist (needs SUPABASE_*)",
    )
    parser.add_argument("--top", type=int, default=5, help="Rows per movers table")
    parser.add_argument("--session", default=None, help="Override the session date")
    parser.add_argument("--force", action="store_true", help="Send even if already delivered")
    parser.add_argument("--dry-run", action="store_true", help="Print the digest, send nothing")
    parser.add_argument("--fail-on-error", action="store_true", help="Exit 1 if a send failed")
    return parser.parse_args(argv)


def watch_symbols(client, args: argparse.Namespace) -> dict[str, list[str]]:
    """owner -> symbols to highlight, from --watch, the rules export, or watchlists."""
    owners: dict[str, list[str]] = {}
    if args.watch:
        owners[LOCAL_OWNER] = [s.strip().upper() for s in args.watch.split(",") if s.strip()]
    else:
        rules = load_rules_file(args.rules_file)
        if client is not None:
            rules = rules + load_rules_supabase(client)
        for rule in rules:
            if rule.active:
                owners.setdefault(rule.user_id or LOCAL_OWNER, []).append(rule.symbol)
    for owner, symbols in watchlist_symbols(client).items():
        owners[owner] = list(dict.fromkeys(symbols + owners.get(owner, [])))
    return owners


def digest_key(owner: str, session: str | None) -> str:
    return f"digest:{owner or LOCAL_OWNER}:{session or 'unknown-session'}"


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s"
    )
    args = parse_args(argv)
    started = time.monotonic()

    client = get_supabase_client() if args.from_db else None
    quotes = load_quotes(STOCKS_FILE, PRICE_DIR)
    if not quotes:
        logger.error("data/prices is empty — run jobs.update_market_data first")
        return 1 if args.fail_on_error else 0
    news = load_news(NEWS_FILE)
    # Results-day rows come from data/earnings.csv; without them the digest simply
    # omits the section instead of guessing.
    earnings = load_earnings(EARNINGS_FILE)

    owners = watch_symbols(client, args)
    owners.setdefault(LOCAL_OWNER, [])  # the market board needs no watchlist
    boards = {
        owner: build_board(quotes, news, watch=symbols, top=args.top, earnings=earnings)
        for owner, symbols in owners.items()
    }
    session = args.session or next(iter(boards.values()))["session"]

    state = delivery.load_state()
    failures = 0
    sent = 0
    skipped = 0
    for owner, board in boards.items():
        if args.session:
            board["session"] = args.session
        key = digest_key(owner, board["session"])
        if not args.force and key in state:
            skipped += 1
            continue
        subject = DIGEST_SUBJECT.format(session=board["session"] or "the week")
        text = digest_text(board)
        if args.dry_run:
            print(f"--- {subject} ({owner or 'local'}) ---\n{text}\n")
            continue
        recipient = args.to or owner_email(client, owner, fallback=ALERT_TO_EMAIL)
        outcome = delivery.send(to=recipient, subject=subject, text=text,
                                html=digest_html(board))
        if outcome.get("ok"):
            delivery.record([key], outcome)
            sent += 1
            print(f"Digest sent to {recipient or 'outbox'} — {subject}")
        else:
            failures += 1
            logger.error("Digest failed for %s: %s", recipient or owner, outcome.get("error"))

    if args.dry_run:
        print(f"Dry run: {len(boards)} digest(s) for session {session} via "
              f"{delivery.transport_name()}.")
        return 0
    board = next(iter(boards.values()))["breadth"]
    logger.info(
        "Digest run finished in %.1fs — %s sent, %s skipped, %s failed (session %s, "
        "%s symbols priced, %s advancing / %s declining over %s)",
        time.monotonic() - started, sent, skipped, failures, session, len(quotes),
        board["advancers"], board["decliners"], board["measured"],
    )
    return 1 if failures and args.fail_on_error else 0


if __name__ == "__main__":
    raise SystemExit(main())
