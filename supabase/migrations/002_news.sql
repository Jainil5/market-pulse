-- MarketPulse migration 002: news ingestion + AI analysis + daily summaries
-- Depends on 001_stocks_ohlcv.sql. Idempotent: safe to re-run.

-- ---------------------------------------------------------------------------
-- Raw normalized articles (one row per deduplicated story)
-- ---------------------------------------------------------------------------
create table if not exists public.news_articles (
  id                 uuid primary key default gen_random_uuid(),
  source_id          text,                       -- key from the source registry
  publisher          text,
  source_url         text not null,
  source_external_id text,                       -- provider's own ID, if any
  title              text not null,
  published_at       timestamptz,
  fetched_at         timestamptz not null default now(),
  canonical_hash     text not null unique,       -- dedup key (url/title/date derived)
  content_excerpt    text,                       -- store only where source terms permit
  language           text not null default 'en',
  created_at         timestamptz not null default now()
);

create index if not exists news_articles_published_idx
  on public.news_articles (published_at desc);

-- ---------------------------------------------------------------------------
-- Article <-> stock mapping with confidence + provenance
-- ---------------------------------------------------------------------------
create table if not exists public.news_stock_links (
  news_id         uuid not null references public.news_articles (id) on delete cascade,
  stock_id        bigint not null references public.stocks (stock_id) on delete cascade,
  relevance_score numeric not null default 1.0 check (relevance_score >= 0 and relevance_score <= 1),
  mapping_method  text not null default 'unresolved',  -- exact_symbol|name_alias|ai|manual|unresolved
  created_at      timestamptz not null default now(),
  primary key (news_id, stock_id)
);

create index if not exists news_stock_links_stock_idx
  on public.news_stock_links (stock_id, created_at desc);

-- ---------------------------------------------------------------------------
-- AI classification/summary (versioned for prompt-schema changes)
-- ---------------------------------------------------------------------------
create table if not exists public.news_analyses (
  id              uuid primary key default gen_random_uuid(),
  news_id         uuid not null unique references public.news_articles (id) on delete cascade,
  event_type      text,          -- earnings|order_win|regulatory|litigation|management|corporate_action|macro_sector|other
  sentiment       text check (sentiment in ('positive','negative','neutral','mixed','unknown')),
  importance      smallint check (importance between 1 and 5),
  summary         text,
  impact_horizon  text,          -- intraday|1d|1w|1m|unknown
  evidence        jsonb,         -- source references supporting the summary
  model_name      text,
  schema_version  text not null default 'v1',
  processed_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Per-stock end-of-day recap (built only when closing data is confirmed ready)
-- ---------------------------------------------------------------------------
create table if not exists public.daily_stock_summaries (
  stock_id      bigint not null references public.stocks (stock_id) on delete cascade,
  trading_date  date not null,
  price_summary text,
  news_summary  text,
  risk_notes    text,
  model_version text,
  created_at    timestamptz not null default now(),
  primary key (stock_id, trading_date)
);

create index if not exists daily_stock_summaries_date_idx
  on public.daily_stock_summaries (trading_date desc);

-- ---------------------------------------------------------------------------
-- RLS: curated market intelligence is public read; the news worker writes
-- with the service-role key only.
-- ---------------------------------------------------------------------------
alter table public.news_articles enable row level security;
alter table public.news_stock_links enable row level security;
alter table public.news_analyses enable row level security;
alter table public.daily_stock_summaries enable row level security;

grant select on public.news_articles, public.news_stock_links,
  public.news_analyses, public.daily_stock_summaries to anon, authenticated;

drop policy if exists "news is public" on public.news_articles;
create policy "news is public" on public.news_articles
  for select to anon, authenticated using (true);

drop policy if exists "news links are public" on public.news_stock_links;
create policy "news links are public" on public.news_stock_links
  for select to anon, authenticated using (true);

drop policy if exists "news analyses are public" on public.news_analyses;
create policy "news analyses are public" on public.news_analyses
  for select to anon, authenticated using (true);

drop policy if exists "daily summaries are public" on public.daily_stock_summaries;
create policy "daily summaries are public" on public.daily_stock_summaries
  for select to anon, authenticated using (true);
