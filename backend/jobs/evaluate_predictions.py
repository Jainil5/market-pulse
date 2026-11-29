"""Prediction research job: walk-forward evaluation, a gate, and the evidence.

Usage (from the backend/ directory, with the venv active):

    python -m jobs.evaluate_predictions                    # every spec, both horizons
    python -m jobs.evaluate_predictions --horizons 5
    python -m jobs.evaluate_predictions --folds 3 --min-train-sessions 100
    python -m jobs.evaluate_predictions --json             # machine-readable summary
    python -m jobs.evaluate_predictions --fail-on-error    # exit 1 if nothing was scorable

This job never fetches anything: it reads data/prices, data/stocks.csv and
data/earnings.csv and writes data/research/. Nothing is presented as a forecast
until the pre-registered gate in services/research/evaluate.py says a spec beat
the majority-class baseline out of sample, with a stable information coefficient
and honest calibration. If no spec passes, signals.csv is written empty — which
is the result, not a failure.
"""
from __future__ import annotations

import argparse
import json
import logging
import sys
import time
from pathlib import Path
from typing import Any

from config import (
    EARNINGS_FILE,
    PREDICTION_HORIZONS,
    PRICE_DIR,
    RESEARCH_DIR,
    RESEARCH_EMBARGO_SESSIONS,
    RESEARCH_FOLDS,
    RESEARCH_MIN_TEST_ROWS,
    RESEARCH_MIN_TRAIN_SESSIONS,
    STOCKS_FILE,
)
from services.market_data.status import update_status
from services.research.evaluate import Gate, run_evaluation

logger = logging.getLogger("jobs.evaluate_predictions")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Walk-forward evaluation of the pre-registered forecast specs"
    )
    parser.add_argument(
        "--horizons",
        default=",".join(str(value) for value in PREDICTION_HORIZONS),
        help="Forward horizons in trading sessions (default: config value)",
    )
    parser.add_argument("--folds", type=int, default=RESEARCH_FOLDS, help="Out-of-sample blocks")
    parser.add_argument(
        "--min-train-sessions",
        type=int,
        default=RESEARCH_MIN_TRAIN_SESSIONS,
        help="Sessions of history required before a fold may predict",
    )
    parser.add_argument(
        "--embargo-sessions",
        type=int,
        default=RESEARCH_EMBARGO_SESSIONS,
        help="Extra sessions purged between training and the test block",
    )
    parser.add_argument(
        "--min-test-rows", type=int, default=RESEARCH_MIN_TEST_ROWS, help="Rows a fold needs"
    )
    parser.add_argument(
        "--out-dir", type=Path, default=RESEARCH_DIR, help="Where the research CSVs go"
    )
    parser.add_argument("--json", action="store_true", help="Print the summary as JSON")
    parser.add_argument(
        "--fail-on-error",
        action="store_true",
        help="Exit 1 when no fold could be scored (thin store, bad config)",
    )
    parser.add_argument("--no-status", action="store_true", help="Skip rewriting data/status.json")
    return parser.parse_args(argv)


def _horizons(raw: str) -> tuple[int, ...]:
    values = []
    for part in raw.split(","):
        part = part.strip()
        if part.isdigit() and int(part) > 0:
            values.append(int(part))
    return tuple(sorted(set(values))) or PREDICTION_HORIZONS


def describe(summary: dict[str, Any]) -> str:
    """One honest line: what was tested, and what the gate concluded."""
    panel = summary["panel"]
    validated = summary["validated"]
    if summary.get("reason"):
        return f"Nothing to evaluate — {summary['reason']}."
    if validated:
        return (
            f"Validated: {', '.join(validated)} — {summary['signals']} signals written "
            f"as of {summary['signals_as_of']}"
        )
    scored = [
        row
        for row in summary["models"]
        if row["verdict"] != "baseline" and row["ic_mean"] is not None
    ]
    best = max(scored, key=lambda row: row["ic_mean"], default=None)
    detail = (
        f"best out-of-sample IC {best['ic_mean']} ({best['model']} @ {best['horizon']}d)"
        if best
        else "no fold could be scored"
    )
    return (
        f"No spec passed the gate over {panel['sessions']} sessions "
        f"({panel['first_date']} → {panel['last_date']}, {panel['symbols']} symbols): "
        f"{detail}. signals.csv left empty."
    )


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
        stream=sys.stdout,
    )
    args = parse_args(argv)
    started = time.monotonic()
    out_dir = Path(args.out_dir)

    if not Path(PRICE_DIR).exists() or not Path(STOCKS_FILE).exists():
        logger.error("No price store at %s — run python -m jobs.update_market_data", PRICE_DIR)
        return 1

    # Paths come from this module so a test can point the job at a temp store.
    summary = run_evaluation(
        price_dir=Path(PRICE_DIR),
        stocks_file=Path(STOCKS_FILE),
        earnings_file=Path(EARNINGS_FILE),
        horizons=_horizons(args.horizons),
        folds=args.folds,
        min_train_sessions=args.min_train_sessions,
        embargo_sessions=args.embargo_sessions,
        min_test_rows=args.min_test_rows,
        gate=Gate(),
        out_models=out_dir / "models.csv",
        out_walkforward=out_dir / "walkforward.csv",
        out_calibration=out_dir / "calibration.csv",
        out_signals=out_dir / "signals.csv",
    )

    print(describe(summary))
    if args.json:
        json.dump(summary, sys.stdout, indent=2, default=str)
        sys.stdout.write("\n")

    if not args.no_status:
        update_status(
            {
                "evaluate_predictions": {
                    "ok": not summary.get("reason"),
                    "seconds": round(time.monotonic() - started, 1),
                    "summary": {
                        "validated": summary["validated"],
                        "signals": summary["signals"],
                        "signals_as_of": summary.get("signals_as_of"),
                        "panel": summary["panel"],
                        "horizons": summary["horizons"],
                        "reason": summary.get("reason"),
                    },
                }
            }
        )
    scored = any(row["folds_usable"] for row in summary["models"])
    return 1 if (args.fail_on_error and not scored) else 0


if __name__ == "__main__":
    raise SystemExit(main())
