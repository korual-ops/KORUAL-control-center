-- KORUAL operator BFF: server-side sessions + audit trail (#28)
-- Apply to the Supabase project that backs `profiles` (production auth DB).
-- Run the introspection block first: the live `profiles` / `admin_actions`
-- definitions are not in this repository and must be matched, not assumed.

-- 0) Introspection (run manually, keep the output in the PR)
--   select column_name, data_type, is_nullable, column_default
--     from information_schema.columns
--    where table_schema = 'public'
--      and table_name in ('profiles','admin_actions','operator_sessions','operator_audit_log')
--    order by table_name, ordinal_position;
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--    where conrelid in ('public.profiles'::regclass, 'public.admin_actions'::regclass);

begin;

create table if not exists public.operator_sessions (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null,
  token_hash          text not null unique,
  csrf_hash           text not null,
  role                text not null,
  ip                  inet,
  user_agent          text,
  created_at          timestamptz not null default now(),
  last_seen_at        timestamptz not null default now(),
  idle_expires_at     timestamptz not null,
  absolute_expires_at timestamptz not null,
  revoked_at          timestamptz,
  revoked_reason      text
);

-- A foreign key to profiles is added only when the column types match.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'operator_sessions_user_fk'
  ) and exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'profiles' and column_name = 'id'
       and data_type = 'uuid'
  ) then
    alter table public.operator_sessions
      add constraint operator_sessions_user_fk
      foreign key (user_id) references public.profiles(id) on delete cascade;
  end if;
end $$;

create index if not exists operator_sessions_user_idx
  on public.operator_sessions(user_id, created_at desc);
create index if not exists operator_sessions_live_idx
  on public.operator_sessions(idle_expires_at) where revoked_at is null;

create table if not exists public.operator_audit_log (
  id              bigserial primary key,
  occurred_at     timestamptz not null default now(),
  request_id      text not null,
  actor_user_id   uuid,
  actor_role      text,
  session_hash    text,
  action          text not null,
  entity          text,
  record_id       text,
  outcome         text not null check (outcome in ('allowed','denied','invalid','upstream_error')),
  status_code     integer,
  payload_hash    text,
  changed_keys    text[] not null default '{}'::text[],
  ip              inet,
  user_agent      text,
  latency_ms      integer,
  upstream_status integer
);

create index if not exists operator_audit_actor_idx
  on public.operator_audit_log(actor_user_id, occurred_at desc);
create index if not exists operator_audit_action_idx
  on public.operator_audit_log(action, occurred_at desc);
create index if not exists operator_audit_outcome_idx
  on public.operator_audit_log(outcome, occurred_at desc)
  where outcome <> 'allowed';

-- Optional shared limiter for multi-instance deployments (see operator-rate-limit.mjs).
create table if not exists public.operator_rate_windows (
  bucket_key   text primary key,
  window_start timestamptz not null,
  count        integer not null default 0,
  updated_at   timestamptz not null default now()
);

-- RLS: these tables are touched only by the service role, never by the browser.
alter table public.operator_sessions enable row level security;
alter table public.operator_audit_log enable row level security;
alter table public.operator_rate_windows enable row level security;
revoke all on public.operator_sessions from anon, authenticated;
revoke all on public.operator_audit_log from anon, authenticated;
revoke all on public.operator_rate_windows from anon, authenticated;

commit;
