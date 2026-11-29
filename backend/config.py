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
# Fundamentals snapshot (one row per symbol) and earnings history (one row per
# symbol/report date) — see services/market_data/fetch_fundamentals.
FUNDAMENTALS_FILE = DATA_DIR / "fundamentals.csv"
EARNINGS_FILE = DATA_DIR / "earnings.csv"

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
# Politeness delay between Yahoo fundamentals calls, in seconds.
FUNDAMENTALS_REQUEST_INTERVAL = float(os.getenv("FUNDAMENTALS_REQUEST_INTERVAL", "0.35"))

# ---------------------------------------------------------------------------
# News ingestion (keyless open sources) — CSV store in data/news/
# ---------------------------------------------------------------------------
NEWS_DIR = DATA_DIR / "news"
NEWS_FILE = NEWS_DIR / "articles.csv"
# Seed universe used only when data/stocks.csv does not exist yet.
DEFAULT_STOCKS_FILE = BACKEND_DIR / "services" / "news" / "default_stocks.csv"

# Lookback window for each run, in hours.
NEWS_LOOKBACK_HOURS = int(os.getenv("NEWS_LOOKBACK_HOURS", "24"))
# Cap on articles kept per stock per source.
NEWS_MAX_PER_QUERY = int(os.getenv("NEWS_MAX_PER_QUERY", "15"))
# Politeness delay between provider calls, in seconds.
NEWS_REQUEST_INTERVAL = float(os.getenv("NEWS_REQUEST_INTERVAL", "0.5"))
# Articles older than this are pruned from the CSV store.
NEWS_MAX_AGE_DAYS = int(os.getenv("NEWS_MAX_AGE_DAYS", "30"))
# Machine readings of each article (event type, sentiment, importance).
NEWS_ANALYSIS_FILE = NEWS_DIR / "analyses.csv"
# Optional OpenAI-compatible endpoint for event classification. Without a key the
# classifier stays on its keyword rules and records method="rules" per article.
NEWS_LLM_URL = os.getenv("NEWS_LLM_URL", "https://api.openai.com/v1/chat/completions")
NEWS_LLM_API_KEY = os.getenv("NEWS_LLM_API_KEY", "")
NEWS_LLM_MODEL = os.getenv("NEWS_LLM_MODEL", "gpt-4o-mini")
# How stale the fundamentals snapshot is allowed to get before status warns.
FUNDAMENTALS_MAX_AGE_DAYS = int(os.getenv("FUNDAMENTALS_MAX_AGE_DAYS", "14"))

# ---------------------------------------------------------------------------
# BSE corporate announcements (scraped with Scrapling's stealth browser)
# ---------------------------------------------------------------------------
# Page (or JSON resource) the disclosure rows are read from.
BSE_ANNOUNCEMENTS_URL = os.getenv(
    "BSE_ANNOUNCEMENTS_URL", "https://www.bseindia.com/corporateannouncement/"
)
# Browser navigation timeout in milliseconds.
BSE_FETCH_TIMEOUT_MS = int(os.getenv("BSE_FETCH_TIMEOUT_MS", "45000"))
# Rows pulled per run from market-wide sources (one pull covers every company).
NEWS_MARKET_LIMIT = int(os.getenv("NEWS_MARKET_LIMIT", "200"))

# ---------------------------------------------------------------------------
# Alert + digest delivery (jobs.deliver_alerts, jobs.send_digest)
# ---------------------------------------------------------------------------
# outbox (default) writes rendered messages to data/alerts/outbox/ so the whole
# path can be tested with no credentials. smtp and resend deliver for real.
ALERT_DIR = DATA_DIR / "alerts"
# JSON the alert centre exports ("Download rules for the delivery worker").
ALERT_RULES_FILE = ALERT_DIR / "rules.json"
ALERT_TRANSPORT = os.getenv("ALERT_TRANSPORT", "outbox")
ALERT_FROM_EMAIL = os.getenv("ALERT_FROM_EMAIL", "")
# Fallback recipient for single-user/self-hosted runs; per-user rules use their
# own address from Supabase auth when the DB is configured.
ALERT_TO_EMAIL = os.getenv("ALERT_TO_EMAIL", "")
RESEND_API_KEY = os.getenv("RESEND_API_KEY", "")
SMTP_HOST = os.getenv("SMTP_HOST", "")
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USERNAME = os.getenv("SMTP_USERNAME", "")
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD", "")
# Optional JSON ping alongside email (not a substitute — send() reports it).
ALERT_WEBHOOK_URL = os.getenv("ALERT_WEBHOOK_URL", "")

# ---------------------------------------------------------------------------
# Supabase (optional — sync is skipped when unset)
# ---------------------------------------------------------------------------
SUPABASE_URL = os.getenv("SUPABASE_URL", "")
SUPABASE_SERVICE_ROLE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")

IST_TIMEZONE = "Asia/Kolkata"
