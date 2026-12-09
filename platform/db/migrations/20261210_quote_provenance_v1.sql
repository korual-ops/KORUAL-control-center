-- KORUAL quote provenance, fee completeness and expiry gates (#29)
-- Staging first. Verify the introspection blocks, then apply in one transaction.

-- 0) Pre-flight (run manually, attach the output to the PR)
--   select count(*) filter (where amount is null) as null_amount,
--          count(*) filter (where amount <= 0)  as nonpositive_amount,
--          min(amount), max(amount), count(*) as total_rows
--     from public.provider_quotes;
--   select provider_id, scheduled_at, count(*)
--     from public.bookings
--    where scheduled_at is not null and status in ('pending','confirmed')
--    group by 1,2 having count(*) > 1;          -- must be empty before the unique index
--   select session_id, idempotency_key, count(*)
--     from public.service_requests
--    where idempotency_key is not null
--    group by 1,2 having count(*) > 1;          -- must be empty before the unique index

begin;

-- 1) Quote composition and provenance
alter table public.provider_quotes
  add column if not exists provider_key         text,
  add column if not exists currency             char(3) not null default 'KRW',
  add column if not exists base_amount          numeric(12,2),
  add column if not exists mandatory_fees       numeric(12,2),
  add column if not exists total_amount         numeric(12,2),
  add column if not exists fee_breakdown        jsonb not null default '[]'::jsonb,
  add column if not exists optional_fees        jsonb not null default '[]'::jsonb,
  add column if not exists tax_included         boolean,
  add column if not exists included_scope       jsonb not null default '[]'::jsonb,
  add column if not exists excluded_scope       jsonb not null default '[]'::jsonb,
  add column if not exists source_type          text not null default 'estimate',
  add column if not exists provider_confirmed_at timestamptz,
  add column if not exists confirmed_by         uuid,
  add column if not exists cancellation_policy  text,
  add column if not exists ranking_explanation  jsonb not null default '{}'::jsonb,
  add column if not exists eligibility          jsonb not null default '{}'::jsonb,
  add column if not exists trust_flags          text[] not null default '{}'::text[];

alter table public.provider_quotes drop constraint if exists provider_quotes_source_type_check;
alter table public.provider_quotes
  add constraint provider_quotes_source_type_check
  check (source_type in ('sample','estimate','provider_confirmed'));

-- The total exists only when every mandatory component is known.
alter table public.provider_quotes drop constraint if exists provider_quotes_total_consistency;
alter table public.provider_quotes
  add constraint provider_quotes_total_consistency
  check (
    total_amount is null
    or (base_amount is not null and mandatory_fees is not null
        and total_amount = base_amount + mandatory_fees)
  );

-- A confirmed quote must carry the moment of confirmation.
alter table public.provider_quotes drop constraint if exists provider_quotes_confirmation_evidence;
alter table public.provider_quotes
  add constraint provider_quotes_confirmation_evidence
  check (source_type <> 'provider_confirmed' or provider_confirmed_at is not null);

-- Backfill: keep the historical amount, declare the fee composition unknown.
-- FIX (2026-12-10): the original file set total_amount = amount here, which
-- violates provider_quotes_total_consistency (total requires base + mandatory).
-- Because the constraint is created earlier in this transaction, that UPDATE
-- aborted the whole migration whenever any row had amount not null, which the
-- beta booking RPCs always write. total_amount now stays NULL so the row is
-- honestly reported as "fees unknown"; the UI and quote-trust.mjs fall back to
-- the legacy `amount` column and label the quote FEES_UNKNOWN.
-- If legacy rows must stay comparable as base-only totals, use the commented
-- variant below instead (it records mandatory_fees = 0, i.e. "none recorded").
update public.provider_quotes
   set source_type  = 'estimate',
       trust_flags  = array['FEES_UNKNOWN']
 where total_amount is null;

-- update public.provider_quotes
--    set base_amount    = amount,
--        mandatory_fees = 0,
--        total_amount   = amount,
--        source_type    = 'estimate',
--        trust_flags    = array['FEES_UNKNOWN']
--  where total_amount is null
--    and amount is not null;

create index if not exists provider_quotes_request_total_idx
  on public.provider_quotes(request_id, total_amount)
  where status = 'submitted';

-- 2) Provider onboarding, coverage SLA and quote validity
alter table public.providers
  add column if not exists onboarding_status     text not null default 'applied',
  add column if not exists response_sla_minutes  integer,
  add column if not exists last_verified_at      timestamptz,
  add column if not exists quote_validity_minutes integer not null default 30,
  add column if not exists terms_version         text,
  add column if not exists terms_accepted_at     timestamptz;

alter table public.providers drop constraint if exists providers_onboarding_status_check;
alter table public.providers
  add constraint providers_onboarding_status_check
  check (onboarding_status in ('applied','documents_pending','verified','suspended','rejected'));

alter table public.providers drop constraint if exists providers_quote_validity_check;
alter table public.providers
  add constraint providers_quote_validity_check
  check (quote_validity_minutes between 5 and 1440);

-- Existing providers: verified ones are already onboarded, the rest are not.
update public.providers
   set onboarding_status = case when verified then 'verified' else 'applied' end
 where onboarding_status = 'applied' and verified = true;

-- 3) Idempotency guard
-- A repeated booking request with the same (session_id, idempotency_key) must
-- resolve to the first result instead of creating a second request.
create unique index if not exists service_requests_session_idempotency_uidx
  on public.service_requests(session_id, idempotency_key)
  where idempotency_key is not null;

-- Double booking is already prevented by hold_provider_slot()/create_beta_booking_v2(),
-- which take pg_advisory_xact_lock(provider|starts_at) and consume a capacity-checked
-- slot hold. A UNIQUE(provider_id, scheduled_at) index is intentionally NOT added:
-- provider_availability_rules.capacity allows up to 20 parallel bookings per slot, so
-- that index would reject legitimate capacity>1 slots.

commit;
