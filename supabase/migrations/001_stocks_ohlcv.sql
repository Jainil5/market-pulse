-- MarketPulse migration 001: stocks + daily OHLCV
-- Apply in the Supabase SQL editor (or via supabase cli db migrate).
-- Idempotent: safe to re-run.

create table if not exists public.stocks (
  -- stock_id is assigned by the ingestion pipeline and never reassigned,
  -- so it is safe to use as the primary key across syncs.
  stock_id     bigint primary key,
  exchange     text not null,
  symbol       text not null,
  company_name text not null,
  sector       text,
  industry     text,
  yahoo_ticker text,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now(),
  unique (exchange, symbol)
);

create table if not exists public.ohlcv_daily (
  stock_id       bigint not null references public.stocks (stock_id) on delete cascade,
  trading_date   date not null,
  open           numeric not null check (open > 0),
  high           numeric not null check (high > 0),
  low            numeric not null check (low > 0),
  close          numeric not null check (close > 0),
  adjusted_close numeric check (adjusted_close > 0),
  volume         numeric not null default 0 check (volume >= 0),
  source         text not null default 'yfinance',
  updated_at     timestamptz not null default now(),
  primary key (stock_id, trading_date)
);

-- Chart/feed access: latest candles per stock, and "all stocks on date X".
create index if not exists ohlcv_daily_stock_date_idx
  on public.ohlcv_daily (stock_id, trading_date desc);
create index if not exists ohlcv_daily_date_idx
  on public.ohlcv_daily (trading_date desc);

create index if not exists stocks_active_idx on public.stocks (is_active);

-- ---------------------------------------------------------------------------
-- RLS: public market data is world-readable; writes only via the service-role
-- key (server-side pipeline), which bypasses RLS by design.
-- ---------------------------------------------------------------------------
alter table public.stocks enable row level security;
alter table public.ohlcv_daily enable row level security;

grant select on public.stocks, public.ohlcv_daily to anon, authenticated;

drop policy if exists "stocks are public" on public.stocks;
create policy "stocks are public" on public.stocks
  for select to anon, authenticated using (true);

drop policy if exists "ohlcv is public" on public.ohlcv_daily;
create policy "ohlcv is public" on public.ohlcv_daily
  for select to anon, authenticated using (true);
