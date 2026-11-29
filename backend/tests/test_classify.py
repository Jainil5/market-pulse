"""Tests for event classification — keyword layer, LLM parsing, and the job."""
from __future__ import annotations

import json

import pandas as pd
import pytest

from jobs import classify_news
from services.news import classify as cf


def story(hash_id: str, title: str, excerpt: str = "", symbols: str = "RELIANCE") -> dict:
    return {
        "canonical_hash": hash_id,
        "title": title,
        "excerpt": excerpt,
        "symbols": [symbols],
        "source_id": "google_news",
        "published_at": "2026-11-27T10:00:00+00:00",
    }


class TestRuleClassifier:
    def test_results_headline(self):
        row = cf.rule_classify(story("h1", "TCS quarterly results: net profit jumps 12%"))
        assert row.event_type == "results"
        assert row.sentiment == cf.POSITIVE
        assert row.importance == 4
        assert row.method == "rules"
        assert "matched" in row.rationale

    def test_regulatory_action_is_critical_and_negative(self):
        row = cf.rule_classify(story("h2", "Sebi fines broker for manipulative trades"))
        assert row.event_type == "regulatory"
        assert row.sentiment == cf.NEGATIVE
        assert row.importance == 5
        assert row.importance_label == "critical"

    def test_higher_importance_event_wins(self):
        row = cf.rule_classify(
            story("h3", "Infy earnings beat; acquisition of a support-services firm planned")
        )
        assert row.event_type == "mna"  # mna is importance 5, results is 4

    def test_word_boundaries_stop_false_positives(self):
        # "ban" is a pattern; "Bandhan" and "banana" must not trip it.
        row = cf.rule_classify(story("h4", "Bandhan Bank raises capital via QIP"))
        assert row.event_type != "regulatory"

    def test_unknown_headline_is_other_not_a_guess(self):
        row = cf.rule_classify(story("h5", "Market wraps up another session"))
        assert row.event_type == "other"
        assert row.importance == 1
        assert row.confidence == pytest.approx(0.2)
        assert row.rationale == "no event keyword matched"

    def test_tone_can_flip_the_event_default(self):
        row = cf.rule_classify(story("h6", "Steel maker's earnings miss estimates"))
        assert row.event_type == "results"
        assert row.sentiment == cf.NEGATIVE  # "miss" flips the results default
        assert "tone negative" in row.rationale

    def test_as_dict_matches_the_csv_contract(self):
        row = cf.rule_classify(story("h7", "Company announces buyback"))
        assert list(row.as_dict()) == cf.ANALYSIS_COLUMNS
        assert row.as_dict()["canonical_hash"] == "h7"


class TestLlmLayer:
    def test_no_key_means_no_call(self, monkeypatch):
        monkeypatch.setattr(cf, "NEWS_LLM_API_KEY", "")
        assert cf.llm_available() is False
        assert cf.llm_classify([story("h1", "anything")]) is None

    def test_parse_accepts_a_normal_reply(self):
        reply = {"items": [
            {"id": 0, "event_type": "results", "sentiment": "positive", "importance": 4,
             "rationale": "quarterly beat"},
        ]}
        body = {"choices": [{"message": {"content": json.dumps(reply)}}]}
        rows = cf._parse_llm(body, [story("h1", "x")])
        assert rows[0].method == "llm"
        assert rows[0].event_type == "results"
        assert rows[0].canonical_hash == "h1"
        assert rows[0].confidence == pytest.approx(0.75)

    def test_parse_clamps_and_rejects_junk(self):
        reply = {"items": [
            {"id": 0, "event_type": "moon_shot", "sentiment": "ecstatic", "importance": 99},
            {"id": 99, "event_type": "results", "sentiment": "neutral", "importance": 3},
            "not-an-object",
        ]}
        body = {"choices": [{"message": {"content": json.dumps(reply)}}]}
        rows = cf._parse_llm(body, [story("h1", "x"), story("h2", "y")])
        assert len(rows) == 1  # out-of-range id and the string row are dropped
        assert rows[0].event_type == "other"  # unknown label
        assert rows[0].sentiment == cf.NEUTRAL  # unknown sentiment
        assert rows[0].importance == 5  # clamped

    def test_parse_returns_none_on_unusable_payload(self):
        assert cf._parse_llm({"nope": True}, [story("h1", "x")]) is None
        body = {"choices": [{"message": {"content": "not json"}}]}
        assert cf._parse_llm(body, [story("h1", "x")]) is None

    def test_classify_falls_back_per_story(self, monkeypatch):
        monkeypatch.setattr(cf, "llm_available", lambda: True)
        monkeypatch.setattr(
            cf, "llm_classify",
            lambda batch, **kwargs: [
                cf.Analysis(canonical_hash="h1", event_type="mna", sentiment=cf.POSITIVE,
                            importance=5, confidence=0.75, method="llm", model="test-model")
            ],
        )
        rows = cf.classify([story("h1", "x"), story("h2", "Sebi probes adviser")])
        by_hash = {row.canonical_hash: row for row in rows}
        assert by_hash["h1"].method == "llm"
        assert by_hash["h1"].event_type == "mna"
        assert by_hash["h2"].method == "rules"  # the model skipped it, rules still answer
        assert by_hash["h2"].event_type == "regulatory"

    def test_classify_without_llm_uses_rules_only(self, monkeypatch):
        monkeypatch.setattr(cf, "llm_available", lambda: False)
        rows = cf.classify([story("h1", "x")])
        assert [row.method for row in rows] == ["rules"]


@pytest.fixture
def job_store(tmp_path):
    news = tmp_path / "news" / "articles.csv"
    news.parent.mkdir(parents=True)
    frame = pd.DataFrame([
        {
            "canonical_hash": key,
            "title": title,
            "source_url": f"https://example.com/{key}",
            "publisher": "ET",
            "source_id": "economic_times",
            "published_at": "2026-11-27T10:00:00+00:00",
            "content_excerpt": "",
            "symbols": symbol,
            "mapping_method": "exact",
        }
        for key, title, symbol in [
            ("h1", "Reliance quarterly results beat estimates", "RELIANCE"),
            ("h2", "Sebi probes two brokers", "RELIANCE"),
            ("h3", "Tata Steel wins an order worth ₹4,000 crore", "TATASTEEL"),
        ]
    ])
    frame.to_csv(news, index=False)
    return news, tmp_path / "news" / "analyses.csv"


def job_args(news, out, *extra):
    return ["--news-file", str(news), "--out", str(out), "--no-llm", "--no-status", *extra]


def test_job_classifies_every_story(job_store):
    news, out = job_store
    assert classify_news.main(job_args(news, out)) == 0
    frame = pd.read_csv(out)
    assert list(frame.columns) == cf.ANALYSIS_COLUMNS
    assert sorted(frame["canonical_hash"]) == ["h1", "h2", "h3"]
    assert set(frame["method"]) == {"rules"}
    assert frame.loc[frame["canonical_hash"] == "h1", "event_type"].item() == "results"


def test_job_is_incremental(job_store, capsys):
    news, out = job_store
    classify_news.main(job_args(news, out))
    capsys.readouterr()
    assert classify_news.main(job_args(news, out)) == 0
    out_text = capsys.readouterr().out
    assert "Nothing new to classify — 3 stories in the store, 3 already read." in out_text
    assert len(pd.read_csv(out)) == 3


def test_force_reclassifies_and_replaces_rows(job_store, monkeypatch):
    news, out = job_store
    classify_news.main(job_args(news, out))
    before = pd.read_csv(out).set_index("canonical_hash")["rationale"].to_dict()

    monkeypatch.setattr(cf, "llm_available", lambda: True)
    monkeypatch.setattr(
        cf, "llm_classify",
        lambda batch, **kwargs: [
            cf.Analysis(canonical_hash=item["canonical_hash"], event_type="guidance",
                        sentiment=cf.NEUTRAL, importance=4, confidence=0.75, method="llm",
                        model="test-model")
            for item in batch
        ],
    )
    assert classify_news.main(["--news-file", str(news), "--out", str(out), "--force",
                               "--no-status"]) == 0
    after = pd.read_csv(out)
    assert set(after["method"]) == {"llm"}
    assert after["model"].isin(["test-model"]).all()
    assert before  # the previous file existed and was rewritten, not appended to
    assert len(after) == 3  # one row per story, not two


def test_job_prunes_stories_that_left_the_news_store(job_store):
    news, out = job_store
    classify_news.main(job_args(news, out))
    assert len(pd.read_csv(out)) == 3
    frame = pd.read_csv(news)
    frame[frame["canonical_hash"] != "h2"].to_csv(news, index=False)
    assert classify_news.main(job_args(news, out)) == 0
    assert "h2" not in set(pd.read_csv(out)["canonical_hash"])


def test_job_without_a_news_file_fails_clearly(tmp_path):
    missing = tmp_path / "nope.csv"
    assert classify_news.main(["--news-file", str(missing), "--out", str(tmp_path / "a.csv")]) == 1


def test_summarize_counts_events_and_methods(job_store):
    rows = [
        cf.rule_classify(story("h1", "x earnings")),
        cf.rule_classify(story("h2", "y earnings beat")),
        cf.rule_classify(story("h3", "z buyback")),
    ]
    summary = classify_news.summarize(rows)
    assert summary["classified"] == 3
    assert summary["top_events"]["results"] == 2
    assert summary["methods"] == ["rules"]

class TestRealWorldHeadlines:
    """Titles that actually came out of the news job, so the patterns stay grounded."""

    @pytest.mark.parametrize(
        ("title", "expected"),
        [
            ("RBI expected to raise repo to 5.75% after 6.09% inflation", "macro"),
            ("Tata Sons Board to Weigh IPO Roadmap", "ipo"),
            ("GSTAT Prayagraj Quashes Rs 2.05 Crore GST Demand", "regulatory"),
            ("Tata Steel board to review stakeholder feedback on APL Apollo deal", "mna"),
            ("Premier Energies buys 10% of Germany's RCT Space", "mna"),
            ("IREDA board to meet Dec 4 to consider QIP fund raise", "capital_raise"),
            ("Vedanta Resources posts $2.1 billion half-year profit", "results"),
            ("Nagaland ready to host Hornbill Festival 2026", "other"),
            ("Five-star PG commits to Texas: top basketball recruit", "other"),
        ],
    )
    def test_classification(self, title, expected):
        assert cf.rule_classify(story("h", title)).event_type == expected
