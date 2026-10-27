# MarketPulse — Foundation Design Spec

Date: 2026-10-26
Status: Approved (design reviewed and accepted by project owner)
Scope: Repository foundation + Phase 1/2 of the MarketPulse roadmap (market-data pipeline, Supabase schema as ready-to-apply migrations, Next.js app shell). News ingestion pipeline and AI classification (Phases 3–4) are stubbed, not implemented, in this pass.

## 1. Product Summary

MarketPulse is a news-first stock intelligence app for Indian equities (NSE). It combines daily market data, company/news ingestion with AI summaries, watchlists, and eventually validated predictive insights. Full product spec lives in the project charter; this document covers the initial repository build.

Guiding principle: build a reliable news and market-data product first. Predictions are a later, research-gated feature.

## 2. Confirmed Decisions

| Decision | Choice |
|---|---|
| Repo scope for first pass | Scaffold + working market-data pipeline |
| Backend shape | Python 3.11 job scripts only — no HTTP API. Frontend reads Supabase directly under RLS |
| Stock universe | Nifty 200 (`ind_nifty200list.csv` from NSE archives), configurable constant |
| Data storage | Local CSVs first (portfolio-advisor pattern) + optional Supabase sync module that activates once tables exist |
| Supabase tables | SQL migration files provided in-repo; project owner applies them manually in the Supabase SQL editor |
| Frontend | Next.js (App Router) + TypeScript + Tailwind CSS + shadcn/ui + Recharts, `@supabase/supabase-js` with anon key |
| GitHub remote | Local `git init` on `main`; owner creates the GitHub repo and pushes (instructions in README) |

## 3. Repository Layout

```
market-pulse/
├── backend/                 # Python 3.11, jobs/scripts only
│   ├── pyproject.toml       # pandas, yfinance, supabase, python-dotenv, requests; dev: pytest, ruff
│   ├── config.py            # env loading, paths, universe URLs
│   ├── db/
│   │   ├── supabase_client.py   # service-role client; returns None if env vars absent
│   │   └── sync.py              # CSV -> Supabase upsert (no-op with message when unconfigured)
│   ├── services/
│   │   └── market_data/
│   │       ├── fetch_stocks.py  # NSE nifty200 CSV -> data/stocks.csv (stable stock_id merge)
│   │       ├── fetch_prices.py  # yfinance incremental daily OHLCV per stock
│   │       └── validate.py      # OHLCV sanity checks
│   ├── jobs/
│   │   └── update_market_data.py  # entrypoint: python -m jobs.update_market_data
│   └── tests/                   # pytest, network mocked
├── frontend/                # Next.js App Router + TS + Tailwind + shadcn/ui + Recharts
│   ├── app/                 # dashboard / stocks/[symbol] / watchlist / news
│   ├── components/
│   └── lib/csv-store.ts     # reads the pipeline's CSVs from data/ (see §10)
├── supabase/
│   ├── migrations/          # 001_stocks_ohlcv.sql, 002_news.sql, 003_user_tables_rls.sql
│   └── README.md            # how to apply migrations in SQL editor
├── data/                    # gitignored local CSV store (stocks.csv, prices/)
├── .github/workflows/ci.yml
├── .env.example
├── .gitignore
└── README.md
```

News ingestion (`backend/services/news/`) and digests/notifications are intentionally absent from this pass; they arrive with Phase 3–5 per the roadmap.

## 4. Backend Pipeline Behavior

Modeled on `portfolio-advisor`'s `fetch_stocks_data.py` with the following cleanups.

### 4.1 Stock master (`fetch_stocks.py`)

- Download `https://archives.nseindia.com/content/indices/ind_nifty200list.csv` with `requests` using a browser-like `User-Agent` and headers (NSE rejects default python agents).
- Normalize to columns: `stock_id`, `ticker` (`SYMBOL.NS`), `symbol`, `company_name`, `sector`, `industry`, `exchange` (`NSE`), `yahoo_ticker`, `is_active`.
- Merge into `data/stocks.csv`:
  - Existing tickers are updated in place; `stock_id` is never reassigned.
  - New tickers get `max(stock_id) + 1` sequentially.
  - Tickers that fall out of the universe keep their row but are flagged `is_active = False`; returning tickers are reactivated with their original ID.
- Return the merged DataFrame.

### 4.2 Price fetch (`fetch_prices.py`)

- Per active stock, fetch daily OHLCV from yfinance.
- Incremental: if `data/prices/{stock_id}_{clean_name}.csv` exists, fetch from `last_date + 1 day`; otherwise backfill ~1 year of history (more than the MVP 10–14 day display window so future indicators/models remain feasible).
- Dates normalized to IST trading date; dedup on date with `keep="last"`; sorted ascending.
- Transient failures retried with exponential backoff (base 2s, max 3 attempts); per-stock errors logged and the job continues.
- Final summary logged: `N succeeded / N failed / N skipped`.

### 4.3 Validation (`validate.py`)

Row-level checks before persisting: OHLC > 0; `high >= max(open, close)`; `low <= min(open, close)`; `high >= low`; volume >= 0; trading date not in the future. Invalid rows are dropped and counted.

### 4.4 CLI

```
python -m jobs.update_market_data [--universe nifty200] [--limit N] [--skip-prices] [--sync]
```

`--sync` attempts the Supabase upsert after CSV updates; without it (and without env vars) the pipeline has zero Supabase dependency.

### 4.5 Supabase sync (`db/sync.py`)

- Upsert `stocks` keyed on `(exchange, symbol)`; upsert `ohlcv_daily` keyed on `(stock_id, trading_date)` using the same `stock_id` values as the local CSVs.
- If `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` are missing or tables don't exist, log a clear skip/error message — never crash the pipeline.

## 5. Supabase Migrations

Plain SQL (copy-paste into SQL editor; no CLI dependency), matching the product spec §8:

- `001_stocks_ohlcv.sql`: `stocks` (unique `(exchange, symbol)`), `ohlcv_daily` (unique `(stock_id, trading_date)`, FK to stocks), indexes on `ohlcv_daily(stock_id, trading_date DESC)`.
- `002_news.sql`: `news_articles` (unique `canonical_hash`), `news_stock_links` (unique `(news_id, stock_id)`, relevance + mapping method), `news_analyses` (event_type, sentiment, importance, summary, model/schema version), `daily_stock_summaries` (unique `(stock_id, trading_date)`), indexes for time-ordered feed queries.
- `003_user_tables_rls.sql`: `watchlists`, `watchlist_stocks` (unique pair), `user_preferences` (PK `user_id`), `notification_jobs` (unique `idempotency_key`, status/retry columns). RLS enabled on all tables: public market data (stocks, ohlcv, news, summaries) readable by `anon`/`authenticated`; `watchlists`/`watchlist_stocks`/`user_preferences`/`notification_jobs` restricted to `auth.uid() = user_id`. Writes happen via service-role server-side only.

## 6. Frontend

> **Amended 2026-10-27** — see §10. The frontend reads the local CSV store
> instead of Supabase; auth-backed watchlists are deferred.

- `create-next-app` (App Router, TypeScript, Tailwind, ESLint), shadcn/ui, Recharts, `@supabase/supabase-js`.
- Screens: market dashboard (top movers, index snapshot placeholders), stock detail (`/stocks/[symbol]`: Recharts price chart + news placeholder), watchlist, news feed. Supabase email auth (login page) and a nav shell with dark mode.
- Data access: browser client with anon key only; all user-specific reads/writes enforced by RLS.
- Every screen degrades to an explicit "no data yet — run the pipeline / apply migrations" empty state so the app is usable before Supabase tables exist.

## 7. Error Handling & Testing

- pytest: stock-master merge (ID stability, deactivate/reactivate, dedup), incremental price fetch (gap handling, IST dedup — yfinance mocked), validation rules. `@pytest.mark.external` for an optional live smoke test, excluded from CI.
- CI (`ci.yml`): backend — Python 3.11, `pip install`, `ruff check`, `pytest` (mocked); frontend — Node 22, `npm run lint`, `npm run build`. No secrets required.
- Frontend: React error boundaries; typed Supabase error surfaces.

## 8. Repository & Git Conventions

- `main` branch, Conventional Commits, separated concerns per commit: `docs: design spec` → `chore: repo base` → `feat: backend pipeline` → `feat: supabase migrations` → `feat: frontend scaffold` → `ci: workflow` → `docs: README`.
- `.gitignore`: Python venvs/caches, `node_modules`, `.next`, `data/`, `.env*` (except `.env.example`), OS cruft.
- Secrets policy: service-role key only in `backend/.env` (gitignored) and GitHub Actions secrets; never in `NEXT_PUBLIC_*`.

## 9. Out of Scope (this pass)

News ingestion worker, AI classification/summarization, digests/notifications, prediction engine, Oracle deployment scripts, Vercel deployment config.

## 10. Amendment — CSV-First Pivot (2026-10-27)

Approved change: the running app no longer depends on Supabase. The pipeline
already wrote CSVs to `data/`, so the frontend now reads those files directly
and the database becomes a later-phase store of record.

| Area | Before | After |
|---|---|---|
| Frontend data source | `lib/queries.ts` over `@supabase/supabase-js` (anon key + RLS) | `lib/csv-store.ts` over the pipeline's CSVs in `data/` |
| Watchlist | Supabase Auth + `watchlists` tables | `localStorage` per browser; `/login` removed, nav is Dashboard / Stocks / News / Watchlist |
| News screens | Query `news_articles` | Explicit "not ingested yet" empty state (Phase 3) |
| Required env vars | `NEXT_PUBLIC_SUPABASE_*` | None (`MARKETPULSE_DATA_DIR` optional) |
| Backend | Unchanged | Unchanged — `db/` sync and `supabase/migrations/` stay in the repo, dormant |

`csv-store.ts` contract:

- Resolves `data/stocks.csv` and `data/prices/*.csv`; a missing stock master
  makes `getDataStatus()` return `{ ok: false, reason }`, and every page
  renders `SetupNotice` with the exact pipeline command to run.
- Price files are discovered by directory listing and matched on the
  `{stock_id}_{name}.csv` filename prefix, then validated against the stock
  master — no path is ever built from user input.
- Parses with `csv-parse`, caching per-file results keyed on mtime so 200
  files aren't re-parsed on every request.
- Movers are computed in JS from each active stock's last ~6 sessions.

Data pages are blocking routes (`export const instant = false`) under Next 16
`cacheComponents`, so CSV edits appear on the next request. Restoring Supabase
is a future swap of `csv-store.ts` for a query module plus a `--sync` run; the
schema, RLS policies, and migration files are unchanged and still apply. All
30 backend tests, `ruff`, `eslint`, and `next build` remain green, and neither
CI job needs secrets.
