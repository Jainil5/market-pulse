-- MarketPulse migration 003: user tables with strict RLS
-- Depends on 001 (stocks) and Supabase Auth (auth.users).
-- Idempotent: safe to re-run.

-- ---------------------------------------------------------------------------
-- Watchlists (owned by a user)
-- ---------------------------------------------------------------------------
create table if not exists public.watchlists (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  name       text not null,
  created_at timestamptz not null default now(),
  unique (user_id, name)
);

create table if not exists public.watchlist_stocks (
  watchlist_id uuid not null references public.watchlists (id) on delete cascade,
  stock_id     bigint not null references public.stocks (stock_id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (watchlist_id, stock_id)
);

-- ---------------------------------------------------------------------------
-- Per-user notification preferences
-- ---------------------------------------------------------------------------
create table if not exists public.user_preferences (
  user_id          uuid primary key references auth.users (id) on delete cascade,
  timezone         text not null default 'Asia/Kolkata',
  digest_enabled   boolean not null default true,
  digest_time      time not null default '20:00',
  email_enabled    boolean not null default false,
  whatsapp_enabled boolean not null default false,
  quiet_hours      jsonb,                     -- e.g. {"start":"23:00","end":"07:00"}
  updated_at       timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Notification delivery queue (idempotent, retryable)
-- ---------------------------------------------------------------------------
create table if not exists public.notification_jobs (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references auth.users (id) on delete cascade,
  notification_type  text not null check (notification_type in ('event_alert','daily_digest')),
  idempotency_key    text not null unique,    -- user + event/digest + time window
  payload            jsonb not null default '{}'::jsonb,
  status             text not null default 'queued'
                       check (status in ('queued','sending','sent','failed','cancelled')),
  attempt_count      integer not null default 0 check (attempt_count >= 0),
  next_attempt_at    timestamptz not null default now(),
  provider_message_id text,
  last_error         text,
  created_at         timestamptz not null default now(),
  sent_at            timestamptz
);

create index if not exists notification_jobs_status_idx
  on public.notification_jobs (status, next_attempt_at);

-- ---------------------------------------------------------------------------
-- RLS: a user may only see and change their own rows. No anon access at all.
-- Writes to notification_jobs happen via the service-role worker only.
-- ---------------------------------------------------------------------------
alter table public.watchlists enable row level security;
alter table public.watchlist_stocks enable row level security;
alter table public.user_preferences enable row level security;
alter table public.notification_jobs enable row level security;

-- watchlists: owner CRUD
drop policy if exists "watchlists owner select" on public.watchlists;
create policy "watchlists owner select" on public.watchlists
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists "watchlists owner insert" on public.watchlists;
create policy "watchlists owner insert" on public.watchlists
  for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists "watchlists owner update" on public.watchlists;
create policy "watchlists owner update" on public.watchlists
  for update to authenticated using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "watchlists owner delete" on public.watchlists;
create policy "watchlists owner delete" on public.watchlists
  for delete to authenticated using (auth.uid() = user_id);

-- watchlist_stocks: access inherited through ownership of the parent watchlist
drop policy if exists "watchlist stocks owner select" on public.watchlist_stocks;
create policy "watchlist stocks owner select" on public.watchlist_stocks
  for select to authenticated using (
    exists (select 1 from public.watchlists w
            where w.id = watchlist_id and w.user_id = auth.uid())
  );

drop policy if exists "watchlist stocks owner insert" on public.watchlist_stocks;
create policy "watchlist stocks owner insert" on public.watchlist_stocks
  for insert to authenticated with check (
    exists (select 1 from public.watchlists w
            where w.id = watchlist_id and w.user_id = auth.uid())
  );

drop policy if exists "watchlist stocks owner delete" on public.watchlist_stocks;
create policy "watchlist stocks owner delete" on public.watchlist_stocks
  for delete to authenticated using (
    exists (select 1 from public.watchlists w
            where w.id = watchlist_id and w.user_id = auth.uid())
  );

-- user_preferences: owner CRUD (single row per user)
drop policy if exists "preferences owner select" on public.user_preferences;
create policy "preferences owner select" on public.user_preferences
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists "preferences owner upsert" on public.user_preferences;
create policy "preferences owner upsert" on public.user_preferences
  for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists "preferences owner update" on public.user_preferences;
create policy "preferences owner update" on public.user_preferences
  for update to authenticated using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- notification_jobs: read-only for the owner; the worker (service role) writes.
drop policy if exists "notification jobs owner select" on public.notification_jobs;
create policy "notification jobs owner select" on public.notification_jobs
  for select to authenticated using (auth.uid() = user_id);
