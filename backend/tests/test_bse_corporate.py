"""Tests for the BSE corporate-announcement scraper.

No network and no Scrapling: the browser transport is a single seam
(``fetch_document``) that these tests replace with captured payloads.
"""
import json
from datetime import UTC, datetime

import pytest

from config import BSE_ANNOUNCEMENTS_URL
from services.news import providers
from services.news.bse_corporate import (
    absolute_url,
    fetch_bse_announcements,
    fetch_document,
    parse_announcements,
    parse_published,
    to_raw,
)

NOW = datetime(2026, 10, 27, 9, 0, tzinfo=UTC)  # 14:30 IST

# Trimmed version of the rendered disclosures grid on bseindia.com.
BSE_GRID_HTML = """<html><body>
<table class="table">
  <tr><th>BSE Code</th><th>Company Name</th><th>Description</th><th>Category Type</th>
      <th>Sub Category</th><th>Dissemination Date</th><th>Source</th></tr>
  <tr><td>500325</td><td>Reliance Industries Ltd</td><td>Board Meeting &amp; Outcome</td>
      <td>Corporate Governance</td><td>Meeting</td><td>27/10/2026 10:30:12</td>
      <td><a href="/discription/DisplayNotice.aspx?id=9">View</a></td></tr>
  <tr><td>512287</td><td>Persistent Tools Ltd</td><td>Order Entry</td><td>Others</td>
      <td>Operating Plan</td><td>20/10/2026 09:00:00</td>
      <td><a href="https://pdf.bseindia.com/x.pdf">PDF</a></td></tr>
  <tr><td>other</td><td>Spacer Co</td><td></td><td>a</td><td>b</td><td>01/01/2020 00:00:00</td>
      <td></td></tr>
</table>
</body></html>"""

BSE_JSON = """{"Data": [
  {"BSECode": "500325", "Company_Name": "Reliance Industries Ltd",
   "Description": "Board Meeting Outcome", "Category": "Corporate Governance",
   "Sub Category": "Meeting", "Date": "27/10/2026 10:30:12",
   "Attachment": "https://pdf.bseindia.com/notice.pdf", "ID": "441"},
  {"BSECode": "532541", "Company_Name": "Emami Ltd", "Description": "New Product",
   "Category": "Operations", "Sub Category": "Products", "Date": "26/10/2026 18:00:00"}
]}"""


def row(description: str, company: str = "Reliance Industries Ltd", **extra: str) -> dict:
    record = {
        "Company_Name": company,
        "Description": description,
        "BSECode": "500325",
        "Date": "27/10/2026 10:30:12",
    }
    record.update(extra)
    return record


# ---------------------------------------------------------------------------
# Timestamps
# ---------------------------------------------------------------------------
def test_parse_published_reads_bse_ist_timestamps():
    assert parse_published("27/10/2026 10:30:12") == datetime(2026, 10, 27, 5, 0, 12, tzinfo=UTC)
    assert parse_published("27-10-2026 10:30:12") == datetime(2026, 10, 27, 5, 0, 12, tzinfo=UTC)
    assert parse_published("27/10/2026") == datetime(2026, 10, 26, 18, 30, tzinfo=UTC)


def test_parse_published_falls_back_and_gives_up():
    assert parse_published("2026-10-27T06:30:00Z") == datetime(2026, 10, 27, 6, 30, tzinfo=UTC)
    assert parse_published("not a date") is None
    assert parse_published("") is None


# ---------------------------------------------------------------------------
# Parsing
# ---------------------------------------------------------------------------
def test_parse_html_rows_uses_header_labels():
    records = parse_announcements(BSE_GRID_HTML, limit=10)
    assert len(records) == 3
    assert records[0]["company_name"] == "Reliance Industries Ltd"
    assert records[0]["description"] == "Board Meeting & Outcome"
    assert records[0]["document_url"] == "/discription/DisplayNotice.aspx?id=9"
    assert records[1]["published"] == "20/10/2026 09:00:00"


def test_parse_html_rows_falls_back_to_positional_order():
    headerless = (
        "<table><tr><td>500325</td><td>Reliance Industries Ltd</td><td>Board Meeting</td>"
        "<td>Governance</td><td>Meeting</td><td>27/10/2026 10:30:12</td><td>PDF</td></tr></table>"
    )
    records = parse_announcements(headerless, limit=5)
    assert records[0]["description"] == "Board Meeting"
    assert records[0]["company_name"] == "Reliance Industries Ltd"


def test_parse_announcements_reads_wrapped_json():
    records = parse_announcements(BSE_JSON, limit=10)
    assert len(records) == 2
    assert records[0]["company_name"] == "Reliance Industries Ltd"
    assert records[0]["description"] == "Board Meeting Outcome"


def test_parse_announcements_reads_json_nested_in_a_string():
    inner = " ".join(BSE_JSON.split())  # a JSON string value cannot carry raw newlines
    records = parse_announcements(json.dumps({"d": inner}), limit=10)
    assert len(records) == 2


def test_parse_announcements_survives_junk():
    assert parse_announcements("", limit=5) == []
    assert parse_announcements("{not json", limit=5) == []


def test_absolute_url_joins_relative_bse_links():
    assert absolute_url("/x/y.pdf").startswith("https://www.bseindia.com/x/y.pdf")
    assert absolute_url("https://pdf.bseindia.com/a.pdf") == "https://pdf.bseindia.com/a.pdf"


# ---------------------------------------------------------------------------
# Normalization to the provider raw shape
# ---------------------------------------------------------------------------
def test_to_raw_builds_a_provider_dict():
    raw = to_raw(row("Board Meeting Outcome", Category="Corporate Governance",
                     SubCategory="Meeting", Attachment="notice.pdf", ID="441"), hours=48, now=NOW)
    assert raw["provider"] == "bse_corporate"
    assert raw["title"] == "Board Meeting Outcome"
    assert raw["url"] == absolute_url("notice.pdf")
    assert raw["publisher"] == "BSE India"
    assert raw["published_at"] == datetime(2026, 10, 27, 5, 0, 12, tzinfo=UTC)
    assert raw["excerpt"] == "Corporate Governance > Meeting"
    assert raw["external_id"] == "441"
    assert raw["hint_company"] == "Reliance Industries Ltd"


def test_to_raw_falls_back_to_a_stable_reference_when_bse_gives_no_id():
    raw = to_raw(row("Order Entry"), hours=48, now=NOW)
    assert raw["external_id"] == "500325:Reliance Industries Ltd"
    assert raw["url"] == f"{BSE_ANNOUNCEMENTS_URL}?ref=500325%3AReliance%20Industries%20Ltd"


def test_to_raw_drops_rows_without_a_description():
    record = {"Company_Name": "Spacer Co", "Description": "", "Date": "27/10/2026 10:30:12"}
    assert to_raw(record, hours=48, now=NOW) is None


def test_to_raw_drops_rows_outside_the_window():
    old = row("Old filing", Date="20/10/2026 09:00:00")
    assert to_raw(old, hours=48, now=NOW) is None
    # Undated rows are kept: fetched_at still tells us when we saw them.
    undated = row("Undated filing", Date="")
    assert to_raw(undated, hours=48, now=NOW)["published_at"] is None


def test_to_raw_keeps_unknown_companies_for_the_caller_to_filter():
    raw = to_raw(row("Order Entry", company="Emami Ltd"), hours=48, now=NOW)
    assert raw["hint_company"] == "Emami Ltd"


# ---------------------------------------------------------------------------
# Transport seam + registry wiring
# ---------------------------------------------------------------------------
class FakeResponse:
    def __init__(self, status: int, body: bytes = b""):
        self.status = status
        self.body = body


def test_fetch_bse_announcements_pulls_once_and_parses(monkeypatch):
    seen = {}

    def fake_fetch_document(url):
        seen["url"] = url
        return BSE_GRID_HTML

    monkeypatch.setattr("services.news.bse_corporate.fetch_document", fake_fetch_document)
    found = fetch_bse_announcements([], limit=10, hours=24 * 400)

    assert "bseindia.com" in seen["url"]
    # Two dated disclosure rows kept; the third has no description, so it is not one.
    assert [raw["title"] for raw in found] == ["Board Meeting & Outcome", "Order Entry"]
    assert found[0]["url"].startswith("https://www.bseindia.com/discription/")


def test_fetch_document_raises_helpfully_on_403(monkeypatch):
    class Fetcher:
        @staticmethod
        def fetch(url, **kwargs):
            return FakeResponse(403)

    monkeypatch.setattr("services.news.bse_corporate.stealthy_fetcher", lambda: Fetcher)
    with pytest.raises(RuntimeError, match="Akamai"):
        fetch_document("https://www.bseindia.com/corporateannouncement/")


def test_fetch_document_returns_the_body_on_200(monkeypatch):
    class Fetcher:
        @staticmethod
        def fetch(url, **kwargs):
            return FakeResponse(200, b"<html>ok</html>")

    monkeypatch.setattr("services.news.bse_corporate.stealthy_fetcher", lambda: Fetcher)
    assert fetch_document("https://www.bseindia.com/") == "<html>ok</html>"


def test_bse_is_registered_as_a_market_scope_source():
    assert providers.is_market_scope("bse_corporate")
    assert not providers.is_market_scope("google_news")
    assert providers.split_scope(["bse_corporate", "google_news", "yfinance"]) == (
        ["bse_corporate"],
        ["google_news", "yfinance"],
    )
    assert "bse_corporate" in providers.resolve_providers(["bse_corporate"])


def test_registry_adapter_reaches_the_scraper(monkeypatch):
    calls = {}

    def fake_bulk(stocks, *, limit, hours):
        calls.update(stocks=stocks, limit=limit, hours=hours)
        return [{"provider": "bse_corporate"}]

    import services.news.bse_corporate as bse

    monkeypatch.setattr(bse, "fetch_bse_announcements", fake_bulk)
    found = providers.PROVIDERS["bse_corporate"]([{"symbol": "RELIANCE"}], limit=7, hours=12)

    assert found == [{"provider": "bse_corporate"}]
    assert calls == {"stocks": [{"symbol": "RELIANCE"}], "limit": 7, "hours": 12}
