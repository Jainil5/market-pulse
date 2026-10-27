"""Tests for news ingestion (all providers mocked — no network)."""
from datetime import UTC, datetime, timedelta

import pandas as pd
import pytest

from services.news import fetch_news, providers
from services.news.fetch_news import (
    NEWS_COLUMNS,
    canonical_hash,
    load_stock_list,
    map_to_stocks,
    matched_stocks,
    merge_articles,
    normalize_article,
    normalize_url,
    title_key,
    update_news,
)
from services.news.providers import (
    normalize_yahoo_item,
    parse_gdelt,
    parse_google_rss,
    resolve_providers,
    strip_company_suffix,
)

NOW = datetime(2026, 10, 27, 9, 0, tzinfo=UTC)

RECORDS = [
    {
        "stock_id": 1,
        "symbol": "RELIANCE",
        "company_name": "Reliance Industries Ltd",
        "yahoo_ticker": "RELIANCE.NS",
        "sector": "Refineries",
    },
    {
        "stock_id": 2,
        "symbol": "TCS",
        "company_name": "Tata Consultancy Services Ltd",
        "yahoo_ticker": "TCS.NS",
        "sector": "Information Technology",
    },
    {
        "stock_id": None,
        "symbol": "LT",
        "company_name": "Larsen & Toubro Ltd",
        "yahoo_ticker": "LT.NS",
        "sector": "Construction",
    },
]


def raw(
    title: str,
    url: str,
    *,
    provider: str = "google_news",
    hours_ago: float = 1,
    symbol: str | None = "RELIANCE",
    excerpt: str = "",
) -> dict:
    """One provider-shaped article dict."""
    return {
        "provider": provider,
        "title": title,
        "url": url,
        "publisher": "ET Now",
        "published_at": NOW - timedelta(hours=hours_ago),
        "excerpt": excerpt,
        "external_id": None,
        "hint_symbol": symbol,
    }


def row(title: str, url: str, **kwargs) -> dict:
    """One normalized NEWS_COLUMNS row (what the store actually holds)."""
    return normalize_article(raw(title, url, **kwargs), RECORDS, NOW)


class FakeResponse:
    def __init__(self, text: str):
        self.text = text

    def raise_for_status(self) -> None:
        return None


# ---------------------------------------------------------------------------
# Stock list
# ---------------------------------------------------------------------------
def test_load_stock_list_from_main_csv(tmp_path):
    stocks_file = tmp_path / "stocks.csv"
    pd.DataFrame(
        {
            "stock_id": [2, 1, 3],
            "symbol": ["TCS", "RELIANCE", "OLDCO"],
            "company_name": ["Tata Consultancy Services Ltd", "Reliance Industries Ltd", "Old Co"],
            "yahoo_ticker": ["TCS.NS", "RELIANCE.NS", "OLDCO.NS"],
            "is_active": [True, True, False],
        }
    ).to_csv(stocks_file, index=False)

    records = load_stock_list(stocks_file=stocks_file)
    assert [r["symbol"] for r in records] == ["RELIANCE", "TCS"]  # inactive dropped, id order
    assert records[0]["stock_id"] == 1


def test_load_stock_list_falls_back_to_bundled_seed(tmp_path):
    records = load_stock_list(stocks_file=tmp_path / "missing.csv")
    assert len(records) >= 10
    assert "RELIANCE" in {r["symbol"] for r in records}
    assert all(record["stock_id"] is None for record in records)  # seed list has no ids


def test_load_stock_list_symbol_filter_and_limit(tmp_path):
    records = load_stock_list(
        stocks_file=tmp_path / "missing.csv", symbols=["tcs", "reliance", "GHOST"], limit=1
    )
    assert [r["symbol"] for r in records] == ["RELIANCE"]


def test_load_stock_list_requires_symbol_column(tmp_path):
    bad = tmp_path / "stocks.csv"
    pd.DataFrame({"foo": [1]}).to_csv(bad, index=False)
    with pytest.raises(ValueError, match="needs a 'symbol' column"):
        load_stock_list(stocks_file=bad)


# ---------------------------------------------------------------------------
# Keys and normalization
# ---------------------------------------------------------------------------
def test_normalize_url_drops_tracking_and_fragment():
    assert (
        normalize_url("https://www.example.com/Story/?utm_source=news&ref=12#comments")
        == "https://example.com/Story"
    )


def test_canonical_hash_ignores_case_and_tracking():
    a = canonical_hash("Reliance Board Approves Buyback", "https://x.com/a?utm_source=rss")
    b = canonical_hash("reliance board approves buyback", "https://x.com/a/")
    assert a == b
    assert a != canonical_hash("Other headline", "https://x.com/a")


def test_title_key_is_punctuation_insensitive():
    assert title_key("TCS  Q3 results — beat!") == "tcs q3 results beat"


def test_normalize_article_builds_full_row():
    article = normalize_article(
        raw(
            "Reliance Industries board approves buyback",
            "https://x.com/1",
            excerpt="TCS also featured",
        ),
        RECORDS,
        NOW,
    )
    assert list(article) == NEWS_COLUMNS
    assert article["source_id"] == "google_news"
    assert article["symbols"] == "RELIANCE|TCS"
    assert article["stock_ids"] == "1|2"  # LT has no id so it is skipped in the join
    assert article["published_at"] == (NOW - timedelta(hours=1)).isoformat()
    assert article["language"] == "en"


def test_normalize_article_needs_a_real_headline():
    assert normalize_article(raw("", "https://x.com/2"), RECORDS, NOW) is None
    assert normalize_article(raw("Headline", ""), RECORDS, NOW) is None
    boilerplate = raw(
        "Reliance Industries Share Price - Live NSE: RELIANCE Stock Price & Chart",
        "https://quote.test/reliance",
    )
    assert normalize_article(boilerplate, RECORDS, NOW) is None


# ---------------------------------------------------------------------------
# Stock mapping
# ---------------------------------------------------------------------------
def test_provider_ticker_is_an_exact_match():
    mapping = map_to_stocks(raw("Anything", "https://x.com/1", provider="yfinance"), RECORDS)
    assert mapping["mapping_method"] == "exact_symbol"
    assert mapping["relevance"] == 1.0
    assert mapping["symbols"] == "RELIANCE"


def test_query_match_scores_lower_than_headline_match():
    query_only = map_to_stocks(raw("Market slips on crude fears", "https://x.com/1"), RECORDS)
    in_headline = map_to_stocks(raw("Reliance Industries ends higher", "https://x.com/2"), RECORDS)
    assert query_only["mapping_method"] == "name_alias"
    assert query_only["relevance"] == 0.6
    assert in_headline["relevance"] == 0.7


def test_other_stocks_mentioned_in_headline_are_linked():
    mapping = map_to_stocks(
        raw("Tata Consultancy Services and Larsen & Toubro win orders", "https://x.com/3"),
        RECORDS,
    )
    assert set(mapping["symbols"].split("|")) >= {"RELIANCE", "TCS", "LT"}
    assert "2" in mapping["stock_ids"]


def test_unmatched_hint_stays_unresolved():
    mapping = map_to_stocks(raw("Sensex ends flat", "https://x.com/4", symbol="WHOOPS"), RECORDS)
    assert mapping["mapping_method"] == "unresolved"
    assert mapping["relevance"] == 0.0
    assert mapping["symbols"] == ""


def test_symbol_matching_needs_word_boundaries():
    assert matched_stocks("The FAULTY grid report", [RECORDS[2]]) == []
    assert matched_stocks("Larsen & Toubro bags a metro deal", [RECORDS[2]]) == [RECORDS[2]]


def test_strip_company_suffix():
    assert strip_company_suffix("Reliance Industries Ltd.") == "Reliance Industries"
    assert strip_company_suffix("State Bank of India") == "State Bank of India"


def test_exchange_filing_is_mapped_by_the_name_the_exchange_named():
    filing = {
        "provider": "bse_corporate",
        "title": "Board approves merger",
        "url": "https://www.bseindia.com/x/1.pdf",
        "hint_company": "Reliance Industries Limited",
    }
    mapping = map_to_stocks(filing, RECORDS)
    assert mapping["mapping_method"] == "exchange_filing"
    assert mapping["relevance"] == 1.0
    assert mapping["symbols"] == "RELIANCE"


def test_filing_for_a_company_we_do_not_track_stays_unresolved():
    filing = {
        "provider": "bse_corporate",
        "title": "New product launch",
        "url": "https://www.bseindia.com/x/2.pdf",
        "hint_company": "Emami Ltd",
    }
    mapping = map_to_stocks(filing, RECORDS)
    assert mapping["mapping_method"] == "unresolved"
    assert mapping["symbols"] == ""


# ---------------------------------------------------------------------------
# Providers
# ---------------------------------------------------------------------------
def test_normalize_yahoo_item_new_shape():
    item = {
        "id": "abc",
        "content": {
            "title": "TCS Q3 beat",
            "summary": "Revenue up 5%",
            "pubDate": "2026-10-27T06:30:00Z",
            "canonicalUrl": {"url": "https://ex.com/tcs-q3"},
            "provider": {"displayName": "ET Now"},
        },
    }
    parsed = normalize_yahoo_item(item)
    assert parsed["url"] == "https://ex.com/tcs-q3"
    assert parsed["publisher"] == "ET Now"
    assert parsed["published_at"] == datetime(2026, 10, 27, 6, 30, tzinfo=UTC)
    assert parsed["external_id"] == "abc"


def test_normalize_yahoo_item_legacy_shape():
    legacy = {
        "title": "Old shape",
        "publisher": "Reuters",
        "link": "https://ex.com/old",
        "providerPublishTime": int(datetime(2026, 10, 26, 12, tzinfo=UTC).timestamp()),
    }
    parsed = normalize_yahoo_item(legacy)
    assert parsed["publisher"] == "Reuters"
    assert parsed["published_at"] == datetime(2026, 10, 26, 12, tzinfo=UTC)
    assert normalize_yahoo_item({"title": "no url"}) is None


def test_fetch_yfinance_keeps_only_items_inside_the_window(monkeypatch):
    fresh = datetime.now(UTC).timestamp()
    monkeypatch.setattr(
        providers,
        "yahoo_news",
        lambda ticker: [
            {"title": "Fresh", "link": "https://ex.com/fresh", "providerPublishTime": fresh},
            {
                "title": "Stale",
                "link": "https://ex.com/stale",
                "providerPublishTime": fresh - 9 * 86400,
            },
            {"content": {"title": "No url"}},
        ],
    )
    found = providers.fetch_yfinance(RECORDS[0], limit=5, hours=24)
    assert [item["title"] for item in found] == ["Fresh"]


GOOGLE_XML = """<?xml version="1.0" encoding="UTF-8"?>
<rss><channel>
  <item>
    <title>Reliance cuts fuel prices - The Economic Times</title>
    <link>https://news.google.com/rss/articles/aaa</link>
    <guid>aaa</guid>
    <pubDate>Tue, 27 Oct 2026 06:30:00 GMT</pubDate>
    <description>&lt;div&gt;Petrol &amp; diesel rates drop.&lt;/div&gt;</description>
    <source url="https://economictimes.indiatimes.com">The Economic Times</source>
  </item>
  <item>
    <title>Nice piece on banks</title>
    <link>https://news.google.com/rss/articles/bbb</link>
    <pubDate>Mon, 26 Oct 2026 09:00:00 +0530</pubDate>
    <source>https://hrtoday.in/</source>
  </item>
  <item><title>Skip me</title><link></link></item>
</channel></rss>"""


def test_parse_google_rss_strips_publisher_and_html():
    found = parse_google_rss(GOOGLE_XML, limit=5)
    assert len(found) == 2
    article = found[0]
    assert article["title"] == "Reliance cuts fuel prices"
    assert article["publisher"] == "The Economic Times"
    assert article["excerpt"] == "Petrol & diesel rates drop."
    assert article["published_at"] == datetime(2026, 10, 27, 6, 30, tzinfo=UTC)
    assert article["external_id"] == "aaa"
    # Some feeds put the outlet URL where the name belongs.
    assert found[1]["publisher"] == "hrtoday.in"


def test_fetch_google_news_builds_india_scoped_query(monkeypatch):
    calls = {}

    def fake_get(url, params=None, headers=None):
        calls["url"] = url
        calls["params"] = params
        return FakeResponse(GOOGLE_XML)

    monkeypatch.setattr(providers, "http_get", fake_get)
    found = providers.fetch_google_news(RECORDS[0], limit=5, hours=48)
    assert len(found) == 2
    assert calls["params"]["ceid"] == "IN:en"
    assert '"Reliance Industries"' in calls["params"]["q"]
    assert " OR RELIANCE " not in calls["params"]["q"]  # bare tickers attract junk results
    assert "when:2d" in calls["params"]["q"]  # 48h lookback, tightest matching bucket
    assert providers.google_window(48) == "2d"
    assert providers.google_window(24) == "24h"
    assert providers.google_window(720) == "30d"


def test_parse_gdelt_handles_json_and_plain_text():
    payload = (
        '{"articles": [{"title": "Reliance expands", "url": "https://x.io/1",'
        '"domain": "x.io", "seendate": "20261027T063000Z"}]}'
    )
    article = parse_gdelt(payload, limit=5)[0]
    assert article["publisher"] == "x.io"
    assert article["published_at"] == datetime(2026, 10, 27, 6, 30, tzinfo=UTC)
    assert parse_gdelt("Duplicated or unsupported query", limit=5) == []


def test_resolve_providers_rejects_unknown_names():
    assert set(resolve_providers()) == set(providers.DEFAULT_PROVIDERS)
    with pytest.raises(ValueError, match="Unknown news source"):
        resolve_providers(["yfinance", "bloomberg"])


# ---------------------------------------------------------------------------
# Merge / dedup
# ---------------------------------------------------------------------------
def test_merge_articles_adds_then_deduplicates():
    first, stats = merge_articles(
        None, [row("Reliance beats estimates", "https://x.com/1")], 30, NOW
    )
    assert stats == {"new": 1, "duplicates": 0, "cross_source": 0, "expired": 0, "total": 1}

    again, stats = merge_articles(
        first,
        [
            row("Reliance beats estimates", "https://x.com/1?utm_source=rss"),
            row("Reliance beats estimates", "https://y.com/syndicated-copy"),
            row("Fresh story", "https://x.com/2"),
        ],
        30,
        NOW,
    )
    assert stats["duplicates"] == 1  # same article, tracking params differ
    assert stats["cross_source"] == 1  # same headline, different publisher URL
    assert stats["new"] == 1
    assert len(again) == 2
    assert again.iloc[0]["canonical_hash"] != again.iloc[1]["canonical_hash"]


def test_merge_articles_sorts_newest_first_and_prunes_old():
    store, _ = merge_articles(
        None,
        [
            row("Old", "https://x.com/old", hours_ago=24 * 60),
            row("New", "https://x.com/new", hours_ago=2),
        ],
        max_age_days=365,
        now=NOW,
    )
    assert list(store["title"]) == ["New", "Old"]

    pruned, stats = merge_articles(store, [], max_age_days=30, now=NOW)
    assert stats["expired"] == 1
    assert list(pruned["title"]) == ["New"]


def test_merge_articles_fills_missing_metadata_on_repeat():
    thin = row("Headline", "https://x.com/1")
    thin["publisher"] = ""
    fat = row("Headline", "https://x.com/1")
    fat["publisher"] = "Mint"
    merged, stats = merge_articles(None, [thin, fat], 30, NOW)
    assert stats["duplicates"] == 1
    assert merged.iloc[0]["publisher"] == "Mint"


def test_merge_articles_unions_stock_links():
    merged, stats = merge_articles(
        None,
        [
            row("Sector roundup", "https://x.com/1", symbol="RELIANCE"),
            row("Sector roundup", "https://x.com/1", symbol="TCS"),
        ],
        30,
        NOW,
    )
    assert stats["duplicates"] == 1
    assert set(merged.iloc[0]["symbols"].split("|")) == {"RELIANCE", "TCS"}


def test_merge_articles_survives_a_hand_edited_csv():
    hand = pd.DataFrame([{"title": "Hand added row", "source_url": "https://manual.test/1"}])
    merged, stats = merge_articles(hand, [], 30, NOW)
    assert stats["total"] == 1
    assert merged.iloc[0]["canonical_hash"]  # hash back-filled from title + url


# ---------------------------------------------------------------------------
# End-to-end job (providers faked)
# ---------------------------------------------------------------------------
@pytest.fixture
def fake_providers(monkeypatch):
    def yahoo(stock, *, limit, hours):
        return [
            {
                "provider": "yfinance",
                "title": f"{stock['symbol']} posts Q3 numbers",
                "url": f"https://finance.test/{stock['symbol']}-q3",
                "publisher": "Yahoo Finance",
                "published_at": NOW - timedelta(hours=2),
                "excerpt": "",
                "external_id": None,
            }
        ]

    def google(stock, *, limit, hours):
        # One syndicated story returned for every stock queried.
        return [
            {
                "provider": "google_news",
                "title": "Reliance Industries board meets on buyback",
                "url": "https://news.google.com/rss/articles/reliance",
                "publisher": "Mint",
                "published_at": NOW - timedelta(hours=1),
                "excerpt": "",
                "external_id": None,
            }
        ]

    monkeypatch.setattr(providers, "PROVIDERS", {"fake_yahoo": yahoo, "fake_google": google})
    monkeypatch.setattr(fetch_news, "with_retries", lambda fn, **kwargs: fn())
    return {"fake_yahoo": yahoo, "fake_google": google}


def run_job(records, sources, news_file, at=NOW):
    return update_news(
        records,
        sources=sources,
        hours=24,
        news_file=news_file,
        request_interval=0,
        now=at,
    )


def test_update_news_writes_csv_and_is_idempotent(tmp_path, fake_providers):
    news_file = tmp_path / "news" / "articles.csv"
    summary = run_job(RECORDS, ["fake_yahoo", "fake_google"], news_file)

    assert summary["stocks"] == 3
    assert summary["fetched"] == 6  # 3 stocks x 2 sources
    assert summary["new"] == 4  # 3 yahoo stories + 1 syndicated google story
    assert summary["duplicates"] == 2
    assert summary["failed"] == []

    stored = pd.read_csv(news_file)
    assert len(stored) == summary["total"] == 4
    assert list(stored.columns) == NEWS_COLUMNS
    assert stored["fetched_at"].nunique() == 1

    second = run_job(RECORDS, ["fake_yahoo", "fake_google"], news_file, at=NOW + timedelta(hours=1))
    assert second["new"] == 0
    assert second["duplicates"] == 6
    assert len(pd.read_csv(news_file)) == 4


def test_update_news_links_the_reused_story_to_every_stock(tmp_path, fake_providers):
    news_file = tmp_path / "articles.csv"
    run_job(RECORDS, ["fake_google"], news_file)
    stored = pd.read_csv(news_file)

    assert len(stored) == 1
    assert set(stored.iloc[0]["symbols"].split("|")) == {"RELIANCE", "TCS", "LT"}
    assert stored.iloc[0]["mapping_method"] == "name_alias"
    assert stored.iloc[0]["relevance"] == 0.7  # Reliance Industries in the headline


def test_update_news_keeps_running_when_a_source_fails(tmp_path, fake_providers, monkeypatch):
    def broken(stock, *, limit, hours):
        if stock["symbol"] == "TCS":
            raise RuntimeError("provider down")
        return []

    monkeypatch.setitem(providers.PROVIDERS, "fake_google", broken)
    summary = run_job(RECORDS, ["fake_yahoo", "fake_google"], tmp_path / "articles.csv")

    assert summary["failed"] == ["TCS:fake_google"]
    assert summary["new"] == 3  # yfinance rows still landed for all three stocks


def test_update_news_drops_articles_outside_the_window(tmp_path, monkeypatch):
    def stale(stock, *, limit, hours):
        return [
            {
                "provider": "google_news",
                "title": "Week-old story",
                "url": "https://old.test/1",
                "published_at": NOW - timedelta(hours=48),
            }
        ]

    monkeypatch.setattr(providers, "PROVIDERS", {"stale": stale})
    monkeypatch.setattr(fetch_news, "with_retries", lambda fn, **kwargs: fn())
    summary = run_job(RECORDS[:1], ["stale"], tmp_path / "articles.csv")

    assert summary["stale"] == 1
    assert summary["new"] == 0


# ---------------------------------------------------------------------------
# Market-wide source (BSE disclosures)
# ---------------------------------------------------------------------------
def filing(company: str, title: str, url: str, hours_ago: float = 2) -> dict:
    """One market-scope raw row: the exchange named the filer, no ticker hint."""
    return {
        "provider": "bse_corporate",
        "title": title,
        "url": url,
        "publisher": "BSE India",
        "published_at": NOW - timedelta(hours=hours_ago),
        "excerpt": "Corporate Governance > Meeting",
        "external_id": url.rsplit("/", 1)[-1],
        "hint_company": company,
    }


def market_source(monkeypatch, raws, calls):
    def bse(stocks, *, limit, hours):
        calls.append(len(stocks))
        return raws

    monkeypatch.setitem(providers.PROVIDERS, "bse_corporate", bse)
    monkeypatch.setattr(fetch_news, "with_retries", lambda fn, **kwargs: fn())


def test_market_scope_source_pulls_once_for_the_whole_list(tmp_path, monkeypatch):
    calls: list[int] = []
    raws = [
        filing("Reliance Industries Ltd", "Board approves buyback", "https://bse.test/1.pdf"),
        filing("Persistent Tools Ltd", "Order entry", "https://bse.test/2.pdf"),
    ]
    market_source(monkeypatch, raws, calls)
    summary = run_job(RECORDS, ["bse_corporate"], tmp_path / "articles.csv")

    assert calls == [3]  # one pull covering every stock, not one per ticker
    assert summary["fetched"] == 2
    assert summary["unmapped"] == 1  # Persistent Tools is not on our list
    assert summary["new"] == 1

    stored = pd.read_csv(tmp_path / "articles.csv")
    assert stored.iloc[0]["mapping_method"] == "exchange_filing"
    assert stored.iloc[0]["symbols"] == "RELIANCE"
    assert stored.iloc[0]["source_id"] == "bse_corporate"


def test_market_scope_source_keeps_cross_mentions(tmp_path, monkeypatch):
    calls: list[int] = []
    raws = [
        filing(
            "Reliance Industries Ltd",
            "Reliance and Tata Consultancy Services bid for the same asset",
            "https://bse.test/3.pdf",
        )
    ]
    market_source(monkeypatch, raws, calls)
    run_job(RECORDS, ["bse_corporate"], tmp_path / "articles.csv")

    stored = pd.read_csv(tmp_path / "articles.csv")
    assert set(stored.iloc[0]["symbols"].split("|")) == {"RELIANCE", "TCS"}
    assert stored.iloc[0]["mapping_method"] == "exchange_filing"  # filer beats the mention


def test_market_scope_failure_is_recorded_without_stopping_the_run(
    tmp_path, fake_providers, monkeypatch
):
    def broken(stocks, *, limit, hours):
        raise RuntimeError("BSE returned HTTP 403")

    monkeypatch.setitem(providers.PROVIDERS, "bse_corporate", broken)
    monkeypatch.setattr(fetch_news, "with_retries", lambda fn, **kwargs: fn())
    summary = run_job(RECORDS, ["bse_corporate", "fake_google"], tmp_path / "articles.csv")

    assert summary["failed"] == ["market:bse_corporate"]
    assert summary["new"] == 1  # the per-stock source still ran


# ---------------------------------------------------------------------------
# Live smoke tests (deselected in CI via -m "not external")
# ---------------------------------------------------------------------------
@pytest.mark.external
def test_live_google_news_fetch():
    found = providers.fetch_google_news(RECORDS[0], limit=3, hours=48)
    assert all(article["title"] and article["url"] for article in found)


@pytest.mark.external
def test_live_yfinance_news_fetch():
    found = providers.fetch_yfinance(RECORDS[0], limit=3, hours=168)
    assert all(article["title"] and article["url"] for article in found)


@pytest.mark.external
def test_live_bse_announcements_fetch():
    """Needs the [news] extra and a non-datacenter IP (BSE's edge blocks cloud egress)."""
    pytest.importorskip("scrapling.fetchers", reason="pip install -e '.[news]'")
    from services.news import bse_corporate

    found = bse_corporate.fetch_bse_announcements(RECORDS, limit=20, hours=48)
    assert all(article["title"] and article["url"].startswith("http") for article in found)
