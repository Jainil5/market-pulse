"""Supabase client factory (server-side only).

The service-role key must never reach the browser or a public repo. When the
env vars are unset this returns ``None`` so pipeline jobs can run with zero
Supabase dependency.
"""
from __future__ import annotations

import logging

from config import SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL

logger = logging.getLogger(__name__)


def is_configured() -> bool:
    return bool(SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY)


def get_supabase_client():
    """Return a supabase-py client, or None when unconfigured."""
    if not is_configured():
        logger.info(
            "Supabase not configured (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY unset) — skipping."
        )
        return None
    # Imported lazily so the pipeline works even if the package is missing.
    from supabase import create_client

    return create_client(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
