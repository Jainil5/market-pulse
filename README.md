# Market Intelligence

A news-first stock intelligence app for Indian equities (NSE), built to sit
*alongside* TradingView rather than replace it. The Python pipeline supplies
daily market data and company disclosures; the Next.js app layers market
breadth, a stock directory, watchlists, a portfolio book, alerts and an AI
research chat around TradingView's own chart widgets and deep links.

> Market Intelligence displays information and model-generated analysis, **not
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
- BSE corporate announcements as a market-wide source: one scrape of
  `bseindia.com/corporateannouncement/` (Scrapling headless browser) captures
  *every* disclosure filed that day, then keeps the rows that map to our stock
  list (`mapping_method=exchange_filing`, relevance 1.0).
- Everything runs on the local CSV store in `data/` — no database required
  to use the app today: 200/200 Nifty 200 symbols with a year of daily candles
  (~49k rows) and the current news window.
- The pipeline writes its own health report (`data/status.json`): universe
  coverage, last session, symbols behind, rows per news source and the last
  runs of every job. The frontend shows it as a freshness chip in the top bar
  and a full `/status` page, and
  `python -m jobs.update_status --check` turns it into a CI/cron gate.
- Next.js 16 frontend in TradingView's dark theme, reading those CSVs
  directly (see [Frontend](#frontend-market-intelligence)):
  - **TradingView chart widgets** — advanced chart, technical-analysis gauge,
    symbol info, ticker tape, events and mini-symbol strips, all on `NSE:`
    symbols, with a Recharts fallback when the widgets can't load.
  - **Stock directory** — searchable board with sector chips, sortable
    quotes table, sparklines, volume-spike flags, movers/most-traded panels.
  - **Stock detail pages** — snapshot tiles, live TradingView strip and chart,
    disclosures for that symbol, sector peers, 52-week/volume sheet, and
    one-click alert shortcuts.
  - **Watchlists** — multiple browser-local lists, seed-from-gainers, news
    counts per symbol, export.
  - **Portfolio dashboard** — holdings book, valuation vs. last close,
    overall/day P&L, allocation and sector-exposure bars.
  - **Alert creation interface** — price/change/volume/news rules evaluated
    against the current snapshot, with triggered/watching/needs-data status
    and CSV export.
  - **News dashboard** — day-grouped feed with text, symbol, source, mapping
    method and relevance filters plus load-more paging.
  - **AI research chat** — `/api/research` grounds the question in the CSV
    snapshot; answers come from an LLM when `LLM_*` is configured, otherwise
    from a local digest, always with citation chips.
- Supabase migrations for the later database phase are ready in
  `supabase/` (stocks, OHLCV, news, watchlists, notifications, RLS) —
  applied whenever you decide to move off CSVs.

**Next phases** (see [roadmap](#roadmap))

- Scheduled news ingestion worker (Oracle Cloud) with checkpoints and Supabase
  sync for the news CSVs.
- Alert *delivery* (email/Telegram/webhook) — the rules and evaluation exist,
  the worker does not yet.
- AI event classification, sentiment, and summaries with provenance.
- Personalized end-of-day digests.
- Supabase migration from the CSV store (schema + `--sync` already built).
- Probability forecasts — experimental until robustly validated.

## Architecture

```
NSE / market data providers (yfinance)
Google News RSS / yfinance / GDELT / BSE disclosures (news)
        |
        v
backend/ (Python jobs)          data/ (CSV store)         frontend/ (Next.js)
fetch -> validate ----------->  stocks.csv                reads CSVs directly
                                prices/{id}_{name}.csv --> overview / stocks /
                                news/articles.csv             detail / watchlist /
                                                              portfolio / news /
                                                              alerts / research
                                                            + TradingView widgets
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
                   news: providers (google_news/yfinance/gdelt/bse_corporate),
                   bse_corporate scraper, fetch_news
  db/              Supabase client + CSV->Supabase sync
  tests/           pytest suite (network mocked)
frontend/          Next.js App Router + Tailwind + shadcn/ui + Recharts
  app/             pages (below) + api/research + api/symbols
  components/      shell (nav rail, top bar, index strip, symbol search),
                   boards (stock/news/watchlist/portfolio/alert/research),
                   trading-view widgets, ui primitives
  lib/             csv-store reader, market aggregations, alerts + portfolio
                   math, TradingView helpers, localStorage hooks, formatters
supabase/          SQL migrations + setup guide (apply manually)
docs/              design specs
data/              gitignored local CSV store (stocks.csv, prices/, news/)
```

## Frontend (Market Intelligence)

`frontend/` is a Next.js 16 App Router project that reads `data/` on the
server and renders the intelligence layer. No database, no backend API process.

| Route | What it does |
|---|---|
| `/` | Market overview: session tiles, advance/decline breadth, sector heat, top gainers/losers, volume spikes, newest disclosures, index tape, events calendar. |
| `/stocks` | Stock directory: search, sector chips, sortable quotes table with sparklines and spike flags, biggest movers / most-traded panels, plus a link to TradingView's own screener. |
| `/stocks/[symbol]` | Detail page: snapshot tiles, TradingView symbol strip + advanced chart (Recharts fallback), per-symbol disclosures, sector peers, news timeline, technical gauge, alert shortcuts. |
| `/watchlist` | Multiple watchlists with news counts, alert links, seed-from-gainers, export. |
| `/portfolio` | Holdings book with last-close valuation, overall/day P&L, weight and sector-exposure bars. |
| `/news` | News dashboard: day-grouped feed filtered by text, symbol, source, mapping method and relevance, with paging. |
| `/alerts` | Alert creation and status board: rule form, bulk add, evaluated triggered/watching/needs-data states, CSV export. |
| `/research` | AI research chat grounded in the CSV snapshot, with citation chips and a local-digest fallback. |
| `/status` | Data-store diagnostics: coverage, session spread, source mix, job history, and what to run to fix gaps. |
| `/api/research` | Server route that builds grounding, calls the LLM when configured, returns `{mode, reply, citations}`. |
| `/api/symbols` | Symbol lookup used by the nav search. |
| `/api/status` | Freshness report for the top-bar chip (the shell reads no data itself). |

**Positioning vs. TradingView.** Charts, technical ratings, symbol pages and
market watch are TradingView's own embeddable widgets (`NSE:` prefixed), and
every stock page deep-links into the user's TradingView layout. Market
Intelligence contributes what TradingView does not do for Indian
disclosures here: the stock master, the news/filings corpus, the mapping of a
story to its symbols, alert rules evaluated against that corpus, the portfolio
book, and a research assistant grounded in the local data.

**Where state lives.** Prices, news and the stock master come from the server
(CSVs). Watchlists, portfolio holdings, alert rules and the research thread are
stored in the browser under `mi.*.v1` localStorage keys — no accounts yet, so
the data stays on the device until the Supabase phase replaces it.

**Alerts are evaluated, not delivered.** Rules are scored against the current
snapshot at page render, so the status board is honest about what is triggered
and what lacks price data. Email/Telegram/webhook delivery is disabled in the
UI until the Phase 3 worker exists.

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

#### BSE corporate announcements (optional extra)

The per-stock sources above only see what a search engine happened to index.
BSE's disclosure grid is the primary record: every board meeting, result, order,
pledge, and resignation appears there, so one pull covers *every* update for
every stock rather than one query per ticker.

```bash
cd backend
pip install -e ".[news]" && scrapling install   # headless Chromium transport

# One market-wide pull, keep the disclosures that map to our stock list
python -m jobs.update_news --sources bse_corporate --market-limit 300

# Combined pass: filings for everything + press coverage per ticker
python -m jobs.update_news --sources bse_corporate,google_news,yfinance
```

Row fields (BSE code, company, description, category, dissemination date, PDF
link) are matched by header label and by an alias table, so BSE renaming a
column doesn't break the job. Disclosure timestamps are read as IST and stored
in UTC. A disclosure is linked with `mapping_method=exchange_filing` because the
exchange itself named the company; filings for companies outside the stock list
are dropped and counted as `unmapped`.

> **Needs a non-datacenter IP.** `bseindia.com` sits behind Akamai and answers
> `403 Access Denied` to cloud/datacenter exit IPs before any page renders — a
> stealth browser doesn't change that, it is the source IP's reputation. Run the
> job from a residential connection (an India-based one is closest to the
> content), and expect a clear `market:bse_corporate` entry in the job's failure
> list when the IP is blocked. The rest of the sources still run normally, and
> `BSE_ANNOUNCEMENTS_URL`/`BSE_FETCH_TIMEOUT_MS` can be overridden in `.env`.

### 3. Frontend

```bash
cd frontend
npm install
npm run dev
```

That's it — the app reads `data/` directly, no env vars or database needed.
If the CSVs are missing or live elsewhere, pages show setup guidance (see
`frontend/.env.example` for `MARKETPULSE_DATA_DIR`).

Optional: copy `frontend/.env.example` to `frontend/.env.local` and set
`LLM_API_KEY`/`LLM_MODEL` (plus `LLM_BASE_URL` for a non-OpenAI endpoint) to
turn the `/research` chat from a local digest into an LLM answer. The route
still only sends data pulled from the CSVs and returns citations.

Quality gates used by CI:

```bash
cd frontend
npm run lint      # eslint (flat config, eslint-config-next)
npx tsc --noEmit  # types
npm run build     # next build with cacheComponents + partial prerender
```

### 4. Keeping the store fresh

Every fetch job ends by rewriting `data/status.json`, so freshness is a fact the
app can show rather than guess:

```bash
cd backend && source .venv/bin/activate
python -m jobs.update_market_data --fail-on-error       # all 200 active symbols
python -m jobs.update_market_data --symbols RELIANCE,TCS # targeted retry
python -m jobs.update_news --fail-on-error
python -m jobs.update_status --check --min-coverage 95 --max-news-age-hours 84
```

`--fail-on-error` exits 1 when any symbol or provider call failed, and
`update_status --check` exits 1 when the store itself is unhealthy — that is what
`.github/workflows/data-refresh.yml` runs on a schedule (16:15 and 09:15 IST,
Mon–Fri). It uploads the CSV store as an artifact; the optional
`data-snapshot` branch push is off unless you run the workflow manually with
`push_data` checked.

### Later: Supabase

When you're ready to move off CSVs: apply `supabase/migrations/001–003` in
the SQL editor, fill `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` in
`backend/.env`, and rerun the pipeline with `--sync`
(details in [`supabase/README.md`](supabase/README.md)).

## Configuration & secrets

- `.env.example` documents every variable; copy to `.env` (gitignored).
- `frontend/.env.example` covers the frontend only (`MARKETPULSE_DATA_DIR`,
  `LLM_*` for `/research`); copy it to `frontend/.env.local`.
- `SUPABASE_SERVICE_ROLE_KEY` stays server-side only (backend `.env`, GitHub
  Actions secrets). Never prefix it with `NEXT_PUBLIC_`.
- `LLM_API_KEY` is read inside server code only (the `/api/research` route and
  the backend jobs). It must never appear in a `NEXT_PUBLIC_*` variable.
- Scheduled-job credentials belong in GitHub Actions Secrets.

## CI

`.github/workflows/ci.yml` runs on pushes/PRs: backend (`ruff` + mocked
`pytest`) and frontend (`eslint` + `next build`). No secrets required.

`.github/workflows/data-refresh.yml` runs the pipeline on market days and gates
on the freshness report. It needs no secrets for the keyless sources; `bse_corporate`
is excluded because GitHub's datacenter IPs are blocked by Akamai (that source
belongs on the India-based worker in Phase 3).

## Roadmap

| Phase | Deliverable | Status |
|---|---|---|
| 1 | Repo, pipeline foundation, CSV-first app shell | ✅ this release |
| 2 | Scheduled OHLCV refresh (GitHub Actions), freshness checks | ✅ `data-refresh.yml` + `status.json` + `/status` |
| 3 | News ingestion worker (Oracle Cloud) + checkpoints, alert delivery | 🚧 ingestion runs via `jobs.update_news`; scheduler, checkpoints and email/Telegram/webhook delivery next |
| 4 | AI classification/summaries + news UI | 🚧 news dashboard and grounded `/research` chat are live; automated classification next |
| 5 | Digests & notifications | planned (alert rules and statuses exist in the browser) |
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
