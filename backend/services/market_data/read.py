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

from config import EARNINGS_FILE, FUNDAMENTALS_FILE, NEWS_FILE, PRICE_DIR, STOCKS_FILE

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


def _num(value: object) -> float | None:
    """CSV cells arrive as str/NaN/None; alerts want float or nothing."""
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return None if number != number else number


def load_fundamentals(fundamentals_file: Path = FUNDAMENTALS_FILE) -> dict[str, dict]:
    """symbol -> valuation snapshot. Empty when jobs.update_fundamentals has not run."""
    path = Path(fundamentals_file)
    if not path.exists():
        return {}
    frame = pd.read_csv(path)
    if frame.empty:
        return {}
    out: dict[str, dict] = {}
    for row in frame.to_dict(orient="records"):
        symbol = str(row.get("symbol") or "").upper()
        if not symbol:
            continue
        snapshot = {key: _num(value) for key, value in row.items() if key not in
                    {"symbol", "company_name", "source", "fetched_at"}}
        snapshot["symbol"] = symbol
        snapshot["company_name"] = str(row.get("company_name") or "")
        snapshot["fetched_at"] = str(row.get("fetched_at") or "") or None
        snapshot["source"] = str(row.get("source") or "") or None
        for date_field in ("last_report_date", "next_report_date"):
            value = row.get(date_field)
            snapshot[date_field] = str(value)[:10] if value and value == value else None
        out[symbol] = snapshot
    return out


def surprise_pct(estimate: float | None, actual: float | None, given: float | None) -> float | None:
    """Beat/miss size in %, computed from estimate vs actual when not provided."""
    if given is not None:
        return given
    if estimate in (None, 0) or actual is None:
        return None
    return round((actual - estimate) / abs(estimate) * 100, 2)


def load_earnings(earnings_file: Path = EARNINGS_FILE) -> dict[str, list[dict]]:
    """symbol -> earnings rows, newest first, each with ``surprise_pct`` resolved.

    Only results-day logic needs this: an alert is worth sending when there is a
    fresh number to compare, not just a price move to react to.
    """
    path = Path(earnings_file)
    if not path.exists():
        return {}
    frame = pd.read_csv(path)
    if frame.empty:
        return {}
    out: dict[str, list[dict]] = {}
    for row in frame.to_dict(orient="records"):
        symbol = str(row.get("symbol") or "").upper()
        report = str(row.get("report_date") or "")[:10]
        if not symbol or len(report) != 10:
            continue
        estimate = _num(row.get("eps_estimate"))
        actual = _num(row.get("eps_actual"))
        out.setdefault(symbol, []).append(
            {
                "symbol": symbol,
                "report_date": report,
                "eps_estimate": estimate,
                "eps_actual": actual,
                "surprise_pct": surprise_pct(estimate, actual, _num(row.get("surprise_pct"))),
                "reported": actual is not None,
            }
        )
    for rows in out.values():
        rows.sort(key=lambda item: item["report_date"], reverse=True)
    return out
