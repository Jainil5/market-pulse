"""Tests for delivery transports, dedupe state, and email rendering."""
from __future__ import annotations

import json

from services.alerts import delivery, templates
from services.alerts.engine import TRIGGERED, Evaluation, evaluate_rule
from services.alerts.rules import parse_rule
from services.market_data.read import Quote


def fire(kind: str = "price_above", value=1400, symbol="RELIANCE", **kwargs):
    rule = parse_rule({"id": kwargs.pop("id", f"r-{symbol}"), "symbol": symbol, "kind": kind,
                       "value": value, **kwargs})
    quotes = {symbol: Quote(symbol=symbol, stock_id=1, company=f"{symbol} Ltd.",
                            sector="Energy", last=1500.0, prev=1350.0, day_change_pct=11.11,
                            week_change_pct=4.0, volume=2e7, avg_volume20=1e7,
                            last_date="2026-11-27", high_52w=1600.0, low_52w=1100.0)}
    return evaluate_rule(rule, quotes, [])


class TestOutboxTransport:
    def test_writes_text_and_html(self, tmp_path):
        outcome = delivery.send(to="me@example.com", subject="RELIANCE alert — price above",
                                text="body line", html="<p>body</p>", transport="outbox",
                                outbox_dir=tmp_path)
        assert outcome["ok"] is True
        files = sorted(p.name for p in tmp_path.iterdir())
        assert len(files) == 2
        text = next(p for p in tmp_path.iterdir() if p.suffix == ".txt").read_text()
        assert "To: me@example.com" in text
        assert "Subject: RELIANCE alert — price above" in text
        assert "body line" in text

    def test_works_without_a_recipient(self, tmp_path):
        outcome = delivery.send(to=None, subject="digest", text="x", transport="outbox",
                                outbox_dir=tmp_path)
        assert outcome["ok"] is True
        assert "(no recipient — outbox mode)" in next(
            p.read_text() for p in tmp_path.iterdir() if p.suffix == ".txt"
        )

    def test_subject_is_slugged_into_the_filename(self, tmp_path):
        outcome = delivery.send(to=None, subject="Tata Steel: 5% move!!", text="x",
                                transport="outbox", outbox_dir=tmp_path)
        assert "/" not in outcome["message_id"]
        assert "tata-steel" in outcome["message_id"]


class TestOtherTransports:
    def test_unknown_transport(self):
        outcome = delivery.send(to="me@example.com", subject="s", text="x", transport="pigeon")
        assert outcome["ok"] is False
        assert "unknown transport" in outcome["error"]

    def test_unimplemented_channels_say_so(self):
        for name in ("telegram", "webhook"):
            outcome = delivery.send(to="me@example.com", subject="s", text="x", transport=name)
            assert outcome["ok"] is False
            assert "not implemented" in outcome["error"]

    def test_missing_recipient_is_reported(self, monkeypatch):
        monkeypatch.setattr(delivery, "ALERT_TO_EMAIL", "")
        outcome = delivery.send(to=None, subject="s", text="x", transport="smtp")
        assert outcome["ok"] is False
        assert "no recipient" in outcome["error"]

    def test_smtp_failure_is_captured_not_raised(self, monkeypatch):
        monkeypatch.setattr(delivery, "SMTP_HOST", "smtp.invalid")
        monkeypatch.setattr(delivery, "ALERT_FROM_EMAIL", "alerts@example.com")
        monkeypatch.setattr(delivery, "SMTP_PORT", 587)

        def boom(*args, **kwargs):
            raise OSError("connection refused")

        monkeypatch.setattr(delivery.smtplib, "SMTP", boom)
        outcome = delivery.send(to="me@example.com", subject="s", text="x", transport="smtp")
        assert outcome["ok"] is False
        assert "connection refused" in outcome["error"]

    def test_configured_flags(self, monkeypatch):
        monkeypatch.setattr(delivery, "ALERT_TRANSPORT", "outbox")
        assert delivery.configured() is True
        monkeypatch.setattr(delivery, "ALERT_TRANSPORT", "resend")
        monkeypatch.setattr(delivery, "RESEND_API_KEY", "")
        assert delivery.configured() is False
        monkeypatch.setattr(delivery, "RESEND_API_KEY", "re_x")
        monkeypatch.setattr(delivery, "ALERT_FROM_EMAIL", "")
        assert delivery.configured() is False
        monkeypatch.setattr(delivery, "ALERT_FROM_EMAIL", "alerts@example.com")
        assert delivery.configured() is True
        monkeypatch.setattr(delivery, "ALERT_TRANSPORT", "carrier-pigeon")
        assert delivery.configured() is False


class TestDeliveredState:
    def test_load_missing_state(self, tmp_path):
        assert delivery.load_state(tmp_path / "nope.json") == {}

    def test_load_broken_state(self, tmp_path):
        path = tmp_path / "delivered.json"
        path.write_text("not json", encoding="utf-8")
        assert delivery.load_state(path) == {}

    def test_failed_send_is_not_remembered(self, tmp_path):
        path = tmp_path / "delivered.json"
        delivery.record(["k1"], {"ok": False, "transport": "smtp", "error": "x"}, path)
        assert path.exists() is False

    def test_success_is_remembered_across_calls(self, tmp_path):
        path = tmp_path / "delivered.json"
        delivery.record(["k1"], {"ok": True, "transport": "outbox", "message_id": "m1"}, path)
        delivery.record(["k2", "k3"], {"ok": True, "transport": "outbox", "message_id": "m2"}, path)
        state = json.loads(path.read_text(encoding="utf-8"))
        assert set(state) == {"k1", "k2", "k3"}
        assert state["k2"]["message_id"] == "m2"

    def test_no_keys_writes_nothing(self, tmp_path):
        path = tmp_path / "delivered.json"
        delivery.record([], {"ok": True}, path)
        assert path.exists() is False

    def test_state_is_capped_oldest_first(self, tmp_path, monkeypatch):
        monkeypatch.setattr(delivery, "STATE_LIMIT", 3)
        path = tmp_path / "delivered.json"
        path.write_text(json.dumps({"a": {}, "b": {}, "c": {}}), encoding="utf-8")
        state = delivery.record(["d"], {"ok": True, "transport": "outbox"}, path)
        assert list(state) == ["b", "c", "d"]


class TestTemplates:
    def test_single_symbol_subject(self):
        assert templates.alert_subject([fire()], "2026-11-27") == \
            "RELIANCE alert — price above"

    def test_multi_symbol_subject(self):
        fires = [fire(symbol="RELIANCE"), fire(symbol="TATASTEEL")]
        assert templates.alert_subject(fires, "2026-11-27").startswith("2 alerts fired")

    def test_long_symbol_list_is_folded(self):
        fires = [fire(symbol=s) for s in ("AAA", "BBB", "CCC", "DDD", "EEE")]
        subject = templates.alert_subject(fires, "2026-11-27")
        assert "CCC" in subject and "DDD" not in subject and "+2" in subject

    def test_alert_text_has_detail_note_and_chart(self):
        evaluation = fire(kind="price_above", value=1400, note="paper only")
        text = templates.alert_text([evaluation], "2026-11-27", {"watching": 5, "stale": 1})
        assert "RELIANCE: price above 1400₹" in text
        assert "paper only" in text
        assert "NSE%3ARELIANCE" in text
        assert "5 watching" in text
        assert templates.DISCLAIMER in text

    def test_alert_html_escapes_injection(self):
        rule = parse_rule({"id": "x", "symbol": "RELIANCE", "kind": "news_keyword",
                          "value": "<script>alert(1)</script>"})
        evaluation = Evaluation(
            rule=rule, state=TRIGGERED, detail="1 headline",
            news=[{"published_at": "2026-11-27", "source_id": "x", "title": "<b>bold</b>",
                   "canonical_hash": "h"}],
        )
        html = templates.alert_html([evaluation], "2026-11-27", {"watching": 1})
        assert "<script>alert(1)</script>" not in html
        assert "<b>bold</b>" not in html
        assert "&lt;script&gt;" in html
        assert "Open chart" in html

    def test_alert_html_omits_empty_news_list(self):
        html = templates.alert_html([fire()], "2026-11-27", {"watching": 2})
        assert "<ul" not in html

    def test_unreadable_redirect_urls_are_dropped_from_text(self):
        rule = parse_rule({"id": "kw", "symbol": "RELIANCE", "kind": "news_keyword",
                          "value": "buyback"})
        long_url = "https://news.google.com/rss/articles/" + "A" * 300
        evaluation = Evaluation(
            rule=rule, state=TRIGGERED, detail="2 headlines",
            news=[
                {"published_at": "2026-11-27", "source_id": "google_news",
                 "title": "Reliance buyback", "canonical_hash": "h1", "source_url": long_url},
                {"published_at": "2026-11-27", "source_id": "moneycontrol",
                 "title": "Second story", "canonical_hash": "h2",
                 "source_url": "https://moneycontrol.com/news/a/b"},
            ],
        )
        text = templates.alert_text([evaluation], "2026-11-27", {})
        assert long_url not in text
        assert "https://moneycontrol.com/news/a/b" in text
        assert "google_news] Reliance buyback" in text

    def test_digest_text(self):
        board = {
            "session": "2026-11-27",
            "breadth": {"advancers": 83, "decliners": 117, "unchanged": 0, "measured": 200,
                        "avg_move": -0.31},
            "gainers": [("ADANIENTRY", "+9.98%")],
            "losers": [("IDEA", "-6.10%")],
            "spikes": [("RELIANCE", "3.1× avg")],
            "focus": [{"symbol": "RELIANCE", "last": 1400.5, "day": 3.7, "news": 4}],
        }
        text = templates.digest_text(board)
        assert "close of 2026-11-27" in text
        assert "83 advancing / 117 declining" in text
        assert "ADANIENTRY" in text and "IDEA" in text
        assert "₹1,400.50" in text
        assert templates.DISCLAIMER in text

    def test_digest_text_without_activity(self):
        board = {
            "session": None,
            "breadth": {"advancers": 0, "decliners": 0, "unchanged": 0, "measured": 0,
                        "avg_move": 0.0},
            "gainers": [], "losers": [], "spikes": [], "focus": [],
        }
        text = templates.digest_text(board)
        assert "nothing this session" in text
        assert "close of n/a" in text

    def test_digest_html(self):
        board = {
            "session": "2026-11-27",
            "breadth": {"advancers": 83, "decliners": 117, "unchanged": 0, "measured": 200,
                        "avg_move": -0.31},
            "gainers": [("ADANIENTRY", "+9.98%")],
            "losers": [],
            "spikes": [],
            "focus": [{"symbol": "RELIANCE", "last": 1400.5, "day": -3.7, "news": 4}],
        }
        html = templates.digest_html(board)
        assert "Top gainers" in html
        assert "ADANIENTRY" in html
        assert "-3.70%" in html
        assert "Top losers" not in html  # empty sections are skipped
