-- KORUAL operator identity — `profiles` + `login_audit_logs`
-- Apply to the Supabase project that backs the operator BFF
-- (`oycuijyfnzsgyoisldki`, korual-platform).
--
-- Why these two tables: `platform/lib/operator/operator-service.mjs` is the one
-- place that decides who may log in. It reads the operator row from `profiles`
-- (id, email, display_name, role, active, fail_count, locked_until,
-- last_login_at, last_ip) and writes every attempt to `login_audit_logs`
-- (email, user_id, success, ip, user_agent, reason). The columns below are the
-- ones that code reads and writes — not a guess and not the legacy `schema.sql`
-- shape, which used `username` where the service writes `email`.
--
-- `profiles.id` is the Supabase Auth user id: authentication itself is
-- `auth.signInWithPassword({ email, password })`, so a profile without a
-- matching auth user can never log in.
--
-- Rollback (safe: nothing else references these tables yet):
--   drop table if exists public.login_audit_logs;
--   drop table if exists public.profiles;

begin;

create table if not exists public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  email         text not null unique,
  display_name  text unique,
  role          text not null default 'GUEST' check (role in ('ADMIN', 'MANAGER', 'GUEST')),
  active        boolean not null default true,
  fail_count    integer not null default 0,
  locked_until  timestamptz,
  last_login_at timestamptz,
  -- text, not inet: clientIp() can fall back to the literal 'unknown'.
  last_ip       text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- The operator signs in with the identifier `korual`, which the service looks up
-- as display_name (an identifier containing '@' is looked up as email instead).
create index if not exists profiles_role_idx on public.profiles(role) where active;

create table if not exists public.login_audit_logs (
  id         bigserial primary key,
  occurred_at timestamptz not null default now(),
  email      text,
  user_id    uuid,
  success    boolean not null default false,
  ip         text,
  user_agent text,
  reason     text
);

create index if not exists login_audit_occurred_idx on public.login_audit_logs(occurred_at desc);
create index if not exists login_audit_email_idx on public.login_audit_logs(lower(email), occurred_at desc);
create index if not exists login_audit_failed_idx on public.login_audit_logs(occurred_at desc) where success = false;

-- updated_at is written by the service on every login; the trigger keeps it
-- honest for rows changed by hand in the SQL editor too.
create or replace function public.profiles_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists profiles_touch_updated_at on public.profiles;
create trigger profiles_touch_updated_at
  before update on public.profiles
  for each row execute function public.profiles_touch_updated_at();

-- Only the server holds these rows: the browser never queries them, so RLS is on
-- with no policy and the anon/authenticated roles get nothing.
alter table public.profiles enable row level security;
alter table public.login_audit_logs enable row level security;
revoke all on public.profiles from anon, authenticated;
revoke all on public.login_audit_logs from anon, authenticated;
grant all on public.profiles to service_role;
grant all on public.login_audit_logs to service_role;
grant usage, select on sequence public.login_audit_logs_id_seq to service_role;

comment on table public.profiles is
  'Operator identity for the KORUAL BFF. id = auth.users.id; role in ADMIN/MANAGER/GUEST.';
comment on table public.login_audit_logs is
  'One row per operator login attempt (NO_USER, INACTIVE, LOCKED, WRONG_PW, OK).';

commit;
