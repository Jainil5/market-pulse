"""Alert rules: the shape the browser stores, the JSON export, and Supabase rows.

Rule semantics live in ``frontend/lib/alerts.ts``; ``engine.py`` is the Python
mirror so the delivery worker agrees with the board the user is looking at.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

NUMERIC_KINDS = {"price_above", "price_below", "change_up", "change_down", "volume_spike"}
TEXT_KINDS = {"news_keyword", "news_source"}
# Results-day kinds: numeric threshold (minimum surprise %), but they dedupe per
# report date rather than per session, so they are not in NUMERIC_KINDS.
SURPRISE_KINDS = {"results_beat", "results_miss"}
ALL_KINDS = NUMERIC_KINDS | TEXT_KINDS | SURPRISE_KINDS

CHANNEL_LABELS = {
    "app": "In-app board",
    "email": "Email",
    "telegram": "Telegram",
    "webhook": "Webhook",
}


@dataclass(slots=True)
class AlertRule:
    id: str
    symbol: str
    kind: str
    value: float | str
    channels: list[str] = field(default_factory=lambda: ["app"])
    active: bool = True
    note: str = ""
    user_id: str | None = None  # Supabase uid, when the rule came from the DB

    @property
    def numeric(self) -> float | None:
        return self.value if isinstance(self.value, (int, float)) else None

    @property
    def text(self) -> str:
        return str(self.value)

    def describe(self) -> str:
        if self.kind in TEXT_KINDS:
            return f"{self.symbol}: news matching “{self.text}”"
        if self.kind == "volume_spike":
            unit = "× avg volume"
        elif self.kind.startswith("change") or self.kind in SURPRISE_KINDS:
            unit = "%"
        else:
            unit = "₹"
        return f"{self.symbol}: {self.kind.replace('_', ' ')} {self.value:g}{unit}"

    def as_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "symbol": self.symbol,
            "kind": self.kind,
            "value": self.value,
            "channels": self.channels,
            "active": self.active,
            "note": self.note,
        }


def parse_rule(payload: Any, *, user_id: str | None = None) -> AlertRule | None:
    """Accept the browser export and Supabase rows; drop anything unusable.

    Bad rules are skipped rather than raising: one malformed row must not stop
    a delivery run for everybody else.
    """
    if not isinstance(payload, dict):
        return None
    kind = str(payload.get("kind") or "")
    symbol = str(payload.get("symbol") or "").upper().strip()
    rule_id = str(payload.get("id") or "") or f"{symbol}:{kind}"
    if kind not in ALL_KINDS or not symbol:
        logger.warning("Skipping alert rule %s: unknown kind %r or empty symbol", rule_id, kind)
        return None

    raw_value = payload.get("value")
    if kind in NUMERIC_KINDS | SURPRISE_KINDS:
        try:
            value: float | str = float(raw_value)
        except (TypeError, ValueError):
            logger.warning("Skipping %s: %s needs a number, got %r", rule_id, kind, raw_value)
            return None
    else:
        value = str(raw_value or "").strip()
        if not value:
            logger.warning("Skipping %s: %s needs text", rule_id, kind)
            return None

    channels = payload.get("channels") or ["app"]
    if isinstance(channels, str):
        channels = [part.strip() for part in channels.split(",") if part.strip()]
    active = payload.get("active", True)
    if isinstance(active, str):
        active = active.lower() not in {"false", "0", "no"}

    return AlertRule(
        id=rule_id,
        symbol=symbol,
        kind=kind,
        value=value,
        channels=[str(channel) for channel in channels],
        active=bool(active),
        note=str(payload.get("note") or ""),
        user_id=user_id or (str(payload["user_id"]) if payload.get("user_id") else None),
    )


def load_rules_file(path: Path) -> list[AlertRule]:
    """Read the JSON the alert centre exports (a list, or ``{"rules": [...]}``)."""
    try:
        document = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError:
        logger.info("No rules file at %s", path)
        return []
    except ValueError as error:
        logger.error("%s is not valid JSON: %s", path, error)
        return []
    rows = document.get("rules") if isinstance(document, dict) else document
    if not isinstance(rows, list):
        logger.error("Expected a list of rules in %s", path)
        return []
    return [rule for rule in (parse_rule(row) for row in rows) if rule]


def load_rules_supabase(client) -> list[AlertRule]:
    """Active rules for every user, straight from ``public.alert_rules``."""
    if client is None:
        return []
    try:
        response = (
            client.table("alert_rules")
            .select("id,user_id,symbol,kind,value,channels,active,note")
            .eq("active", True)
            .execute()
        )
    except Exception as error:  # noqa: BLE001 - degrade to file-only rules
        logger.error("Could not read alert_rules from Supabase: %s", error)
        return []
    rules = [parse_rule(row, user_id=str(row.get("user_id") or "")) for row in response.data or []]
    return [rule for rule in rules if rule]


def filter_channels(rules: list[AlertRule], channels: set[str] | None) -> list[AlertRule]:
    if not channels:
        return rules
    return [rule for rule in rules if channels.intersection(rule.channels)]
