"""Read the CSV store back into Python objects.

The frontend has the same maths in ``lib/csv-store.ts`` (``toQuote``); keeping the
two in step is what lets the browser board and the delivery worker agree about
whether an alert fired. Only the fields the alerts/digests need are computed.
"""
from __future__ import annotations

import logging
from dataclasses import asdict, dataclass
from pathlib import Path

import pandas as pd

from config import NEWS_FILE, PRICE_DIR, STOCKS_FILE

logger = logging.getLogger(__name__)


@dataclass(slots=True)
class Quote:
    symbol: str
    stock_id: int
    company: str
    sector: str | None
    last: float
    prev: float | None
    day_change_pct: float | None
    week_change_pct: float | None
    volume: float
    avg_volume20: float | None
    last_date: str
    high_52w: float
    low_52w: float

    def as_dict(self) -> dict:
        return asdict(self)


def _pct(now: float, before: float) -> float | None:
    if not before:
        return None
    return (now - before) / before * 100


def to_quote(stock: dict, candles: pd.DataFrame) -> Quote | None:
    if candles is None or candles.empty:
        return None
    closes = pd.to_numeric(candles["close"], errors="coerce")
    dates = candles["trading_date"].astype(str)
    if closes.dropna().empty:
        return None

    last = float(closes.iloc[-1])
    prev = float(closes.iloc[-2]) if len(closes) > 1 else None
    week_ago = float(closes.iloc[-6]) if len(closes) >= 6 else None
    volumes = pd.to_numeric(candles["volume"], errors="coerce").fillna(0)
    recent = volumes.iloc[-20:]
    highs = pd.to_numeric(candles["high"], errors="coerce").dropna().iloc[-250:]
    lows = pd.to_numeric(candles["low"], errors="coerce").dropna().iloc[-250:]

    return Quote(
        symbol=str(stock["symbol"]).upper(),
        stock_id=int(stock["stock_id"]),
        company=str(stock["company_name"]),
        sector=stock.get("sector") or None,
        last=last,
        prev=prev,
        day_change_pct=_pct(last, prev) if prev is not None else None,
        week_change_pct=_pct(last, week_ago) if week_ago is not None else None,
        volume=float(volumes.iloc[-1]) if len(volumes) else 0.0,
        avg_volume20=float(recent.mean()) if len(recent) else None,
        last_date=dates.iloc[-1][:10],
        high_52w=float(highs.max()) if len(highs) else last,
        low_52w=float(lows.min()) if len(lows) else last,
    )


def load_quotes(
    stocks_file: Path = STOCKS_FILE, price_dir: Path = PRICE_DIR
) -> dict[str, Quote]:
    """symbol -> latest quote, for every stock that has a price CSV."""
    if not Path(stocks_file).exists():
        logger.warning("No stock master at %s", stocks_file)
        return {}
    quotes: dict[str, Quote] = {}
    for stock in pd.read_csv(stocks_file).to_dict(orient="records"):
        if not stock.get("is_active"):
            continue
        matches = list(Path(price_dir).glob(f"{int(stock['stock_id'])}_*.csv"))
        if not matches:
            continue
        try:
            candles = pd.read_csv(matches[0])
        except OSError as error:  # pragma: no cover - unreadable file
            logger.warning("Could not read %s: %s", matches[0], error)
            continue
        quote = to_quote(stock, candles)
        if quote:
            quotes[quote.symbol] = quote
    return quotes


def load_news(news_file: Path = NEWS_FILE, limit: int = 4000) -> list[dict]:
    """News rows as dicts with ``symbols`` split into a list (newest first)."""
    if not Path(news_file).exists():
        return []
    frame = pd.read_csv(news_file)
    if frame.empty:
        return []
    if "published_at" in frame:
        frame = frame.sort_values("published_at", ascending=False, kind="stable")
    rows: list[dict] = []
    for row in frame.head(limit).to_dict(orient="records"):
        symbols = [
            part.strip().upper()
            for part in str(row.get("symbols") or "").split("|")
            if part.strip()
        ]
        rows.append(
            {
                "canonical_hash": str(row.get("canonical_hash") or ""),
                "title": str(row.get("title") or ""),
                "source_url": str(row.get("source_url") or ""),
                "publisher": row.get("publisher"),
                "source_id": str(row.get("source_id") or ""),
                "published_at": str(row.get("published_at") or "") or None,
                "excerpt": str(row.get("content_excerpt") or ""),
                "symbols": symbols,
                "mapping_method": str(row.get("mapping_method") or ""),
            }
        )
    return rows
