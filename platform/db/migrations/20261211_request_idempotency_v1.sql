-- KORUAL request idempotency (#28 follow-up)
--
-- A retried request must resolve to the first result, not to a second row and
-- not to a 409 that hides what already happened. The booking RPCs already do
-- this inside the database; this table does it at the HTTP boundary for every
-- other write (quote request, operator record changes, cancel/reschedule).
--
-- One row per (scope, key). claim() is a single INSERT ... ON CONFLICT DO
-- NOTHING, so two instances racing on the same key cannot both believe they own
-- it — a plain insert-then-select has exactly that hole.
--
-- Pre-flight (run before applying, attach to the PR):
--   select count(*) from public.request_idempotency;
--   select tableowner from pg_tables where schemaname='public' and tablename='request_idempotency';

begin;

create table if not exists public.request_idempotency (
  scope         text        not null,
  key           text        not null,
  fingerprint   text        not null,
  state         text        not null default 'in_progress'
                            check (state in ('in_progress','completed','failed')),
  status_code   integer,
  response_body jsonb,
  created_at    timestamptz not null default now(),
  completed_at  timestamptz,
  expires_at    timestamptz not null,
  primary key (scope, key)
);

create index if not exists request_idempotency_expiry_idx
  on public.request_idempotency(expires_at);

-- Claim a key. Returns {claimed, record}. An expired record is taken over by the
-- new caller; a live one is returned untouched so the caller can replay it.
create or replace function public.request_idempotency_claim(
  p_scope       text,
  p_key         text,
  p_fingerprint text,
  p_ttl_seconds integer default 86400
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_row public.request_idempotency%rowtype;
BEGIN
  if p_scope is null or length(p_scope) < 1 or length(p_scope) > 120 then
    raise exception 'invalid idempotency scope';
  end if;
  if p_key is null or length(p_key) < 8 or length(p_key) > 80 then
    raise exception 'invalid idempotency key';
  end if;
  if p_fingerprint is null or length(p_fingerprint) < 16 then
    raise exception 'invalid idempotency fingerprint';
  end if;
  if p_ttl_seconds is null or p_ttl_seconds < 60 or p_ttl_seconds > 604800 then
    raise exception 'invalid idempotency ttl';
  end if;

  insert into public.request_idempotency (scope, key, fingerprint, state, expires_at)
  values (p_scope, p_key, p_fingerprint, 'in_progress', clock_timestamp() + make_interval(secs => p_ttl_seconds))
  on conflict (scope, key) do nothing
  returning * into v_row;

  if v_row.key is not null then
    return jsonb_build_object('claimed', true, 'record', to_jsonb(v_row));
  end if;

  select * into v_row
    from public.request_idempotency
   where scope = p_scope and key = p_key
   for update;

  if v_row.expires_at <= clock_timestamp() then
    update public.request_idempotency
       set fingerprint = p_fingerprint,
           state = 'in_progress',
           status_code = null,
           response_body = null,
           created_at = clock_timestamp(),
           completed_at = null,
           expires_at = clock_timestamp() + make_interval(secs => p_ttl_seconds)
     where scope = p_scope and key = p_key
     returning * into v_row;
    return jsonb_build_object('claimed', true, 'record', to_jsonb(v_row));
  end if;

  return jsonb_build_object('claimed', false, 'record', to_jsonb(v_row));
end;
$$;

-- Record the first answer so a retry receives the same status and body.
create or replace function public.request_idempotency_complete(
  p_scope       text,
  p_key         text,
  p_status      integer,
  p_body        jsonb,
  p_ttl_seconds integer default 86400
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_row public.request_idempotency%rowtype;
begin
  update public.request_idempotency
     set state = 'completed',
         status_code = p_status,
         response_body = p_body,
         completed_at = clock_timestamp(),
         expires_at = clock_timestamp() + make_interval(secs => coalesce(p_ttl_seconds, 86400))
   where scope = p_scope and key = p_key
   returning * into v_row;
  if v_row.key is null then
    return null;
  end if;
  return to_jsonb(v_row);
end;
$$;

-- The first attempt failed: let the caller use the key again immediately.
create or replace function public.request_idempotency_release(
  p_scope text,
  p_key   text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_deleted integer;
begin
  delete from public.request_idempotency
   where scope = p_scope and key = p_key and state <> 'completed';
  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$$;

-- Retention: a completed record only has to outlive the client's retries.
create or replace function public.request_idempotency_sweep(p_older_than interval default '1 day')
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_deleted integer;
begin
  delete from public.request_idempotency
   where expires_at < clock_timestamp() - coalesce(p_older_than, interval '1 day');
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

alter table public.request_idempotency enable row level security;
revoke all on public.request_idempotency from public, anon, authenticated;
revoke all on function public.request_idempotency_claim(text, text, text, integer) from public, anon, authenticated;
revoke all on function public.request_idempotency_complete(text, text, integer, jsonb, integer) from public, anon, authenticated;
revoke all on function public.request_idempotency_release(text, text) from public, anon, authenticated;
revoke all on function public.request_idempotency_sweep(interval) from public, anon, authenticated;
grant execute on function public.request_idempotency_claim(text, text, text, integer) to service_role;
grant execute on function public.request_idempotency_complete(text, text, integer, jsonb, integer) to service_role;
grant execute on function public.request_idempotency_release(text, text) to service_role;
grant execute on function public.request_idempotency_sweep(interval) to service_role;

commit;

-- Rollback: drop the four functions and the table. The stores fall back to the
-- in-process map when the RPCs are missing, so code need not be reverted first.
