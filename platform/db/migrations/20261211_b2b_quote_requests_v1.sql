-- B2B 타월 견적 요청 저장소 (2026-12-11 초안 — 운영 적용은 대표 승인 사항)
--
-- Why a new table: `service_requests` is the life-services pipeline (services[],
-- region, desired_date, status OPEN/QUOTING/...). A hotel ordering 30 towels is
-- a goods order with a quantity, a 단가 and a VAT rule; folding it into
-- service_requests would make both reports wrong.
--
-- Design notes:
--  * The price is stored as a snapshot (unit_amount, total_amount, vat, shipping).
--    A later 단가표 change must not rewrite what a hotel was told.
--  * purge_after carries the retention period (~180 days) with each row, so a
--    sweep can delete without knowing which policy version applied.
--  * RLS is enabled with no policy: only the service role (the BFF/API) reads or
--    writes. No anon or authenticated grant is made.

create table if not exists public.b2b_quote_requests (
  id                 uuid primary key default gen_random_uuid(),
  request_code       text not null unique check (request_code ~ '^BQ-[0-9]{8}-[0-9A-F]{6}$'),
  status             text not null default 'REQUESTED'
                     check (status in ('REQUESTED','CONTACTED','QUOTED','ORDERED','CLOSED','CANCELLED')),

  -- 납품처 / 담당자 (개인정보)
  company            text not null check (char_length(company) between 2 and 60),
  contact_name       text not null check (char_length(contact_name) between 2 and 30),
  phone              text not null check (phone ~ '^[0-9+() -]{7,20}$'),
  region             text not null check (char_length(region) between 2 and 100),
  desired_date       date,
  memo               text check (memo is null or char_length(memo) <= 300),

  -- 견적 스냅샷
  quantity           integer not null check (quantity in (10, 30, 50, 100)),
  sku                text not null,
  unit_amount        integer not null check (unit_amount > 0),
  total_amount       integer not null check (total_amount > 0),
  vat                text not null default 'excluded' check (vat in ('excluded','included')),
  shipping           text not null default 'included' check (shipping in ('included','excluded')),
  lead_time_business_days integer not null default 3 check (lead_time_business_days between 1 and 30),
  valid_until        date not null,

  -- 동의 / 보관
  consent_version    text not null,
  consented_at       timestamptz not null,
  purge_after        date not null,

  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

comment on table public.b2b_quote_requests is
  'B2B 타월 견적 요청. 개인정보(회사·담당자·연락처)는 purge_after 이후 파기 대상.';

create index if not exists b2b_quote_requests_created_at_idx
  on public.b2b_quote_requests (created_at desc);

create index if not exists b2b_quote_requests_status_idx
  on public.b2b_quote_requests (status, created_at desc);

create index if not exists b2b_quote_requests_purge_idx
  on public.b2b_quote_requests (purge_after);

alter table public.b2b_quote_requests enable row level security;

-- No policies on purpose: service role bypasses RLS, anon/authenticated see nothing.
revoke all on public.b2b_quote_requests from anon, authenticated;

-- Retention sweep. Called by the operator/scheduled job, not by the API.
create or replace function public.purge_expired_b2b_quotes(p_today date default current_date)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  deleted integer;
begin
  delete from public.b2b_quote_requests
   where purge_after <= p_today
     and status in ('CLOSED', 'CANCELLED');
  get diagnostics deleted = row_count;
  return deleted;
end;
$$;

revoke all on function public.purge_expired_b2b_quotes(date) from public, anon, authenticated;
