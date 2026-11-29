"""Pipeline self-report — the contents of ``data/status.json``.

The frontend shows this instead of guessing whether the CSV store is current, so
a half-filled or stale board is visible rather than silently wrong. Everything
here is derived from the files on disk; the only thing the jobs contribute is
their own run summary, which is merged into ``jobs`` and appended to ``run_log``.
"""
from __future__ import annotations

import json
import logging
import os
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pandas as pd

from config import (
    DATA_DIR,
    EARNINGS_FILE,
    FUNDAMENTALS_FILE,
    FUNDAMENTALS_MAX_AGE_DAYS,
    MODELS_FILE,
    NEWS_ANALYSIS_FILE,
    NEWS_FILE,
    PRICE_DIR,
    RESEARCH_DIR,
    SIGNALS_FILE,
    SIGNALS_MAX_AGE_DAYS,
    STOCKS_FILE,
)

logger = logging.getLogger(__name__)

STATUS_VERSION = 1
STATUS_FILE = DATA_DIR / "status.json"
# Cap the noisy lists so the JSON stays small enough to ship to the browser.
BEHIND_EXAMPLES = 12
MISSING_EXAMPLES = 25
RUN_LOG_LIMIT = 25

# Price files are named "{stock_id}_{company}.csv" by fetch_prices.
STOCK_ID_RE = re.compile(r"^(\d+)_")


def _iso(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat(timespec="seconds")


def now_iso() -> str:
    return _iso(datetime.now(UTC))


def _last_trading_date(path: Path) -> str | None:
    """Newest trading_date in a price CSV.

    Price files are written sorted ascending, so the final data row carries the
    max date — reading the tail keeps a 200-file scan cheap.
    """
    try:
        with path.open("rb") as handle:
            handle.seek(0, os.SEEK_END)
            size = min(handle.tell(), 2048)
            handle.seek(handle.tell() - size)
            tail = handle.read().decode("utf-8", errors="ignore")
    except OSError:
        return None
    lines = [line for line in tail.splitlines() if line.strip()]
    if len(lines) < 2:  # header only, or unreadable
        return None
    value = lines[-1].split(",")[0].strip()
    return value if len(value) == 10 else None


def _row_count(path: Path) -> int:
    try:
        with path.open("rb") as handle:
            return max(0, sum(1 for _ in handle) - 1)
    except OSError:
        return 0


def scan_stocks(stocks_file: Path = STOCKS_FILE) -> dict[str, Any]:
    """The stock master, with symbols and ids kept index-aligned for coverage math."""
    empty = {
        "file": str(stocks_file),
        "total": 0,
        "active": 0,
        "sectors": 0,
        "symbols": [],
        "stock_ids": [],
    }
    if not stocks_file.exists():
        return empty
    frame = pd.read_csv(stocks_file)
    active = frame[frame["is_active"] == True]  # noqa: E712
    sectors = frame["sector"].dropna().unique() if "sector" in frame else []
    return {
        "file": str(stocks_file),
        "total": int(len(frame)),
        "active": int(len(active)),
        "sectors": int(len(sectors)),
        "symbols": [str(symbol) for symbol in active["symbol"].tolist()],
        "stock_ids": [_id(value) for value in active["stock_id"].tolist()],
    }


def _id(value: object) -> str:
    """Normalise a stock_id read from CSV (pandas may hand back 1.0)."""
    return str(int(float(value)))


def scan_prices(
    price_dir: Path = PRICE_DIR,
    stocks: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Coverage view of ``data/prices``: how many symbols, which session, who is behind."""
    stocks = stocks or scan_stocks()
    files = sorted(Path(price_dir).glob("*.csv")) if Path(price_dir).is_dir() else []
    symbol_by_id = dict(
        zip((int(stock_id) for stock_id in stocks.get("stock_ids", [])),
            stocks.get("symbols", []),
            strict=False)
    )

    last_dates: dict[str, str] = {}
    sessions: dict[str, int] = {}
    rows = 0
    for path in files:
        match = STOCK_ID_RE.match(path.name)
        stock_id = int(match.group(1)) if match else None
        last = _last_trading_date(path)
        rows += _row_count(path)
        if last is None:
            continue
        if stock_id is not None:
            last_dates[symbol_by_id.get(stock_id, path.stem)] = last
        sessions[last] = sessions.get(last, 0) + 1

    newest = max(sessions) if sessions else None
    behind = sorted(
        ({"symbol": symbol, "last": day} for symbol, day in last_dates.items() if day != newest),
        key=lambda item: item["last"],
    )
    priced = set(last_dates)
    missing = [symbol for symbol in stocks.get("symbols", []) if symbol not in priced]
    active = stocks.get("active", 0) or 0

    return {
        "dir": str(price_dir),
        "files": len(files),
        "rows": rows,
        "symbols": len(last_dates),
        "coverage_pct": round(100 * len(last_dates) / active, 1) if active else 0.0,
        "last_session": newest,
        "sessions": dict(sorted(sessions.items(), reverse=True)[:6]),
        "behind": behind[:BEHIND_EXAMPLES],
        "behind_count": len(behind),
        "missing": missing[:MISSING_EXAMPLES],
        "missing_count": len(missing),
    }


def scan_news(news_file: Path = NEWS_FILE) -> dict[str, Any]:
    if not news_file.exists():
        return {"file": str(news_file), "rows": 0, "mapped": 0, "sources": []}
    frame = pd.read_csv(news_file)
    if frame.empty:
        return {"file": str(news_file), "rows": 0, "mapped": 0, "sources": []}

    symbols = frame.get("symbols", pd.Series([], dtype=object)).fillna("").astype(str)
    mapped = int((symbols.str.len() > 0).sum())
    covered = {
        symbol.strip()
        for value in symbols
        for symbol in value.split("|")
        if symbol.strip()
    }
    counts = (
        frame["source_id"].fillna("unknown").astype(str).value_counts().head(8)
        if "source_id" in frame
        else pd.Series(dtype="int64")
    )
    newest_published = _newest(frame.get("published_at"))
    newest_ingested = _newest(frame.get("fetched_at"))
    return {
        "file": str(news_file),
        "rows": int(len(frame)),
        "mapped": mapped,
        "unmapped": int(len(frame)) - mapped,
        "symbols": len(covered),
        "newest_published": newest_published,
        "newest_ingested": newest_ingested,
        # int()/str() so json.dumps doesn't turn numpy scalars into strings
        "sources": [{"source": str(key), "rows": int(value)} for key, value in counts.items()],
    }


def _newest(column: pd.Series | None) -> str | None:
    if column is None:
        return None
    parsed = pd.to_datetime(column, errors="coerce", utc=True)
    if parsed.dropna().empty:
        return None
    return parsed.max().isoformat()


# Valuation columns the frontend board actually renders; a symbol that lacks
# them shows "—" rather than a made-up ratio.
FUNDAMENTAL_FIELDS = [
    "market_cap",
    "trailing_pe",
    "forward_pe",
    "return_on_equity",
    "debt_to_equity",
    "profit_margin",
    "next_report_date",
]


def scan_analyses(analyses_file: Path = NEWS_ANALYSIS_FILE) -> dict[str, Any]:
    """How much of the news store has been read by the classifier, and what it saw."""
    path = Path(analyses_file)
    report: dict[str, Any] = {
        "file": str(path),
        "rows": 0,
        "methods": {},
        "events": [],
        "sentiment": {},
        "important": 0,
        "newest": None,
    }
    if not path.exists():
        return report
    frame = pd.read_csv(path)
    if frame.empty:
        return report
    report["rows"] = int(len(frame))
    if "method" in frame:
        report["methods"] = {
            str(key): int(value) for key, value in frame["method"].value_counts().items()
        }
    if "event_type" in frame:
        counts = frame["event_type"].fillna("other").value_counts().head(10)
        report["events"] = [
            {"event": str(key), "rows": int(value)} for key, value in counts.items()
        ]
    if "sentiment" in frame:
        report["sentiment"] = {
            str(key): int(value) for key, value in frame["sentiment"].value_counts().items()
        }
    if "importance" in frame:
        importance = pd.to_numeric(frame["importance"], errors="coerce").fillna(0)
        report["important"] = int((importance >= 4).sum())
    report["newest"] = _newest(frame.get("classified_at"))
    return report


def scan_fundamentals(
    fundamentals_file: Path = FUNDAMENTALS_FILE,
    earnings_file: Path = EARNINGS_FILE,
    stocks: dict[str, Any] | None = None,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Depth view of the store: who has a valuation snapshot and a results history."""
    stocks = stocks or scan_stocks()
    active = stocks.get("active", 0) or 0
    report: dict[str, Any] = {
        "file": str(fundamentals_file),
        "earnings_file": str(earnings_file),
        "rows": 0,
        "symbols": 0,
        "coverage_pct": 0.0,
        "fields": {field: 0 for field in FUNDAMENTAL_FIELDS},
        "newest_fetch": None,
        "stale": 0,
        "earnings_rows": 0,
        "earnings_symbols": 0,
        "last_report": None,
        "next_report": None,
    }

    path = Path(fundamentals_file)
    if path.exists():
        frame = pd.read_csv(path)
        if not frame.empty:
            report["rows"] = int(len(frame))
            report["symbols"] = int(frame["symbol"].nunique())
            report["coverage_pct"] = round(100 * report["symbols"] / active, 1) if active else 0.0
            for field in FUNDAMENTAL_FIELDS:
                if field in frame:
                    report["fields"][field] = int(frame[field].notna().sum())
            fetched = (
                pd.to_datetime(frame["fetched_at"], errors="coerce", utc=True)
                if "fetched_at" in frame
                else None
            )
            if fetched is not None and not fetched.dropna().empty:
                newest = fetched.max()
                report["newest_fetch"] = newest.isoformat()
                cutoff = (now or datetime.now(UTC)) - timedelta(days=FUNDAMENTALS_MAX_AGE_DAYS)
                report["stale"] = int((fetched < cutoff).sum())

    earnings_path = Path(earnings_file)
    if earnings_path.exists():
        earnings = pd.read_csv(earnings_path)
        if not earnings.empty:
            report["earnings_rows"] = int(len(earnings))
            report["earnings_symbols"] = int(earnings["symbol"].nunique())
            dates = pd.to_datetime(earnings["report_date"], errors="coerce")
            reported = earnings["eps_actual"].notna() if "eps_actual" in earnings else None
            if reported is not None:
                past = dates[reported].dropna()
                pending = dates[~reported].dropna()
                if not past.empty:
                    report["last_report"] = past.max().date().isoformat()
                # Yahoo leaves old quarters in the calendar with no printed actual —
                # those are history, not the schedule. "Next" is the soonest
                # unreported date still ahead of us, or nothing.
                today = (now or datetime.now(UTC)).date()
                upcoming = pending[pending.dt.date >= today]
                if not upcoming.empty:
                    report["next_report"] = upcoming.min().date().isoformat()
    return report


def _json_object(value: object) -> dict[str, Any]:
    if isinstance(value, dict):
        return value
    if isinstance(value, str) and value.strip():
        try:
            parsed = json.loads(value)
        except ValueError:
            return {}
        return parsed if isinstance(parsed, dict) else {}
    return {}


def scan_research(
    research_dir: Path = RESEARCH_DIR,
    *,
    now: datetime | None = None,
    max_signal_age_days: float = SIGNALS_MAX_AGE_DAYS,
) -> dict[str, Any]:
    """What the prediction research actually concluded, straight from data/research.

    The difference between ``ran: False`` and ``ran: True, validated: []`` matters to
    the UI: one means the job has never run, the other means it ran and found nothing
    worth publishing. Both are reported, neither is hidden.
    """
    # File names come from config so the job and this reader cannot drift apart.
    models_path = Path(research_dir) / MODELS_FILE.name
    signals_path = Path(research_dir) / SIGNALS_FILE.name
    report: dict[str, Any] = {
        "dir": str(research_dir),
        "models_file": str(models_path),
        "signals_file": str(signals_path),
        "ran": models_path.exists(),
        "evaluated_at": None,
        "models": 0,
        "horizons": [],
        "verdicts": {},
        "validated": [],
        "best": None,
        "gate": {},
        "panel": {},
        "signals": 0,
        "signals_as_of": None,
        "signals_age_days": None,
        "signals_stale": False,
        "max_signal_age_days": max_signal_age_days,
    }
    if models_path.exists():
        frame = pd.read_csv(models_path)
        if not frame.empty:
            report["models"] = int(len(frame))
            report["verdicts"] = {
                str(key): int(value) for key, value in frame["verdict"].value_counts().items()
            }
            report["validated"] = [
                f"{row['model']}@{int(row['horizon'])}"
                for _, row in frame.iterrows()
                if row["verdict"] == "validated"
            ]
            report["horizons"] = sorted({int(value) for value in frame["horizon"]})
            report["evaluated_at"] = str(frame["evaluated_at"].dropna().max())[:19]
            report["gate"] = _json_object(frame["gate"].iloc[0])
            report["panel"] = _json_object(frame["panel"].iloc[0])
            scored = frame[frame["verdict"] != "baseline"].copy()
            if not scored.empty and scored["ic_mean"].notna().any():
                top = scored.loc[scored["ic_mean"].idxmax()]
                report["best"] = {
                    "model": str(top["model"]),
                    "horizon": int(top["horizon"]),
                    "verdict": str(top["verdict"]),
                    "ic_mean": None if pd.isna(top["ic_mean"]) else float(top["ic_mean"]),
                    "ic_tstat": None if pd.isna(top["ic_tstat"]) else float(top["ic_tstat"]),
                    "hit_rate": None if pd.isna(top["hit_rate"]) else float(top["hit_rate"]),
                    "baseline_hit_rate": (
                        None
                        if pd.isna(top["baseline_hit_rate"])
                        else float(top["baseline_hit_rate"])
                    ),
                    "failed_criteria": str(top["failed_criteria"] or ""),
                }

    if signals_path.exists():
        signals = pd.read_csv(signals_path)
        report["signals"] = int(len(signals))
        if not signals.empty and signals["as_of"].notna().any():
            newest = str(signals["as_of"].dropna().max())[:10]
            report["signals_as_of"] = newest
            stamp = pd.to_datetime(newest, errors="coerce")
            if pd.notna(stamp):
                reference = (now or datetime.now(UTC)).date()
                age = (reference - stamp.date()).days
                report["signals_age_days"] = int(age)
                report["signals_stale"] = age > max_signal_age_days
    return report


def build_status(
    *,
    stocks_file: Path = STOCKS_FILE,
    price_dir: Path = PRICE_DIR,
    news_file: Path = NEWS_FILE,
    fundamentals_file: Path = FUNDAMENTALS_FILE,
    earnings_file: Path = EARNINGS_FILE,
    analyses_file: Path = NEWS_ANALYSIS_FILE,
    research_dir: Path = RESEARCH_DIR,
    previous: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Full rescan of the CSV store, keeping the previous run history."""
    stocks = scan_stocks(Path(stocks_file))
    return {
        "version": STATUS_VERSION,
        "generated_at": now_iso(),
        "data_dir": str(Path(price_dir).parent),
        "stocks": stocks,
        "prices": scan_prices(Path(price_dir), stocks),
        "news": scan_news(Path(news_file)),
        "fundamentals": scan_fundamentals(
            Path(fundamentals_file), Path(earnings_file), stocks
        ),
        "analyses": scan_analyses(Path(analyses_file)),
        "research": scan_research(Path(research_dir)),
        "jobs": (previous or {}).get("jobs", {}),
        "run_log": (previous or {}).get("run_log", []),
    }


def read_status(path: Path = STATUS_FILE) -> dict[str, Any] | None:
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def update_status(
    runs: dict[str, dict[str, Any]] | None = None,
    *,
    path: Path = STATUS_FILE,
    stocks_file: Path = STOCKS_FILE,
    price_dir: Path = PRICE_DIR,
    news_file: Path = NEWS_FILE,
    fundamentals_file: Path = FUNDAMENTALS_FILE,
    earnings_file: Path = EARNINGS_FILE,
    analyses_file: Path = NEWS_ANALYSIS_FILE,
    research_dir: Path = RESEARCH_DIR,
) -> dict[str, Any]:
    """Rescan, merge this run's summaries into ``jobs``/``run_log``, write atomically.

    ``runs`` maps a job name to ``{"ok": bool, "seconds": float, "summary": {...}}``.
    """
    status = build_status(
        stocks_file=stocks_file,
        price_dir=price_dir,
        news_file=news_file,
        fundamentals_file=fundamentals_file,
        earnings_file=earnings_file,
        analyses_file=analyses_file,
        research_dir=research_dir,
        previous=read_status(path),
    )
    jobs = dict(status["jobs"])
    log = list(status["run_log"])
    stamp = now_iso()
    for job, result in (runs or {}).items():
        jobs[job] = {**result, "ran_at": stamp}
        log.append(
            {
                "job": job,
                "ran_at": stamp,
                "ok": result.get("ok", True),
                "seconds": result.get("seconds"),
                "summary": _compact_summary(result.get("summary")),
            }
        )
    status["jobs"] = jobs
    status["run_log"] = log[-RUN_LOG_LIMIT:]

    Path(path).parent.mkdir(parents=True, exist_ok=True)
    tmp = Path(f"{path}.tmp")
    tmp.write_text(json.dumps(status, indent=1, default=str), encoding="utf-8")
    os.replace(tmp, path)
    fundamentals = status.get("fundamentals", {})
    logger.info(
        "Status report: %s/%s symbols priced (last %s), %s news rows, %s/%s with fundamentals"
        " -> %s",
        status["prices"]["symbols"],
        status["stocks"]["active"],
        status["prices"]["last_session"] or "n/a",
        status["news"]["rows"],
        fundamentals.get("symbols", 0),
        status["stocks"]["active"],
        path,
    )
    return status


def _compact_summary(summary: Any) -> Any:
    """Keep run_log entries small: drop long lists of per-item failures."""
    if not isinstance(summary, dict):
        return summary
    out = dict(summary)
    failed = out.get("failed")
    if isinstance(failed, list):
        out["failed"] = len(failed)
        if failed:
            out["failed_examples"] = [str(item)[:160] for item in failed[:5]]
    return out


def freshness_problems(
    status: dict[str, Any],
    *,
    max_news_age_hours: float | None = None,
    min_coverage_pct: float = 100.0,
    min_fundamentals_pct: float | None = None,
    max_fundamentals_age_days: float | None = None,
    max_signals_age_days: float | None = None,
    now: datetime | None = None,
) -> list[str]:
    """Human-readable reasons the data store should be considered unhealthy."""
    now = now or datetime.now(UTC)
    problems: list[str] = []

    if not status.get("stocks", {}).get("active"):
        problems.append("stock master is empty or missing")
        return problems

    prices = status.get("prices", {})
    if not prices.get("last_session"):
        problems.append("no price CSVs found")
    coverage = prices.get("coverage_pct", 0)
    if coverage < min_coverage_pct:
        problems.append(
            f"price coverage {coverage}% ({prices.get('symbols', 0)}/{status['stocks']['active']})"
        )
    missing = prices.get("missing_count", 0)
    if missing:
        examples = ", ".join(prices.get("missing", [])[:5])
        problems.append(f"{missing} symbols without prices (e.g. {examples})")

    news = status.get("news", {})
    if not news.get("rows"):
        problems.append("news store is empty")
    newest = news.get("newest_ingested")
    if max_news_age_hours is not None:
        if not newest:
            problems.append("news store has no ingestion timestamps")
        else:
            try:
                ingested = datetime.fromisoformat(str(newest).replace("Z", "+00:00"))
            except ValueError:
                problems.append(f"unreadable news timestamp {newest!r}")
            else:
                age_hours = (now - ingested).total_seconds() / 3600
                if age_hours > max_news_age_hours:
                    problems.append(f"news is {age_hours:.1f}h old (limit {max_news_age_hours}h)")

    # Depth checks are opt-in: prices and news are the must-haves, a fundamentals
    # snapshot is expected to lag by days.
    fundamentals = status.get("fundamentals", {})
    if min_fundamentals_pct is not None:
        coverage = fundamentals.get("coverage_pct", 0)
        if coverage < min_fundamentals_pct:
            problems.append(
                f"fundamentals coverage {coverage}%"
                f" ({fundamentals.get('symbols', 0)}/{status['stocks']['active']})"
            )
    if max_fundamentals_age_days is not None:
        newest = fundamentals.get("newest_fetch")
        if not newest:
            problems.append("no fundamentals snapshot yet (run jobs.update_fundamentals)")
        else:
            try:
                fetched = datetime.fromisoformat(str(newest).replace("Z", "+00:00"))
            except ValueError:
                problems.append(f"unreadable fundamentals timestamp {newest!r}")
            else:
                age_days = (now - fetched).total_seconds() / 86400
                if age_days > max_fundamentals_age_days:
                    problems.append(
                        "fundamentals are "
                        f"{age_days:.1f}d old (limit {max_fundamentals_age_days}d)"
                    )

    # Prediction research is opt-in too: a store where it never ran is still a working
    # store. Once asked for, "no validated signals" is a result, not an error — only a
    # missing or stale signals file is worth naming.
    if max_signals_age_days is not None:
        research = status.get("research", {})
        if not research.get("ran"):
            problems.append("prediction research has not run (jobs.evaluate_predictions)")
        elif research.get("validated") and not research.get("signals"):
            problems.append("validated models exist but signals.csv is empty — re-run the job")
        elif research.get("signals") and research.get("signals_stale"):
            problems.append(
                f"signals are {research.get('signals_age_days')}d old"
                f" (limit {max_signals_age_days}d)"
            )
    return problems
