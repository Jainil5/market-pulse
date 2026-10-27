# Supabase setup

> **Status: deferred.** The app currently runs on the local CSV store in
> `data/` and needs none of this. These migrations are ready for the phase
> where Supabase becomes the store of record (swap `frontend/lib/csv-store.ts`
> for a Supabase query module and run the pipeline with `--sync`).

Supabase is the intended database and auth provider for that phase. The tables
are created manually by applying the SQL migrations below — either paste each
file into the **Supabase SQL editor**, or use the Supabase CLI
(`supabase db push`) if you prefer.

## Apply order

Run the files in `supabase/migrations/` in numeric order:

| File | Creates |
|---|---|
| `001_stocks_ohlcv.sql` | `stocks`, `ohlcv_daily` (public market data) |
| `002_news.sql` | `news_articles`, `news_stock_links`, `news_analyses`, `daily_stock_summaries` |
| `003_user_tables_rls.sql` | `watchlists`, `watchlist_stocks`, `user_preferences`, `notification_jobs` + owner-only RLS |

All files are idempotent (`if not exists` / drop-before-create policies), so
re-running them is safe.

## RLS model

- **Public market data** (`stocks`, `ohlcv_daily`, news, summaries):
  readable by `anon` and `authenticated`. Writes happen **only** from the
  server-side Python pipeline using the service-role key (which bypasses RLS).
- **User data** (`watchlists`, `watchlist_stocks`, `user_preferences`,
  `notification_jobs`): strictly `auth.uid() = user_id`. The frontend can
  manage watchlists and preferences directly; notification jobs are
  read-only for users and written by the worker.

## Secrets

- Frontend uses only `NEXT_PUBLIC_SUPABASE_URL` + anon key.
- `SUPABASE_SERVICE_ROLE_KEY` belongs in `backend/.env` (gitignored) and
  GitHub Actions secrets — never in client code or committed files.

## After applying

Point the pipeline at your project and sync:

```bash
cd backend
cp ../.env.example .env   # fill in SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY
python -m jobs.update_market_data --sync
```
