"""Event classification for the news store: what happened, how big, which way.

Two layers, because only one of them is free:

1. ``rule_classify`` — keyless keyword/event patterns. Runs anywhere, deterministic,
   and it is honest about its confidence (a headline that merely contains "deal"
   does not become an M&A event).
2. ``llm_classify`` — an optional OpenAI-compatible chat call used when
   ``NEWS_LLM_API_KEY`` is set. It fills in ``method="llm"`` and the model id, and
   anything it cannot parse falls back to the rules rather than guessing.

Everything is written to ``data/news/analyses.csv``, keyed by ``canonical_hash`` —
the same key the alert engine dedupes on — so re-running the job is cheap and the
UI can show *why* a story was ranked important instead of a black-box score.

These are readings of headlines, not filings. ``rationale`` keeps the matched
phrase visible so a human can disagree with it.
"""
from __future__ import annotations

import json
import logging
import re
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from typing import Any

from config import NEWS_LLM_API_KEY, NEWS_LLM_MODEL, NEWS_LLM_URL

logger = logging.getLogger(__name__)

ANALYSIS_COLUMNS = [
    "canonical_hash",
    "event_type",
    "sentiment",
    "importance",
    "confidence",
    "method",
    "model",
    "rationale",
    "classified_at",
]

POSITIVE = "positive"
NEGATIVE = "negative"
NEUTRAL = "neutral"

# (event type, patterns, default sentiment, importance 1-5)
# Patterns are matched against "title. excerpt", lower-cased, word-bounded.
EVENT_RULES: list[tuple[str, tuple[str, ...], str, int]] = [
    ("results", ("earnings", "quarterly results", "net profit", "profit", "losses", "patl",
                 "q2 results", "q3 results", "profit jump", "profit fall", "misses estimates",
                 "beats estimates", "bottom line", "standalone net", "revenue rises"),
     POSITIVE, 4),
    ("guidance", ("guidance", "outlook", "targets fy", "guides", "expect to grow"), NEUTRAL, 4),
    ("order_win", ("orders worth", "bagged order", "wins order", "secures order", "order book",
                   "contract win", "got order", "received order", "bag"), POSITIVE, 4),
    ("capex", ("invest", "invests", "capacity", "capex", "expansion", "new plant", "commission",
               "sets up", "brownfield"), POSITIVE, 3),
    ("buyback", ("buyback", "share repurchase", "repurchase of shares"), POSITIVE, 4),
    ("dividend", ("dividend", "interim payout", "record date", "stock split", "bonus issue"),
     POSITIVE, 3),
    ("mna", ("acquisition", "acquire", "buys", "merger", "takeover", "stake", "deal",
             "consolidation", "joint venture", "sell its"), POSITIVE, 5),
    ("ipo", ("ipo", "listing", "issue opens", "gmp", "des listing", "roadmap"), NEUTRAL, 4),
    ("capital_raise", ("qip", "fund raise", "raises", "rights issue", "preferential issue",
                       "borrow", "loan agreement"), NEUTRAL, 3),
    ("management", ("appoints", "resigns", "ceo", "takes charge", "md resigns", "replaces",
                    "third term", "board to meet", "board meeting"), NEUTRAL, 3),
    ("regulatory", ("sebi", "nclt", "ncdt", "court", "judge", "fine", "fines", "penalty", "ban",
                    "probe", "investigation", "settlement", "gstat", "itat", "tribunal",
                    "demand", "compliance", "raids", "fraud"), NEGATIVE, 5),
    ("macro", ("repo", "monetary policy", "inflation", "gdp", "cpi", "rbi", "fiscal deficit",
               "bond yields"), NEUTRAL, 4),
    ("debt", ("bond", "issues notes", "loan", "refinance", "credit rating", "downgrade",
              "upgrade", "borrowing"), NEUTRAL, 3),
    ("analyst", ("price target", "raises target", "cuts target", "upgrade to", "downgrade to",
                 "initiates coverage", "recommendation", "broker", "stake buy"), NEUTRAL, 2),
    ("launch", ("launches", "unveils", "new product", "partners with", "ties up", "debuts",
                "join hands"), POSITIVE, 2),
    ("labour", ("strike", "layoff", "lays off", "job cuts", "shutdown", "union"), NEGATIVE, 3),
    ("promoter", ("pledge", "promoter selling", "open offer", "enc shares", "offload"),
     NEGATIVE, 4),
]

# Phrases that flip a headline's sign regardless of the event type.
NEGATIVE_PATTERNS = (
    "falls", "slump", "plunge", "cut", "probe", "fraud", "default", "delay", "recall", "loss",
    "lawsuit", "raids", "searchlight", "under pressure", "exit", "sacks", "miss", "misses",
    "weak", "cuts",
)
POSITIVE_PATTERNS = (
    "jumps", "surges", "soars", "rally", "record", "beat", "wins", "gain", "expands",
    "strong", "upgrade", "buy", "outperform", "multibagger",
)

_IMPORTANCE_LABELS = {1: "low", 2: "low", 3: "medium", 4: "high", 5: "critical"}


@dataclass(slots=True)
class Analysis:
    canonical_hash: str
    event_type: str
    sentiment: str
    importance: int
    confidence: float
    method: str
    model: str | None = None
    rationale: str = ""
    classified_at: str = field(
        default_factory=lambda: datetime.now(UTC).isoformat(timespec="seconds")
    )

    def as_dict(self) -> dict[str, Any]:
        """A row of data/news/analyses.csv, in the documented column order."""
        row = asdict(self)
        return {column: row.get(column) for column in ANALYSIS_COLUMNS}

    @property
    def importance_label(self) -> str:
        return _IMPORTANCE_LABELS.get(self.importance, "medium")


def _text(item: dict) -> str:
    return f"{item.get('title') or ''}. {item.get('excerpt') or ''}".lower()


def rule_classify(item: dict) -> Analysis:
    """Keyword classification, with the matched phrase kept as the explanation."""
    haystack = _text(item)
    digest = str(item.get("canonical_hash") or "")
    best: tuple[int, str, str, str] | None = None  # (importance, type, sentiment, matched)

    for event_type, patterns, default_sentiment, importance in EVENT_RULES:
        for pattern in patterns:
            if _contains(haystack, pattern):
                if best is None or importance > best[0]:
                    best = (importance, event_type, default_sentiment, pattern)
                break

    tone = _tone(haystack)
    if best is None:
        return Analysis(
            canonical_hash=digest,
            event_type="other",
            sentiment=tone or NEUTRAL,
            importance=1,
            confidence=0.2,
            method="rules",
            rationale="no event keyword matched",
        )

    importance, event_type, sentiment, matched = best
    if tone and tone != sentiment:
        # A "profit jump" under a regulatory heading is not neutral news.
        sentiment = tone
    confidence = 0.55 + 0.1 * importance
    if sentiment != (tone or sentiment):
        confidence -= 0.1
    return Analysis(
        canonical_hash=digest,
        event_type=event_type,
        sentiment=sentiment,
        importance=importance,
        confidence=round(min(confidence, 0.95), 2),
        method="rules",
        rationale=f"matched “{matched}”" + (f", tone {tone}" if tone else ""),
    )


def _contains(haystack: str, needle: str) -> bool:
    """Word-boundary contains, so "ban" does not match "bandhan"."""
    return re.search(rf"(?<!\w){re.escape(needle)}(?!\w)", haystack) is not None


def _tone(haystack: str) -> str | None:
    negatives = sum(1 for pattern in NEGATIVE_PATTERNS if _contains(haystack, pattern))
    positives = sum(1 for pattern in POSITIVE_PATTERNS if _contains(haystack, pattern))
    if negatives == positives == 0:
        return None
    return NEGATIVE if negatives > positives else POSITIVE


def llm_available() -> bool:
    return bool(NEWS_LLM_API_KEY and NEWS_LLM_URL)


def llm_classify(items: list[dict], *, timeout: float = 30.0) -> list[Analysis] | None:
    """Classify a batch with an OpenAI-compatible endpoint; None on any failure.

    One request per batch (not per article) — the cost of a 40-article batch is a
    few hundred tokens, and a partial answer is worse than a clean fallback.
    """
    if not llm_available() or not items:
        return None
    payload = {
        "model": NEWS_LLM_MODEL,
        "temperature": 0,
        "response_format": {"type": "json_object"},
        "messages": [
            {
                "role": "system",
                "content": (
                    "You classify Indian equity news for a market dashboard. Return JSON "
                    '{"items": [{"id": n, "event_type": one of '
                    f'{json.dumps(sorted({rule[0] for rule in EVENT_RULES})) + ", other"}, '
                    '"sentiment": "positive|neutral|negative", "importance": 1-5, '
                    '"rationale": "short phrase"}]} for every id. Use importance 5 for '
                    "fraud/regulatory action, 4 for results and orders, 1-2 for analyst notes."
                ),
            },
            {
                "role": "user",
                "content": json.dumps(
                    [
                        {
                            "id": index,
                            "symbol": (item.get("symbols") or [""])[0],
                            "title": str(item.get("title") or "")[:200],
                            "excerpt": str(item.get("excerpt") or "")[:200],
                        }
                        for index, item in enumerate(items)
                    ]
                ),
            },
        ],
    }
    request = urllib.request.Request(  # noqa: S310 - URL comes from the operator's env
        NEWS_LLM_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {NEWS_LLM_API_KEY}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310
            body = json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, ValueError) as error:
        logger.warning("LLM classification failed (%s) — using the keyword rules", error)
        return None
    return _parse_llm(body, items)


_VALID_SENTIMENT = {POSITIVE, NEUTRAL, NEGATIVE}


def _parse_llm(body: dict, items: list[dict]) -> list[Analysis] | None:
    """Pull the model's JSON apart; any shape error means the rules win."""
    try:
        content = body["choices"][0]["message"]["content"]
        parsed = json.loads(content) if isinstance(content, str) else content
        rows = parsed["items"]
    except (KeyError, IndexError, TypeError, ValueError) as error:
        logger.warning("LLM reply was not the agreed JSON (%s) — using the keyword rules", error)
        return None
    if not isinstance(rows, list) or not rows:
        return None

    known = {rule[0] for rule in EVENT_RULES} | {"other"}
    out: list[Analysis] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        index = row.get("id")
        if not isinstance(index, int) or not 0 <= index < len(items):
            continue
        event_type = str(row.get("event_type") or "other").lower()
        sentiment = str(row.get("sentiment") or NEUTRAL).lower()
        try:
            importance = max(1, min(5, int(row.get("importance") or 3)))
        except (TypeError, ValueError):
            importance = 3
        out.append(
            Analysis(
                canonical_hash=str(items[index].get("canonical_hash") or ""),
                event_type=event_type if event_type in known else "other",
                sentiment=sentiment if sentiment in _VALID_SENTIMENT else NEUTRAL,
                importance=importance,
                confidence=0.75,
                method="llm",
                model=NEWS_LLM_MODEL,
                rationale=str(row.get("rationale") or "")[:160],
            )
        )
    return out or None


def classify(items: list[dict], *, use_llm: bool = True, batch_size: int = 25) -> list[Analysis]:
    """Classify news dicts: the LLM answers where it can, keyword rules fill the gaps.

    Every article comes back with exactly one analysis, so the caller never has to
    reconcile two sources.
    """
    rules = {item.get("canonical_hash"): rule_classify(item) for item in items}
    if not use_llm or not llm_available():
        return [rules[item.get("canonical_hash")] for item in items]

    for start in range(0, len(items), batch_size):
        batch = items[start : start + batch_size]
        for analysis in llm_classify(batch) or []:
            if analysis.canonical_hash in rules:
                rules[analysis.canonical_hash] = analysis
    return [rules[item.get("canonical_hash")] for item in items]
