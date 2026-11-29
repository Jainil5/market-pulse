"""Market roll-ups (breadth, movers, spikes, focus) that the digest is built from."""
from __future__ import annotations

import pytest

from services.alerts.board import (
    breadth,
    build_board,
    day_gap,
    focus_rows,
    market_session,
    news_by_symbol,
    results_rows,
    upcoming_rows,
    volume_spikes,
)
from services.alerts.templates import digest_html, digest_text
from services.market_data.read import Quote


def quote(symbol, last, prev, volume=1e7, avg=None, date="2026-11-27"):
    return Quote(
        symbol=symbol, stock_id=abs(hash(symbol)) % 1000, company=f"{symbol} Ltd.",
        sector=None, last=last, prev=prev,
        day_change_pct=None if prev is None else (last - prev) / prev * 100,
        week_change_pct=None, volume=volume, avg_volume20=avg, last_date=date,
        high_52w=last, low_52w=last,
    )


QUOTES = {
    "UP": quote("UP", 110, 100, volume=3e7, avg=1e7),
    "DOWN": quote("DOWN", 90, 100, volume=1e7, avg=1e7),
    "FLAT": quote("FLAT", 100, 100, volume=5e6, avg=1e7),
    "NODATA": quote("NODATA", 100, None),
}

NEWS = [
    {"canonical_hash": "h1", "title": "a", "symbols": ["UP", "FLAT"], "source_id": "s1"},
    {"canonical_hash": "h2", "title": "b", "symbols": ["UP"], "source_id": "s1"},
    {"canonical_hash": "h3", "title": "c", "symbols": [], "source_id": "s1"},
]


class TestSessionAndBreadth:
    def test_latest_session_wins(self):
        assert market_session(QUOTES) == "2026-11-27"
        assert market_session({}) is None

    def test_counts_exclude_symbols_without_a_previous_close(self):
        found = breadth(QUOTES)
        assert found["advancers"] == 1
        assert found["decliners"] == 1
        assert found["unchanged"] == 1
        assert found["measured"] == 3  # NODATA has no day change
        assert found["avg_move"] == pytest.approx(0.0)

    def test_empty_store(self):
        assert breadth({})["measured"] == 0
        assert breadth({})["avg_move"] == 0.0


class TestMovers:
    def test_spikes_are_ordered_and_thresholded(self):
        spikes = volume_spikes(QUOTES)
        assert spikes == [("UP", "3.0× avg")]  # FLAT/DOWN are below 1.5×

    def test_spikes_ignore_missing_average(self):
        assert volume_spikes({"X": quote("X", 1, 1, volume=1e7, avg=None)}) == []

    def test_board_groups_everything(self):
        board = build_board(QUOTES, NEWS, watch=["up", "GHOST"])
        assert board["session"] == "2026-11-27"
        assert board["gainers"][0][0] == "UP"
        assert board["losers"][0][0] == "DOWN"
        assert board["focus"][0]["symbol"] == "UP"
        assert board["focus"][0]["news"] == 2
        assert board["focus"][1] == {"symbol": "GHOST", "last": 0.0, "day": 0.0, "news": 0,
                                     "priced": False}
        assert board["news_counts"] == {"rows": 3, "symbols": 2}

    def test_focus_rows_dedupe_and_cap(self):
        index = news_by_symbol(NEWS)
        rows = focus_rows(["UP", "up", "DOWN", "FLAT"], QUOTES, index, limit=2)
        assert [row["symbol"] for row in rows] == ["UP", "DOWN"]

    def test_news_index_skips_unmapped_rows(self):
        assert set(news_by_symbol(NEWS)) == {"UP", "FLAT"}


def reports(**overrides):
    """One earnings entry in read.load_earnings() shape."""
    row = {
        "symbol": "X", "report_date": "2026-11-26", "eps_estimate": 40.0, "eps_actual": 44.0,
        "surprise_pct": 10.0, "reported": True,
    }
    row.update(overrides)
    return row


class TestResultsSection:
    def test_fresh_reports_are_listed_biggest_surprise_first(self):
        earnings = {
            "small": [reports(symbol="small", surprise_pct=3.0, eps_actual=41.2)],
            "big": [reports(symbol="big", surprise_pct=-12.5, eps_actual=35.0)],
        }
        rows = results_rows(earnings, "2026-11-27")
        assert [symbol for symbol, _ in rows] == ["big", "small"]
        assert rows[0][1].startswith("EPS ₹35.00 vs ₹40.00 est (-12.5%)")
        assert rows[0][1].endswith("2026-11-26")

    def test_old_and_unreported_rows_are_skipped(self):
        earnings = {
            "OLD": [reports(symbol="OLD", report_date="2026-01-05")],
            "NEXT": [reports(symbol="NEXT", reported=False, eps_actual=None, surprise_pct=None)],
        }
        assert results_rows(earnings, "2026-11-27") == []
        assert upcoming_rows(earnings, "2026-11-27") == []

    def test_no_session_means_no_window_filter(self):
        # Without a session date the board shows what the store has rather than
        # silently dropping everything.
        rows = results_rows({"A": [reports(symbol="A", report_date="2020-01-05")]}, None)
        assert len(rows) == 1

    def test_upcoming_lists_the_next_date_with_consensus(self):
        earnings = {
            "LATER": [reports(symbol="LATER", report_date="2026-12-20", reported=False,
                              eps_actual=None, surprise_pct=None, eps_estimate=46.0)],
            "SOONER": [reports(symbol="SOONER", report_date="2026-12-05", reported=False,
                               eps_actual=None, surprise_pct=None, eps_estimate=None)],
            "DONE": [reports(symbol="DONE")],
        }
        rows = upcoming_rows(earnings, "2026-11-27")
        assert [label for label, _ in rows] == ["SOONER 2026-12-05", "LATER 2026-12-20"]
        assert rows[1][1] == "consensus ₹46.00"
        assert rows[0][1] == "date set"

    def test_board_carries_results_and_digest_renders_them(self):
        board = build_board(
            QUOTES, NEWS, watch=["UP"], earnings={"UP": [reports(symbol="UP")]}
        )
        assert [row[0] for row in board["results"]] == ["UP"]
        text = digest_text(board)
        assert "Results in the last 4 days (1)" in text
        assert "UP           EPS ₹44.00 vs ₹40.00 est (+10.0%)" in text
        html = digest_html(board)
        assert "Results in the last 4 days" in html

    def test_board_without_earnings_omits_the_section(self):
        board = build_board(QUOTES, NEWS)
        assert board["results"] == []
        assert board["upcoming"] == []
        assert "Results in the last" not in digest_text(board)
        assert "Results in the last" not in digest_html(board)


def test_day_gap_counts_whole_days_and_rejects_junk():
    assert day_gap("2026-11-27", "2026-11-26") == 1
    assert day_gap("2026-11-27", "2026-12-05") == -8
    assert day_gap(None, "2026-11-26") is None
    assert day_gap("2026-11-27", "") is None
