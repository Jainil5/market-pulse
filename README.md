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
- Optional one-command sync of CSVs into Supabase (`--sync`).
- Ready-to-apply Supabase migrations: stocks, OHLCV, news, analyses,
  watchlists, preferences, notification queue — with RLS.
- Next.js 16 dashboard: top movers, searchable stock directory, stock detail
  with Recharts price history, news feed, private watchlists with Supabase
  Auth (email/password).

**Next phases** (see [roadmap](#roadmap))

- News ingestion worker with normalization, dedup, and stock mapping.
- AI event classification, sentiment, and summaries with provenance.
- Personalized end-of-day digests and alert delivery.
- Probability forecasts — experimental until robustly validated.

## Architecture

```
NSE / market data providers (yfinance)
        |
        v
backend/ (Python jobs)                frontend/ (Next.js)
fetch -> validate -> local CSVs       dashboard / stocks / news / watchlist
        |                                     |
        |  --sync (optional, once tables     |  anon key + RLS
        v  exist)                             v
        +------------------> Supabase <-------------------+
                             auth · stocks · ohlcv ·
                             news · watchlists · jobs
```

- **GitHub Actions** run CI today; scheduled OHLCV refresh jobs come with
  Phase 2 hardening. The long-running news worker lands on Oracle Cloud Free
  Tier in Phase 3.
- **Supabase** is the single source of truth for the app. Public market data
  is world-readable; user data is protected by Row Level Security. The
  service-role key is only ever used server-side (backend jobs).

## Repository layout

```
backend/           Python 3.11 pipeline (jobs/scripts, no HTTP API)
  jobs/            entrypoints (update_market_data)
  services/        market_data: fetch_stocks, fetch_prices, validate
  db/              Supabase client + CSV->Supabase sync
  tests/           pytest suite (network mocked)
frontend/          Next.js App Router + Tailwind + shadcn/ui + Recharts
supabase/          SQL migrations + setup guide (apply manually)
docs/              design specs
data/              gitignored local CSV store (stocks.csv, prices/)
```

## Quickstart

### 1. Market data pipeline (works with zero Supabase setup)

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

### 2. Supabase (create the tables)

1. Create a project at [supabase.com](https://supabase.com).
2. Apply `supabase/migrations/001_…sql`, `002_…sql`, `003_…sql` in order via
   the SQL editor (details in [`supabase/README.md`](supabase/README.md)).
3. Push market data: `cp .env.example .env`, fill in
   `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`, then
   `python -m jobs.update_market_data --sync`.

### 3. Frontend

```bash
cd frontend
npm install
cp .env.example .env.local   # paste project URL + anon key from Supabase
npm run dev
```

Without env vars every page renders an on-screen setup guide instead of
crashing — useful before step 2 is done.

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
| 1 | Repo, pipeline foundation, migrations, app shell | ✅ this release |
| 2 | Scheduled OHLCV refresh (GitHub Actions), freshness checks | ⏭ next |
| 3 | News ingestion worker (Oracle Cloud) + checkpoints | planned |
| 4 | AI classification/summaries + news UI | planned (UI stubbed) |
| 5 | Digests & notifications (queue in `notification_jobs`) | planned (schema ready) |
| 6 | Prediction research (walk-forward eval, calibration) | gated on data quality |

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
