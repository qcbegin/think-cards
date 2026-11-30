-- ============================================================
-- 017_study_reminders.sql
-- Opt-in daily study reminder sent as a Web Push notification.
--   push_subscriptions  one row per device/browser (re-created; dropped in 004)
--   reminder_settings   one row per user: on/off, local time, IANA timezone
--   count_due_cards     service-role helper for the send-reminders function
-- The send-reminders Edge Function runs hourly (pg_cron + pg_net, scheduled
-- outside this migration because it needs the project URL and a secret).
-- Idempotent.
-- ============================================================

create table if not exists push_subscriptions (
  id          uuid        primary key default gen_random_uuid(),
  user_id     uuid        not null references profiles (id) on delete cascade,
  endpoint    text        not null,
  p256dh      text        not null,
  auth        text        not null,
  user_agent  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (user_id, endpoint)
);

create index if not exists idx_push_subscriptions_user
  on push_subscriptions (user_id);

create table if not exists reminder_settings (
  user_id       uuid        primary key references profiles (id) on delete cascade,
  enabled       boolean     not null default false,
  -- Local wall-clock time "HH:MM". The hourly job matches on the hour.
  remind_time   text        not null default '20:00'
                check (remind_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  timezone      text        not null default 'UTC',
  -- Notification text language, from the app's UI language.
  language      text        not null default 'zh' check (language in ('zh', 'en')),
  -- Local date of the last reminder sent, so a retried run in the same
  -- hour does not notify twice. Written by the Edge Function.
  last_sent_on  date,
  updated_at    timestamptz not null default now()
);

create index if not exists idx_reminder_settings_enabled
  on reminder_settings (enabled) where enabled;

-- ------------------------------------------------------------
-- RLS: users only see and change their own rows.
-- ------------------------------------------------------------

alter table push_subscriptions enable row level security;
alter table reminder_settings  enable row level security;

drop policy if exists "Users manage own push subscriptions" on push_subscriptions;
create policy "Users manage own push subscriptions"
  on push_subscriptions
  for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "Users manage own reminder settings" on reminder_settings;
create policy "Users manage own reminder settings"
  on reminder_settings
  for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

grant select, insert, update, delete
  on table push_subscriptions, reminder_settings
  to authenticated;

grant all
  on table push_subscriptions, reminder_settings
  to service_role;

-- ------------------------------------------------------------
-- count_due_cards: cards of one user due at or before p_until
-- (the end of the user's local day), skipping deleted cards/decks.
-- Same rule as the dashboard: card_state.due <= end of today.
-- ------------------------------------------------------------

create or replace function count_due_cards(p_user_id uuid, p_until timestamptz)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::int
  from card_state cs
  join cards c on c.id = cs.card_id
  join decks d on d.id = c.deck_id
  where d.user_id = p_user_id
    and d.deleted_at is null
    and c.deleted_at is null
    and cs.due <= p_until;
$$;

revoke all on function count_due_cards(uuid, timestamptz) from public, anon, authenticated;
grant execute on function count_due_cards(uuid, timestamptz) to service_role;
