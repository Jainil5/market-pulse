"""Turn the CSV store into the numbers both the digest and the UI quote.

``to_quote`` in ``frontend/lib/csv-store.ts`` computes the same fields per
symbol; this is the market-wide roll-up (breadth, movers, volume spikes) that
the daily digest email shows.
"""

from __future__ import annotations

import logging
from collections import defaultdict
from collections.abc import Iterable

from services.market_data.read import Quote

logger = logging.getLogger(__name__)

TOP_N = 5


def market_session(quotes: dict[str, Quote]) -> str | None:
    """Latest trading_date present in the store — the session alerts refer to."""
    dates = [quote.last_date for quote in quotes.values() if quote.last_date]
    return max(dates) if dates else None


def breadth(quotes: dict[str, Quote]) -> dict:
    advancers = decliners = unchanged = 0
    moves: list[float] = []
    for quote in quotes.values():
        if quote.day_change_pct is None:
            continue
        moves.append(quote.day_change_pct)
        if quote.day_change_pct > 0.005:
            advancers += 1
        elif quote.day_change_pct < -0.005:
            decliners += 1
        else:
            unchanged += 1
    return {
        "advancers": advancers,
        "decliners": decliners,
        "unchanged": unchanged,
        "measured": len(moves),
        "avg_move": sum(moves) / len(moves) if moves else 0.0,
    }


def _sorted_movers(quotes: dict[str, Quote], top: int) -> tuple[list, list]:
    rated = [q for q in quotes.values() if q.day_change_pct is not None]
    rated.sort(key=lambda q: q.day_change_pct, reverse=True)
    gainers = [(q.symbol, f"{q.day_change_pct:+.2f}%") for q in rated[:top]]
    losers = [(q.symbol, f"{q.day_change_pct:+.2f}%") for q in list(reversed(rated))[:top]]
    return gainers, losers


def volume_spikes(quotes: dict[str, Quote], top: int = TOP_N) -> list[tuple[str, str]]:
    spikes = []
    for quote in quotes.values():
        if not quote.avg_volume20 or not quote.volume:
            continue
        multiple = quote.volume / quote.avg_volume20
        if multiple >= 1.5:
            spikes.append((quote.symbol, f"{multiple:.1f}× avg"))
    spikes.sort(key=lambda row: float(row[1].split("×")[0]), reverse=True)
    return spikes[:top]


def news_by_symbol(news: Iterable[dict]) -> dict[str, list[dict]]:
    index: dict[str, list[dict]] = defaultdict(list)
    for item in news:
        for symbol in item.get("symbols") or []:
            index[symbol].append(item)
    return dict(index)


def focus_rows(
    symbols: Iterable[str],
    quotes: dict[str, Quote],
    news_index: dict[str, list[dict]],
    limit: int = 10,
) -> list[dict]:
    rows = []
    for symbol in dict.fromkeys(s.upper() for s in symbols):
        found = quotes.get(symbol)
        rows.append(
            {
                "symbol": symbol,
                "last": found.last if found else 0.0,
                "day": found.day_change_pct if found and found.day_change_pct is not None else 0.0,
                "news": len(news_index.get(symbol, [])),
                "priced": found is not None,
            }
        )
    return rows[:limit]


def build_board(
    quotes: dict[str, Quote],
    news: list[dict],
    watch: Iterable[str] = (),
    top: int = TOP_N,
) -> dict:
    gainers, losers = _sorted_movers(quotes, top)
    index = news_by_symbol(news)
    return {
        "session": market_session(quotes),
        "breadth": breadth(quotes),
        "gainers": gainers,
        "losers": losers,
        "spikes": volume_spikes(quotes, top),
        "focus": focus_rows(watch, quotes, index),
        "news_counts": {"rows": len(news), "symbols": len(index)},
    }
