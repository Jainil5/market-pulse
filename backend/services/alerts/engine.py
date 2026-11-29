"""Alert evaluation, mirrored from ``frontend/lib/alerts.ts``.

The browser board and this worker must agree: same thresholds, same "no price
rows yet" handling. What the browser cannot do is remember — so the worker adds
an idempotency key per fire, which is what makes repeated cron runs quiet instead
of re-emailing the same event.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any

from services.alerts.board import RESULTS_WINDOW_DAYS, day_gap
from services.alerts.rules import NUMERIC_KINDS, SURPRISE_KINDS, AlertRule
from services.market_data.read import Quote

logger = logging.getLogger(__name__)

TRIGGERED = "triggered"
WATCHING = "watching"
STALE = "stale"


@dataclass(slots=True)
class Evaluation:
    rule: AlertRule
    state: str
    detail: str
    observed: float | int | None = None
    news: list[dict] = field(default_factory=list)
    # Results-day kinds record which report they fired on, so the same EPS
    # number can never be emailed twice.
    report_date: str | None = None
    # Set by evaluate_rules() when the rule fires; used as the delivery dedupe key.
    key: str | None = None

    @property
    def triggered(self) -> bool:
        return self.state == TRIGGERED

    def idempotency_key(self, session: str | None) -> str:
        """One key per (rule, thing that fired).

        Price/change/volume rules key on the session date so a symbol crossing
        the level twice in one session is a single alert; news rules key on the
        story hash, so one story is one alert no matter how many runs see it;
        results rules key on the report date, which is one alert per quarter.
        """
        if self.rule.kind in SURPRISE_KINDS:
            return f"{self.rule.id}:{self.rule.kind}:{self.report_date or 'unknown-report'}"
        if self.rule.kind in NUMERIC_KINDS:
            return f"{self.rule.id}:{self.rule.kind}:{session or 'unknown-session'}"
        hashes = sorted(
            item["canonical_hash"]
            for item in self.news[:1]
            if item.get("canonical_hash")
        )
        return f"{self.rule.id}:{self.rule.kind}:{hashes[0] if hashes else 'new'}"


def _no_price(rule: AlertRule) -> Evaluation:
    return Evaluation(
        rule=rule,
        state=STALE,
        detail=f"{rule.symbol} has no rows in data/prices yet — run the market-data job",
    )


def _results_rule(
    rule: AlertRule,
    quote: Quote | None,
    rows: list[dict],
    session: str | None,
) -> Evaluation:
    """Compare the newest reported EPS against what was estimated."""
    if not rows:
        return Evaluation(
            rule=rule,
            state=STALE,
            detail=(
                f"{rule.symbol} has no earnings rows in data/earnings.csv yet — run the "
                "fundamentals job"
            ),
        )
    reported = next((row for row in rows if row["reported"] and row["surprise_pct"] is not None),
                    None)
    if reported is None:
        return Evaluation(
            rule=rule,
            state=STALE,
            detail=f"{rule.symbol} has no reported-vs-estimate row yet in data/earnings.csv",
        )

    surprise = float(reported["surprise_pct"])
    threshold = abs(float(rule.value))
    gap = day_gap(session, reported["report_date"])
    if gap is not None and gap > RESULTS_WINDOW_DAYS:
        return Evaluation(
            rule=rule,
            state=WATCHING,
            detail=(
                f"Last result on {reported['report_date']} was {surprise:+.1f}% "
                f"(needs ±{threshold:g}%) — outside the {RESULTS_WINDOW_DAYS}-day results window"
            ),
            observed=surprise,
            report_date=reported["report_date"],
        )

    estimate, actual = reported["eps_estimate"], reported["eps_actual"]
    if estimate is None or actual is None:
        comparison = f"EPS surprise {surprise:+.1f}%"
    else:
        comparison = f"EPS ₹{actual:,.2f} vs ₹{estimate:,.2f} estimated ({surprise:+.1f}%)"
    reaction = (
        f", stock {quote.day_change_pct:+.2f}% that session"
        if quote and quote.day_change_pct is not None and quote.last_date == reported["report_date"]
        else ""
    )
    hit = surprise >= threshold if rule.kind == "results_beat" else surprise <= -threshold
    if hit:
        edge = "at/above" if rule.kind == "results_beat" else "at/below"
        note = f"{edge} ±{threshold:g}%"
    else:
        word = "beat" if rule.kind == "results_beat" else "miss"
        note = f"needs ±{threshold:g}% {word}"
    return Evaluation(
        rule=rule,
        state=TRIGGERED if hit else WATCHING,
        detail=f"{reported['report_date']}: {comparison}{reaction} — {note}",
        observed=surprise,
        report_date=reported["report_date"],
    )


def evaluate_rule(
    rule: AlertRule,
    quotes: dict[str, Quote],
    news: list[dict],
    *,
    earnings: dict[str, list[dict]] | None = None,
    session: str | None = None,
) -> Evaluation:
    if not rule.active:
        return Evaluation(rule=rule, state=STALE, detail="Paused", observed=None)

    quote = quotes.get(rule.symbol.upper())
    matched = [item for item in news if rule.symbol.upper() in item["symbols"]]

    if rule.kind in SURPRISE_KINDS:
        return _results_rule(rule, quote, (earnings or {}).get(rule.symbol.upper(), []), session)

    if rule.kind in {"price_above", "price_below"}:
        if not quote:
            return _no_price(rule)
        target = float(rule.value)
        hit = quote.last >= target if rule.kind == "price_above" else quote.last <= target
        edge = "at/above" if rule.kind == "price_above" else "at/below"
        return Evaluation(
            rule=rule,
            state=TRIGGERED if hit else WATCHING,
            detail=f"Last close ₹{quote.last:,.2f} {edge} ₹{target:,.2f}",
            observed=quote.last,
        )

    if rule.kind in {"change_up", "change_down"}:
        if not quote or quote.day_change_pct is None:
            return _no_price(rule)
        target = abs(float(rule.value))
        hit = (
            quote.day_change_pct >= target
            if rule.kind == "change_up"
            else quote.day_change_pct <= -target
        )
        return Evaluation(
            rule=rule,
            state=TRIGGERED if hit else WATCHING,
            detail=f"{quote.day_change_pct:+.2f}% on the latest session (needs ±{target}%)",
            observed=quote.day_change_pct,
        )

    if rule.kind == "volume_spike":
        if not quote or not quote.avg_volume20:
            return _no_price(rule)
        multiple = quote.volume / quote.avg_volume20
        hit = multiple >= float(rule.value)
        return Evaluation(
            rule=rule,
            state=TRIGGERED if hit else WATCHING,
            detail=f"Latest volume {multiple:.2f}× the 20-session average",
            observed=multiple,
        )

    if rule.kind == "news_keyword":
        needle = str(rule.value).lower()
        hits = [
            item
            for item in matched
            if needle in f"{item['title']} {item['excerpt']}".lower()
        ]
        return Evaluation(
            rule=rule,
            state=TRIGGERED if hits else WATCHING,
            detail=f"{len(hits)} headline(s) matching “{rule.value}”"
            if hits
            else f"No “{rule.value}” headline in the ingested feed",
            observed=len(hits),
            news=hits,
        )

    if rule.kind == "news_source":
        source = str(rule.value).lower()
        hits = [item for item in matched if source in item["source_id"].lower()]
        return Evaluation(
            rule=rule,
            state=TRIGGERED if hits else WATCHING,
            detail=f"{len(hits)} item(s) from {source}"
            if hits
            else f"Nothing from {source} in the ingested feed",
            observed=len(hits),
            news=hits,
        )

    return Evaluation(rule=rule, state=STALE, detail=f"Unknown rule kind {rule.kind!r}")


def evaluate_rules(
    rules: list[AlertRule],
    quotes: dict[str, Quote],
    news: list[dict],
    *,
    seen: set[str] | None = None,
    session: str | None = None,
    earnings: dict[str, list[dict]] | None = None,
) -> dict[str, Any]:
    """Evaluate every rule and split into what is new, suppressed and watching.

    ``seen`` is the set of idempotency keys already delivered by earlier runs.
    """
    seen = seen or set()
    fired: list[Evaluation] = []
    suppressed: list[Evaluation] = []
    counts = {TRIGGERED: 0, WATCHING: 0, STALE: 0}

    for rule in rules:
        evaluation = evaluate_rule(rule, quotes, news, earnings=earnings, session=session)
        counts[evaluation.state] += 1
        if not evaluation.triggered:
            continue
        evaluation.key = evaluation.idempotency_key(session)
        (suppressed if evaluation.key in seen else fired).append(evaluation)

    logger.info(
        "Alert evaluation: %s triggered / %s watching / %s stale; %s new fires, %s already sent",
        counts[TRIGGERED], counts[WATCHING], counts[STALE], len(fired), len(suppressed),
    )
    return {"fired": fired, "suppressed": suppressed, "counts": counts}
