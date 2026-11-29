"""Email rendering for alert fires and the end-of-day digest.

Plain text is the source of truth (it is what the outbox writes and what a
terminal prints); the HTML is a thin wrapper for inboxes that render it.
"""
from __future__ import annotations

from html import escape
from typing import TYPE_CHECKING

from services.alerts.board import RESULTS_WINDOW_DAYS

if TYPE_CHECKING:  # pragma: no cover
    from services.alerts.engine import Evaluation

DISCLAIMER = (
    "Market Intelligence shows information and model-generated analysis, not investment "
    "advice. Verify against the exchange before acting."
)


def tv_link(symbol: str) -> str:
    return f"https://www.tradingview.com/chart/?symbol=NSE%3A{symbol}"


def _news_lines(evaluation: Evaluation, limit: int = 3) -> list[str]:
    lines = []
    for item in evaluation.news[:limit]:
        when = (item.get("published_at") or "")[:10] or "undated"
        lines.append(f"   {when} [{item.get('source_id')}] {item.get('title')}".rstrip())
        url = item.get("source_url") or ""
        # Google News redirect URLs are unreadable and dominate the email; the
        # headline plus source already say where it came from.
        if url and len(url) <= 120:
            lines.append(f"   {url}")
    return lines


def alert_subject(fires: list[Evaluation], session: str | None) -> str:
    symbols = sorted({evaluation.rule.symbol for evaluation in fires})
    if len(symbols) == 1:
        return f"{symbols[0]} alert — {fires[0].rule.kind.replace('_', ' ')}"
    head = ", ".join(symbols[:3]) + (f" +{len(symbols) - 3}" if len(symbols) > 3 else "")
    return f"{len(fires)} alerts fired — {head}"


def alert_text(fires: list[Evaluation], session: str | None, counts: dict) -> str:
    lines = [
        f"{len(fires)} alert rule(s) fired"
        + (f" on the {session} close" if session else "")
        + f". {counts.get('watching', 0)} watching, {counts.get('stale', 0)} need data.",
        "",
    ]
    for evaluation in fires:
        lines.append(f"• {evaluation.rule.describe()}")
        lines.append(f"   {evaluation.detail}")
        if evaluation.rule.note:
            lines.append(f"   note: {evaluation.rule.note}")
        lines.append(f"   chart: {tv_link(evaluation.rule.symbol)}")
        lines.extend(_news_lines(evaluation))
        lines.append("")
    lines.append("--")
    lines.append(DISCLAIMER)
    return "\n".join(lines)


def alert_html(fires: list[Evaluation], session: str | None, counts: dict) -> str:
    rows = []
    for evaluation in fires:
        note = (
            f"<div style='color:#787b86;font-size:12px'>{escape(evaluation.rule.note)}</div>"
            if evaluation.rule.note
            else ""
        )
        news = "".join(
            f"<li style='margin:2px 0'>{escape(str(item.get('title')))} "
            f"<span style='color:#787b86'>[{escape(str(item.get('source_id')))}]</span></li>"
            for item in evaluation.news[:3]
        )
        news_list = (
            "<ul style='margin:6px 0;padding-left:18px;font-size:13px'>" + news + "</ul>"
            if news
            else ""
        )
        rows.append(
            "<tr><td style='padding:10px 12px;border-bottom:1px solid #2a2e39'>"
            f"<div style='font-weight:600'>{escape(evaluation.rule.describe())}</div>"
            f"<div style='color:#787b86;font-size:13px'>{escape(evaluation.detail)}</div>"
            f"{note}"
            f"{news_list}"
            f"<a href='{tv_link(evaluation.rule.symbol)}' "
            "style='color:#2962ff;font-size:13px'>Open chart</a>"
            "</td></tr>"
        )
    return (
        "<div style='background:#131722;color:#d1d4dc;font-family:ui-sans-serif,system-ui;"
        "padding:16px;border-radius:8px'>"
        "<div style='font-size:13px;color:#787b86'>Market Intelligence — alerts"
        + (f" · {escape(session)} close" if session else "")
        + f" · {counts.get('watching', 0)} watching</div>"
        "<table style='width:100%;border-collapse:collapse;margin-top:10px;background:#1e222d;"
        "border:1px solid #2a2e39'>" + "".join(rows) + "</table>"
        f"<div style='margin-top:12px;font-size:11px;color:#787b86'>{escape(DISCLAIMER)}</div>"
        "</div>"
    )


def digest_text(board: dict) -> str:
    """board: the dict services/alerts/board.build_board() returns."""
    breadth = board["breadth"]
    lines = [
        f"Market Intelligence — close of {board['session'] or 'n/a'}",
        "",
        f"Breadth: {breadth['advancers']} advancing / {breadth['decliners']} declining "
        f"({breadth['unchanged']} flat) over {breadth['measured']} symbols, "
        f"mean move {breadth['avg_move']:+.2f}%",
        "",
    ]

    def section(title: str, rows: list[tuple[str, str]]) -> None:
        lines.append(title)
        if not rows:
            lines.append("   nothing this session")
        for label, value in rows:
            lines.append(f"   {label:<12} {value}")
        lines.append("")

    section("Top gainers", board["gainers"])
    section("Top losers", board["losers"])
    section("Volume spikes", board["spikes"])

    results = board.get("results") or []
    if results:
        lines.append(f"Results in the last {RESULTS_WINDOW_DAYS} days ({len(results)})")
        for symbol, text in results[:8]:
            lines.append(f"   {symbol:<12} {text}")
        lines.append("")
    upcoming = board.get("upcoming") or []
    if upcoming:
        lines.append("Next on the calendar")
        for label, text in upcoming:
            lines.append(f"   {label:<22} {text}")
        lines.append("")

    if board["focus"]:
        lines.append("Your watchlist / alerts")
        for row in board["focus"]:
            lines.append(
                f"   {row['symbol']:<10} ₹{row['last']:,.2f} "
                f"{row['day']:+.2f}% · {row['news']} mapped stories"
            )
        lines.append("")

    lines.append("--")
    lines.append(DISCLAIMER)
    return "\n".join(lines)


def digest_html(board: dict) -> str:
    def table(title: str, rows: list[tuple[str, str]]) -> str:
        if not rows:
            return ""
        body = "".join(
            f"<tr><td style='padding:6px 10px;border-bottom:1px solid #2a2e39'>"
            f"{escape(label)}</td>"
            f"<td style='padding:6px 10px;border-bottom:1px solid #2a2e39;text-align:right'>"
            f"{escape(value)}</td></tr>"
            for label, value in rows
        )
        return (
            f"<div style='font-size:12px;color:#787b86;margin:14px 0 4px'>{escape(title)}</div>"
            "<table style='width:100%;border-collapse:collapse;background:#1e222d;"
            "border:1px solid #2a2e39'>" + body + "</table>"
        )

    breadth = board["breadth"]
    focus_rows = [
        (
            row["symbol"],
            f"₹{row['last']:,.2f} ({row['day']:+.2f}%) · {row['news']} stories",
        )
        for row in board["focus"]
    ]
    return (
        "<div style='background:#131722;color:#d1d4dc;font-family:ui-sans-serif,system-ui;"
        "padding:16px;border-radius:8px'>"
        f"<div style='font-size:15px;font-weight:600'>Market Intelligence — close of "
        f"{escape(str(board['session'] or 'n/a'))}</div>"
        "<div style='font-size:13px;color:#787b86;margin-top:4px'>"
        f"{breadth['advancers']} advancing / {breadth['decliners']} declining, mean move "
        f"{breadth['avg_move']:+.2f}% across {breadth['measured']} symbols</div>"
        + table("Top gainers", board["gainers"])
        + table("Top losers", board["losers"])
        + table("Volume spikes", board["spikes"])
        + table(f"Results in the last {RESULTS_WINDOW_DAYS} days", board.get("results") or [])
        + table("Next on the calendar", board.get("upcoming") or [])
        + table("Your watch", focus_rows)
        + f"<div style='margin-top:12px;font-size:11px;color:#787b86'>{escape(DISCLAIMER)}</div>"
        "</div>"
    )
