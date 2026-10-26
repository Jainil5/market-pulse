"""Central configuration for the MarketPulse backend."""
from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent

# Load backend/.env first, then repo-root .env (backend values win).
load_dotenv(BACKEND_DIR / ".env")
load_dotenv(ROOT_DIR / ".env")

# ---------------------------------------------------------------------------
# Local data store (gitignored)
# ---------------------------------------------------------------------------
DATA_DIR = Path(os.getenv("MARKETPULSE_DATA_DIR", str(ROOT_DIR / "data")))
STOCKS_FILE = DATA_DIR / "stocks.csv"
PRICE_DIR = DATA_DIR / "prices"

# ---------------------------------------------------------------------------
# Stock universe sources (NSE archives CSVs)
# ---------------------------------------------------------------------------
UNIVERSE_URLS = {
    "nifty200": "https://archives.nseindia.com/content/indices/ind_nifty200list.csv",
    "nifty100": "https://archives.nseindia.com/content/indices/ind_nifty100list.csv",
}
DEFAULT_UNIVERSE = "nifty200"

# Browser-like headers: NSE rejects default python user agents.
NSE_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "Accept": "text/csv,application/octet-stream,*/*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://www.nseindia.com/",
}

# ---------------------------------------------------------------------------
# Fetch behaviour
# ---------------------------------------------------------------------------
PRICE_BACKFILL_YEARS = int(os.getenv("PRICE_BACKFILL_YEARS", "1"))
FETCH_MAX_RETRIES = int(os.getenv("FETCH_MAX_RETRIES", "3"))
FETCH_BACKOFF_BASE_SECONDS = float(os.getenv("FETCH_BACKOFF_BASE_SECONDS", "2"))

# ---------------------------------------------------------------------------
# Supabase (optional — sync is skipped when unset)
# ---------------------------------------------------------------------------
SUPABASE_URL = os.getenv("SUPABASE_URL", "")
SUPABASE_SERVICE_ROLE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")

IST_TIMEZONE = "Asia/Kolkata"
