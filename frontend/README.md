# Market Intelligence — frontend

Next.js 16 (App Router, Turbopack) UI for the Market Intelligence pipeline.
It reads the CSV store in `../data` on the server, charts those rows with its own
`lightweight-charts` engine, and layers NSE intelligence on top. TradingView
widgets stay for live ticks, intraday bars and drawing tools. See the
[repo README](../README.md) for the pipeline and roadmap.

## Run it

```bash
npm install
npm run dev        # http://localhost:3000
```

No env vars are required: `lib/csv-store.ts` defaults `MARKETPULSE_DATA_DIR`
to `../data`. If the CSVs are missing, pages render the setup notice instead of
crashing. Optional settings live in `.env.example` → copy to `.env.local`.

Build and check:

```bash
npm run lint
npx tsc --noEmit
npm run build && npm start
npm run check:indicators   # studies vs textbook recomputation (105 comparisons)
npm run check:screener     # screener columns, filter semantics, bar aggregation
npm run check:profile      # volume-profile bins, value area, HVN/LVN, overhead/support
npm run check:alerts       # 21 condition kinds, all/any truth table, cross semantics
npm run check:portfolio    # P&L series, volatility, drawdown, VaR, contributors, r
```

The five checkers import the app's own `lib/` modules (via `scripts/alias-loader.mjs`)
and recompute every number a second way — from hand-worked fixtures whose answer is
written into the script, then again from `../data/prices/*.csv` when the store is
present, so they can run without a data checkout and still prove the arithmetic.

## Structure

```
app/
  layout.tsx           dark TradingView theme + AppShell
  globals.css          palette tokens (#131722 / #1e222d / #2962ff / #26a69a / #ef5350)
                       and .panel / .mi-table / .mi-label utilities
  page.tsx             market overview (breadth, sector heat, movers, news, tape)
  chart/               in-house chart workspace (?symbol=&compare= deep links,
                        21 studies, 1D/1W/1M/3M bars, multi-timeframe read,
                        volume profile with POC/VAH/VAL price lines)
  stocks/              directory board + [symbol] detail page
  screener/            condition builder over every stored symbol (deep links:
                        ?sector=&sort=&dir=, CSV export, saved screens)
  watchlist/           browser-local watchlists
  portfolio/           holdings book, P&L, allocation, sector exposure + risk
                        analytics (value line, vol, Sharpe, drawdown, VaR, r grid)
  news/                news dashboard with text/symbol/source/relevance/event filters
  alerts/              multi-condition rule builder + per-condition status board +
                        cloud sync panel (worker-supported vs browser-only kinds)
  research/            AI research chat
  predictions/         walk-forward verdict, model registry, folds, reliability
                       bars and published signals (?horizon=&model= deep links)
  api/research/        grounding + LLM call + local digest fallback
  api/symbols/         symbol lookup for the nav search
  api/status/          freshness payload for the top-bar chip
  api/candles/         batch OHLCV for the chart (validated tokens, no-store)
  status/              data-store diagnostics page (incl. the research verdict)
components/
  shell/               nav rail, top bar, index strip, symbol search
  candle-chart.tsx     lightweight-charts renderer: price series + studies from
                       lib/studies.ts, stacked panes, marks/zero lines, caller-supplied
                       labelled price lines (profile POC/VAH/VAL), compare lines,
                       crosshair legend, resampled bars + caption
  chart-workspace.tsx  symbol rail, toolbar, ranges, timeframe switch, indicator
                       picker (search/categories/presets), saved layouts
  timeframe-readout.tsx  daily/weekly/monthly/quarterly table with the indicator
                       votes behind each read, expandable per timeframe
  screener-board.tsx   conditions editor, sector chips, presets, sortable board,
                       selection → chart/watchlist, CSV export, saved screens
  volume-profile.tsx   SVG distribution of the visible window: bucket rows, POC /
                       VAH / VAL summary, HVN-LVN and gap counts, overhead vs support
                       read, bin and value-area controls (pure view, no fetching)
  portfolio-analytics.tsx risk panel over /api/candles: window switch, indexed value
                       line, vol/Sharpe/drawdown/VaR tiles, P&L contribution bars and
                       the correlation grid, with gaps named instead of guessed
  trading-view.tsx     embed-widget wrappers (chart, gauge, symbol info, tape,
                       events, mini strip) + inline fallbacks
  fundamentals.tsx     valuation panel, estimate-vs-actual earnings history,
                       event chips (data/fundamentals.csv + earnings.csv)
  *-board.tsx          feature boards (stock, news, watchlist, portfolio,
                       alert-center, research-chat, predictions-board),
                       cloud-sync, freshness-bar
  ui/, ui-kit.tsx      shadcn primitives + Panel/StatTile/Sparkline/SymbolChip/Pill
                       building blocks (setup-notice.tsx has SetupNotice/EmptyState)
lib/
  csv-store.ts         mtime-cached CSV reader (the only data access layer) —
                       quotes, candles, news+analyses, fundamentals, earnings,
                       status/freshness, research models/walkforward/calibration/
                       signals, and the one-pass screener rows
  market.ts            pure aggregations: sector stats, breadth, spikes, digest
  chart.ts             chart state model: types, session-based ranges, study
                       labels, symbol-token validation, settings/layout
                       normalisation (per-study record + timeframe, profile on/off,
                       bins and value area), pane-height math, visibleCandles() so
                       the profile is measured on exactly the drawn window
  indicators.ts        SMA/EMA (SMA-seeded)/RSI (Wilder)/MACD 12·26·9/Bollinger,
                       plus ATR, ADX (+DI/-DI), Stochastic, Supertrend, OBV, ROC,
                       MFI, CCI, Williams %R, VWAP, Keltner, Ichimoku,
                       highest/lowest — index-aligned, null warm-ups, pure
  studies.ts           the one study registry: id, label, category, colour, pane
                       or overlay, windowed flag, compute fn, chart marks and the
                       legend readout. The chart, the picker and the presets all
                       read this, so adding an indicator is one entry.
  timeframes.ts        daily→weekly/monthly/quarterly aggregation of the stored
                       sessions and the mechanical multi-timeframe read (per-bar
                       indicator votes, tally, and what could not be computed)
  screener.ts          screener model: 23 fields with their source and note,
                       row builder from price + fundamentals + studies, condition
                       engine that counts unknowns, presets, saved-screen
                       normalisation, CSV writer
  alerts.ts            rule model with per-rule conditions (all/any), evaluateAlerts()
                       against the snapshot and against stored candles: 21 kinds,
                       crosses that only fire on the printing session, needs-data
                       verdicts that name jobs.update_prices, and the worker/browser
                       split (kindMeta.worker) mirrored in backend/services/alerts
  freshness.ts         price/news/coverage/fundamentals/event-read levels for the
                       status chip and /status verdict
  research.ts          the gate checklist, verdict state machine (never_ran /
                       no_data / not_validated / validated / validated_stale) and
                       number formatting for /predictions — pure, takes `now`
  supabase.ts          optional client — returns null when env is unset
  portfolio.ts         position valuation + book totals, then the risk analytics:
                       buildPortfolioSeries (union sessions, carry capped at 3,
                       composition breaks excluded from returns), wealthIndex,
                       portfolioRisk (vol, Sharpe vs a stated rf, max drawdown, 5%
                       historical VaR, best/worst, win rate), holdingContributions,
                       effectivePositions and correlationReport (Pearson on shared
                       sessions only)
  volume-profile.ts    OHLC volume distribution for the visible window: uniform
                       spread of each session's volume across its own high-low range,
                       POC argmax, value area grown contiguously from the POC,
                       HVN/LVN nodes, profileGap() for honest short-history states
  tradingview.ts       NSE: symbol prefixes, deep links, widget script URLs
  storage.ts           localStorage hook (hydrated gate, quota-safe)
  browser-store.ts     cross-page writes (add symbol to watchlist, save holding)
```

## Rules this codebase follows

- **Next 16 `cacheComponents` + `partialPrefetching` are on.** Any route that
  reads the CSVs (which changes outside React's knowledge) sets
  `export const instant = false`, and route handlers `await connection()`.
- **No clock or RNG in server render paths.** No `Date.now()`, no-arg
  `new Date()`, `Math.random()`, `crypto.randomUUID()` while rendering on the
  server. "x minutes ago" and generated ids live in client components
  (`TimeAgo`, `localId`) so SSR/HTML stay deterministic and hydrate cleanly.
- Dates in server-rendered HTML use the ISO-string helpers in `lib/format.ts`
  (`formatDayLabel`, `formatDayShort`) rather than locale formatting, which
  can differ between Node and the browser.
- **Daily charting is ours; TradingView is for what the store can't do.**
  `/chart` and the stock-page panel render `data/prices/*.csv` through
  `/api/candles` with `lightweight-charts` — never a TradingView request. The
  library is DOM-only, so it is imported *inside* `useEffect` and no chart code
  runs during SSR; the server render stays a deterministic shell. Ranges are
  session counts, so nothing reads a clock. Keep the `components/trading-view.tsx`
  widgets (advanced chart, gauge, symbol strip) for live ticks, intraday
  timeframes and drawing tools, and keep the local SVG/Recharts sparkline
  fallbacks so boards still work when s3.tradingview.com is blocked.
- **Chart honesty.** A ticker with no stored history is named in the UI with the
  job that fixes it (`jobs.update_prices` for a known symbol with no rows,
  `jobs.update_market_data` for one outside the stock master), an empty chart
  says so rather than showing a blank frame, compare lines are labelled as
  percent-change-since-first-session rather than a price axis, and saved layouts
  are labelled "this browser only — export to move them".
  Studies are computed client-side from exactly the rows the pipeline wrote.
- **Depth is optional, and says so.** `fundamentals.csv`, `earnings.csv` and
  `news/analyses.csv` may legitimately be absent. Panels render an empty state
  that names the job to run (`jobs.update_fundamentals`, `jobs.classify_news`)
  and a missing number renders as `—`, never `0`; `/status` reports depth as its
  own verdict so a missing snapshot does not mark the price store stale.
- **Predictions are gated, and the gate is visible.** `/predictions` reads
  `data/research/*.csv`, which only `jobs.evaluate_predictions` writes. Nothing on
  the page may call a number a forecast: the seven pre-registered criteria are
  drawn line by line with what each protects against, a spec's signals appear
  only when its verdict is `validated`, and an empty `signals.csv` is described
  as the result it is ("ran, refused") rather than as a missing step. Age
  judgements (`SIGNALS_MAX_AGE_DAYS`) are made in the browser from the ISO date
  in the file, never on the server.
- **User data stays in the browser** until the Supabase phase: watchlists,
  holdings, alert rules, chart settings (including which studies are on and which
  timeframe), saved chart layouts, saved screens and the research thread use the
  `mi.*.v1` keys in
  `lib/storage.ts`. Alert rules are the exception that proves the rule — they
  also export as `data/alerts/rules.json` (and sync to `alert_rules` when
  `NEXT_PUBLIC_SUPABASE_*` is set) so the backend worker can email fires.
- **One registry decides what the chart can draw.** `lib/studies.ts` is the only
  place a study is defined — id, label, category, colour, pane or overlay, whether
  it is window-anchored, its compute function and the legend text. The canvas, the
  indicator picker, the chips and the presets all read it, so a new indicator is
  one entry and cannot appear in one place but not another. Study *math* lives in
  `lib/indicators.ts` and is checked by `npm run check:indicators`; studies are
  computed over the full stored history and then trimmed to the visible window, so
  an SMA 50 on a 1-month chart is the real SMA 50 rather than an empty line
  (`windowed: true`, used by VWAP, is the deliberate exception because its anchor
  *is* the first visible bar).
- **Timeframes are aggregated, not pretended at.** Weekly/monthly/quarterly bars
  come from the stored daily sessions (`lib/timeframes.ts`: open of the first
  session, the extremes inside the bucket, close of the last, volume summed, dated
  by that last session). The pipeline has no intraday rows, so the switch offers no
  1H/15m buttons, the newest bar is labelled as usually still open, and `npm run
  check:screener` asserts the aggregation against an independent group-by.
- **A read is not a forecast.** The multi-timeframe table and its bull/bear tally
  are a mechanical count of what the same indicators the chart draws say, labelled
  "indicator tally, not a forecast", with the votes behind each cell expandable. A
  study with too little history becomes an explicit `unavailable` entry, never a
  neutral vote. Nothing here joins `data/research/signals.csv`: that file is only
  ever written by the walk-forward gate on `/predictions`.
- **The volume profile is an OHLC approximation and says so.** Each session's volume
  is spread evenly across that session's own high-low range
  (`lib/volume-profile.ts`), because the store has daily bars and no tick tape — the
  panel prints that limitation under the chart, POC/VAH/VAL are drawn from the same
  window the candles show (`visibleCandles()` in `lib/chart.ts`), and a window with
  fewer than 5 usable sessions reports `jobs.update_prices` instead of drawing an
  empty histogram. A single day's volume spike is never described as an auction.
- **An alert either measured something or it did not.** `evaluateAlerts()` returns a
  verdict per condition: `triggered`, `watching` with the observed value, or `stale`
  naming the job that would fill the gap. A history shorter than the period is `stale`
  — not "not triggered" — a cross only fires on the session that prints it (and reports
  when the last one was otherwise), a degenerate RSI window is labelled an artifact, and
  the board counts the 12 indicator kinds the browser measures because
  `backend/services/alerts/engine.py` does not evaluate them yet, so an exported rule
  file cannot quietly promise an email that will never arrive.
- **Portfolio risk is like-for-like or it is not printed.** `buildPortfolioSeries()`
  marks each session as priced, carried (max 3 sessions) or absent, and refuses to call
  a session where the priced set changed a return; annualised figures need 20 such
  sessions, Sharpe names its 6.5% risk-free assumption because the store has no rate
  data, correlation is Pearson on the dates both symbols actually traded, an unpriced
  holding is excluded from P&L rather than written off, and the contribution column
  sums to the book's P&L %.
- **The screener counts what it dropped.** A condition on a field a symbol has no
  value for excludes that symbol *and* is reported ("N symbols dropped for having
  no value on a filtered field"), valuation columns state that they come from a
  snapshot (`jobs.update_fundamentals`) rather than point-in-time history, an
  unknown `?sector=` link filters nothing and says so, and every column can be
  clicked through to the chart that shows the same number.
- **No new server-side clock work.** Anything time-relative (freshness ages,
  "x min ago") is computed in a client component from ISO strings.
