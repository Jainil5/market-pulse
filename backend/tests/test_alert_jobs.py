"""End-to-end tests for the alert + digest jobs against a temp CSV store."""
from __future__ import annotations

import json

import pandas as pd
import pytest

from jobs import deliver_alerts, send_digest
from services.alerts import delivery
from services.alerts.engine import TRIGGERED, Evaluation
from services.alerts.rules import parse_rule


def write_store(root):
    """Two symbols of price history + three news rows, the way the pipeline writes them."""
    prices = root / "prices"
    (root / "news").mkdir(parents=True, exist_ok=True)
    prices.mkdir(parents=True, exist_ok=True)
    pd.DataFrame([
        {"stock_id": 1, "symbol": "RELIANCE", "company_name": "Reliance Industries Ltd.",
         "sector": "Energy", "is_active": True},
        {"stock_id": 2, "symbol": "TATASTEEL", "company_name": "Tata Steel Ltd.",
         "sector": "Metals", "is_active": True},
    ]).to_csv(root / "stocks.csv", index=False)

    def candles(closes, dates, volumes):
        return pd.DataFrame([
            {"trading_date": d, "open": c, "high": c * 1.01, "low": c * 0.99, "close": c,
             "volume": v}
            for d, c, v in zip(dates, closes, volumes, strict=True)
        ])

    dates = ["2026-11-25", "2026-11-26", "2026-11-27"]
    candles([1300, 1350, 1500], dates, [1e7, 1e7, 4e7]).to_csv(prices / "1_RELIANCE.csv",
                                                               index=False)
    candles([150, 160, 140], dates, [5e6, 6e6, 5e6]).to_csv(prices / "2_TATASTEEL.csv", index=False)

    pd.DataFrame([
        {"canonical_hash": "h1", "title": "Reliance announces buyback",
         "source_url": "https://x/1", "publisher": "MC", "source_id": "moneycontrol",
         "published_at": "2026-11-27T09:00:00+00:00", "content_excerpt": "",
         "symbols": "RELIANCE", "mapping_method": "exact"},
        {"canonical_hash": "h2", "title": "Tata Steel cuts output",
         "source_url": "https://x/2", "publisher": "ET", "source_id": "economic-times",
         "published_at": "2026-11-27T08:00:00+00:00", "content_excerpt": "",
         "symbols": "TATASTEEL", "mapping_method": "exact"},
        {"canonical_hash": "h3", "title": "Irrelevant", "source_url": "https://x/3",
         "publisher": "MC", "source_id": "moneycontrol",
         "published_at": "2026-11-26T08:00:00+00:00", "content_excerpt": "",
         "symbols": "", "mapping_method": "none"},
    ]).to_csv(root / "news" / "articles.csv", index=False)
    return root / "stocks.csv", prices, root / "news" / "articles.csv"


def write_earnings(root):
    """RELIANCE beat by 11.1% on the session date; TATASTEEL missed by 12.5%."""
    path = root / "earnings.csv"
    pd.DataFrame([
        {"symbol": "RELIANCE", "stock_id": 1, "report_date": "2026-11-27",
         "eps_estimate": 45.0, "eps_actual": 50.0, "surprise_pct": 11.1, "source": "yfinance"},
        {"symbol": "RELIANCE", "stock_id": 1, "report_date": "2026-08-01",
         "eps_estimate": 44.0, "eps_actual": 46.0, "surprise_pct": 4.5, "source": "yfinance"},
        {"symbol": "TATASTEEL", "stock_id": 2, "report_date": "2026-11-27",
         "eps_estimate": 8.0, "eps_actual": 7.0, "surprise_pct": -12.5, "source": "yfinance"},
    ]).to_csv(path, index=False)
    return path


@pytest.fixture
def env(tmp_path, monkeypatch):
    """Jobs pointed at a temp store, outbox and delivered-state file."""
    stocks_file, price_dir, news_file = write_store(tmp_path)
    earnings_file = write_earnings(tmp_path)
    outbox = tmp_path / "outbox"
    state = tmp_path / "delivered.json"
    for module in (deliver_alerts, send_digest):
        monkeypatch.setattr(module, "STOCKS_FILE", stocks_file)
        monkeypatch.setattr(module, "PRICE_DIR", price_dir)
        monkeypatch.setattr(module, "NEWS_FILE", news_file)
        monkeypatch.setattr(module, "EARNINGS_FILE", earnings_file)
        monkeypatch.setattr(module, "ALERT_TO_EMAIL", "owner@example.com")
    monkeypatch.setattr(delivery, "OUTBOX_DIR", outbox)
    monkeypatch.setattr(delivery, "STATE_FILE", state)
    monkeypatch.setattr(delivery, "ALERT_TRANSPORT", "outbox")
    rules = tmp_path / "rules.json"
    rules.write_text(json.dumps({"rules": [
        {"id": "r1", "symbol": "RELIANCE", "kind": "price_above", "value": 1400,
         "channels": ["app", "email"], "note": "energy"},
        {"id": "r2", "symbol": "TATASTEEL", "kind": "news_keyword", "value": "output",
         "channels": ["app"]},
        {"id": "r3", "symbol": "TATASTEEL", "kind": "price_above", "value": 9999,
         "channels": ["app"]},
    ]}), encoding="utf-8")
    return {"tmp": tmp_path, "rules": rules, "outbox": outbox, "state": state}


def _fire(rule, key):
    """A fired evaluation with its delivery key already set."""
    evaluation = Evaluation(rule=rule, state=TRIGGERED, detail="test fire")
    evaluation.key = key
    return evaluation


def outbox_messages(outbox):
    return sorted(p.read_text(encoding="utf-8") for p in outbox.glob("*.txt"))


class TestDeliverAlerts:
    def test_first_run_delivers_new_fires(self, env, capsys):
        code = deliver_alerts.main(["--rules-file", str(env["rules"])])
        assert code == 0
        messages = outbox_messages(env["outbox"])
        assert len(messages) == 1  # both fires belong to the local owner → one email
        assert "2 alert rule(s) fired on the 2026-11-27 close" in messages[0]
        assert "Tata Steel cuts output" in messages[0]  # the news fire cites its story
        assert "Delivered 2 alert(s)" in capsys.readouterr().out

    def test_second_run_is_quiet(self, env, capsys):
        deliver_alerts.main(["--rules-file", str(env["rules"])])
        capsys.readouterr()
        code = deliver_alerts.main(["--rules-file", str(env["rules"])])
        out = capsys.readouterr().out
        assert code == 0
        assert "Nothing new to send" in out
        assert "2 already delivered" in out
        assert len(outbox_messages(env["outbox"])) == 1

    def test_dry_run_sends_nothing(self, env, capsys):
        code = deliver_alerts.main(["--rules-file", str(env["rules"]), "--dry-run"])
        out = capsys.readouterr().out
        assert code == 0
        assert "would be delivered via outbox" in out
        assert env["outbox"].exists() is False
        assert env["state"].exists() is False

    def test_channel_filter(self, env):
        deliver_alerts.main(["--rules-file", str(env["rules"]), "--channels", "email"])
        body = outbox_messages(env["outbox"])[0]
        assert "RELIANCE: price above 1400₹" in body
        assert "TATASTEEL" not in body

    def test_no_rules_is_not_an_error(self, env, tmp_path):
        empty = tmp_path / "empty.json"
        empty.write_text("[]", encoding="utf-8")
        assert deliver_alerts.main(["--rules-file", str(empty)]) == 0

    def test_missing_store_reports_clearly(self, env, monkeypatch):
        monkeypatch.setattr(deliver_alerts, "PRICE_DIR", env["tmp"] / "nothing")
        assert deliver_alerts.main(["--rules-file", str(env["rules"])]) == 0
        assert deliver_alerts.main(
            ["--rules-file", str(env["rules"]), "--fail-on-error"]
        ) == 1

    def test_session_override_changes_keys(self, env, capsys):
        deliver_alerts.main(["--rules-file", str(env["rules"])])
        capsys.readouterr()
        deliver_alerts.main(["--rules-file", str(env["rules"]), "--session", "2026-11-30"])
        assert "Delivered 1 alert(s)" in capsys.readouterr().out  # only the numeric rule re-fires

    def test_transport_failure_is_counted(self, env, monkeypatch, capsys):
        monkeypatch.setattr(delivery, "ALERT_TRANSPORT", "telegram")
        code = deliver_alerts.main(["--rules-file", str(env["rules"]), "--fail-on-error"])
        assert code == 1
        assert env["state"].exists() is False  # a failed send must be retried next run

    def test_failed_fire_is_retried_by_the_next_run(self, env, monkeypatch):
        calls = {"n": 0}
        original = delivery.send

        def failing(**kwargs):
            calls["n"] += 1
            return {"ok": False, "transport": "outbox", "error": "boom"}

        monkeypatch.setattr(delivery, "send", failing)
        assert deliver_alerts.main(["--rules-file", str(env["rules"])]) == 0
        assert calls["n"] == 1
        assert env["state"].exists() is False  # a failed send must not count as delivered

        monkeypatch.setattr(delivery, "send", original)
        deliver_alerts.main(["--rules-file", str(env["rules"])])
        assert len(outbox_messages(env["outbox"])) == 1

    def test_enqueue_writes_notification_job(self, env):
        recorded = []

        class FakeQuery:
            def upsert(self, row, on_conflict=None):
                recorded.append((row, on_conflict))
                return self

            def execute(self):
                return type("R", (), {"data": []})()

        class FakeClient:
            def table(self, name):
                assert name == "notification_jobs"
                return FakeQuery()

        deliver_alerts.enqueue(
            FakeClient(), owner="", keys=["k1", "k2"], payload={"subject": "s"},
            outcome={"ok": True, "transport": "outbox", "message_id": "m"},
        )
        row, on_conflict = recorded[0]
        assert on_conflict == "idempotency_key"
        assert row["status"] == "sent"
        assert row["idempotency_key"] == "k1+1more"

    def test_fire_log_only_records_rows_with_an_owner(self):
        recorded = []

        class FakeQuery:
            def upsert(self, rows, on_conflict=None):
                recorded.append((rows, on_conflict))
                return self

            def execute(self):
                return type("R", (), {"data": []})()

        class FakeClient:
            def table(self, name):
                assert name == "alert_fires"
                return FakeQuery()

        local = parse_rule({"id": "r1", "symbol": "RELIANCE", "kind": "price_above", "value": 1})
        owned = parse_rule(
            {"id": "r2", "symbol": "RELIANCE", "kind": "price_below", "value": 1},
            user_id="11111111-1111-1111-1111-111111111111",
        )
        deliver_alerts.log_fires(
            FakeClient(), "2026-11-27",
            [_fire(local, "k1"), _fire(owned, "k2")],
            {"ok": True, "transport": "outbox", "message_id": "m"},
        )
        rows, on_conflict = recorded[0]
        assert on_conflict == "idempotency_key"
        assert [row["idempotency_key"] for row in rows] == ["k2"]  # file rules have no uuid owner
        assert rows[0]["session_date"] == "2026-11-27"
        assert rows[0]["delivered_via"] == "outbox"

    def test_fire_log_without_client_or_owners(self):
        local = parse_rule({"id": "r1", "symbol": "RELIANCE", "kind": "price_above", "value": 1})
        assert (
            deliver_alerts.log_fires(None, "2026-11-27", [_fire(local, "k1")], {"ok": True}) is None
        )


class TestSendDigest:
    def test_dry_run_prints_the_board(self, env, capsys):
        code = send_digest.main(["--rules-file", str(env["rules"]), "--dry-run"])
        out = capsys.readouterr().out
        assert code == 0
        assert "close of 2026-11-27" in out
        assert "1 advancing / 1 declining" in out
        assert "RELIANCE" in out and "TATASTEEL" in out
        assert env["outbox"].exists() is False

    def test_sends_once_per_session(self, env, capsys):
        assert send_digest.main(["--rules-file", str(env["rules"])]) == 0
        assert len(outbox_messages(env["outbox"])) == 1
        capsys.readouterr()
        assert send_digest.main(["--rules-file", str(env["rules"])]) == 0
        assert "Digest sent" not in capsys.readouterr().out
        assert len(outbox_messages(env["outbox"])) == 1

    def test_force_resends(self, env):
        send_digest.main(["--rules-file", str(env["rules"])])
        send_digest.main(["--rules-file", str(env["rules"]), "--force"])
        assert len(outbox_messages(env["outbox"])) == 2

    def test_watch_symbols_use_the_rules_export(self, env):
        owners = send_digest.watch_symbols(None, send_digest.parse_args(
            ["--rules-file", str(env["rules"])]))
        assert owners[send_digest.LOCAL_OWNER] == ["RELIANCE", "TATASTEEL", "TATASTEEL"]

    def test_watch_flag_overrides_rules(self, env):
        owners = send_digest.watch_symbols(None, send_digest.parse_args(
            ["--watch", "reliance, infy"]))
        assert owners == {send_digest.LOCAL_OWNER: ["RELIANCE", "INFY"]}

    def test_digest_key_is_stable(self):
        assert send_digest.digest_key("", "2026-11-27") == "digest::2026-11-27"
        assert send_digest.digest_key("u1", None) == "digest:u1:unknown-session"

    def test_empty_store(self, env, monkeypatch):
        monkeypatch.setattr(send_digest, "PRICE_DIR", env["tmp"] / "nothing")
        assert send_digest.main([]) == 0
        assert send_digest.main(["--fail-on-error"]) == 1


class TestRecipients:
    def test_owner_email_without_client(self):
        from services.alerts.recipients import owner_email

        assert owner_email(None, "u1", fallback="me@x.com") == "me@x.com"
        assert owner_email(None, "", fallback="") is None

    def _client(self, rows):
        class FakeQuery:
            def select(self, fields):
                assert "alert_email_enabled" in fields
                return self

            def eq(self, *_args):
                return self

            def limit(self, *_args):
                return self

            def execute(self):
                return type("R", (), {"data": rows})()

        class FakeClient:
            def table(self, name):
                assert name == "user_preferences"
                return FakeQuery()

        return FakeClient()

    def test_owner_email_reads_the_profile(self):
        from services.alerts.recipients import owner_email

        client = self._client([{"email": "a@x.com", "alert_email_enabled": True}])
        assert owner_email(client, "u1", fallback="b@x.com") == "a@x.com"

    def test_muted_owner_gets_nothing(self):
        from services.alerts.recipients import owner_email

        client = self._client([{"email": "a@x.com", "alert_email_enabled": False}])
        assert owner_email(client, "u1", fallback="b@x.com") is None

    def test_owner_without_a_profile_uses_the_fallback(self):
        from services.alerts.recipients import owner_email

        assert owner_email(self._client([]), "u1", fallback="b@x.com") == "b@x.com"

    def test_watchlist_symbols_without_client(self):
        from services.alerts.recipients import watchlist_symbols

        assert watchlist_symbols(None) == {}

    def test_watchlist_symbols_shapes_nested_rows(self):
        from services.alerts.recipients import watchlist_symbols

        class FakeQuery:
            def select(self, fields):
                assert "watchlists(user_id)" in fields
                return self

            def execute(self):
                rows = [
                    {"stock_id": 1, "watchlists": {"user_id": "u1"},
                     "stocks": {"symbol": "reliance"}},
                    {"stock_id": 2, "watchlists": {"user_id": "u1"}, "stocks": {"symbol": "TCS"}},
                    {"stock_id": 3, "watchlists": None, "stocks": {"symbol": "X"}},
                ]
                return type("R", (), {"data": rows})()

        class FakeClient:
            def table(self, name):
                assert name == "watchlist_stocks"
                return FakeQuery()

        assert watchlist_symbols(FakeClient()) == {"u1": ["RELIANCE", "TCS"]}

    def test_watchlist_symbols_swallows_errors(self):
        from services.alerts.recipients import watchlist_symbols

        class Boom:
            def table(self, name):
                raise RuntimeError("no schema")

        assert watchlist_symbols(Boom()) == {}


class TestResultsDayDelivery:
    """The results kinds need data/earnings.csv, so they are exercised end-to-end."""

    def test_beat_and_miss_fire_once_each_with_the_comparison(self, env, capsys):
        rules = env["tmp"] / "results.json"
        rules.write_text(json.dumps({"rules": [
            {"id": "q1", "symbol": "RELIANCE", "kind": "results_beat", "value": 5,
             "channels": ["app", "email"]},
            {"id": "q2", "symbol": "TATASTEEL", "kind": "results_miss", "value": 5,
             "channels": ["app", "email"]},
            {"id": "q3", "symbol": "RELIANCE", "kind": "results_miss", "value": 5,
             "channels": ["app", "email"]},
        ]}), encoding="utf-8")
        assert deliver_alerts.main(["--rules-file", str(rules)]) == 0
        messages = outbox_messages(env["outbox"])
        assert len(messages) == 1
        body = messages[0]
        assert "EPS ₹50.00 vs ₹45.00 estimated (+11.1%)" in body
        assert "EPS ₹7.00 vs ₹8.00 estimated (-12.5%)" in body
        # RELIANCE beat, so its "results miss" rule stays in the watching set.
        assert "RELIANCE: results miss" not in body
        out = capsys.readouterr().out
        assert "Delivered 2 alert(s)" in out

    def test_the_same_quarter_is_never_sent_twice(self, env, capsys):
        rules = env["tmp"] / "results.json"
        rules.write_text(json.dumps({"rules": [
            {"id": "q1", "symbol": "RELIANCE", "kind": "results_beat", "value": 5,
             "channels": ["email"]},
        ]}), encoding="utf-8")
        deliver_alerts.main(["--rules-file", str(rules)])
        capsys.readouterr()
        # Next session, same reported quarter: keyed on the report date, so quiet.
        assert deliver_alerts.main(["--rules-file", str(rules), "--session", "2026-11-30"]) == 0
        out = capsys.readouterr().out
        assert "Nothing new to send" in out
        assert len(outbox_messages(env["outbox"])) == 1

    def test_stale_quarter_is_not_pinged(self, env, capsys):
        pd.DataFrame([
            {"symbol": "RELIANCE", "stock_id": 1, "report_date": "2026-01-05",
             "eps_estimate": 45.0, "eps_actual": 50.0, "surprise_pct": 11.1,
             "source": "yfinance"},
        ]).to_csv(env["tmp"] / "earnings.csv", index=False)
        rules = env["tmp"] / "old.json"
        rules.write_text(json.dumps({"rules": [
            {"id": "q1", "symbol": "RELIANCE", "kind": "results_beat", "value": 5,
             "channels": ["email"]},
        ]}), encoding="utf-8")
        assert deliver_alerts.main(["--rules-file", str(rules)]) == 0
        out = capsys.readouterr().out
        assert "Nothing new to send" in out
        assert not outbox_messages(env["outbox"])
