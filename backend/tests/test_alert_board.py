"""Market roll-ups (breadth, movers, spikes, focus) that the digest is built from."""
from __future__ import annotations

import pytest

from services.alerts.board import (
    breadth,
    build_board,
    focus_rows,
    market_session,
    news_by_symbol,
    volume_spikes,
)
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
