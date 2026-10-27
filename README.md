# MarketPulse 📈

A news-first stock intelligence app for Indian equities (NSE). MarketPulse
combines daily market data, company announcements, AI-powered news analysis,
and (later) carefully validated predictive insights — complementing charting
platforms rather than competing with them.

> MarketPulse displays information and model-generated analysis, **not
> investment advice**. Predictive features ship only after leakage-safe,
> out-of-sample validation.

## Features

**Live now (this repo)**

- Python data pipeline: NSE Nifty 200 stock master (CSV download) + daily
  OHLCV via Yahoo Finance with incremental updates, IST-date dedup,
  validation, and retry/backoff.
- News ingestion for every stock in the list from keyless open sources
  (Google News RSS, yfinance headlines, opt-in GDELT) with normalization,
  dedup, and symbol/company-name stock mapping into `data/news/articles.csv`.
- Everything runs on the local CSV store in `data/` — no database required
  to use the app today.
- Next.js 16 dashboard reading the CSVs directly: top movers, searchable
  stock directory, stock detail with Recharts price history, and a
  browser-local watchlist (localStorage).
- News feed UI in place — the ingestion pipeline now writes the CSV it will
  read; wiring the page to it is the next step.
- Supabase migrations for the later database phase are ready in
  `supabase/` (stocks, OHLCV, news, watchlists, notifications, RLS) —
  applied whenever you decide to move off CSVs.

**Next phases** (see [roadmap](#roadmap))

- Scheduled news ingestion worker (Oracle Cloud) with checkpoints and Supabase
  sync for the news CSVs.
- AI event classification, sentiment, and summaries with provenance.
- Personalized end-of-day digests and alert delivery.
- Supabase migration from the CSV store (schema + `--sync` already built).
- Probability forecasts — experimental until robustly validated.

## Architecture

```
NSE / market data providers (yfinance)
Google News RSS / yfinance / GDELT (news)
        |
        v
backend/ (Python jobs)          data/ (CSV store)         frontend/ (Next.js)
fetch -> validate ----------->  stocks.csv                reads CSVs directly
                                prices/{id}_{name}.csv --> dashboard / stocks /
                                news/articles.csv             detail / news / watchlist
```

The app is intentionally CSV-first: the pipeline owns ingestion and
normalization, the frontend owns presentation, and `data/` is the contract
between them. Supabase becomes the store of record in a later phase —
`backend/db/` sync and `supabase/migrations/` are already in the repo for
that day.

- **GitHub Actions** run CI today; scheduled OHLCV refresh jobs come with
  Phase 2 hardening. The long-running news worker lands on Oracle Cloud Free
  Tier in Phase 3.

## Repository layout

```
backend/           Python 3.11 pipeline (jobs/scripts, no HTTP API)
  jobs/            entrypoints (update_market_data, update_news)
  services/        market_data: fetch_stocks, fetch_prices, validate
                   news: providers (google_news/yfinance/gdelt), fetch_news
  db/              Supabase client + CSV->Supabase sync
  tests/           pytest suite (network mocked)
frontend/          Next.js App Router + Tailwind + shadcn/ui + Recharts
supabase/          SQL migrations + setup guide (apply manually)
docs/              design specs
data/              gitignored local CSV store (stocks.csv, prices/, news/)
```

## Quickstart

### 1. Market data pipeline

```bash
cd backend
python3.11 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"

# Refresh stock master + fetch prices for the first 10 stocks
python -m jobs.update_market_data --limit 10

# Full Nifty 200 backfill (~15-30 min first run)
python -m jobs.update_market_data
```

Data lands in `data/stocks.csv` and `data/prices/*.csv`. Reruns are
incremental and idempotent. Run tests with `pytest -q -m "not external"`.

### 2. News ingestion

```bash
cd backend && source .venv/bin/activate

# News for the whole stock list (data/stocks.csv), default sources
python -m jobs.update_news

# Quick pass: 10 stocks, last 48 hours, include keyless GDELT
python -m jobs.update_news --limit 10 --hours 48 --sources google_news,yfinance,gdelt

# Specific tickers
python -m jobs.update_news --symbols RELIANCE,TCS,INFY
```

Articles land in `data/news/articles.csv`: one deduplicated row per story with
`published_at`/`fetched_at`, the source it came from, and the stocks it was
linked to (`symbols`, `stock_ids`, `mapping_method`, `relevance`). The stock
list is `data/stocks.csv`; if that file doesn't exist yet the job falls back to
the bundled seed list in `backend/services/news/default_stocks.csv`. No API keys
are needed — reruns merge into the existing CSV instead of duplicating rows.

### 3. Frontend

```bash
cd frontend
npm install
npm run dev
```

That's it — the app reads `data/` directly, no env vars or database needed.
If the CSVs are missing or live elsewhere, pages show setup guidance (see
`frontend/.env.example` for `MARKETPULSE_DATA_DIR`).

### Later: Supabase

When you're ready to move off CSVs: apply `supabase/migrations/001–003` in
the SQL editor, fill `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` in
`backend/.env`, and rerun the pipeline with `--sync`
(details in [`supabase/README.md`](supabase/README.md)).

## Configuration & secrets

- `.env.example` documents every variable; copy to `.env` (gitignored).
- `SUPABASE_SERVICE_ROLE_KEY` stays server-side only (backend `.env`, GitHub
  Actions secrets). Never prefix it with `NEXT_PUBLIC_`.
- Scheduled-job credentials belong in GitHub Actions Secrets.

## CI

`.github/workflows/ci.yml` runs on pushes/PRs: backend (`ruff` + mocked
`pytest`) and frontend (`eslint` + `next build`). No secrets required.

## Roadmap

| Phase | Deliverable | Status |
|---|---|---|
| 1 | Repo, pipeline foundation, CSV-first app shell | ✅ this release |
| 2 | Scheduled OHLCV refresh (GitHub Actions), freshness checks | ⏭ next |
| 3 | News ingestion worker (Oracle Cloud) + checkpoints | 🚧 keyless ingestion lives in `jobs.update_news`; scheduler/checkpoints next |
| 4 | AI classification/summaries + news UI | planned (UI stubbed) |
| 5 | Digests & notifications | planned |
| 6 | Move store of record from CSVs to Supabase (migrations + sync ready) | planned |
| 7 | Prediction research (walk-forward eval, calibration) | gated on data quality |

Full product spec and design decisions:
[`docs/superpowers/specs/`](docs/superpowers/specs/).

## Pushing to GitHub

This repo is initialized locally on `main`. To publish:

```bash
# 1. Create an empty repo named market-pulse on github.com (no README/license).
# 2. Then:
git remote add origin git@github.com:<your-username>/market-pulse.git
git push -u origin main
```

(Or with the GitHub CLI: `gh repo create market-pulse --private --source=. --push`.)

## Disclaimer

Data providers' terms govern storage and redistribution; verify licensing
before publishing derived content at scale. Nothing in this app constitutes
investment advice or a solicitation to trade.
