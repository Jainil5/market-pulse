# Market Intelligence

A news-first stock intelligence app for Indian equities (NSE). The Python
pipeline supplies daily market data and company disclosures; the Next.js app
charts that history with its own `lightweight-charts` engine (candles, bars,
line/area, volume, RSI, MACD, Bollinger, saved layouts) and layers market
breadth, a stock directory, watchlists, a portfolio book, alerts and an AI
research chat around it. TradingView stays in the app for what only it has —
live ticks, intraday bars and drawing tools.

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
  (~49k rows), the current news window, a fundamentals snapshot per symbol
  (`fundamentals.csv`) and its earnings history (`earnings.csv`, ~4.3k
  estimate-vs-actual rows).
- Fundamentals + the earnings calendar from Yahoo (`jobs.update_fundamentals`):
  market cap, P/E (trailing and forward), P/B, ROE, margins, cash vs debt,
  dividend yield, plus last-reported and next-scheduled EPS with consensus — so
  results day can be judged against expectations, not just against the price.
- **Results-day alerts** (`results_beat` / `results_miss`): fire when a reported
  EPS beats or misses consensus by a threshold, deduped once per quarter
  (`rule:results_beat:report_date`) and only inside a 4-day window around the
  report, so an old quarter cannot fire today.
- Keyless **news event classification** (`jobs.classify_news`): 17 event types
  (results, guidance, order win, capex, buyback, M&A, regulatory, …), sentiment
  and a P1–P5 importance rating, from keyword rules by default and from an
  optional OpenAI-compatible model when `NEWS_LLM_API_KEY` is set — each row
  records which method read it and the phrase it matched.
- The pipeline writes its own health report (`data/status.json`): universe
  coverage, last session, symbols behind, rows per news source, fundamentals
  coverage/age, how many stories carry an event read, whether any prediction spec
  cleared the gate (and how old the published signals are), and the last runs of
  every job. The frontend shows it as a freshness chip in the top bar
  and a full `/status` page, and
  `python -m jobs.update_status --check` turns it into a CI/cron gate.
- Next.js 16 frontend in TradingView's dark theme, reading those CSVs
  directly (see [Frontend](#frontend-market-intelligence)):
  - **Own charting** (`/chart`, `lightweight-charts` 5.3) — candles, bars, line
    and area drawn from `data/prices/*.csv` through `/api/candles`, with **21
    studies from one registry** (`lib/studies.ts`): SMA 20/50/200, EMA 20/50,
    Bollinger 20·2, Keltner, Supertrend 10·3, Ichimoku, window-anchored VWAP,
    volume, RSI 14, MACD 12·26·9, Stochastic, ADX 14 (+DI/−DI), MFI, CCI,
    Williams %R, OBV, ROC and ATR — searchable picker with categories, presets
    and removable chips, panes stacked under the price series, crossover/crossunder
    marks, and a logarithmic axis. Bars can be aggregated to **1D/1W/1M/3M** from
    the stored sessions (`lib/timeframes.ts`), with a multi-timeframe read that
    counts what each indicator says per timeframe and shows the votes behind it.
    Up to 12 symbols compared as percent-change lines, crosshair OHLCV readout,
    session-based ranges (1M/3M/6M/1Y/Max), saved layouts (export/import JSON).
    Studies are computed over the full stored history in the browser from the rows
    the pipeline wrote, so a 1-month chart still shows a real SMA 50; the math in
    `lib/indicators.ts` is cross-checked twice — `npm run check:indicators`
    (7 series × 105 comparisons, largest deviation 1.3e-11) and
    `npm run check:screener` for the columns, filter semantics and bar aggregation.
  - **Volume profile** — the `Profile` toggle on `/chart` builds the visible window's
    distribution from each session's own high-low range (an OHLC approximation, and
    the panel says so), in 16/24/36/48 buckets with a 70% or 80% value area. POC,
    VAH and VAL are drawn as price lines on the price pane, and the readout separates
    overhead supply from support around the last close and counts high/low-volume
    nodes and gaps. `npm run check:profile` pins the binning, the value-area growth
    rule and the node labels against hand-computed distributions.
  - **Stock screener** (`/screener`) — up to 8 conditions over 23 fields (price,
    volume ratio, position in the stored range, RSI/ADX/MACD histogram/ROC/ATR%,
    Supertrend and gold-cross flags, plus the fundamentals snapshot), sector chips,
    five presets, 16 sortable columns, saved screens and CSV export, all running in
    the browser on the same rows the chart draws — no API needed. A symbol with no
    value for a filtered field is excluded **and counted** on the board, so a screen
    narrowed by missing data reads as that rather than as a clean result.
  - **TradingView chart widgets** — advanced chart, technical-analysis gauge,
    symbol info, ticker tape, events and mini-symbol strips, all on `NSE:`
    symbols, with a Recharts fallback when the widgets can't load. Kept for live
    ticks, intraday timeframes and drawing tools, which the CSV store does not have.
  - **Stock directory** — searchable board with sector chips, sortable
    quotes table, sparklines, volume-spike flags, movers/most-traded panels.
  - **Stock detail pages** — snapshot tiles, our own chart for the stored
    sessions plus TradingView's advanced chart and live strip,
    fundamentals panel (valuation, quality, cash) with the quarter-by-quarter
    estimate-vs-actual table, disclosures for that symbol, sector peers,
    52-week/volume sheet, and one-click alert shortcuts.
  - **Watchlists** — multiple browser-local lists, seed-from-gainers, news
    counts per symbol, export.
  - **Portfolio dashboard** — holdings book, valuation vs. last close, overall/day
    P&L, allocation and sector-exposure bars, plus **risk analytics** measured over
    stored sessions: an indexed value line, annualised volatility, Sharpe against an
    explicitly stated risk-free assumption, max drawdown with its peak/trough/recovery
    dates, historical 5% session-loss VaR, best/worst sessions, each line's P&L
    contribution (the parts add to the book's P&L %), effective number of lines and a
    pairwise Pearson correlation grid on shared sessions. Sessions where the priced set
    changes are dropped from the return series instead of being faked, and a line with
    no rows in `data/prices` is excluded from P&L rather than written off.
    `npm run check:portfolio` proves the arithmetic on hand-worked books.
  - **Smart alerts** — 21 condition types and multi-condition rules (`all` / `any`),
    each rule showing a verdict per condition rather than one blended label: last-close
    and move rules, news keyword/source, results beat/miss, and indicator conditions
    measured from stored candles — close vs SMA, SMA/EMA crosses, RSI bands, MACD
    crosses, N-session highs/lows, pullback from a peak and ATR-sized moves. A crossing
    condition fires only on the session that prints the cross (it reports when the last
    one happened otherwise), history too short for a period is reported as **needs data
    naming `jobs.update_prices`**, never as "not triggered", and the board states which
    12 kinds the browser measures because `engine.py` does not evaluate them yet.
    `npm run check:alerts` covers the truth table, the cross semantics and the
    indicator values against hand-computed series.
  - **Alert delivery + daily digest** — `jobs.deliver_alerts` sends email for
    rules that newly fired (deduped per session/story) and `jobs.send_digest`
    sends the close-of-day board; both default to an on-disk outbox so they run
    with no credentials. See [Alert delivery](#5-alert-delivery-and-the-daily-digest).
  - **News dashboard** — day-grouped feed with text, symbol, source, mapping
    method, relevance and **event-type** filters; every story shows its event
    pill, sentiment tone and importance, with the matching phrase on hover.
  - **AI research chat** — `/api/research` grounds the question in the CSV
    snapshot — quotes, mapped news, valuation ratios and estimate-vs-actual EPS —
    answers come from an LLM when `LLM_*` is configured, otherwise from a local
    digest, always with citation chips.
  - **Prediction research** — `/predictions` publishes the walk-forward record:
    9 pre-registered specs × 2 horizons (`jobs.evaluate_predictions`), scored on
    17 point-in-time features over an expanding window with purge + embargo
    between train and test. Every row carries rank IC and its t-stat across
    dates, per-date AUC, hit rate and Brier next to the majority-class baseline,
    and a calibration slope from the reliability bins — and a **gate decided
    before the run** has to clear all seven criteria before a spec may write a
    signal. On the current store nothing cleared it (best: 20-session rank IC
    0.0555, t-stat 6.9, but Brier worse than the baseline and a calibration slope
    of 0.29), so `signals.csv` holds a header and no rows. That empty file is the
    finding, and the page says so rather than showing a model that has not earned
    a forecast.
- Supabase migrations for the later database phase are ready in
  `supabase/` (stocks, OHLCV, news, watchlists, notification queue, alert rules
  and a fire log, all with owner-only RLS) — applied whenever you decide to move
  off CSVs. The app uses them only for optional alert sync.

**Next phases** (see [roadmap](#roadmap))

- Scheduled news ingestion worker (Oracle Cloud) with checkpoints and Supabase
  sync for the news CSVs.
- Telegram and webhook transports for alerts (email ships; the worker reports
  the others as not built rather than silently dropping them).
- Intraday alert ticks — delivery today follows the daily close, so minute-level
  triggers still belong in TradingView's own alerts.
- Intraday charts — weekly/monthly/quarterly bars are now aggregated from the
  stored daily sessions, but the store still holds one row per session, so 1H/15m
  and a true session-anchored VWAP wait for a bar-level feed; TradingView's widget
  covers intraday in the meantime.
- Server-side studies and cross-device layouts/screens — indicators are computed in
  the browser and layouts and saved screens live in `localStorage`; exporting/importing
  JSON is the bridge until they move to the database phase.
- News summaries with provenance (the event read ships; per-story abstracts don't).
- Supabase migration from the CSV store (schema + `--sync` already built).
- Probability forecasts — the harness, the gate and the record ship; the
  forecasts themselves stay unpublished until a spec wins out of sample. Adding
  point-in-time fundamentals history and a longer news window are the two
  features most likely to change that verdict.

## Architecture

```
NSE / market data providers (yfinance)
Google News RSS / yfinance / GDELT / BSE disclosures (news)
Yahoo quote summary + earnings calendar (fundamentals)
        |
        v
backend/ (Python jobs)          data/ (CSV store)         frontend/ (Next.js)
fetch -> validate ----------->  stocks.csv                reads CSVs directly
                                prices/{id}_{name}.csv --> overview / stocks /
                                fundamentals.csv            detail / watchlist /
                                earnings.csv                portfolio / news /
                                news/articles.csv           alerts / research /
                                news/analyses.csv           chart (via /api/candles)
                                status.json               + TradingView widgets
                                                          for live ticks & drawings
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
  jobs/            entrypoints (update_market_data, update_fundamentals,
                   update_news, classify_news, update_status,
                   deliver_alerts, send_digest, evaluate_predictions)
  services/        market_data: fetch_stocks, fetch_prices, fetch_fundamentals,
                   validate, status, read (CSV store -> quotes/news/earnings
                   for the jobs)
                   news: providers (google_news/yfinance/gdelt/bse_corporate),
                   bse_corporate scraper, fetch_news, classify (event rules +
                   optional LLM read)
                   alerts: rules, engine, board, templates, delivery, recipients
                   research: dataset (point-in-time panel), models (ridge/logistic),
                   metrics (IC, AUC, Brier, calibration), walkforward (purged folds),
                   evaluate (the gate + signals)
  db/              Supabase client + CSV->Supabase sync
  tests/           pytest suite (network mocked)
frontend/          Next.js App Router + Tailwind + shadcn/ui + Recharts +
                   lightweight-charts
  app/             pages (below) + api/research + api/symbols + api/status +
                   api/candles
  components/      shell (nav rail, top bar, index strip, symbol search),
                   boards (stock/news/watchlist/portfolio/alert/research/
                   predictions),
                   candle-chart.tsx + chart-workspace.tsx (in-house charting),
                   fundamentals panel + earnings history,
                   trading-view widgets, ui primitives
  lib/             csv-store reader (incl. the research CSVs), chart.ts
                   (settings/ranges/layouts), indicators.ts
                   (SMA/EMA/RSI/MACD/Bollinger), market aggregations,
                   alerts + portfolio math, freshness view, research.ts
                   (gate checklist + verdict state machine), TradingView helpers,
                   localStorage hooks, optional Supabase client, formatters
supabase/          SQL migrations + setup guide (apply manually)
docs/              design specs
data/              gitignored local CSV store (stocks.csv, prices/, news/,
                   fundamentals.csv, earnings.csv, status.json,
                   research/{models,walkforward,calibration,signals}.csv)
```

## Frontend (Market Intelligence)

`frontend/` is a Next.js 16 App Router project that reads `data/` on the
server and renders the intelligence layer. No database, no backend API process.

| Route | What it does |
|---|---|
| `/` | Market overview: session tiles, advance/decline breadth, sector heat, top gainers/losers, volume spikes, newest disclosures, index tape, events calendar. |
| `/stocks` | Stock directory: search, sector chips, sortable quotes table with sparklines and spike flags, biggest movers / most-traded panels, plus a link to TradingView's own screener. |
| `/stocks/[symbol]` | Detail page: snapshot tiles, our own chart for the stored sessions, TradingView symbol strip + advanced chart (Recharts fallback), fundamentals panel and estimate-vs-actual earnings history, per-symbol disclosures, sector peers, news timeline, technical gauge, alert shortcuts. |
| `/chart` | In-house chart workspace: symbol rail (up to 12), chart type, session ranges, 21 studies from `lib/studies.ts`, 1D/1W/1M/3M bar aggregation, multi-timeframe read, volume profile with POC/VAH/VAL lines, log axis, compare lines, crosshair readout, saved layouts with export/import. Deep-linkable via `?symbol=&compare=`. |
| `/screener` | Stock screener: up to 8 conditions across 23 price/technical/fundamental fields, sector chips, presets, sortable board, saved screens, CSV export, and a hand-off of any result set to `/chart`. Runs in the browser on the same rows the chart draws. Deep-linkable via `?sector=&sort=&dir=`. |
| `/watchlist` | Multiple watchlists with news counts, alert links, seed-from-gainers, export. |
| `/portfolio` | Holdings book with last-close valuation, overall/day P&L, weight and sector-exposure bars, and risk analytics over stored sessions: indexed value line, volatility, Sharpe (stated rf assumption), max drawdown, 5% VaR, P&L contribution per line and a correlation grid. Windows: 90/180/365/750 sessions. |
| `/news` | News dashboard: day-grouped feed filtered by text, symbol, source, mapping method, relevance and event type, with paging and a classifier read of the corpus (event mix, P4+ stories). |
| `/alerts` | Alert board + creation: 21 condition types with multi-condition `all`/`any` rules and a per-condition verdict, indicator conditions measured from `/api/candles` history, bulk add, triggered/watching/needs-data states, results and upcoming-report sections, rules export for the worker (browser-only kinds are labelled), optional cloud sign-in to sync rules. |
| `/research` | AI research chat grounded in the CSV snapshot, with citation chips and a local-digest fallback. |
| `/predictions` | Prediction research: the gate line by line, the model registry (IC, t-stat, AUC, hit rate and Brier against the majority baseline, calibration slope), per-fold walk-forward detail, reliability bars, and published signals only for specs that cleared the gate. Deep-linkable via `?horizon=&model=`. |
| `/status` | Data-store diagnostics: coverage, session spread, source mix, fundamentals and event-read depth, the prediction-research verdict, job history, and what to run to fix gaps. |
| `/api/research` | Server route that builds grounding, calls the LLM when configured, returns `{mode, reply, citations}`. |
| `/api/symbols` | Symbol lookup used by the nav search. |
| `/api/status` | Freshness report for the top-bar chip (the shell reads no data itself). |
| `/api/candles` | Batch OHLCV for the chart: `?symbols=RELIANCE,TCS&days=1600`, validated ticker tokens, `{ok, series, missing, unknown}` with `no-store` — `missing` is a known symbol with no price rows, `unknown` a ticker outside the stock master. |

**Charting.** `/chart` draws the pipeline's own rows: `lib/csv-store.ts` reads
`data/prices/*.csv`, `/api/candles` returns the full stored history per symbol
once, and `components/candle-chart.tsx` renders it with `lightweight-charts`.
Ranges are counts of sessions (1M = 22, 3M = 66, 6M = 126, 1Y = 250, Max =
everything stored) rather than calendar spans, so switching 1M/3M/6M/1Y never
refetches and the server render never reads a clock. Studies are one registry —
`lib/studies.ts` holds id, label, category, colour, pane-or-overlay, whether the
study is window-anchored, its compute function and its legend readout — and 21
entries read from it: SMA 20/50/200, EMA 20/50, Bollinger 20·2, Keltner,
Supertrend 10·3, Ichimoku, VWAP, volume, RSI 14, MACD 12·26·9, Stochastic, ADX 14
(+DI/−DI), MFI, CCI, Williams %R, OBV, ROC, ATR. The maths lives in
`lib/indicators.ts` (index-aligned, `null` warm-ups, Wilder RSI, SMA-seeded EMA,
signal line on the non-null MACD subsequence) and is cross-checked against a
second implementation written straight from the definitions — `npm run
check:indicators`, 7 series × 105 comparisons, largest deviation 1.3e-11. Studies
are computed over the *full* stored history and then trimmed to the visible
window, so an SMA 50 on a 1-month chart is the real SMA 50; only window-anchored
studies (`windowed: true`, VWAP) compute on what is on screen. Weekly, monthly and
quarterly bars are aggregated from the stored daily sessions by
`lib/timeframes.ts` (open of the first session in the bucket, the extremes inside
it, close of the last, volume summed, dated by that last session) — there is no
intraday data in the store, so no intraday button is offered, and the chart says
"N weekly bars from M sessions" instead. Each pane adds 96px + an 8px separator so
the price pane keeps the height asked for; overlay studies draw on the price pane,
pane studies stack in registry order, and Supertrend splits into a long and a short
line so the regime change is visible. Comparing symbols plots each as a
percent-change line since the first session in view on its own hidden scale, and
the crosshair legend reads the values. Chart settings (type, range, timeframe,
which studies, log) and saved layouts persist in `localStorage`
(`mi.chart.settings.v1`, `mi.chart.layouts.v1`) and export/import as JSON; legacy
seven-boolean study settings migrate into the registry silently. The library is
imported inside an effect, so it never runs during SSR.

**A chart read is not a prediction.** The multi-timeframe table under the chart
counts, per timeframe, what price-vs-averages, RSI, MACD, Stochastic, ADX,
Supertrend and 12-bar OBV say, and labels the result "indicator tally, not a
forecast" with each cell's vote expandable. A study with too little history at that
granularity is listed as unavailable rather than cast as a neutral vote, and none
of it is written to `data/research/signals.csv` — that file only ever comes from
the walk-forward gate on `/predictions`.

**Screener.** `/screener` screens the store rather than a data feed. The server
builds one row per symbol with price history (`getScreenerRows()` in
`lib/csv-store.ts` reads the stock master, every `data/prices/*.csv` and
`data/fundamentals.csv` in one mtime-cached pass); `lib/screener.ts` turns each
into 23 fields — last close, session change, volume, volume-vs-20-session-average,
position in the stored range, RSI 14, ADX 14, MACD histogram, ROC 20, ATR%, the
Supertrend and gold-cross flags, plus the fundamentals snapshot — each carrying the
note the UI shows for where its number came from. Conditions, sorting, saved screens
and the CSV export run in the browser, so the board needs no API and works offline.
The semantics are the honest ones: a condition on a field a symbol has no value for
excludes that symbol **and is counted**, so the board says "N symbols dropped for
having no value on a filtered field" instead of quietly shrinking; rows with no value
for the sort column always land last in either direction; fundamentals are labelled
a snapshot (never point-in-time) and therefore excluded from anything backtestable;
an unknown `?sector=` link filters nothing and says so. `npm run check:screener`
asserts all of it — 1,878 recomputations and semantics checks against the current
store.

**Positioning vs. TradingView.** Charting is now ours: every candle, study and
comparison on `/chart` and on the stock pages comes from our own CSV store, so
the app's central view no longer depends on an embed. TradingView keeps the
pieces we cannot serve from daily CSVs — live ticks, intraday timeframes, its
indicator library and drawing tools — so its advanced chart, technical gauge,
symbol strip and deep links stay on the stock pages as the optional "deeper"
view. Market Intelligence contributes what TradingView does not do for Indian
disclosures here: the stock master, the news/filings corpus, the mapping of a
story to its symbols, the event read over that corpus, estimate-vs-actual EPS for
results day, alert rules evaluated against all of it, the portfolio book, and a
research assistant grounded in the local data.

**Where state lives.** Prices, news and the stock master come from the server
(CSVs). Watchlists, portfolio holdings, alert rules, chart settings (which of the
21 studies are on, which timeframe is drawn), saved chart layouts, saved screens
and the research thread are stored in the browser under `mi.*.v1`
localStorage keys — chart layouts export/import as JSON so they can move between
devices. Alert rules are the one piece that can also live in Supabase: apply
migration 004, set the two
`NEXT_PUBLIC_SUPABASE_*` vars, and `/alerts` offers magic-link sign-in plus
push/pull so the worker sees the same rules from any device.

**Alerts are evaluated in the browser and delivered by the worker.** The board
scores rules against the latest snapshot at render, so it is honest about what is
triggered and what lacks price data — without a server round-trip. Email does not
depend on the tab staying open: `jobs.deliver_alerts` mirrors the same rule
semantics in Python, dedupes on an idempotency key, and sends what newly fired.
Telegram and webhook are offered in the worker's config but report themselves as
unimplemented until they exist.

**Nothing on `/predictions` is a forecast until the gate says so.** The
walk-forward job always writes four files — `models.csv` (one row per spec and
horizon, with the verdict and every criterion it missed), `walkforward.csv`
(the same score per fold, so one lucky window is visible), `calibration.csv`
(the reliability bins behind the bars) and `signals.csv`. The last is written
**only** for specs that cleared all seven pre-registered thresholds in
`backend/config.py`, so an empty `signals.csv` means "ran, refused", which the
UI states in those words. Training rows are dropped by date, each fold skips
`horizon + embargo` sessions before scoring, `fundamentals.csv` and the news
corpus are excluded as features (a snapshot and a 30-day window respectively —
both would be look-ahead), and the thresholds were fixed before the first run
and are published with every verdict.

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
npm run lint         # eslint (flat config, eslint-config-next)
npx tsc --noEmit     # types
npm run build        # next build with cacheComponents + partial prerender
npm run check:indicators  # every study vs a textbook recomputation (no test runner)
npm run check:screener    # screener columns, filter semantics, bar aggregation
npm run check:profile     # volume-profile binning, value area, HVN/LVN, overhead/support
npm run check:alerts      # condition truth tables, cross semantics, indicator verdicts
npm run check:portfolio   # P&L series, volatility, drawdown, VaR, contributions, r
```

The five checkers are plain node scripts (`frontend/scripts/`) that import the app's
own TypeScript through `--experimental-strip-types`, so the analysis maths is verified
even though the frontend has no test runner. Every assertion is pinned to an answer
worked out by hand in the script, and each checker additionally runs against the CSV
store when it is present (and says so when it is not).

### 4. Keeping the store fresh

Every fetch job ends by rewriting `data/status.json`, so freshness is a fact the
app can show rather than guess:

```bash
cd backend && source .venv/bin/activate
python -m jobs.update_market_data --fail-on-error       # all 200 active symbols
python -m jobs.update_market_data --symbols RELIANCE,TCS # targeted retry
python -m jobs.update_news --fail-on-error
python -m jobs.update_fundamentals --fail-on-error       # valuation + earnings
python -m jobs.classify_news                            # event reads
python -m jobs.evaluate_predictions                     # walk-forward verdicts
python -m jobs.update_status --check --min-coverage 95 --max-news-age-hours 84 \
    --min-fundamentals-coverage 50 --max-fundamentals-age-days 21 \
    --max-signals-age-days 7
```

#### Fundamentals and event reads

```bash
cd backend && source .venv/bin/activate

# First 10 symbols only, and a targeted retry
python -m jobs.update_fundamentals --limit 10
python -m jobs.update_fundamentals --symbols RELIANCE,HDFCBANK

# Classify the whole store, keyword rules only (no LLM call)
python -m jobs.classify_news --force --no-llm

# Newest 50 stories, one model request per 25 (needs NEWS_LLM_API_KEY)
python -m jobs.classify_news --limit 50 --batch-size 25
```

`update_fundamentals` pulls Yahoo's quote summary and earnings calendar per
symbol into `data/fundamentals.csv` (one row per symbol, `fetched_at` dates the
snapshot) and `data/earnings.csv` (one row per quarter: `report_date`,
`eps_estimate`, `eps_actual`, `surprise_pct`). Reruns merge rather than
duplicate, so a partial failure keeps what already worked. A full 200-symbol
sweep takes ~2.5 minutes at the default 0.35s request interval.

`classify_news` writes `data/news/analyses.csv` — one row per `canonical_hash`
with `event_type`, `sentiment`, `importance` (1–5), `confidence`, `method`
(`rules` or `llm`), `model` and the `rationale` phrase that matched. It is
incremental (only stories it has not read), prunes rows for stories that left
the feed, and falls back to keyword rules per story if the model call fails or
returns something unparseable. With no `NEWS_LLM_API_KEY` it never makes a
network call.

`--fail-on-error` exits 1 when any symbol or provider call failed, and
`update_status --check` exits 1 when the store itself is unhealthy — that is what
`.github/workflows/data-refresh.yml` runs on a schedule (16:15 and 09:15 IST,
Mon–Fri). The fundamentals sweep there runs weekly (post-close Monday) unless you
dispatch it with `refresh_fundamentals`, and the depth gates only apply once a
snapshot exists. It uploads the CSV store as an artifact; the optional
`data-snapshot` branch push is off unless you run the workflow manually with
`push_data` checked.

### 5. Alert delivery and the daily digest

The browser board is live but forgetful: it cannot remember that it already told
you about a fire, and it stops working when the tab closes. The worker adds the
memory and the inbox.

```bash
cd backend && source .venv/bin/activate

# 1. on /alerts press "rules for worker" and save it as data/alerts/rules.json
# 2. see what would go out
python -m jobs.deliver_alerts --dry-run

# 3. deliver — the default transport writes data/alerts/outbox/
python -m jobs.deliver_alerts --to you@example.com
python -m jobs.send_digest    --to you@example.com   # close-of-day board

# with Supabase applied: rules from alert_rules, one email per owner, queue rows
python -m jobs.deliver_alerts --from-db --queue
python -m jobs.send_digest    --from-db
```

What decides whether a message goes out:

- **One idempotency key per fire** — `rule:kind:session_date` for price/change/
  volume rules, `rule:kind:story_hash` for news rules and `rule:kind:report_date`
  for results rules (one email per quarter, not one per session), recorded in
  `data/alerts/delivered.json`. Re-running the job is silent; a new session, or a
  genuinely new story, fires again. A failed send is *not* recorded, so the next
  run retries it.
- **Transports**: `ALERT_TRANSPORT=outbox` (default) needs no credentials and
  writes the rendered text plus HTML pair to `data/alerts/outbox/`, which is how
  the whole path stays testable. `smtp` and `resend` deliver for real;
  `telegram` and `webhook` return an explicit "not implemented" error instead of
  pretending to send.
- **Honest states**: a symbol with no rows in `data/prices/` counts as "needs
  data", never as a passed alert, a results rule with no `data/earnings.csv` row
  (or no estimate to compare against) reads as "needs data" too, and a report
  older than the 4-day window reads as "watching" rather than firing — each email
  carries the counts (`3 watching, 1 need data`) so a quiet run looks quiet.
- **Cron flags**: `--channels email`, `--session YYYY-MM-DD`, `--dry-run`,
  `--force`, `--fail-on-error`.

The digest is the retention half of this: breadth, top movers, volume spikes, the
results that landed in the last 4 days with EPS vs consensus, the next names on
the earnings calendar, and the symbols your rules/watchlist cover — sent once per
session (`digest:<owner>:<session>` dedupe key).

`data-refresh.yml` runs both jobs after a healthy refresh once the delivery
secrets exist; with none set the steps skip and the run stays data-only.

### 6. Prediction research (walk-forward + calibration)

Every number on `/predictions` comes from one job. It reads the store as it is,
scores the nine pre-registered specs at each horizon and writes the evidence —
it never edits its own thresholds.

```bash
cd backend && source .venv/bin/activate

python -m jobs.evaluate_predictions              # horizons 5 + 20, 4 purged folds
python -m jobs.evaluate_predictions --horizons 20 --folds 6 --json
python -m jobs.update_status                     # put the verdict in status.json
```

What it does, in order:

- **Panel** — `data/prices/*.csv` becomes 17 point-in-time features per
  (symbol, session): returns at 1/5/20/60 sessions, sector-relative momentum,
  gaps, realised vol and a vol-regime flag, distance to SMA 20/50, 60-session
  range position, RSI 14, MACD histogram, a volume z-score, and earnings
  features that only turn on the session *after* `report_date`.
- **Labels** — `fwd_ret_{h}` and `up_{h}` from the close `h` sessions later.
  Rows whose outcome is still unknown are never used as labels or as signals.
- **Folds** — expanding window, `RESEARCH_FOLDS` test blocks, each purged by
  `horizon + RESEARCH_EMBARGO_SESSIONS` so no labelled outcome inside a test
  window was ever in its training set.
- **Models** — closed-form ridge and IRLS logistic in numpy (no sklearn),
  deterministic from the same rows, so a rerun reproduces the verdict exactly.
- **Metrics** — Spearman rank IC per date then averaged with a t-stat across
  dates, per-date Mann-Whitney AUC, hit rate and Brier against the majority
  class, and a within-fold calibration slope.
- **The gate** — folds ≥ 3, mean IC ≥ 0.03, IC t-stat ≥ 2.5, hit-rate edge ≥ 2%
  over the majority baseline, Brier ≤ 0.98 × baseline, calibration slope inside
  0.6–1.4. Every failure is written out in words.

Nothing needs a network or a key, and the run takes ~15s over 200 symbols and a
year of sessions.

### Later: Supabase

When you're ready to move off CSVs: apply `supabase/migrations/001–004` in
the SQL editor, fill `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` in
`backend/.env`, and rerun the pipeline with `--sync`
(details in [`supabase/README.md`](supabase/README.md)). Migration 004
(`alert_rules`, `alert_fires`, an email column on `user_preferences`) is the one
the delivery worker and `/alerts` cloud sync use — the rest stay optional.

## Configuration & secrets

- `.env.example` documents every variable; copy to `.env` (gitignored).
- `frontend/.env.example` covers the frontend only (`MARKETPULSE_DATA_DIR`,
  `LLM_*` for `/research`); copy it to `frontend/.env.local`.
- Fundamentals are keyless (Yahoo via `yfinance`) and throttled — tune with
  `FUNDAMENTALS_REQUEST_INTERVAL` and decide when the store is too old with
  `FUNDAMENTALS_MAX_AGE_DAYS`.
- `NEWS_LLM_*` is optional and backend-only: `classify_news` runs entirely on
  keyword rules when `NEWS_LLM_API_KEY` is unset, and falls back per story when a
  model call fails. An OpenAI-compatible endpoint is assumed; the key never
  reaches the frontend.
- `SUPABASE_SERVICE_ROLE_KEY` stays server-side only (backend `.env`, GitHub
  Actions secrets). Never prefix it with `NEXT_PUBLIC_`.
- `LLM_API_KEY` is read inside server code only (the `/api/research` route and
  the backend jobs). It must never appear in a `NEXT_PUBLIC_*` variable.
- Prediction research is tunable but not movable after the fact:
  `PREDICTION_HORIZONS`, `RESEARCH_FOLDS`, `RESEARCH_EMBARGO_SESSIONS`,
  `RESEARCH_MIN_TRAIN_SESSIONS`, `RESEARCH_MIN_TEST_ROWS` set the experiment, and
  the seven `GATE_*` thresholds plus `SIGNALS_MAX_AGE_DAYS` set the bar. Change a
  threshold and the verdict changes with it — which is why they ship with the
  numbers, in `models.csv` and on `/predictions`.
- Alert delivery credentials (`SMTP_*`, `RESEND_API_KEY`, `ALERT_FROM_EMAIL`) are
  backend-only too — the frontend never sends email, it only writes rules the
  worker reads.
- Scheduled-job credentials belong in GitHub Actions Secrets.

## CI

`.github/workflows/ci.yml` runs on pushes/PRs: backend (`ruff` + mocked
`pytest`) and frontend (`eslint` + `next build`). No secrets required.

`.github/workflows/data-refresh.yml` runs the pipeline on market days, gates on
the freshness report, then runs `jobs.deliver_alerts` and (on the post-close run)
`jobs.send_digest`. Between the news pass and the gate it runs `jobs.classify_news`
and `jobs.evaluate_predictions` every time (the second is local and keyless: it
re-scores the nine specs and rewrites `data/research/`), and
`jobs.update_fundamentals` once a week (or when dispatched with
`refresh_fundamentals`). The freshness gate adds `--max-signals-age-days 7` only
when a walk-forward run already exists, so a store that stops at prices and news
still passes. It needs no secrets for the keyless sources, the fundamentals sweep,
the keyword classifier or the default outbox transport;
SMTP/Resend/Supabase/`NEWS_LLM_*` keys only change *where* the messages land and
*how* the stories get read. `bse_corporate` is excluded because GitHub's
datacenter IPs are blocked by Akamai (that source belongs on the India-based
worker in Phase 3).

## Roadmap

| Phase | Deliverable | Status |
|---|---|---|
| 1 | Repo, pipeline foundation, CSV-first app shell | ✅ this release |
| 2 | Scheduled OHLCV refresh (GitHub Actions), freshness checks | ✅ `data-refresh.yml` + `status.json` + `/status` |
| 3 | News ingestion worker (Oracle Cloud) + checkpoints, alert delivery | 🚧 delivery is live (`jobs.deliver_alerts`, deduped, outbox/SMTP/Resend); the always-on scheduler and Telegram/webhook transports are next |
| 4 | AI classification/summaries + news UI | 🚧 event classification is live (`jobs.classify_news`: 17 event types, sentiment, P1–P5, rules by default / LLM when configured) plus the news UI and grounded `/research` chat; per-story summaries next |
| 5 | Digests & notifications | ✅ `jobs.send_digest` — per-session board to email, deduped per owner |
| 6 | Move store of record from CSVs to Supabase (migrations + sync ready) | planned |
| 7 | Prediction research (walk-forward eval, calibration) | ✅ `jobs.evaluate_predictions` + `/predictions`: 9 pre-registered specs × 2 horizons, purged/embargoed expanding-window folds, rank IC + t-stat, per-date AUC, Brier and calibration slope against a majority-class baseline, and a 7-criterion gate fixed in config before the run. On the current store **no spec cleared it**, so `signals.csv` is deliberately empty — the forecasts stay unpublished |
| 8 | Own charting layer — `lightweight-charts` candlesticks from the CSV store, saved layouts, multi-pane indicators | ✅ `/chart` + `/api/candles`: candles/bars/line/area, browser-saved layouts with export/import (drawings stay TradingView's) |
| 9 | TradingView-style analysis on the data we actually have | ✅ shipped: **21-study registry** (`lib/studies.ts`) with a searchable picker, presets and removable chips; **1D/1W/1M/3M** bar aggregation with a multi-timeframe read; **`/screener`** with 23 fields × 8 conditions, saved screens and CSV export; indicator and aggregation maths covered by `npm run check:indicators` and `npm run check:screener` |
| 10 | Smart alerts (multi-condition, indicator-crossing), portfolio analytics (P&L series, drawdown, Sharpe, correlation, contributors), volume profile (VPOC/VAH/VAL) | ✅ this release: **21 alert condition types** with `all`/`any` matching and per-condition verdicts (12 measured in the browser from `/api/candles`, labelled as such); **portfolio risk analytics** — indexed value line, annualised volatility, Sharpe against a stated 6.5% rf assumption, max drawdown with dates, historical 5% VaR, per-line P&L contribution and a Pearson correlation grid; **volume profile** on the chart with POC/VAH/VAL price lines. All three computed from the stored OHLCV, no new endpoint; `npm run check:profile` (829), `check:alerts` (340) and `check:portfolio` (349) pin the maths |
| 11 | Backtesting on the Phase 7 discipline, a deterministic local "chart read" for AI chart analysis, an assistant grounded in screener/chart/portfolio context | planned — a backtest must not be published as an edge until the gate on `/predictions` clears it |
| 12 | Options analytics, footprint charts, market replay | waiting on data — the store has no options chain, no intraday bars and no tick tape, so these ship as UI + math with empty states that name the endpoint the backend still has to provide |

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
