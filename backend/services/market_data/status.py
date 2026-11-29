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
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pandas as pd

from config import DATA_DIR, NEWS_FILE, PRICE_DIR, STOCKS_FILE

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


def build_status(
    *,
    stocks_file: Path = STOCKS_FILE,
    price_dir: Path = PRICE_DIR,
    news_file: Path = NEWS_FILE,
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
) -> dict[str, Any]:
    """Rescan, merge this run's summaries into ``jobs``/``run_log``, write atomically.

    ``runs`` maps a job name to ``{"ok": bool, "seconds": float, "summary": {...}}``.
    """
    status = build_status(
        stocks_file=stocks_file, price_dir=price_dir, news_file=news_file,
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
    logger.info(
        "Status report: %s/%s symbols priced (last %s), %s news rows -> %s",
        status["prices"]["symbols"],
        status["stocks"]["active"],
        status["prices"]["last_session"] or "n/a",
        status["news"]["rows"],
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
    return problems
