-- KORUAL operator rate limiting, shared across instances (#28 follow-up)
--
-- operator-rate-limit.mjs has two modes. The default fixed-window Map is only
-- correct for one long-lived process; on a serverless platform every instance
-- keeps its own bucket, so `KORUAL_OPERATOR_RATE_LIMIT=postgres` moves the
-- counters into public.operator_rate_windows through this function.
--
-- One row per bucket and a single INSERT ... ON CONFLICT DO UPDATE means
-- concurrent requests from different instances serialise on the row lock and
-- still see one budget. No table scan, no advisory locks.
--
-- Run the pre-flight first: the counters are an abuse control, so a wrong limit
-- locks operators out rather than exposing data.
--   select count(*) from public.operator_rate_windows;              -- rows to expect
--   select bucket_key, count, window_start, updated_at
--     from public.operator_rate_windows order by updated_at desc limit 20;

begin;

-- Created by 20261210_operator_sessions_audit.sql. Recreate it only if this
-- migration is applied on its own.
create table if not exists public.operator_rate_windows (
  bucket_key   text primary key,
  window_start timestamptz not null,
  count        integer not null default 0,
  updated_at   timestamptz not null default now()
);

create or replace function public.operator_rate_hit(
  p_key            text,
  p_window_seconds integer,
  p_limit          integer,
  p_cost           integer default 1
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now    timestamptz := clock_timestamp();
  v_cost   integer := greatest(coalesce(p_cost, 1), 1);
  v_window interval;
  v_row    public.operator_rate_windows%rowtype;
begin
  if p_key is null or length(p_key) < 1 or length(p_key) > 200 then
    raise exception 'invalid rate key';
  end if;
  if p_window_seconds is null or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'invalid rate window';
  end if;
  if p_limit is null or p_limit < 1 then
    raise exception 'invalid rate limit';
  end if;

  v_window := make_interval(secs => p_window_seconds);

  insert into public.operator_rate_windows as w (bucket_key, window_start, count, updated_at)
  values (p_key, v_now, v_cost, v_now)
  on conflict (bucket_key) do update
     set count      = case when w.window_start <= v_now - v_window then v_cost
                           else w.count + v_cost end,
         window_start = case when w.window_start <= v_now - v_window then v_now
                           else w.window_start end,
         updated_at = v_now
  returning * into v_row;

  return jsonb_build_object(
    'allowed', v_row.count <= p_limit,
    'remaining', greatest(p_limit - v_row.count, 0),
    'retry_after_seconds', case
      when v_row.count <= p_limit then 0
      else greatest(ceil(extract(epoch from (v_row.window_start + v_window - v_now)))::integer, 1)
    end,
    'limit', p_limit,
    'window_ms', p_window_seconds * 1000,
    'count', v_row.count
  );
end;
$$;

-- Idle buckets are never read again; sweep them from the hourly job (or pg_cron)
-- instead of growing the table forever.
create or replace function public.operator_rate_sweep(p_older_than interval default '1 day')
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_deleted integer;
begin
  delete from public.operator_rate_windows
   where updated_at < clock_timestamp() - coalesce(p_older_than, interval '1 day');
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

alter table public.operator_rate_windows enable row level security;
revoke all on public.operator_rate_windows from public, anon, authenticated;
revoke all on function public.operator_rate_hit(text, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.operator_rate_sweep(interval) from public, anon, authenticated;
grant execute on function public.operator_rate_hit(text, integer, integer, integer) to service_role;
grant execute on function public.operator_rate_sweep(interval) to service_role;

commit;

-- Rollback: drop function public.operator_rate_hit(text,integer,integer,integer);
--           drop function public.operator_rate_sweep(interval);
--           The table stays; with KORUAL_OPERATOR_RATE_LIMIT unset the router
--           uses the process-local limiter and never touches it.
