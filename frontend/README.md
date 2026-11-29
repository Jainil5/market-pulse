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
```

## Structure

```
app/
  layout.tsx           dark TradingView theme + AppShell
  globals.css          palette tokens (#131722 / #1e222d / #2962ff / #26a69a / #ef5350)
                       and .panel / .mi-table / .mi-label utilities
  page.tsx             market overview (breadth, sector heat, movers, news, tape)
  chart/               in-house chart workspace (?symbol=&compare= deep links)
  stocks/              directory board + [symbol] detail page
  watchlist/           browser-local watchlists
  portfolio/           holdings book, P&L, allocation
  news/                news dashboard with text/symbol/source/relevance/event filters
  alerts/              alert creation + evaluated status board + cloud sync panel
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
  candle-chart.tsx     lightweight-charts renderer: price series + studies,
                       volume/RSI/MACD panes, compare lines, crosshair legend
  chart-workspace.tsx  symbol rail, toolbar, ranges, saved layouts (export/import)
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
                       signals
  market.ts            pure aggregations: sector stats, breadth, spikes, digest
  chart.ts             chart state model: types, session-based ranges, study
                       labels, symbol-token validation, settings/layout
                       normalisation, pane-height math
  indicators.ts        SMA/EMA (SMA-seeded)/RSI (Wilder)/MACD 12·26·9/
                       Bollinger 20·2 — index-aligned, null warm-ups, pure
  alerts.ts            rule model + evaluateAlerts() against the snapshot,
                       including results_beat/results_miss vs estimates
                       (mirrored in backend/services/alerts for delivery)
  freshness.ts         price/news/coverage/fundamentals/event-read levels for the
                       status chip and /status verdict
  research.ts          the gate checklist, verdict state machine (never_ran /
                       no_data / not_validated / validated / validated_stale) and
                       number formatting for /predictions — pure, takes `now`
  supabase.ts          optional client — returns null when env is unset
  portfolio.ts         position valuation helpers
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
  holdings, alert rules, chart settings, saved chart layouts and the research
  thread use the `mi.*.v1` keys in
  `lib/storage.ts`. Alert rules are the exception that proves the rule — they
  also export as `data/alerts/rules.json` (and sync to `alert_rules` when
  `NEXT_PUBLIC_SUPABASE_*` is set) so the backend worker can email fires.
- **No new server-side clock work.** Anything time-relative (freshness ages,
  "x min ago") is computed in a client component from ISO strings.
