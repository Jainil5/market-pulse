"""Point-in-time panel built from the CSV store.

Every column here answers "what did we know on that date?". That single rule is
what makes the walk-forward numbers worth anything, so the exclusions are as
important as the inclusions:

* ``fundamentals.csv`` is a *snapshot* (one row per symbol, fetched today). Using
  today's P/E to explain last March's return is look-ahead, so valuation ratios
  are not features. When the pipeline starts storing dated fundamentals history
  they can join this panel for real.
* ``news/articles.csv`` is pruned to ``NEWS_MAX_AGE_DAYS`` (30 by default), which
  covers a sliver of the price history — a news feature trained on it would be
  evaluated on dates it cannot see. So it stays out until the corpus is durable.
* Index membership is today's Nifty 200 applied to the whole window, which is a
  known survivorship caveat; it is recorded in the registry rather than hidden.

Earnings history is dated, so it does join: the last *reported* surprise and the
sessions since it are both knowable on the date itself.
"""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import pandas as pd

from config import EARNINGS_FILE, PRICE_DIR, STOCKS_FILE

logger = logging.getLogger(__name__)

# Feature columns in a fixed order: the registry stores this list, and the
# frontend shows it, so a silent reorder cannot change what a spec means.
FEATURE_COLUMNS = [
    "ret_1",
    "ret_5",
    "ret_20",
    "ret_60",
    "mom_sector_rel",
    "gap_1",
    "vol_20",
    "vol_regime",
    "dist_sma20",
    "sma20_over_sma50",
    "range_pos_60",
    "rsi_14",
    "macd_hist",
    "volume_z_20",
    "earn_days_since_report",
    "earn_last_surprise",
    "earn_surprise_ema",
]

# Feature groups the pre-registered specs pick from (see evaluate.MODEL_SPECS).
FEATURE_GROUPS: dict[str, list[str]] = {
    "trend": ["ret_5", "ret_20", "ret_60", "mom_sector_rel", "dist_sma20", "sma20_over_sma50"],
    "reversal": ["ret_1", "gap_1", "rsi_14", "range_pos_60", "macd_hist"],
    "risk": ["vol_20", "vol_regime", "volume_z_20"],
    "earnings": ["earn_days_since_report", "earn_last_surprise", "earn_surprise_ema"],
}

KEY_COLUMNS = ["symbol", "sector", "trading_date"]

MIN_SESSIONS = 70  # below this a symbol cannot fill the 60-session features


def _rsi(closes: pd.Series, period: int = 14) -> pd.Series:
    """Wilder's RSI, clamped to 0-100 — the same convention as the chart."""
    delta = closes.diff()
    gain = delta.clip(lower=0.0)
    loss = -delta.clip(upper=0.0)
    avg_gain = gain.ewm(alpha=1 / period, adjust=False).mean()
    avg_loss = loss.ewm(alpha=1 / period, adjust=False).mean()
    rs = avg_gain / avg_loss.replace(0.0, pd.NA)
    rsi = 100 - (100 / (1 + rs))
    return rsi.fillna(100.0).where(avg_loss.notna() | avg_gain.notna()).clip(0.0, 100.0)


def _macd_hist(closes: pd.Series, fast: int = 12, slow: int = 26, signal: int = 9) -> pd.Series:
    ema_fast = closes.ewm(span=fast, adjust=False).mean()
    ema_slow = closes.ewm(span=slow, adjust=False).mean()
    line = ema_fast - ema_slow
    return line - line.ewm(span=signal, adjust=False).mean()


def load_price_panel(
    price_dir: Path = PRICE_DIR, stocks_file: Path = STOCKS_FILE
) -> pd.DataFrame:
    """One row per (symbol, session) straight from data/prices, oldest first."""
    if not Path(stocks_file).exists():
        logger.warning("No stock master at %s — run jobs.update_market_data", stocks_file)
        return pd.DataFrame()
    frames: list[pd.DataFrame] = []
    for stock in pd.read_csv(stocks_file).to_dict(orient="records"):
        if not stock.get("is_active"):
            continue
        symbol = str(stock["symbol"]).upper()
        matches = list(Path(price_dir).glob(f"{int(stock['stock_id'])}_*.csv"))
        if not matches:
            continue
        try:
            frame = pd.read_csv(matches[0], usecols=["trading_date", "open", "high", "low",
                                                     "close", "volume"])
        except (OSError, ValueError) as error:
            logger.warning("Skipping %s: %s", symbol, error)
            continue
        if len(frame) < MIN_SESSIONS:
            continue
        frame = frame.sort_values("trading_date", kind="stable")
        frame["symbol"] = symbol
        frame["sector"] = str(stock.get("sector") or "Unknown")
        frames.append(frame)
    if not frames:
        return pd.DataFrame()
    panel = pd.concat(frames, ignore_index=True)
    for column in ("open", "high", "low", "close", "volume"):
        panel[column] = pd.to_numeric(panel[column], errors="coerce")
    panel["trading_date"] = panel["trading_date"].astype(str).str[:10]
    return panel.dropna(subset=["close", "trading_date"]).reset_index(drop=True)


def add_price_features(panel: pd.DataFrame) -> pd.DataFrame:
    """Per-symbol rolling features. Nothing here looks at a later row than ``t``."""
    out = panel.copy()
    grouped = out.groupby("symbol", sort=False)
    close = out["close"]

    for window in (1, 5, 20, 60):
        out[f"ret_{window}"] = grouped["close"].pct_change(window) * 100
    out["gap_1"] = out["open"] / grouped["close"].shift(1) - 1

    returns = out["ret_1"]
    out["vol_20"] = returns.groupby(out["symbol"], sort=False).transform(
        lambda s: s.rolling(20, min_periods=20).std()
    ) * 100
    vol_5 = returns.groupby(out["symbol"], sort=False).transform(
        lambda s: s.rolling(5, min_periods=5).std()
    )
    out["vol_regime"] = vol_5 / out["vol_20"].replace(0.0, pd.NA)

    sma20 = grouped["close"].transform(lambda s: s.rolling(20, min_periods=20).mean())
    sma50 = grouped["close"].transform(lambda s: s.rolling(50, min_periods=50).mean())
    out["dist_sma20"] = (close / sma20 - 1) * 100
    out["sma20_over_sma50"] = (sma20 / sma50 - 1) * 100

    high60 = grouped["high"].transform(lambda s: s.rolling(60, min_periods=60).max())
    low60 = grouped["low"].transform(lambda s: s.rolling(60, min_periods=60).min())
    span = (high60 - low60).replace(0.0, pd.NA)
    out["range_pos_60"] = (close - low60) / span

    out["rsi_14"] = grouped["close"].transform(lambda s: _rsi(s))
    out["macd_hist"] = grouped["close"].transform(lambda s: _macd_hist(s))

    vol_mean = grouped["volume"].transform(lambda s: s.rolling(20, min_periods=20).mean())
    vol_std = grouped["volume"].transform(lambda s: s.rolling(20, min_periods=20).std())
    out["volume_z_20"] = (out["volume"] - vol_mean) / vol_std.replace(0.0, pd.NA)

    # Cross-sectional, same-date only: momentum relative to the sector's median.
    sector_median = out.groupby(["trading_date", "sector"], sort=False)["ret_20"].transform(
        "median"
    )
    out["mom_sector_rel"] = out["ret_20"] - sector_median
    return out


def add_earnings_features(
    panel: pd.DataFrame, earnings_file: Path = EARNINGS_FILE
) -> pd.DataFrame:
    """Last reported surprise, as it was known on each session.

    A report is usable from the session *after* its date: the number is published
    outside the session, and assuming it was in the same day's close would be a
    one-day leak that flatters exactly the feature meant to capture results moves.
    """
    out = panel.copy()
    # The three columns always exist as numeric NaN, even without earnings.csv, so the
    # panel schema does not depend on which jobs have run — and a model that asks for
    # them gets dropped rows, not a dtype error.
    for name in ("earn_days_since_report", "earn_last_surprise", "earn_surprise_ema"):
        out[name] = pd.Series([float("nan")] * len(out), index=out.index, dtype="float64")
    path = Path(earnings_file)
    if not path.exists() or out.empty:
        return out
    try:
        earnings = pd.read_csv(path)
    except (OSError, ValueError) as error:
        logger.warning("earnings.csv unreadable (%s) — dropping earnings features", error)
        return out
    if earnings.empty or "report_date" not in earnings or "symbol" not in earnings:
        return out
    earnings["symbol"] = earnings["symbol"].astype(str).str.upper()
    earnings["report_date"] = earnings["report_date"].astype(str).str[:10]
    surprise = pd.to_numeric(earnings.get("surprise_pct"), errors="coerce")
    actual = pd.to_numeric(earnings.get("eps_actual"), errors="coerce")
    reported = earnings.assign(surprise=surprise, actual=actual).dropna(subset=["actual"])

    # symbol -> [(report_date, surprise)] oldest first, only reported quarters.
    known: dict[str, list[tuple[str, float | None]]] = {}
    for row in reported.to_dict(orient="records"):
        value = row["surprise"]
        known.setdefault(str(row["symbol"]), []).append(
            (str(row["report_date"]), None if pd.isna(value) else float(value))
        )
    for history in known.values():
        history.sort(key=lambda item: item[0])

    day_index = {date: position for position, date in enumerate(sorted(set(out["trading_date"])))}
    since: list[Any] = []
    last: list[Any] = []
    ema: list[Any] = []
    for symbol, date in zip(out["symbol"], out["trading_date"], strict=True):
        reports = [item for item in known.get(symbol, []) if item[0] < date]
        if not reports:
            since.append(None)
            last.append(None)
            ema.append(None)
            continue
        day, value = reports[-1]
        today_position = day_index.get(date, 0)
        since.append(today_position - day_index.get(day, today_position))
        last.append(value)
        recent = [item[1] for item in reports[-3:] if item[1] is not None]
        if recent:
            # Oldest first, so the report that just landed carries the most weight.
            weights = [0.2, 0.3, 0.5][-len(recent):]
            ema.append(sum(w * v for w, v in zip(weights, recent, strict=True)) / sum(weights))
        else:
            ema.append(None)

    index = out.index
    out["earn_days_since_report"] = pd.to_numeric(pd.Series(since, index=index), errors="coerce")
    out["earn_last_surprise"] = pd.to_numeric(pd.Series(last, index=index), errors="coerce")
    out["earn_surprise_ema"] = pd.to_numeric(pd.Series(ema, index=index), errors="coerce")
    return out


def add_labels(panel: pd.DataFrame, horizons: tuple[int, ...] = (5, 20)) -> pd.DataFrame:
    """Forward return and its sign for each horizon; ``None`` where not yet known."""
    out = panel.copy()
    grouped = out.groupby("symbol", sort=False)["close"]
    for horizon in horizons:
        forward = grouped.shift(-horizon) / out["close"] - 1
        out[f"fwd_ret_{horizon}"] = forward * 100
        out[f"up_{horizon}"] = (forward > 0).astype("float").where(forward.notna())
    return out


def build_panel(
    *,
    price_dir: Path = PRICE_DIR,
    stocks_file: Path = STOCKS_FILE,
    earnings_file: Path = EARNINGS_FILE,
    horizons: tuple[int, ...] = (5, 20),
) -> pd.DataFrame:
    """Full panel: features, earnings history and labels, one row per session."""
    prices = load_price_panel(price_dir, stocks_file)
    if prices.empty:
        return prices
    panel = add_price_features(prices)
    panel = add_earnings_features(panel, earnings_file)
    panel = add_labels(panel, horizons)
    return panel.sort_values(["trading_date", "symbol"], kind="stable").reset_index(drop=True)


def feature_frame(panel: pd.DataFrame, features: list[str]) -> pd.DataFrame:
    """Rows where every requested feature is present — the evaluation set."""
    if not features:
        return panel.copy()
    missing = [name for name in features if name not in panel.columns]
    if missing:
        raise ValueError(f"Panel has no feature column(s): {', '.join(missing)}")
    return panel.dropna(subset=features)


def latest_complete_rows(panel: pd.DataFrame, features: list[str]) -> pd.DataFrame:
    """The newest session per symbol that has every feature — what to score now."""
    complete = panel.dropna(subset=features)
    if complete.empty:
        return complete
    newest = complete.groupby("symbol")["trading_date"].transform("max")
    return complete[complete["trading_date"] == newest].copy()


def panel_summary(panel: pd.DataFrame) -> dict[str, Any]:
    """Small human-readable description of what the panel actually covers."""
    if panel.empty:
        return {"rows": 0, "symbols": 0, "sessions": 0, "first_date": None, "last_date": None}
    dates = sorted(panel["trading_date"].unique())
    return {
        "rows": int(len(panel)),
        "symbols": int(panel["symbol"].nunique()),
        "sessions": int(len(dates)),
        "first_date": str(dates[0]),
        "last_date": str(dates[-1]),
    }
