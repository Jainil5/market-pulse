"""Outbound transports for alert emails and digests.

Two real transports (SMTP and Resend) plus `outbox`, the default: it writes the
rendered message to `data/alerts/outbox/` so the whole pipeline can be run and
inspected before any credential exists. Telegram/webhook are deliberately not
silently accepted — they report "not implemented" so a run never claims a
delivery it did not make.
"""
from __future__ import annotations

import itertools
import json
import logging
import re
import smtplib
import ssl
from datetime import UTC, datetime
from email.message import EmailMessage
from pathlib import Path
from typing import Any

import requests

from config import (
    ALERT_DIR,
    ALERT_FROM_EMAIL,
    ALERT_TO_EMAIL,
    ALERT_TRANSPORT,
    ALERT_WEBHOOK_URL,
    RESEND_API_KEY,
    SMTP_HOST,
    SMTP_PASSWORD,
    SMTP_PORT,
    SMTP_USERNAME,
)

logger = logging.getLogger(__name__)

OUTBOX_DIR = ALERT_DIR / "outbox"
STATE_FILE = ALERT_DIR / "delivered.json"
STATE_LIMIT = 5000

_SLUG_RE = re.compile(r"[^a-z0-9]+")
_SEQUENCE = itertools.count()


def transport_name() -> str:
    return (ALERT_TRANSPORT or "outbox").lower()


def configured() -> bool:
    """Can this transport actually deliver right now?"""
    name = transport_name()
    if name == "outbox":
        return True
    if name == "resend":
        return bool(RESEND_API_KEY and ALERT_FROM_EMAIL)
    if name == "smtp":
        return bool(SMTP_HOST and ALERT_FROM_EMAIL)
    return False


def send(
    *,
    to: str | None,
    subject: str,
    text: str,
    html: str | None = None,
    transport: str | None = None,
    outbox_dir: Path | None = None,
) -> dict[str, Any]:
    """Send one message. Never raises: the caller records the outcome and moves on."""
    name = (transport or transport_name()).lower()
    recipient = to or ALERT_TO_EMAIL or None

    if name == "outbox":
        return _write_outbox(
            recipient=recipient, subject=subject, text=text, html=html,
            directory=outbox_dir or OUTBOX_DIR,
        )
    if not recipient:
        return {
            "ok": False,
            "transport": name,
            "error": "no recipient (set --to or ALERT_TO_EMAIL)",
        }
    try:
        if name == "smtp":
            return _send_smtp(recipient, subject, text, html)
        if name == "resend":
            return _send_resend(recipient, subject, text, html)
        if name in {"telegram", "webhook"}:
            return {
                "ok": False,
                "transport": name,
                "error": f"{name} delivery is not implemented yet (email is)",
            }
        return {"ok": False, "transport": name, "error": f"unknown transport {name!r}"}
    except Exception as error:  # noqa: BLE001 - a bad send must not kill the run
        logger.error("Delivery via %s failed: %s", name, error)
        return {"ok": False, "transport": name, "error": str(error)[:300]}


def post_webhook(payload: dict[str, Any]) -> dict[str, Any]:
    """Opt-in JSON ping (set ALERT_WEBHOOK_URL). Kept separate from send()."""
    if not ALERT_WEBHOOK_URL:
        return {"ok": False, "error": "ALERT_WEBHOOK_URL is not set"}
    response = requests.post(ALERT_WEBHOOK_URL, json=payload, timeout=15)
    response.raise_for_status()
    return {"ok": True, "status": response.status_code}


def _write_outbox(
    *,
    recipient: str | None,
    subject: str,
    text: str,
    html: str | None,
    directory: Path,
) -> dict[str, Any]:
    directory.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    slug = _SLUG_RE.sub("-", subject.lower())[:60].strip("-")
    sequence = next(_SEQUENCE)
    name = f"{stamp}-{sequence:03d}-{slug}.txt"
    path = directory / name
    while path.exists():  # a second process in the same wall-clock second
        sequence = next(_SEQUENCE)
        name = f"{stamp}-{sequence:03d}-{slug}.txt"
        path = directory / name
    body = [
        f"To: {recipient or '(no recipient — outbox mode)'}",
        f"Subject: {subject}",
        f"Date: {stamp}",
        "",
        text,
    ]
    if html:
        body += ["", "--8-- HTML part written to the .html sibling --8--"]
        (directory / f"{name.rsplit('.', 1)[0]}.html").write_text(html, encoding="utf-8")
    path.write_text("\n".join(body), encoding="utf-8")
    logger.info("Outbox message written: %s", path)
    return {"ok": True, "transport": "outbox", "message_id": path.name, "path": str(path)}


def _send_smtp(to: str, subject: str, text: str, html: str | None) -> dict[str, Any]:
    message = EmailMessage()
    message["From"] = ALERT_FROM_EMAIL
    message["To"] = to
    message["Subject"] = subject
    message.set_content(text)
    if html:
        message.add_alternative(html, subtype="html")

    context = ssl.create_default_context()
    # 465 is implicit TLS; 587 (and 2525 for local testing) upgrade with STARTTLS.
    if SMTP_PORT == 465:
        server = smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, timeout=30, context=context)
    else:
        server = smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=30)
        if SMTP_PORT == 587:
            server.starttls(context=context)
    try:
        if SMTP_USERNAME:
            server.login(SMTP_USERNAME, SMTP_PASSWORD)
        server.send_message(message)
    finally:
        server.quit()
    logger.info("Sent alert email to %s via SMTP", to)
    return {"ok": True, "transport": "smtp", "message_id": message.get("Message-ID")}


def _send_resend(to: str, subject: str, text: str, html: str | None) -> dict[str, Any]:
    payload = {"From": ALERT_FROM_EMAIL, "To": [to], "Subject": subject, "Text": text}
    if html:
        payload["Html"] = html
    response = requests.post(
        "https://api.resend.com/emails",
        headers={
            "Authorization": f"Bearer {RESEND_API_KEY}",
            "Content-Type": "application/json",
        },
        json=payload,
        timeout=30,
    )
    response.raise_for_status()
    body = response.json() if response.content else {}
    logger.info("Sent alert email to %s via Resend (%s)", to, body.get("id"))
    return {"ok": True, "transport": "resend", "message_id": body.get("id")}


# ---------------------------------------------------------------------------
# Delivery memory — the thing that stops the same fire being emailed twice
# ---------------------------------------------------------------------------

def load_state(path: Path | None = None) -> dict[str, Any]:
    """Keys already delivered. ``path`` resolves late so tests can redirect it."""
    path = Path(path or STATE_FILE)
    try:
        state = json.loads(Path(path).read_text(encoding="utf-8"))
        return state if isinstance(state, dict) else {}
    except (FileNotFoundError, ValueError):
        return {}


def record(
    keys: list[str], outcome: dict[str, Any], path: Path | None = None
) -> dict[str, Any]:
    """Mark idempotency keys as handled and persist, once per call.

    A key is only remembered when the send actually succeeded: a failed email
    should be retried by the next run rather than silently swallowed.
    """
    path = Path(path or STATE_FILE)
    if not keys or not outcome.get("ok"):
        return load_state(path)
    state = load_state(path)
    entry = {
        "at": datetime.now(UTC).isoformat(timespec="seconds"),
        "transport": outcome.get("transport"),
        "message_id": outcome.get("message_id"),
    }
    for key in keys:
        state[key] = entry
    if len(state) > STATE_LIMIT:  # oldest first — keys are insertion ordered
        state = dict(list(state.items())[-STATE_LIMIT:])
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    tmp = Path(f"{path}.tmp")
    tmp.write_text(json.dumps(state, indent=1), encoding="utf-8")
    tmp.replace(path)
    return state
