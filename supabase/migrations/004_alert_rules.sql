-- MarketPulse migration 004: alert rules + fire log for the delivery worker
-- Depends on 003 (user tables, notification_jobs). Idempotent: safe to re-run.
--
-- Gate B moves alerts out of one browser: the alert centre already exports the
-- rule shape that backend/services/alerts reads, so signing in and syncing makes
-- the same rules deliver email on a schedule instead of only while the tab is open.

-- ---------------------------------------------------------------------------
-- Alert rules, owned by a user
-- ---------------------------------------------------------------------------
create table if not exists public.alert_rules (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  symbol     text not null,
  kind       text not null check (kind in (
               'price_above','price_below','change_up','change_down',
               'volume_spike','news_keyword','news_source'
             )),
  -- Numeric thresholds and news keywords share one column, exactly as the
  -- browser store does; the worker casts based on kind.
  value      text not null,
  channels   text[] not null default '{app}'
               check (channels <@ array['app','email','telegram','webhook']),
  active     boolean not null default true,
  note       text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, symbol, kind, value)
);

create index if not exists alert_rules_owner_active_idx
  on public.alert_rules (user_id, active);

-- ---------------------------------------------------------------------------
-- One row per delivered fire — the audit trail behind "why did I get this"
-- ---------------------------------------------------------------------------
create table if not exists public.alert_fires (
  idempotency_key text primary key,          -- rule_id:kind:session (or story hash)
  user_id         uuid not null references auth.users (id) on delete cascade,
  rule_id         uuid references public.alert_rules (id) on delete set null,
  symbol          text not null,
  kind            text not null,
  session_date    date,
  detail          text not null default '',
  payload         jsonb not null default '{}'::jsonb,
  delivered_via   text,                      -- outbox | smtp | resend
  provider_message_id text,
  fired_at        timestamptz not null default now()
);

create index if not exists alert_fires_owner_recent_idx
  on public.alert_fires (user_id, fired_at desc);

-- ---------------------------------------------------------------------------
-- Where to reach a user. auth.users is not readable from the pipeline, so the
-- client mirrors its own email here when notification settings are saved.
-- ---------------------------------------------------------------------------
alter table public.user_preferences
  add column if not exists email text;

alter table public.user_preferences
  add column if not exists alert_email_enabled boolean not null default false;

-- ---------------------------------------------------------------------------
-- RLS: owner CRUD on rules, owner read on fires. The worker uses the service
-- role and therefore bypasses RLS; anon gets nothing.
-- ---------------------------------------------------------------------------
alter table public.alert_rules enable row level security;
alter table public.alert_fires enable row level security;

drop policy if exists "alert rules owner select" on public.alert_rules;
create policy "alert rules owner select" on public.alert_rules
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists "alert rules owner insert" on public.alert_rules;
create policy "alert rules owner insert" on public.alert_rules
  for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists "alert rules owner update" on public.alert_rules;
create policy "alert rules owner update" on public.alert_rules
  for update to authenticated using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "alert rules owner delete" on public.alert_rules;
create policy "alert rules owner delete" on public.alert_rules
  for delete to authenticated using (auth.uid() = user_id);

drop policy if exists "alert fires owner select" on public.alert_fires;
create policy "alert fires owner select" on public.alert_fires
  for select to authenticated using (auth.uid() = user_id);

-- Keep updated_at honest when a rule is edited from the client.
create or replace function public.touch_alert_rules_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists alert_rules_touch_updated_at on public.alert_rules;
create trigger alert_rules_touch_updated_at
  before update on public.alert_rules
  for each row execute function public.touch_alert_rules_updated_at();
