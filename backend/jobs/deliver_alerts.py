"""Alert delivery job: evaluate stored rules and send what newly fired.

The browser board (``frontend/components/alert-center.tsx``) shows live alert
states but forgets everything on reload, so it cannot email. This job is the
memory: it reads the same rules from ``data/alerts/rules.json`` (exported by the
alert centre) and/or Supabase ``alert_rules``, evaluates them against the CSV
store, and delivers only fires it has not already sent.

Usage (from the backend/ directory, with the venv active):

    python -m jobs.deliver_alerts                    # file rules -> outbox
    python -m jobs.deliver_alerts --dry-run          # print, send nothing
    python -m jobs.deliver_alerts --to me@x.com --channels email
    python -m jobs.deliver_alerts --from-db          # also read Supabase alert_rules
    python -m jobs.deliver_alerts --from-db --queue  # and write notification_jobs
    python -m jobs.deliver_alerts --session 2026-11-27 --fail-on-error

With ``ALERT_TRANSPORT=outbox`` (the default) each message lands in
``data/alerts/outbox/`` — no credentials needed, which makes the whole path
testable before an SMTP or Resend key exists.
"""
from __future__ import annotations

import argparse
import logging
import time
from collections import defaultdict
from datetime import UTC, datetime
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
from services.alerts.board import market_session
from services.alerts.engine import evaluate_rules
from services.alerts.recipients import owner_email
from services.alerts.rules import (
    AlertRule,
    filter_channels,
    load_rules_file,
    load_rules_supabase,
)
from services.alerts.templates import alert_html, alert_subject, alert_text
from services.market_data.read import load_earnings, load_news, load_quotes

logger = logging.getLogger("jobs.deliver_alerts")

# Rules loaded from the JSON export belong to whoever runs the job.
LOCAL_OWNER = ""


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Deliver Market Intelligence alerts")
    parser.add_argument(
        "--rules-file",
        type=Path,
        default=ALERT_RULES_FILE,
        help=f"JSON exported by the alert centre (default {ALERT_RULES_FILE})",
    )
    parser.add_argument(
        "--from-db",
        action="store_true",
        help="Also load alert_rules from Supabase (needs SUPABASE_* env)",
    )
    parser.add_argument(
        "--queue",
        action="store_true",
        help="Record each send in Supabase notification_jobs (implies --from-db)",
    )
    parser.add_argument("--to", default=None, help="Override recipient for every alert")
    parser.add_argument(
        "--channels",
        default=None,
        help="Only deliver rules carrying these channels (comma-separated, e.g. email)",
    )
    parser.add_argument(
        "--session", default=None, help="Session date the numeric rules refer to"
    )
    parser.add_argument(
        "--max-per-message", type=int, default=25, help="Cap fires bundled into one email"
    )
    parser.add_argument("--dry-run", action="store_true", help="Report without sending")
    parser.add_argument(
        "--fail-on-error", action="store_true", help="Exit 1 if any send failed"
    )
    return parser.parse_args(argv)


def resolve_rules(args: argparse.Namespace, client) -> list[AlertRule]:
    """File export first, Supabase rows next, newest definition wins."""
    rules = load_rules_file(args.rules_file)
    logger.info("Loaded %s rule(s) from %s", len(rules), args.rules_file)
    if (args.from_db or args.queue) and client is not None:
        db_rules = load_rules_supabase(client)
        logger.info("Loaded %s rule(s) from Supabase alert_rules", len(db_rules))
        by_key = {(rule.user_id or LOCAL_OWNER, rule.id): rule for rule in rules}
        for rule in db_rules:
            by_key[(rule.user_id or LOCAL_OWNER, rule.id)] = rule
        rules = list(by_key.values())
    elif args.from_db or args.queue:
        logger.info("Supabase not configured — file rules only")
    return rules


def _utc_stamp() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def log_fires(client, session: str | None, group: list, outcome: dict) -> None:
    """Record each fire in alert_fires — the audit trail behind an email."""
    if client is None:
        return
    rows = [
        {
            "idempotency_key": evaluation.key,
            "user_id": evaluation.rule.user_id or LOCAL_OWNER or None,
            "symbol": evaluation.rule.symbol,
            "kind": evaluation.rule.kind,
            "session_date": session,
            "detail": evaluation.detail,
            "payload": {"note": evaluation.rule.note, "channels": evaluation.rule.channels},
            "delivered_via": outcome.get("transport"),
            "provider_message_id": outcome.get("message_id"),
        }
        for evaluation in group
        if evaluation.key and evaluation.rule.user_id
    ]
    if not rows:  # file-only rules have no owner uuid to attribute a fire to
        return
    try:
        client.table("alert_fires").upsert(rows, on_conflict="idempotency_key").execute()
    except Exception as error:  # noqa: BLE001 - the alert itself already went out
        logger.error("Could not record alert_fires rows: %s", error)


def enqueue(client, *, owner: str, keys: list[str], payload: dict, outcome: dict) -> None:
    """Mirror the send into notification_jobs so a real worker can retry/report."""
    if client is None or not keys:
        return
    row = {
        "user_id": owner or "00000000-0000-0000-0000-000000000000",
        "notification_type": "event_alert",
        "idempotency_key": keys[0] if len(keys) == 1 else f"{keys[0]}+{len(keys) - 1}more",
        "payload": payload,
        "status": "sent" if outcome.get("ok") else "failed",
        "attempt_count": 1,
        "provider_message_id": outcome.get("message_id"),
        "last_error": None if outcome.get("ok") else outcome.get("error"),
        "sent_at": None if not outcome.get("ok") else _utc_stamp(),
    }
    try:
        client.table("notification_jobs").upsert(row, on_conflict="idempotency_key").execute()
    except Exception as error:  # noqa: BLE001 - the email already went out
        logger.error("Could not record notification_jobs row: %s", error)


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s"
    )
    args = parse_args(argv)
    started = time.monotonic()
    channels = (
        {c.strip() for c in args.channels.split(",") if c.strip()} if args.channels else None
    )
    client = get_supabase_client() if (args.from_db or args.queue) else None
    rules = [rule for rule in resolve_rules(args, client) if rule.active]
    rules = filter_channels(rules, channels)
    if not rules:
        logger.warning(
            "No active rules to deliver. Create alerts in the app, then export "
            "rules to %s (or pass --rules-file).",
            args.rules_file,
        )
        return 0

    quotes = load_quotes(STOCKS_FILE, PRICE_DIR)
    news = load_news(NEWS_FILE)
    # Results-day rules (results_beat/results_miss) read data/earnings.csv; an
    # empty store just means those rules report "run the fundamentals job".
    earnings = load_earnings(EARNINGS_FILE)
    if not quotes:
        logger.error("data/prices is empty — run jobs.update_market_data first")
        return 1 if args.fail_on_error else 0
    session = args.session or market_session(quotes)

    state = delivery.load_state()
    seen = set(state)
    result = evaluate_rules(
        rules, quotes, news, seen=seen, session=session, earnings=earnings
    )
    fired, suppressed, counts = result["fired"], result["suppressed"], result["counts"]
    logger.info(
        "Store: %s symbols priced, %s news rows, %s symbols with earnings, session %s "
        "| %s fired, %s already sent",
        len(quotes), len(news), len(earnings), session, len(fired), len(suppressed),
    )

    if not fired:
        print(
            f"Nothing new to send — {counts['triggered']} triggered "
            f"({len(suppressed)} already delivered), {counts['watching']} watching, "
            f"{counts['stale']} need price data."
        )
        return 0

    if args.dry_run:
        for evaluation in fired:
            print(f"[dry-run] {evaluation.key}\n    {evaluation.detail}")
        print(f"Dry run: {len(fired)} alert(s) would be delivered via {delivery.transport_name()}.")
        return 0

    by_owner: dict[str, list] = defaultdict(list)
    for evaluation in fired:
        by_owner[evaluation.rule.user_id or LOCAL_OWNER].append(evaluation)

    failures = 0
    for owner, group in by_owner.items():
        group = group[: args.max_per_message]
        keys = [evaluation.key for evaluation in group if evaluation.key]
        recipient = args.to or owner_email(client, owner, fallback=ALERT_TO_EMAIL)
        subject = alert_subject(group, session)
        text = alert_text(group, session, counts)
        html = alert_html(group, session, counts)
        outcome = delivery.send(to=recipient, subject=subject, text=text, html=html)
        if outcome.get("ok"):
            delivery.record(keys, outcome)
            print(f"Delivered {len(group)} alert(s) to {recipient or 'outbox'} — {subject}")
        else:
            failures += 1
            logger.error("Delivery failed for %s: %s", recipient or owner, outcome.get("error"))
        if args.queue:
            enqueue(
                client,
                owner=owner,
                keys=keys,
                payload={"subject": subject, "fired": keys, "session": session},
                outcome=outcome,
            )
            log_fires(client, session, group, outcome)

    logger.info("Deliver run finished in %.1fs", time.monotonic() - started)
    return 1 if failures and args.fail_on_error else 0


if __name__ == "__main__":
    raise SystemExit(main())
