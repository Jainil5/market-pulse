"""Tests for the alert engine — rule parsing, evaluation, and dedupe keys."""
from __future__ import annotations

import json

import pytest

from services.alerts.engine import STALE, TRIGGERED, WATCHING, evaluate_rule, evaluate_rules
from services.alerts.rules import AlertRule, filter_channels, load_rules_file, parse_rule
from services.market_data.read import Quote


def quote(symbol: str = "RELIANCE", last: float = 1400.0, prev: float | None = 1350.0,
          volume: float = 20_000_000, avg_volume20: float | None = 10_000_000) -> Quote:
    return Quote(
        symbol=symbol, stock_id=1, company="Reliance Industries Ltd.", sector="Energy",
        last=last, prev=prev,
        day_change_pct=None if prev is None else (last - prev) / prev * 100,
        week_change_pct=None, volume=volume, avg_volume20=avg_volume20,
        last_date="2026-11-27", high_52w=1600.0, low_52w=1100.0,
    )


def story(title: str, symbols: str = "RELIANCE", source_id: str = "moneycontrol",
        published_at: str = "2026-11-27T10:00:00+00:00", digest: str = "h1") -> dict:
    return {
        "canonical_hash": digest,
        "title": title,
        "source_url": "https://example.com/a",
        "publisher": "Moneycontrol",
        "source_id": source_id,
        "published_at": published_at,
        "excerpt": "",
        "symbols": [s.strip() for s in symbols.split("|") if s.strip()],
        "mapping_method": "exact",
    }


def rule(kind: str, value, symbol: str = "RELIANCE", **kwargs) -> AlertRule:
    return parse_rule({"id": kwargs.pop("id", f"r-{kind}"), "symbol": symbol, "kind": kind,
                       "value": value, **kwargs})


NO_QUOTES: dict[str, Quote] = {}
NO_NEWS: list[dict] = []


class TestParseRule:
    def test_numeric_rule(self):
        parsed = parse_rule({"id": "a", "symbol": "reliance", "kind": "price_above",
                             "value": "1400"})
        assert parsed.symbol == "RELIANCE"
        assert parsed.numeric == pytest.approx(1400.0)

    def test_unknown_kind_is_dropped(self):
        assert parse_rule({"id": "a", "symbol": "X", "kind": "moon_above", "value": 1}) is None

    def test_non_numeric_value_is_dropped(self):
        assert parse_rule({"id": "a", "symbol": "X", "kind": "price_above", "value": "abc"}) is None

    def test_keyword_needs_text(self):
        assert parse_rule({"id": "a", "symbol": "X", "kind": "news_keyword", "value": "  "}) is None

    def test_channels_string_and_active_string(self):
        parsed = parse_rule({"id": "a", "symbol": "X", "kind": "price_above", "value": 1,
                            "channels": "app, email", "active": "false"})
        assert parsed.channels == ["app", "email"]
        assert parsed.active is False

    def test_id_defaults_to_symbol_and_kind(self):
        assert parse_rule({"symbol": "x", "kind": "price_above", "value": 1}).id == "X:price_above"

    def test_non_dict_is_dropped(self):
        assert parse_rule("nope") is None


class TestLoadRulesFile:
    def test_list_document(self, tmp_path):
        path = tmp_path / "rules.json"
        path.write_text(json.dumps([{"id": "a", "symbol": "X", "kind": "price_above",
                                    "value": 1}]), encoding="utf-8")
        assert [r.id for r in load_rules_file(path)] == ["a"]

    def test_wrapped_document_with_bad_rows(self, tmp_path):
        path = tmp_path / "rules.json"
        path.write_text(json.dumps({"rules": [
            {"id": "a", "symbol": "X", "kind": "price_above", "value": 1},
            {"id": "b", "symbol": "Y", "kind": "nonsense", "value": 1},
        ]}), encoding="utf-8")
        assert [r.id for r in load_rules_file(path)] == ["a"]

    def test_missing_file_is_empty(self, tmp_path):
        assert load_rules_file(tmp_path / "nothing.json") == []

    def test_broken_json_is_empty(self, tmp_path):
        path = tmp_path / "rules.json"
        path.write_text("{not json", encoding="utf-8")
        assert load_rules_file(path) == []


class TestDescribe:
    def test_units_per_kind(self):
        assert "₹" in rule("price_above", 1400).describe()
        assert "%" in rule("change_up", 5).describe()
        assert "× avg volume" in rule("volume_spike", 3).describe()
        assert "matching" in rule("news_keyword", "buyback").describe()


class TestEvaluateRule:
    def test_price_above(self):
        found = evaluate_rule(rule("price_above", 1400), {"RELIANCE": quote()}, NO_NEWS)
        assert found.state == TRIGGERED
        assert "1,400.00" in found.detail

    def test_price_below_watch(self):
        assert evaluate_rule(rule("price_below", 1000), {"RELIANCE": quote()}, NO_NEWS).state \
            == WATCHING

    def test_change_up(self):
        found = evaluate_rule(rule("change_up", 3), {"RELIANCE": quote()}, NO_NEWS)
        assert found.state == TRIGGERED
        assert found.observed == pytest.approx(3.703, abs=0.01)

    def test_change_down_needs_negative_move(self):
        assert evaluate_rule(rule("change_down", 3), {"RELIANCE": quote()}, NO_NEWS).state \
            == WATCHING
        down = evaluate_rule(rule("change_down", 3),
                             {"RELIANCE": quote(last=1300, prev=1350)}, NO_NEWS)
        assert down.state == TRIGGERED

    def test_volume_spike(self):
        assert evaluate_rule(rule("volume_spike", 2), {"RELIANCE": quote()}, NO_NEWS).state \
            == TRIGGERED
        quiet = evaluate_rule(rule("volume_spike", 5), {"RELIANCE": quote()}, NO_NEWS)
        assert quiet.state == WATCHING
        assert "2.00×" in quiet.detail

    def test_missing_price_is_stale(self):
        for kind, value in [("price_above", 1), ("change_up", 1), ("volume_spike", 1)]:
            found = evaluate_rule(rule(kind, value), NO_QUOTES, NO_NEWS)
            assert found.state == STALE
            assert "no rows in data/prices" in found.detail

    def test_volume_spike_without_average_is_stale(self):
        found = evaluate_rule(rule("volume_spike", 2),
                             {"RELIANCE": quote(avg_volume20=None)}, NO_NEWS)
        assert found.state == STALE

    def test_news_keyword(self):
        news = [story("Reliance announces buyback"), story("Unrelated", "TATASTEEL", digest="h2")]
        found = evaluate_rule(rule("news_keyword", "buyback"), NO_QUOTES, news)
        assert found.state == TRIGGERED
        assert [item["canonical_hash"] for item in found.news] == ["h1"]

    def test_news_keyword_no_hit(self):
        found = evaluate_rule(rule("news_keyword", "split"), NO_QUOTES, [story("Other news")])
        assert found.state == WATCHING

    def test_news_source(self):
        news = [story("A", source_id="economic-times"), story("B", source_id="moneycontrol",
                                                              digest="h2")]
        found = evaluate_rule(rule("news_source", "economic"), NO_QUOTES, news)
        assert found.state == TRIGGERED
        assert len(found.news) == 1

    def test_paused_rule_is_stale(self):
        paused = rule("price_above", 1, active=False)
        found = evaluate_rule(paused, {"RELIANCE": quote()}, NO_NEWS)
        assert found.state == STALE
        assert found.detail == "Paused"

    def test_unknown_kind_reported_not_raised(self):
        ghost = AlertRule(id="z", symbol="X", kind="weird", value=1)
        found = evaluate_rule(ghost, NO_QUOTES, NO_NEWS)
        assert found.state == STALE
        assert "weird" in found.detail


class TestIdempotencyKeys:
    def test_numeric_keys_are_per_session(self):
        fired = evaluate_rule(rule("price_above", 1400), {"RELIANCE": quote()}, NO_NEWS)
        assert fired.idempotency_key("2026-11-27") == "r-price_above:price_above:2026-11-27"
        assert fired.idempotency_key(None).endswith("unknown-session")

    def test_news_keys_use_the_story_hash(self):
        fired = evaluate_rule(rule("news_keyword", "buyback"), NO_QUOTES,
                             [story("Reliance buyback")])
        assert fired.idempotency_key("2026-11-27") == "r-news_keyword:news_keyword:h1"

    def test_news_without_hash(self):
        fired = evaluate_rule(rule("news_keyword", "buyback"), NO_QUOTES,
                             [story("Reliance buyback", digest="")])
        assert fired.idempotency_key("2026-11-27").endswith(":new")


class TestEvaluateRules:
    def test_counts_and_keys(self):
        rules = [rule("price_above", 1400, id="hot"), rule("price_above", 9999, id="cold"),
                 rule("price_above", 5, symbol="MISSING", id="ghost")]
        result = evaluate_rules(rules, {"RELIANCE": quote()}, NO_NEWS, session="2026-11-27")
        assert result["counts"] == {TRIGGERED: 1, WATCHING: 1, STALE: 1}
        assert [e.key for e in result["fired"]] == ["hot:price_above:2026-11-27"]

    def test_second_run_suppresses(self):
        rules = [rule("price_above", 1400, id="hot")]
        first = evaluate_rules(rules, {"RELIANCE": quote()}, NO_NEWS, session="2026-11-27")
        seen = {e.key for e in first["fired"]}
        second = evaluate_rules(rules, {"RELIANCE": quote()}, NO_NEWS, seen=seen,
                               session="2026-11-27")
        assert second["fired"] == []
        assert len(second["suppressed"]) == 1

    def test_new_session_fires_again(self):
        rules = [rule("price_above", 1400, id="hot")]
        first = evaluate_rules(rules, {"RELIANCE": quote()}, NO_NEWS, session="2026-11-27")
        seen = {e.key for e in first["fired"]}
        nxt = evaluate_rules(rules, {"RELIANCE": quote()}, NO_NEWS, seen=seen,
                            session="2026-11-30")
        assert len(nxt["fired"]) == 1

    def test_new_story_fires_but_old_one_stays_quiet(self):
        rules = [rule("news_keyword", "buyback", id="kw")]
        news = [story("Reliance buyback")]
        first = evaluate_rules(rules, NO_QUOTES, news)
        seen = {e.key for e in first["fired"]}
        again = evaluate_rules(rules, NO_QUOTES, news, seen=seen)
        assert again["fired"] == []
        grown = [story("Second buyback story", digest="h9")] + news
        later = evaluate_rules(rules, NO_QUOTES, grown, seen=seen)
        assert later["fired"][0].key == "kw:news_keyword:h9"


class TestFilterChannels:
    def test_none_keeps_all(self):
        rules = [rule("price_above", 1)]
        assert filter_channels(rules, None) == rules

    def test_matches_any_overlap(self):
        rules = [rule("price_above", 1, channels=["app"]),
                 rule("price_below", 1, channels=["email"])]
        kept = filter_channels(rules, {"email"})
        assert [r.kind for r in kept] == ["price_below"]

def earnings(symbol: str = "RELIANCE", report_date: str = "2026-11-26", estimate=40.0,
             actual=44.0, surprise=10.0) -> dict[str, list[dict]]:
    """One reported quarter, in the shape read.load_earnings() returns."""
    return {
        symbol: [
            {
                "symbol": symbol,
                "report_date": report_date,
                "eps_estimate": estimate,
                "eps_actual": actual,
                "surprise_pct": surprise,
                "reported": actual is not None,
            }
        ]
    }


class TestResultsRules:
    def test_beat_fires_with_the_comparison(self):
        fired = evaluate_rule(
            rule("results_beat", 5), NO_QUOTES, NO_NEWS,
            earnings=earnings(), session="2026-11-27",
        )
        assert fired.state == TRIGGERED
        assert fired.state == "triggered"
        assert "₹44.00 vs ₹40.00 estimated (+10.0%)" in fired.detail
        assert fired.report_date == "2026-11-26"

    def test_beat_below_threshold_is_watching(self):
        result = evaluate_rule(
            rule("results_beat", 15), NO_QUOTES, NO_NEWS,
            earnings=earnings(), session="2026-11-27",
        )
        assert result.state == WATCHING
        assert "needs ±15% beat" in result.detail

    def test_miss_fires_on_a_negative_surprise(self):
        result = evaluate_rule(
            rule("results_miss", 5), NO_QUOTES, NO_NEWS,
            earnings=earnings(estimate=7.9, actual=7.09, surprise=-10.25),
            session="2026-11-27",
        )
        assert result.state == TRIGGERED
        assert "(-10.2%)" in result.detail

    def test_beat_does_not_fire_on_a_miss(self):
        result = evaluate_rule(
            rule("results_beat", 5), NO_QUOTES, NO_NEWS,
            earnings=earnings(estimate=7.9, actual=7.09, surprise=-10.25),
            session="2026-11-27",
        )
        assert result.state == WATCHING

    def test_price_reaction_is_included_when_the_session_is_the_report_day(self):
        result = evaluate_rule(
            rule("results_beat", 5), {"RELIANCE": quote(last=1500, prev=1400)}, NO_NEWS,
            earnings=earnings(report_date="2026-11-27"), session="2026-11-27",
        )
        assert result.state == TRIGGERED
        assert "stock +7.14% that session" in result.detail

    def test_old_results_stay_out_of_the_inbox(self):
        result = evaluate_rule(
            rule("results_beat", 5), NO_QUOTES, NO_NEWS,
            earnings=earnings(report_date="2026-01-05"), session="2026-11-27",
        )
        assert result.state == WATCHING
        assert "outside the 4-day results window" in result.detail

    def test_upcoming_estimate_without_an_actual_is_stale(self):
        result = evaluate_rule(
            rule("results_beat", 5), NO_QUOTES, NO_NEWS,
            earnings=earnings(actual=None, surprise=None), session="2026-11-27",
        )
        assert result.state == STALE
        assert "no reported-vs-estimate row" in result.detail

    def test_missing_earnings_store_explains_the_job(self):
        result = evaluate_rule(rule("results_miss", 5), NO_QUOTES, NO_NEWS, session="2026-11-27")
        assert result.state == STALE
        assert "fundamentals job" in result.detail

    def test_key_is_per_report_date_and_quarter(self):
        fired = evaluate_rule(
            rule("results_beat", 5, id="r1"), NO_QUOTES, NO_NEWS,
            earnings=earnings(report_date="2026-11-26"), session="2026-11-27",
        )
        assert fired.idempotency_key("2026-11-27") == "r1:results_beat:2026-11-26"
        # A later run on the next session must not re-send the same quarter.
        assert fired.idempotency_key("2026-11-28") == "r1:results_beat:2026-11-26"

    def test_evaluate_rules_passes_earnings_through(self):
        out = evaluate_rules(
            [rule("results_beat", 5)], NO_QUOTES, NO_NEWS,
            earnings=earnings(), session="2026-11-27",
        )
        assert [item.rule.kind for item in out["fired"]] == ["results_beat"]
        again = evaluate_rules(
            [rule("results_beat", 5)], NO_QUOTES, NO_NEWS,
            earnings=earnings(), session="2026-11-27",
            seen={"r-results_beat:results_beat:2026-11-26"},
        )
        assert not again["fired"]
        assert len(again["suppressed"]) == 1

    def test_surprise_rule_needs_a_number(self):
        junk = {"id": "a", "symbol": "X", "kind": "results_beat", "value": "big"}
        assert parse_rule(junk) is None

    def test_describe_uses_percent(self):
        assert rule("results_miss", 5).describe().endswith("results miss 5%")
