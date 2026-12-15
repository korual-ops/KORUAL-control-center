-- 20261215_enable_rls_all_tables.sql 의 되돌리기.
--
-- RLS만 끈다. 데이터, 정책, 테이블 권한은 건드리지 않는다 — 이 마이그레이션이
-- 만든 변화가 그것 하나뿐이기 때문이다. 권한까지 되돌리려면 GRANT를 직접 넣어야
-- 하는데, 되돌리기는 "적용 전 상태로"를 뜻하고 적용 전 anon·authenticated 권한은
-- 없었다(2026-12-15 실측). 그래도 revoke를 되돌리지 않으므로 되돌린 뒤의 상태는
-- 적용 전과 권한 면에서 같다.
--
-- 왜 되돌릴 일이 있는가: RLS를 켜면 anon·authenticated가 전부 막힌다. 나중에
-- Supabase Auth 클라이언트로 고객이 자기 예약만 읽는 기능을 붙일 때, 정책을 쓰기
-- 전 단계에서 이 파일로 잠깐 열어 확인할 수 있다. 그 확인이 끝나면 즉시 다시
-- 20261215_enable_rls_all_tables.sql 을 적용한다.

begin;

alter table if exists public.bookings               disable row level security;
alter table if exists public.customer_consents      disable row level security;
alter table if exists public.customers              disable row level security;
alter table if exists public.disputes               disable row level security;
alter table if exists public.payment_transactions   disable row level security;
alter table if exists public.price_benchmarks       disable row level security;
alter table if exists public.price_estimates        disable row level security;
alter table if exists public.provider_quotes        disable row level security;
alter table if exists public.provider_service_areas disable row level security;
alter table if exists public.provider_services      disable row level security;
alter table if exists public.providers              disable row level security;
alter table if exists public.quote_items            disable row level security;
alter table if exists public.quote_scorecards       disable row level security;
alter table if exists public.recommendation_runs    disable row level security;
alter table if exists public.refund_requests        disable row level security;
alter table if exists public.reviews                disable row level security;
alter table if exists public.service_categories     disable row level security;
alter table if exists public.service_events         disable row level security;
alter table if exists public.service_requests       disable row level security;
alter table if exists public.settlements            disable row level security;
alter table if exists public.transaction_ledger     disable row level security;

commit;
