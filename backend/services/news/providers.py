"""News providers for MarketPulse news ingestion.

Open sources, none of which needs an API key:

- ``google_news``  Google News RSS search, scoped to Indian English results.
- ``yfinance``     per-ticker headlines from Yahoo Finance (already a backend dep).
- ``gdelt``        GDELT DOC 2.0, an open-data index of global news.
- ``bse_corporate`` BSE India corporate announcements, scraped with Scrapling
  (see ``services/news/bse_corporate.py``; optional ``[news]`` extra).

Every provider returns the same raw shape so ``fetch_news`` can normalize,
deduplicate, and map articles to stocks without caring where they came from::

    {"provider", "title", "url", "publisher", "published_at", "excerpt", "external_id"}

Two registry contracts, distinguished by scope:

- stock scope: ``fn(stock: dict, *, limit: int, hours: int) -> list[dict]`` — one
  query per stock, with the record from ``fetch_news.load_stock_list``.
- market scope: ``fn(stocks: list[dict], *, limit: int, hours: int) -> list[dict]``
  — one pull that already covers the whole market (BSE disclosures), so the job
  does not loop over tickers. ``is_market_scope()`` tells them apart.
"""
from __future__ import annotations

import html
import json
import re
import xml.etree.ElementTree as ET
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit

import requests
import yfinance as yf

from config import NSE_HEADERS

HTTP_TIMEOUT = 20

GOOGLE_NEWS_RSS = "https://news.google.com/rss/search"
GDELT_DOC_API = "https://api.gdeltproject.org/api/v2/doc/doc"
GDELT_TIME_FORMAT = "%Y%m%dT%H%M%SZ"

PROVIDER_HEADERS = {
    "User-Agent": NSE_HEADERS["User-Agent"],
    "Accept": "*/*",
}


def http_get(
    url: str, params: dict | None = None, headers: dict | None = None
) -> requests.Response:
    """Single HTTP seam so tests can monkeypatch every provider at once."""
    response = requests.get(
        url, params=params, headers=headers or PROVIDER_HEADERS, timeout=HTTP_TIMEOUT
    )
    response.raise_for_status()
    return response


def parse_timestamp(value: object) -> datetime | None:
    """Best-effort provider timestamp parse: epoch, ISO-8601, RFC-2822, GDELT."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(float(value), tz=UTC)

    text = str(value).strip()
    if not text:
        return None
    if text.isdigit() and len(text) >= 9:
        return datetime.fromtimestamp(float(text), tz=UTC)

    try:
        parsed = datetime.strptime(text, GDELT_TIME_FORMAT).replace(tzinfo=UTC)
        return parsed
    except ValueError:
        pass

    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        try:
            parsed = parsedate_to_datetime(text)
        except (ValueError, TypeError):
            return None

    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def to_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value.astimezone(UTC) if value.tzinfo else value.replace(tzinfo=UTC)


def strip_company_suffix(company_name: str) -> str:
    """'Reliance Industries Ltd' -> 'Reliance Industries' (better search query)."""
    name = re.sub(
        r"\b(ltd\.?|limited|inc\.?|l\.?p\.?|plc|corp\.?|corporation|company|co\.?|"
        r"holdings|hldts)\b",
        " ",
        str(company_name),
        flags=re.IGNORECASE,
    )
    return re.sub(r"\s+", " ", name).strip(" ,.")


def google_window(hours: int) -> str:
    """Smallest Google ``when:`` bucket that still covers the requested lookback."""
    if hours <= 24:
        return "24h"
    days = -(-hours // 24)  # ceil
    return f"{min(days, 30)}d"


# ---------------------------------------------------------------------------
# yfinance
# ---------------------------------------------------------------------------
def yahoo_news(yahoo_ticker: str) -> list:
    """Raw news list for a ticker; item shape varies across yfinance releases."""
    return list(yf.Ticker(yahoo_ticker).news or [])


def _candidate_urls(source: dict) -> list[str]:
    urls = []
    for key in ("canonicalUrl", "clickThroughUrl", "storyUrl", "link", "url"):
        value = source.get(key)
        if isinstance(value, dict):
            value = value.get("url")
        if isinstance(value, str) and value.strip():
            urls.append(value.strip())
    return urls


def normalize_yahoo_item(item: dict, provider: str = "yfinance") -> dict | None:
    """Flatten old/new yfinance news dicts into the raw provider shape."""
    if not isinstance(item, dict):
        return None
    content = item.get("content") if isinstance(item.get("content"), dict) else item

    title = str(content.get("title") or "").strip()
    urls = _candidate_urls(content) + _candidate_urls(item)
    if not title or not urls:
        return None

    publisher = ""
    for candidate in (content.get("provider"), item.get("provider")):
        if isinstance(candidate, dict):
            publisher = candidate.get("displayName") or publisher
    publisher = publisher or str(content.get("publisher") or item.get("publisher") or "")

    return {
        "provider": provider,
        "title": title,
        "url": urls[0],
        "publisher": publisher,
        "published_at": to_utc(
            parse_timestamp(content.get("pubDate") or item.get("providerPublishTime"))
        ),
        "excerpt": str(content.get("summary") or content.get("description") or "").strip(),
        "external_id": str(item.get("id") or content.get("id") or "") or None,
    }


def fetch_yfinance(stock: dict, *, limit: int, hours: int) -> list[dict]:
    ticker = stock.get("yahoo_ticker") or f"{stock['symbol']}.NS"
    cutoff = datetime.now(UTC).timestamp() - hours * 3600
    items = yahoo_news(ticker)
    # yfinance gives no time filter: keep the newest ``limit`` within the window.
    kept: list[dict] = []
    for item in items[: limit * 3]:
        raw = normalize_yahoo_item(item)
        if raw is None:
            continue
        published = raw["published_at"]
        if published is not None and published.timestamp() < cutoff:
            continue
        kept.append(raw)
        if len(kept) >= limit:
            break
    return kept


# ---------------------------------------------------------------------------
# Google News RSS
# ---------------------------------------------------------------------------
def clean_html(text: str | None) -> str:
    if not text:
        return ""
    without_tags = re.sub(r"<[^>]+>", " ", text)
    return re.sub(r"\s+", " ", html.unescape(without_tags)).strip()


def split_google_title(title: str) -> tuple[str, str]:
    """Google News RSS titles are ``'Headline - Publisher'``."""
    if " - " in title:
        headline, _, publisher = title.rpartition(" - ")
        return headline.strip(), publisher.strip()
    return title, ""


def publisher_name(text: str) -> str:
    """Google sometimes puts the outlet's URL where the name should be."""
    cleaned = clean_html(text)
    if cleaned.lower().startswith(("http://", "https://")):
        return urlsplit(cleaned).netloc.removeprefix("www.")
    return cleaned


def fetch_google_news(stock: dict, *, limit: int, hours: int) -> list[dict]:
    name = strip_company_suffix(stock["company_name"]) or stock["symbol"]
    params = {
        # Phrase-search the company name only: a bare ticker OR'd in ("LT") matches
        # unrelated copy ("Lt Gen …").
        "q": f'"{name}" when:{google_window(hours)}',
        "hl": "en-IN",
        "gl": "IN",
        "ceid": "IN:en",
    }
    return parse_google_rss(http_get(GOOGLE_NEWS_RSS, params=params).text, limit)


def parse_google_rss(xml_text: str, limit: int) -> list[dict]:
    """Parse a Google News RSS feed into raw provider dicts."""
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError as error:
        raise ValueError(f"Unparseable Google News RSS payload: {error}") from error

    raws: list[dict] = []
    for item in root.iter("item"):
        title = clean_html(item.findtext("title"))
        link = (item.findtext("link") or "").strip()
        if not title or not link:
            continue

        headline, trailing_publisher = split_google_title(title)
        source = item.find("source")
        publisher = publisher_name(source.text) if source is not None and source.text else ""
        raws.append(
            {
                "provider": "google_news",
                "title": headline,
                "url": link,
                "publisher": publisher or trailing_publisher,
                "published_at": to_utc(parse_timestamp(item.findtext("pubDate"))),
                "excerpt": clean_html(item.findtext("description"))[:1000],
                "external_id": (item.findtext("guid") or "").strip() or None,
            }
        )
        if len(raws) >= limit:
            break
    return raws


# ---------------------------------------------------------------------------
# GDELT DOC 2.0
# ---------------------------------------------------------------------------
def fetch_gdelt(stock: dict, *, limit: int, hours: int) -> list[dict]:
    name = strip_company_suffix(stock["company_name"]) or stock["symbol"]
    params = {
        "query": f'"{name}" sourcelang:eng',
        "mode": "ArtList",
        "format": "json",
        "maxrecords": max(1, min(limit, 75)),
        "timespan": f"{max(1, round(hours / 24))}d",
        "sort": "DateDesc",
    }
    return parse_gdelt(http_get(GDELT_DOC_API, params=params).text, limit)


def parse_gdelt(payload: str, limit: int) -> list[dict]:
    """Parse a GDELT ``ArtList`` JSON response; empty bodies mean 'no results'."""
    text = payload.strip()
    if not text:
        return []
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        # GDELT answers plain text when the query is too broad or rate-limited.
        return []

    raws: list[dict] = []
    for article in data.get("articles") or []:
        title = str(article.get("title") or "").strip()
        url = str(article.get("url") or "").strip()
        if not title or not url:
            continue
        raws.append(
            {
                "provider": "gdelt",
                "title": title,
                "url": url,
                "publisher": str(article.get("domain") or "").strip(),
                "published_at": to_utc(parse_timestamp(article.get("seendate"))),
                "excerpt": "",
                "external_id": None,
            }
        )
        if len(raws) >= limit:
            break
    return raws


def fetch_bse_corporate(stocks: list[dict], *, limit: int, hours: int) -> list[dict]:
    """Market-scope adapter for the BSE scraper.

    Imported lazily on purpose: ``bse_corporate`` reads ``parse_timestamp`` from
    this module, so a top-level import would be circular, and its Scrapling
    dependency is an optional extra that must stay out of the base install.
    """
    from services.news.bse_corporate import fetch_bse_announcements

    return fetch_bse_announcements(stocks, limit=limit, hours=hours)


PROVIDERS = {
    "yfinance": fetch_yfinance,
    "google_news": fetch_google_news,
    "gdelt": fetch_gdelt,
    "bse_corporate": fetch_bse_corporate,
}
# Sources that already return the whole market in one pull (see split_scope).
MARKET_SCOPE = frozenset({"bse_corporate"})
# Google News RSS first: it is the most reliable keyless source. yfinance news is
# region-dependent (Yahoo serves an empty list from some IPs), and keyless GDELT
# throttles hard, so it stays opt-in via --sources.
DEFAULT_PROVIDERS = ("google_news", "yfinance")


def resolve_providers(names: list[str] | tuple[str, ...] | None = None) -> dict:
    """Map source names to fetch callables, rejecting unknown ones early."""
    selected = list(names) if names else list(DEFAULT_PROVIDERS)
    unknown = sorted(set(selected) - set(PROVIDERS))
    if unknown:
        raise ValueError(f"Unknown news source(s) {unknown}. Options: {sorted(PROVIDERS)}")
    return {name: PROVIDERS[name] for name in selected}


def is_market_scope(name: str) -> bool:
    """True when a source pulls the whole market in one call instead of per stock."""
    return name in MARKET_SCOPE


def split_scope(names: list[str] | tuple[str, ...]) -> tuple[list[str], list[str]]:
    """Split selected sources into (market-scope, stock-scope) call order."""
    market = [name for name in names if is_market_scope(name)]
    return market, [name for name in names if name not in market]
