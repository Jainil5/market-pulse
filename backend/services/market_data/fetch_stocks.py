"""Stock master: download the NSE index universe CSV and maintain data/stocks.csv.

Pattern borrowed from portfolio-advisor's ``update_stock_master`` with three
fixes: ``stock_id`` is never reassigned for existing symbols, symbols that
leave the index are flagged ``is_active = False`` instead of silently kept
active, and NSE's anti-bot headers are sent explicitly.
"""
from __future__ import annotations

import io
import logging
import re
from pathlib import Path

import pandas as pd
import requests

from config import NSE_HEADERS, STOCKS_FILE, UNIVERSE_URLS

logger = logging.getLogger(__name__)

STOCK_COLUMNS = [
    "stock_id",
    "symbol",
    "ticker",
    "yahoo_ticker",
    "company_name",
    "sector",
    "industry",
    "exchange",
    "is_active",
]


def clean_name(name: str) -> str:
    """Filesystem-safe company name (used in price file names)."""
    return re.sub(r"[^a-zA-Z0-9]", "_", str(name))


def download_universe(universe: str = "nifty200") -> pd.DataFrame:
    """Fetch and normalize the NSE index constituents CSV."""
    if universe not in UNIVERSE_URLS:
        raise ValueError(f"Unknown universe '{universe}'. Options: {sorted(UNIVERSE_URLS)}")

    response = requests.get(UNIVERSE_URLS[universe], headers=NSE_HEADERS, timeout=30)
    response.raise_for_status()
    raw = pd.read_csv(io.StringIO(response.text))
    return normalize_universe(raw)


def normalize_universe(raw: pd.DataFrame) -> pd.DataFrame:
    """Map the NSE CSV columns onto the canonical stock-master schema."""
    required = {"Symbol", "Company Name", "Industry"}
    missing = required - set(raw.columns)
    if missing:
        raise ValueError(f"Universe CSV missing expected columns: {sorted(missing)}")

    df = pd.DataFrame(
        {
            "symbol": raw["Symbol"].astype(str).str.strip(),
            "company_name": raw["Company Name"].astype(str).str.strip(),
            "sector": raw["Industry"].astype(str).str.strip(),
            "industry": raw["Industry"].astype(str).str.strip(),
        }
    )
    df["ticker"] = df["symbol"] + ".NS"
    df["yahoo_ticker"] = df["ticker"]
    df["exchange"] = "NSE"
    return df


def merge_stock_master(existing: pd.DataFrame | None, new_df: pd.DataFrame) -> pd.DataFrame:
    """Merge a fresh universe into the existing master with stable IDs.

    - Existing symbols keep their ``stock_id`` and get refreshed metadata.
    - Symbols absent from the new universe are flagged ``is_active = False``
      (rows are kept so price history/FKs survive index changes).
    - New symbols receive ``max(stock_id) + 1`` sequentially.
    """
    if existing is None or existing.empty:
        out = new_df.copy()
        out["stock_id"] = range(1, len(out) + 1)
        out["is_active"] = True
        return out[STOCK_COLUMNS].reset_index(drop=True)

    merged = existing.copy()
    merged["stock_id"] = pd.to_numeric(merged["stock_id"], errors="coerce").fillna(0).astype(int)
    merged = merged.set_index("symbol")

    refresh_cols = ["company_name", "sector", "industry", "exchange", "ticker", "yahoo_ticker"]
    merged.update(new_df.set_index("symbol")[refresh_cols])

    # (De)activate based on membership in the fresh universe.
    merged["is_active"] = merged.index.isin(set(new_df["symbol"]))

    new_symbols = new_df[~new_df["symbol"].isin(merged.index)].copy()
    if not new_symbols.empty:
        next_id = int(merged["stock_id"].max()) + 1
        new_symbols["stock_id"] = range(next_id, next_id + len(new_symbols))
        new_symbols["is_active"] = True
        merged = pd.concat([merged, new_symbols.set_index("symbol")])

    out = merged.reset_index()[STOCK_COLUMNS].sort_values("stock_id").reset_index(drop=True)
    return out


def load_master(stocks_file: Path = STOCKS_FILE) -> pd.DataFrame:
    """Read the local stock master, raising a clear error when it is missing."""
    path = Path(stocks_file)
    if not path.exists():
        raise FileNotFoundError(f"{path} not found — run python -m jobs.update_market_data first")
    return pd.read_csv(path)


def select_stocks(
    stocks: pd.DataFrame,
    symbols: list[str] | None = None,
    limit: int | None = None,
) -> pd.DataFrame:
    """Active rows only, narrowed by explicit symbols (wins) or a head limit."""
    active = stocks[stocks["is_active"] == True]  # noqa: E712
    if symbols:
        wanted = {symbol.strip().upper() for symbol in symbols if symbol.strip()}
        return active[active["symbol"].astype(str).str.upper().isin(wanted)]
    return active.head(limit) if limit else active


def update_stock_master(
    universe: str = "nifty200",
    stocks_file: Path = STOCKS_FILE,
) -> pd.DataFrame:
    """Download the universe CSV and upsert it into the local stock master."""
    new_df = download_universe(universe)

    existing = None
    if Path(stocks_file).exists():
        existing = pd.read_csv(stocks_file)

    updated = merge_stock_master(existing, new_df)
    Path(stocks_file).parent.mkdir(parents=True, exist_ok=True)
    updated.to_csv(stocks_file, index=False)

    active = int(updated["is_active"].sum())
    logger.info(
        "Stock master updated: %s symbols (%s active) -> %s", len(updated), active, stocks_file
    )
    return updated
