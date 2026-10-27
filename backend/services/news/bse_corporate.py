"""BSE India corporate announcements (exchange disclosures) scraper.

Why this source: every disclosure a listed company files with BSE — board
meetings, results, orders, pledges, resignations — appears here within minutes.
One market-wide pull per run therefore covers *every* update for every stock on
our list, instead of one query per ticker.

Transport is Scrapling's ``StealthyFetcher``: ``bseindia.com`` sits behind
Akamai and answers ``403 Access Denied`` to plain HTTP clients, so we drive a
real headless Chromium session (Scrapling's fingerprint-hardened build) and
read what the page itself renders. Scrapling is an optional extra
(``pip install -e ".[news]"`` then ``scrapling install``); this module imports
cleanly without it so the rest of the pipeline and CI are unaffected.

Parsing is deliberately shape-tolerant: BSE serves either JSON (their XHR
endpoint) or a rendered HTML grid, and both column names and layout drift, so
fields are matched case-insensitively against an alias table and HTML columns
are located by their header labels rather than fixed positions.
"""
from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from html.parser import HTMLParser
from urllib.parse import quote, urljoin
from zoneinfo import ZoneInfo

from config import BSE_ANNOUNCEMENTS_URL, BSE_FETCH_TIMEOUT_MS, IST_TIMEZONE
from services.news.providers import parse_timestamp, to_utc

logger = logging.getLogger(__name__)

PUBLISHER = "BSE India"

# BSE stamps disclosures in Indian time as day/month/year, which is none of the
# generic formats ``providers.parse_timestamp`` knows.
BSE_TIME_FORMATS = (
    "%d/%m/%Y %H:%M:%S",
    "%d-%m-%Y %H:%M:%S",
    "%d/%m/%Y %H:%M",
    "%d/%m/%Y",
    "%d-%m-%Y",
)

# Browser headers the page expects; Scrapling still owns the real fingerprint.
BSE_HEADERS = {
    "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-IN,en;q=0.9",
    "Referer": "https://www.bseindia.com/",
}

# Row-level fields, matched case-insensitively against provider key names.
FIELD_ALIASES: dict[str, tuple[str, ...]] = {
    "company_name": ("company name", "companyname", "comp name", "scrip name", "company"),
    "scrip_code": ("bse code", "bsecode", "scrip code", "scripcode", "symbolid", "code"),
    "description": ("description", "desc", "title", "particulars", "disclosure"),
    "headline": ("headline", "text", "app desc", "details", "remark"),
    "category": ("category", "category type", "type"),
    "subcategory": ("sub category", "subcategory", "subcat", "category head"),
    "published": ("published at", "pub date", "publish date", "bse date", "rounding date", "date"),
    "document_url": ("attachment", "attachment url", "pdf", "pdf link", "pdf name",
                     "doc link", "wb link", "source"),
    "reference_id": ("id", "announcement id", "brmdtgsno", "gsno", "rounding id", "ref no"),
}

# Header labels of the rendered grid -> field name.
HEADER_LABELS: dict[str, tuple[str, ...]] = {
    "scrip_code": ("bse code", "scrip code", "code", "bsecode"),
    "company_name": ("company name", "company", "scrip name"),
    "description": ("description", "particulars", "disclosure", "news/headline"),
    "category": ("category type", "category", "type"),
    "subcategory": ("sub category", "sub-category", "subcategory"),
    "published": ("dissemination date", "rounding date", "date & time", "date/time", "date"),
    "document_url": ("source", "document", "pdf"),
}
# Column order when the grid ships no recognizable header row.
POSITIONAL_ORDER = (
    "scrip_code",
    "company_name",
    "description",
    "category",
    "subcategory",
    "published",
    "document_url",
)
MIN_ROW_CELLS = 3


# ---------------------------------------------------------------------------
# Transport
# ---------------------------------------------------------------------------
def stealthy_fetcher() -> Callable:
    """Lazy accessor for Scrapling so the module works without the extra installed."""
    try:
        from scrapling.fetchers import StealthyFetcher
    except ImportError as error:  # pragma: no cover - depends on optional extra
        raise RuntimeError(
            "BSE scraping needs the optional news extras: "
            'pip install -e ".[news]" && scrapling install'
        ) from error
    return StealthyFetcher


def fetch_document(url: str) -> str:
    """Fetch one BSE document through the stealth browser; raise on non-200."""
    fetcher = stealthy_fetcher()
    response = fetcher.fetch(
        url,
        headless=True,
        disable_resources=True,
        network_idle=True,
        timeout=BSE_FETCH_TIMEOUT_MS,
        extra_headers=BSE_HEADERS,
    )
    status = getattr(response, "status", 0)
    if status != 200:
        hint = (
            " — BSE's Akamai edge blocks datacenter/cloud exit IPs outright, so run "
            "this source from a residential/India IP or an IPv6-enabled host"
            if status == 403
            else ""
        )
        raise RuntimeError(f"BSE returned HTTP {status} for {url}{hint}")
    body = getattr(response, "body", None)
    return body.decode("utf-8", "replace") if isinstance(body, bytes) else str(response)


# ---------------------------------------------------------------------------
# Parsing
# ---------------------------------------------------------------------------
def _clean_key(key: object) -> str:
    return re.sub(r"[^a-z]", "", str(key).lower())


# Pre-built lookup sets: every spelling of a field plus the field name itself, so
# JSON bodies, HTML headers, and our own canonical dicts all resolve the same way.
ALIAS_KEYS: dict[str, set[str]] = {
    field: {_clean_key(alias) for alias in (*names, field)}
    for field, names in FIELD_ALIASES.items()
}


def lookup_field(record: dict, field: str) -> str:
    """Case/punctuation-insensitive provider field lookup."""
    wanted = ALIAS_KEYS[field]
    for key, value in record.items():
        if _clean_key(key) in wanted and value not in (None, ""):
            return str(value).strip()
    return ""


def normalize_fields(record: dict) -> dict:
    """Fold one raw row (JSON or HTML) onto the canonical field names."""
    return {field: lookup_field(record, field) for field in FIELD_ALIASES}


class _TableParser(HTMLParser):
    """Collect table rows as ``[(cell_text, cell_href), ...]`` from rendered HTML."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.rows: list[list[tuple[str, str]]] = []
        self._row: list | None = None
        self._in_cell = False
        self._text: list[str] = []
        self._href = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = dict(attrs)
        if tag == "tr":
            self._row = []
        elif tag in ("td", "th") and self._row is not None:
            self._in_cell = True
            self._text, self._href = [], attributes.get("href") or ""
        elif tag == "a" and self._in_cell:
            href = attributes.get("href") or ""
            if href and not self._href:
                self._href = href

    def handle_endtag(self, tag: str) -> None:
        if tag in ("td", "th") and self._in_cell:
            text = " ".join("".join(self._text).split())
            self._row.append((text, self._href))  # type: ignore[union-attr]
            self._in_cell = False
        elif tag == "tr" and self._row:
            self.rows.append(self._row)
            self._row = None

    def handle_data(self, data: str) -> None:
        if self._in_cell:
            self._text.append(data)


def _header_map(cells: list[str]) -> dict[str, int] | None:
    """Map grid headers to column indexes; None when the row is not a header."""
    found: dict[str, int] = {}
    for index, cell in enumerate(cells):
        label = cell.lower().strip()
        for field, labels in HEADER_LABELS.items():
            if field not in found and label in labels:
                found[field] = index
    # A header row must at least tell us which company the row is about.
    return found if {"company_name", "description"} <= set(found) else None


def parse_html_rows(html: str) -> list[dict]:
    """Turn the rendered announcements grid into field dicts, header-first."""
    parser = _TableParser()
    parser.feed(html)
    rows = [row for row in parser.rows if len(row) >= MIN_ROW_CELLS]

    mapped: list[dict] = []
    columns: dict[str, int] | None = None
    for row in rows:
        cells = [text for text, _ in row]
        if columns is None:
            header = _header_map(cells)
            if header is not None:
                columns = header
                continue
            if any(label in " ".join(cells).lower() for label in ("company", "description")):
                continue  # some other table on the page
        if columns is None:
            columns = {field: index for index, field in enumerate(POSITIONAL_ORDER)}

        record: dict[str, str] = {}
        for field, index in columns.items():
            if index < len(cells):
                record[field] = cells[index]
                if field == "document_url":
                    record["document_url"] = row[index][1] or cells[index]
        mapped.append(record)
    return mapped


def _json_records(payload: object) -> list[dict]:
    """Find the record list in a BSE JSON body (bare list, wrapped, or nested string)."""
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    if isinstance(payload, dict):
        for value in payload.values():
            if isinstance(value, list):
                records = [item for item in value if isinstance(item, dict)]
                if records:
                    return records
            elif isinstance(value, str) and value.strip().startswith(("[", "{")):
                try:
                    nested = json.loads(value)
                except json.JSONDecodeError:
                    continue
                records = _json_records(nested)
                if records:
                    return records
        return []
    return []


def parse_announcements(payload: str, limit: int) -> list[dict]:
    """Parse a JSON body or rendered HTML grid into canonical field dicts.

    Both shapes leave here with the same keys, so ``to_raw`` never has to know
    which transport produced the row.
    """
    text = payload.strip()
    if not text:
        return []
    if text[0] in "[{":
        try:
            records = _json_records(json.loads(text))[:limit]
            return [normalize_fields(record) for record in records]
        except json.JSONDecodeError:
            logger.warning("BSE sent a JSON-looking body we could not parse; trying HTML")
    return parse_html_rows(text)[:limit]


# ---------------------------------------------------------------------------
# Normalization to the provider raw shape
# ---------------------------------------------------------------------------
def absolute_url(href: str) -> str:
    if href.startswith(("http://", "https://")):
        return href
    return urljoin(BSE_ANNOUNCEMENTS_URL, href)


def parse_published(value: object) -> datetime | None:
    """Read a BSE disclosure timestamp (IST) into an aware UTC datetime."""
    text = str(value or "").strip()
    if not text:
        return None
    for fmt in BSE_TIME_FORMATS:
        try:
            naive = datetime.strptime(text, fmt)
        except ValueError:
            continue
        return to_utc(naive.replace(tzinfo=ZoneInfo(IST_TIMEZONE)))
    return to_utc(parse_timestamp(text))


def published_within(
    payload: str, hours: int, now: datetime | None = None
) -> tuple[bool, datetime | None]:
    """Is the row's publication timestamp inside the lookback window?"""
    published = parse_published(payload)
    if published is None:
        return True, None  # no usable date: keep it, the fetched_at stamp covers provenance
    cutoff = (now or datetime.now(UTC)) - timedelta(hours=hours)
    return published >= cutoff, published


def to_raw(record: dict, *, hours: int, now: datetime | None = None) -> dict | None:
    """One parsed BSE row -> provider raw dict (None if it is not a disclosure row)."""
    fields = normalize_fields(record)
    description = fields["description"]
    if not description:
        return None

    in_window, published = published_within(fields["published"], hours, now)
    if not in_window:
        return None

    document = absolute_url(fields["document_url"]) if fields["document_url"] else ""
    category = " > ".join(part for part in (fields["category"], fields["subcategory"]) if part)
    reference = fields["reference_id"] or f"{fields['scrip_code']}:{fields['company_name']}"
    excerpt = " | ".join(part for part in (category, fields["headline"]) if part)

    return {
        "provider": "bse_corporate",
        "title": description,
        "url": document or f"{BSE_ANNOUNCEMENTS_URL}?ref={quote(reference, safe='')}",
        "publisher": PUBLISHER,
        "published_at": published,
        "excerpt": excerpt,
        "external_id": reference or None,
        "hint_company": fields["company_name"],
        "scrip_code": fields["scrip_code"],
        "category": fields["category"],
    }


def fetch_bse_announcements(stocks: list[dict], *, limit: int, hours: int) -> list[dict]:
    """Market-scope source: one page pull covers disclosures for every stock.

    ``stocks`` is unused here — the whole feed is fetched and ``fetch_news``
    keeps the rows it can map to the stock list — but it is part of the
    market-scope registry contract so the job can pass either form.
    """
    payload = fetch_document(BSE_ANNOUNCEMENTS_URL)
    raws: list[dict] = []
    for record in parse_announcements(payload, limit):
        raw = to_raw(record, hours=hours)
        if raw is not None:
            raws.append(raw)
    logger.info("BSE disclosures: %s announcements kept from %s rows", len(raws), limit)
    return raws
