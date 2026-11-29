"""Who gets a message: the address on file and the symbols they follow.

Both jobs need the same two lookups, so they live here rather than being
duplicated. Everything degrades to the single-user ``ALERT_TO_EMAIL`` path when
Supabase is not configured, which is how the project runs today.
"""
from __future__ import annotations

import logging

logger = logging.getLogger(__name__)


def owner_email(client, owner: str, *, fallback: str | None = None) -> str | None:
    """``user_preferences.email`` for a Supabase owner, else the fallback address.

    A user who muted email (``alert_email_enabled = false``) gets nothing, even
    if an address is on file — the alert centre toggle has to mean something.
    """
    if client is not None and owner:
        try:
            rows = (
                client.table("user_preferences")
                .select("email,alert_email_enabled")
                .eq("user_id", owner)
                .limit(1)
                .execute()
                .data
                or []
            )
            if rows:
                row = rows[0]
                if row.get("alert_email_enabled") is False:
                    logger.info("Owner %s muted email delivery", owner)
                    return None
                if row.get("email"):
                    return str(row["email"])
        except Exception as error:  # noqa: BLE001 - a missing profile is not fatal
            logger.warning("Could not read user_preferences for %s: %s", owner, error)
    return fallback or None


def watchlist_symbols(client) -> dict[str, list[str]]:
    """owner -> symbols, through watchlists -> watchlist_stocks -> stocks."""
    if client is None:
        return {}
    try:
        rows = (
            client.table("watchlist_stocks")
            .select("stock_id, watchlists(user_id), stocks(symbol)")
            .execute()
            .data
            or []
        )
    except Exception as error:  # noqa: BLE001 - the digest works without a watchlist
        logger.warning("Could not read watchlists: %s", error)
        return {}
    owners: dict[str, list[str]] = {}
    for row in rows:
        owner = str((row.get("watchlists") or {}).get("user_id") or "")
        symbol = str((row.get("stocks") or {}).get("symbol") or "").upper()
        if owner and symbol:
            owners.setdefault(owner, []).append(symbol)
    return owners
