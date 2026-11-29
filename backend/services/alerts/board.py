"""Turn the CSV store into the numbers both the digest and the UI quote.

``to_quote`` in ``frontend/lib/csv-store.ts`` computes the same fields per
symbol; this is the market-wide roll-up (breadth, movers, volume spikes) that
the daily digest email shows.
"""

from __future__ import annotations

import logging
from collections import defaultdict
from collections.abc import Iterable
from datetime import datetime

from services.market_data.read import Quote

logger = logging.getLogger(__name__)

TOP_N = 5
# How recent a report has to be before the board calls it a results day.
RESULTS_WINDOW_DAYS = 4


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


def day_gap(session: str | None, day: str) -> int | None:
    """Whole days from ``day`` to ``session``; None when either is unusable."""
    if not session:
        return None
    try:
        first = datetime.strptime(str(session)[:10], "%Y-%m-%d")
        second = datetime.strptime(str(day)[:10], "%Y-%m-%d")
    except ValueError:
        return None
    return (first - second).days


def _surprise_text(report: dict) -> str | None:
    """``EPS ₹50.00 vs ₹45.00 est (+11.1%)`` — or None if there is no comparison."""
    estimate, actual, surprise = (
        report.get("eps_estimate"), report.get("eps_actual"), report.get("surprise_pct")
    )
    if surprise is None:
        return None
    if estimate is None or actual is None:
        return f"surprise {surprise:+.1f}%"
    return f"EPS ₹{actual:,.2f} vs ₹{estimate:,.2f} est ({surprise:+.1f}%)"


def results_rows(
    earnings: dict[str, list[dict]],
    session: str | None,
    window_days: int = RESULTS_WINDOW_DAYS,
) -> list[tuple[str, str]]:
    """Companies that reported inside the results window, biggest surprise first."""
    rows: list[tuple[float, str, str]] = []
    for symbol, reports in (earnings or {}).items():
        for report in reports:
            if not report.get("reported"):
                continue
            gap = day_gap(session, report["report_date"])
            if gap is not None and gap > window_days:
                continue
            text = _surprise_text(report)
            if text:
                rows.append((abs(float(report["surprise_pct"])), symbol, f"{text} · "
                             f"{report['report_date']}"))
    rows.sort(key=lambda row: (-row[0], row[1]))
    return [(symbol, text) for _, symbol, text in rows]


def upcoming_rows(
    earnings: dict[str, list[dict]], session: str | None, top: int = 4
) -> list[tuple[str, str]]:
    """The next scheduled reports, so the digest says what to watch for."""
    rows: list[tuple[str, str]] = []
    for symbol, reports in (earnings or {}).items():
        for report in reports:
            if report.get("reported"):
                continue
            gap = day_gap(session, report["report_date"])
            if gap is not None and gap > 0:
                continue  # already in the past
            estimate = report.get("eps_estimate")
            rows.append((
                report["report_date"],
                symbol,
                f"consensus ₹{estimate:,.2f}" if estimate is not None else "date set",
            ))
            break
    rows.sort()
    return [(f"{symbol} {date}", text) for date, symbol, text in rows[:top]]


def build_board(
    quotes: dict[str, Quote],
    news: list[dict],
    watch: Iterable[str] = (),
    top: int = TOP_N,
    earnings: dict[str, list[dict]] | None = None,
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
        "results": results_rows(earnings or {}, market_session(quotes)),
        "upcoming": upcoming_rows(earnings or {}, market_session(quotes)),
    }
