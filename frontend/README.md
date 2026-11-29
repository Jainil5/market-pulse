# Market Intelligence — frontend

Next.js 16 (App Router, Turbopack) UI for the Market Intelligence pipeline.
It reads the CSV store in `../data` on the server and layers NSE intelligence
around TradingView's own widgets. See the [repo README](../README.md) for the
pipeline and roadmap.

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
  stocks/              directory board + [symbol] detail page
  watchlist/           browser-local watchlists
  portfolio/           holdings book, P&L, allocation
  news/                news dashboard with text/symbol/source/relevance/event filters
  alerts/              alert creation + evaluated status board + cloud sync panel
  research/            AI research chat
  api/research/        grounding + LLM call + local digest fallback
  api/symbols/         symbol lookup for the nav search
  api/status/          freshness payload for the top-bar chip
  status/              data-store diagnostics page
components/
  shell/               nav rail, top bar, index strip, symbol search
  trading-view.tsx     embed-widget wrappers (chart, gauge, symbol info, tape,
                       events, mini strip) + inline fallbacks
  fundamentals.tsx     valuation panel, estimate-vs-actual earnings history,
                       event chips (data/fundamentals.csv + earnings.csv)
  *-board.tsx          feature boards (stock, news, watchlist, portfolio,
                       alert-center, research-chat), cloud-sync, freshness-bar
  ui/, ui-kit.tsx      shadcn primitives + Panel/StatTile/Sparkline/SymbolChip/Pill
                       building blocks (setup-notice.tsx has SetupNotice/EmptyState)
lib/
  csv-store.ts         mtime-cached CSV reader (the only data access layer) —
                       quotes, candles, news+analyses, fundamentals, earnings,
                       status/freshness
  market.ts            pure aggregations: sector stats, breadth, spikes, digest
  alerts.ts            rule model + evaluateAlerts() against the snapshot,
                       including results_beat/results_miss vs estimates
                       (mirrored in backend/services/alerts for delivery)
  freshness.ts         price/news/coverage/fundamentals/event-read levels for the
                       status chip and /status verdict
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
- **Charts are TradingView's.** Prefer `components/trading-view.tsx` widgets
  with `NSE:` symbols; keep the local SVG/Recharts fallbacks so the page is
  still useful offline or when s3.tradingview.com is blocked.
- **Depth is optional, and says so.** `fundamentals.csv`, `earnings.csv` and
  `news/analyses.csv` may legitimately be absent. Panels render an empty state
  that names the job to run (`jobs.update_fundamentals`, `jobs.classify_news`)
  and a missing number renders as `—`, never `0`; `/status` reports depth as its
  own verdict so a missing snapshot does not mark the price store stale.
- **User data stays in the browser** until the Supabase phase: watchlists,
  holdings, alert rules and the research thread use the `mi.*.v1` keys in
  `lib/storage.ts`. Alert rules are the exception that proves the rule — they
  also export as `data/alerts/rules.json` (and sync to `alert_rules` when
  `NEXT_PUBLIC_SUPABASE_*` is set) so the backend worker can email fires.
- **No new server-side clock work.** Anything time-relative (freshness ages,
  "x min ago") is computed in a client component from ISO strings.
