"""News ingestion for the stock list: fetch -> normalize -> dedup -> map -> CSV.

The stock universe is the pipeline's main CSV (``data/stocks.csv``, written by
``jobs.update_market_data``). If that file is missing, the bundled
``default_stocks.csv`` keeps the job runnable so news can be fetched before the
first market-data backfill.

Sources come from ``services.news.providers``: per-stock queries (Google News
RSS, yfinance, GDELT) and market-wide pulls (BSE corporate announcements, which
need one request for every company and are then filtered to our stock list).

Output is one deduplicated, append-mostly CSV — ``data/news/articles.csv`` —
which keeps the repo's CSV-first contract (same idea as ``data/prices/``) and
mirrors the column names in ``supabase/migrations/002_news.sql`` for the later
database phase.
"""
from __future__ import annotations

import hashlib
import logging
import re
import time
import unicodedata
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import pandas as pd

from config import (
    DEFAULT_STOCKS_FILE,
    NEWS_FILE,
    NEWS_LOOKBACK_HOURS,
    NEWS_MARKET_LIMIT,
    NEWS_MAX_AGE_DAYS,
    NEWS_MAX_PER_QUERY,
    NEWS_REQUEST_INTERVAL,
    STOCKS_FILE,
)
from services.market_data.fetch_prices import with_retries
from services.news.providers import resolve_providers, split_scope, strip_company_suffix, to_utc

logger = logging.getLogger(__name__)

# Same field set as the news_articles table (plus the CSV-friendly stock link).
NEWS_COLUMNS = [
    "canonical_hash",
    "title",
    "source_url",
    "publisher",
    "source_id",
    "source_external_id",
    "published_at",
    "fetched_at",
    "language",
    "content_excerpt",
    "symbols",
    "stock_ids",
    "mapping_method",
    "relevance",
]

EXCERPT_LIMIT = 500
TITLE_LIMIT = 300
MIN_SYMBOL_LENGTH = 3
MIN_NAME_LENGTH = 6
# Relevance per mapping strength: provider ticker > name in headline > provider query only.
RELEVANCE_EXACT = 1.0
RELEVANCE_HEADLINE = 0.7
RELEVANCE_QUERY = 0.6
RELEVANCE_MENTION = 0.5
# An exchange disclosure is stated by the exchange about the company it names.
RELEVANCE_FILING = 1.0
# Quote/price pages show up in news search results but carry no story.
BOILERPLATE_TITLE = re.compile(
    r"\b(share price|stock price|market cap|live chart|stock chart|price chart|today's quote)\b",
    re.IGNORECASE,
)


# ---------------------------------------------------------------------------
# Stock list
# ---------------------------------------------------------------------------
def _as_stock_record(row: pd.Series) -> dict:
    symbol = str(row.get("symbol", "")).strip().upper()
    company = str(row.get("company_name") or symbol).strip()
    raw_id = row.get("stock_id")
    stock_id = int(raw_id) if pd.notna(raw_id) else None
    return {
        "stock_id": stock_id,
        "symbol": symbol,
        "company_name": company,
        "yahoo_ticker": str(row.get("yahoo_ticker") or f"{symbol}.NS").strip(),
        "sector": str(row.get("sector") or "").strip(),
    }


def load_stock_list(
    stocks_file: Path = STOCKS_FILE,
    fallback_file: Path = DEFAULT_STOCKS_FILE,
    limit: int | None = None,
    symbols: list[str] | None = None,
) -> list[dict]:
    """Read the stock list: main CSV first, bundled seed CSV as fallback."""
    path = Path(stocks_file)
    if path.exists():
        frame = pd.read_csv(path)
        source = path
    else:
        fallback = Path(fallback_file)
        if not fallback.exists():
            raise FileNotFoundError(
                f"No stock list found at {path} and no fallback at {fallback}. "
                "Run `python -m jobs.update_market_data --skip-prices` first."
            )
        frame = pd.read_csv(fallback)
        source = fallback
        logger.warning(
            "%s not found — using bundled seed list (%s rows). "
            "Run the market-data job for the full universe.",
            path,
            len(frame),
        )

    if "symbol" not in frame.columns:
        raise ValueError(f"Stock list {source} needs a 'symbol' column")

    if "is_active" in frame.columns:
        active = frame["is_active"].astype(str).str.strip().str.lower()
        frame = frame[active.isin(["true", "1", "yes"])]
    sort_column = "stock_id" if "stock_id" in frame.columns else "symbol"
    frame = frame.sort_values(sort_column)

    wanted = {s.strip().upper() for s in symbols} if symbols else None
    records: list[dict] = []
    seen: set[str] = set()
    for _, row in frame.iterrows():
        record = _as_stock_record(row)
        if not record["symbol"] or record["symbol"] in seen:
            continue
        if wanted and record["symbol"] not in wanted:
            continue
        seen.add(record["symbol"])
        records.append(record)

    if wanted:
        missing = sorted(wanted - seen)
        if missing:
            logger.warning("Symbols not in stock list (skipped): %s", missing)
    return records[:limit] if limit else records


# ---------------------------------------------------------------------------
# Normalization / dedup keys
# ---------------------------------------------------------------------------
def normalize_url(url: str) -> str:
    """Canonical article URL: lowercase host, no fragment, tracking params dropped."""
    parts = urlsplit(str(url).strip())
    query = [
        pair
        for pair in parts.query.split("&")
        if pair
        and not pair.lower().startswith(("utm_", "gs_", "gsource", "source=", "ref="))
    ]
    host = parts.netloc.lower().removeprefix("www.")
    path = re.sub(r"/index\.(html?|amp)$", "/", parts.path)
    return urlunsplit((parts.scheme.lower(), host, path.rstrip("/"), "&".join(query), ""))


def title_key(title: str) -> str:
    """Case/punctuation-insensitive headline used to collapse syndicated repeats."""
    folded = unicodedata.normalize("NFKD", str(title)).casefold()
    return re.sub(r"[^a-z0-9]+", " ", folded).strip()


def canonical_hash(title: str, url: str) -> str:
    """Stable dedup key for an article (url + normalized headline)."""
    digest = hashlib.sha256(f"{normalize_url(url)}|{title_key(title)}".encode())
    return digest.hexdigest()[:32]


def parse_iso(value: object) -> datetime | None:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        return to_utc(datetime.fromisoformat(text.replace("Z", "+00:00")))
    except ValueError:
        return None


# ---------------------------------------------------------------------------
# Stock mapping
# ---------------------------------------------------------------------------
def matched_stocks(text: str, records: list[dict]) -> list[dict]:
    """Stocks whose symbol or company name appears in the headline/summary."""
    upper = str(text).upper()
    hits: list[dict] = []
    for record in records:
        symbol = record["symbol"]
        if (
            len(symbol) >= MIN_SYMBOL_LENGTH
            and "&" not in symbol
            and re.search(rf"\b{re.escape(symbol)}\b", upper)
        ):
            hits.append(record)
            continue
        name = strip_company_suffix(record["company_name"]).upper()
        if len(name) >= MIN_NAME_LENGTH and name in upper:
            hits.append(record)
    return hits


def normalize_company(name: object) -> str:
    """Company name in a form two exchanges' spellings can be compared on."""
    folded = strip_company_suffix(str(name or "")).casefold()
    return re.sub(r"[^a-z0-9]+", " ", folded).strip()


def map_to_stocks(raw: dict, records: list[dict]) -> dict:
    """Link an article to stocks with a method and confidence score.

    - ``exact_symbol``: the provider keyed the story to our ticker (yfinance).
    - ``exchange_filing``: the exchange itself named the company (BSE disclosure).
    - ``name_alias``: company-name/symbol text match, or the query that found it.
    - ``unresolved``: nothing matched — kept for a later AI/manual pass.
    """
    hint = str(raw.get("hint_symbol") or "").strip().upper()
    by_symbol = {record["symbol"]: record for record in records}
    mentioned = {
        record["symbol"]: record
        for record in matched_stocks(f"{raw.get('title', '')} {raw.get('excerpt', '')}", records)
    }

    linked: list[dict] = []
    seen: set[str] = set()
    method, relevance = "unresolved", 0.0

    if hint in by_symbol:
        linked.append(by_symbol[hint])
        seen.add(hint)
        if raw.get("provider") == "yfinance":
            method, relevance = "exact_symbol", RELEVANCE_EXACT
        else:
            method = "name_alias"
            relevance = RELEVANCE_HEADLINE if hint in mentioned else RELEVANCE_QUERY
    else:
        # Market-wide sources carry the filer's own name instead of our symbol.
        wanted = normalize_company(raw.get("hint_company"))
        filed = next(
            (
                record
                for record in records
                if wanted and normalize_company(record["company_name"]) == wanted
            ),
            None,
        )
        if filed is not None:
            linked.append(filed)
            seen.add(filed["symbol"])
            method, relevance = "exchange_filing", RELEVANCE_FILING

    for symbol, record in mentioned.items():
        if symbol in seen:
            continue
        linked.append(record)
        seen.add(symbol)
        if method == "unresolved":
            method, relevance = "name_alias", RELEVANCE_MENTION

    return {
        "symbols": "|".join(record["symbol"] for record in linked),
        "stock_ids": "|".join(
            str(record["stock_id"]) for record in linked if record.get("stock_id") is not None
        ),
        "mapping_method": method,
        "relevance": relevance,
    }


def normalize_article(raw: dict, records: list[dict], fetched_at: datetime) -> dict | None:
    """Turn a provider dict into one ``NEWS_COLUMNS`` row (None if unusable)."""
    title = str(raw.get("title") or "").strip()
    url = str(raw.get("url") or "").strip()
    if not title or not url or BOILERPLATE_TITLE.search(title):
        return None

    published = to_utc(raw.get("published_at"))
    return {
        "canonical_hash": canonical_hash(title, url),
        "title": title[:TITLE_LIMIT],
        "source_url": url,
        "publisher": str(raw.get("publisher") or "")[:120],
        "source_id": str(raw.get("provider") or "unknown"),
        "source_external_id": str(raw.get("external_id") or ""),
        "published_at": published.isoformat() if published else "",
        "fetched_at": fetched_at.isoformat(),
        "language": str(raw.get("language") or "en"),
        "content_excerpt": str(raw.get("excerpt") or "")[:EXCERPT_LIMIT],
        **map_to_stocks(raw, records),
    }


# ---------------------------------------------------------------------------
# Merge with the existing CSV
# ---------------------------------------------------------------------------
def empty_news_frame() -> pd.DataFrame:
    return pd.DataFrame(columns=NEWS_COLUMNS)


def _union(current: object, incoming: object) -> str:
    parts: list[str] = []
    for value in (current, incoming):
        for piece in str(value or "").split("|"):
            piece = piece.strip()
            if piece and piece not in parts:
                parts.append(piece)
    return "|".join(parts)


def _merge_into(target: dict, incoming: dict) -> None:
    """Keep the first-seen article and fold in the newer stock links."""
    for column in ("symbols", "stock_ids"):
        target[column] = _union(target.get(column), incoming.get(column))
    for column in ("published_at", "content_excerpt", "publisher", "source_external_id"):
        if not str(target.get(column) or "").strip():
            target[column] = incoming.get(column) or ""
    if float(incoming.get("relevance") or 0) > float(target.get("relevance") or 0):
        target["relevance"] = incoming["relevance"]
        target["mapping_method"] = incoming["mapping_method"]


def read_articles(news_file: Path = NEWS_FILE) -> pd.DataFrame | None:
    path = Path(news_file)
    if not path.exists():
        return None
    try:
        return pd.read_csv(path)
    except pd.errors.EmptyDataError:
        logger.warning("News file %s is empty; starting a fresh store", path)
        return None


def merge_articles(
    existing: pd.DataFrame | None,
    new_rows: list[dict],
    max_age_days: int = NEWS_MAX_AGE_DAYS,
    now: datetime | None = None,
) -> tuple[pd.DataFrame, dict]:
    """Fold new articles into the store: dedup by hash, then by headline, then trim."""
    now = now or datetime.now(UTC)
    frame = existing if existing is not None and not existing.empty else empty_news_frame()
    articles = []
    if not frame.empty:
        stored = frame.reindex(columns=NEWS_COLUMNS).astype(object).fillna("")
        for row in stored.to_dict("records"):
            row["canonical_hash"] = (
                row["canonical_hash"]
                or canonical_hash(str(row["title"]), str(row["source_url"]))
            )
            articles.append(row)

    by_hash = {article["canonical_hash"]: article for article in articles}
    by_title: dict[str, dict] = {}
    for article in articles:
        by_title.setdefault(title_key(str(article["title"])), article)

    stats = {"new": 0, "duplicates": 0, "cross_source": 0}
    for row in new_rows:
        duplicate = by_hash.get(row["canonical_hash"])
        if duplicate is not None:
            _merge_into(duplicate, row)
            stats["duplicates"] += 1
            continue
        twin = by_title.get(title_key(row["title"]))
        if twin is not None:
            _merge_into(twin, row)
            stats["cross_source"] += 1
            continue
        articles.append(row)
        by_hash[row["canonical_hash"]] = row
        by_title.setdefault(title_key(row["title"]), row)
        stats["new"] += 1

    cutoff = now - timedelta(days=max_age_days)
    kept: list[dict] = []
    expired = 0
    for article in articles:
        published = parse_iso(article.get("published_at"))
        if published is not None and published < cutoff:
            expired += 1
            continue
        kept.append(article)

    out = pd.DataFrame(kept, columns=NEWS_COLUMNS)
    out["relevance"] = pd.to_numeric(out["relevance"], errors="coerce").fillna(0.0)
    out["_published"] = pd.to_datetime(out["published_at"], errors="coerce", utc=True)
    out = (
        out.sort_values("_published", ascending=False, na_position="last")
        .drop(columns="_published")
        .reset_index(drop=True)
    )
    stats["expired"] = expired
    stats["total"] = len(out)
    return out, stats


def write_articles(articles: pd.DataFrame, news_file: Path = NEWS_FILE) -> None:
    path = Path(news_file)
    path.parent.mkdir(parents=True, exist_ok=True)
    articles[NEWS_COLUMNS].to_csv(path, index=False)


# ---------------------------------------------------------------------------
# Job entry
# ---------------------------------------------------------------------------
def update_news(
    records: list[dict] | None = None,
    *,
    sources: list[str] | None = None,
    hours: int = NEWS_LOOKBACK_HOURS,
    max_per_query: int = NEWS_MAX_PER_QUERY,
    market_limit: int = NEWS_MARKET_LIMIT,
    stocks_file: Path = STOCKS_FILE,
    news_file: Path = NEWS_FILE,
    max_age_days: int = NEWS_MAX_AGE_DAYS,
    request_interval: float = NEWS_REQUEST_INTERVAL,
    now: datetime | None = None,
) -> dict:
    """Fetch news for every stock in the list and refresh the news CSV."""
    now = now or datetime.now(UTC)
    providers = resolve_providers(sources)
    if records is None:
        records = load_stock_list(stocks_file)
    if not records:
        logger.warning("Empty stock list — nothing to fetch")
        return {"stocks": 0, "fetched": 0, "new": 0, "duplicates": 0, "failed": []}

    market_names, stock_names = split_scope(list(providers))
    raws: list[dict] = []
    failed: list[str] = []

    # Market-wide sources (BSE disclosures) cover every company in one pull.
    for name in market_names:
        try:
            found = with_retries(
                lambda f=providers[name]: f(records, limit=market_limit, hours=hours),
                log=logger,
            )
        except Exception as error:  # noqa: BLE001 - one bad source must not stop the run
            failed.append(f"market:{name}")
            logger.error("Market-wide news fetch failed via %s: %s", name, error)
            continue
        for raw in found:
            raw.setdefault("provider", name)
            raws.append(raw)
        if request_interval:
            time.sleep(request_interval)

    for record in records:
        for name in stock_names:
            try:
                found = with_retries(
                    lambda f=providers[name], r=record: f(r, limit=max_per_query, hours=hours),
                    log=logger,
                )
            except Exception as error:  # noqa: BLE001 - one bad source must not stop the run
                failed.append(f"{record['symbol']}:{name}")
                logger.error("News fetch failed for %s via %s: %s", record["symbol"], name, error)
                continue
            for raw in found:
                raw.setdefault("provider", name)
                raw["hint_symbol"] = record["symbol"]
                raws.append(raw)

        if request_interval:
            time.sleep(request_interval)

    cutoff = now - timedelta(hours=hours)
    rows: list[dict] = []
    stale = 0
    unmapped = 0
    for raw in raws:
        published = to_utc(raw.get("published_at"))
        if published is not None and published < cutoff:
            stale += 1
            continue
        article = normalize_article(raw, records, now)
        if article is None:
            continue
        if not article["symbols"] and article["source_id"] in market_names:
            # A filing about a company outside our universe: not this app's story.
            unmapped += 1
            continue
        rows.append(article)

    merged, stats = merge_articles(read_articles(news_file), rows, max_age_days, now)
    write_articles(merged, news_file)

    summary = {
        "stocks": len(records),
        "sources": list(providers),
        "fetched": len(raws),
        "stale": stale,
        "unmapped": unmapped,
        "unusable": len(raws) - stale - unmapped - len(rows),
        "failed": failed,
        **stats,
        "news_file": str(news_file),
    }
    logger.info(
        "News ingestion: %s articles for %s stocks (%s fetched, %s new, %s seen, "
        "%s cross-source, %s unmapped, %s expired, %s failed) -> %s",
        summary["total"],
        summary["stocks"],
        summary["fetched"],
        summary["new"],
        summary["duplicates"],
        summary["cross_source"],
        unmapped,
        summary["expired"],
        len(failed),
        news_file,
    )
    return summary
