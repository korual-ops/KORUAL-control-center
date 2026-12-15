-- RLS 전면 활성 — 서비스 롤 말고는 아무도 읽지 못하게 (2026-12-15 초안 · 운영 적용은 대표 승인 사항)
--
-- 실측 근거 (2026-12-15 18:20, Supabase project oycuijyfnzsgyoisldki):
--   public 스키마 테이블 40개 중 21개가 relrowsecurity = false 였다.
--   (bookings, customer_consents, customers, disputes, payment_transactions,
--    price_benchmarks, price_estimates, provider_quotes, provider_service_areas,
--    provider_services, providers, quote_items, quote_scorecards,
--    recommendation_runs, refund_requests, reviews, service_categories,
--    service_events, service_requests, settlements, transaction_ledger)
--   나머지 19개는 이미 RLS가 켜져 있었다.
--
-- 지금 노출은 0이다. anon·authenticated는 이 40개 테이블에 테이블 권한 자체가
-- 없어서 전부 `401 / 42501 permission denied`다(anon 키로 실측). 문제는 그 방어가
-- GRANT 한 줄에만 걸려 있다는 점이다. 누군가 Supabase 대시보드에서 "Enable read
-- access"를 누르거나 `GRANT SELECT ... TO anon`을 실행하는 순간 고객 이름·연락처·
-- 결제·정산 행이 전부 열린다. RLS를 켜 두면 같은 실수를 해도 정책이 없으므로
-- 여전히 0행이다. 방어를 두 겹으로 만드는 것이 이 마이그레이션의 목적이다.
--
-- 설계:
--   * 21개 테이블 모두 `enable row level security` + 정책 없음.
--     서비스 롤(service_role)과 postgres는 BYPASSRLS라 API·BFF·스케줄 작업은
--     그대로 동작한다(2026-12-15 실측: 두 롤 모두 rolbypassrls = true).
--     anon·authenticated는 정책이 없으므로 어떤 행도 볼 수 없다.
--   * SECURITY DEFINER 함수 21개는 전부 postgres 소유라 RLS에 막히지 않는다
--     (실측: proowner = postgres, proconfig = search_path 고정).
--   * 뷰 3개(marketplace_exposure_health, provider_confirmation_metrics,
--     provider_exposure_metrics)는 security_invoker = true 이므로 뷰를 통한
--     우회가 없다(실측).
--   * 공개 읽기가 필요한 테이블은 없다. `service_categories` 6행조차 브라우저가
--     직접 읽지 않는다 — 고객 화면의 카테고리는 `/api/catalog`가 코드에서 내려주고,
--     이 테이블은 서버(서비스 롤)만 읽는다. 그래서 SELECT 정책을 열지 않는다.
--     나중에 정말 공개 읽기가 필요해지면 그때 `GRANT SELECT` + 정책을 한 쌍으로
--     추가한다(GRANT만 추가하는 일이 없도록 이 파일에 적어 둔다).
--   * `revoke ... from anon, authenticated`는 현재 권한이 이미 없어도 남긴다.
--     권한이 생겼던 흔적이 있으면 함께 지우고, 이 파일을 다시 돌려도 같은 상태가
--     되도록(멱등) 하기 위해서다.
--
-- 적용 전 확인 (읽기 전용):
--   select c.relname
--     from pg_class c join pg_namespace n on n.oid = c.relnamespace
--    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity = false
--    order by 1;                                   -- 21행이어야 한다
--   select count(*) from public.providers;         -- 적용 전후 값이 같아야 한다
--
-- 적용 후 확인:
--   같은 쿼리 → 0행. 그리고 platform/db/verify-anon-access.mjs 로 anon 키가
--   모든 테이블에서 401/403인지 확인한다.
--
-- 적용은 하지 않았다. 운영 DB 변경은 대표 승인 사항이고, 승인 뒤 Supabase SQL
-- Editor(또는 Management API)에서 이 파일을 그대로 실행한다.

begin;

-- 1) 대상 테이블이 실제로 있는지 먼저 확인한다. `alter table if exists`는 오타를
--    조용히 넘기므로, 이름 하나가 틀리면 그 테이블만 무방비로 남는다.
do $$
declare
  v_missing text;
begin
  select string_agg(t, ', ' order by t) into v_missing
    from unnest(array[
      'bookings', 'customer_consents', 'customers', 'disputes',
      'payment_transactions', 'price_benchmarks', 'price_estimates',
      'provider_quotes', 'provider_service_areas', 'provider_services',
      'providers', 'quote_items', 'quote_scorecards', 'recommendation_runs',
      'refund_requests', 'reviews', 'service_categories', 'service_events',
      'service_requests', 'settlements', 'transaction_ledger'
    ]) as t
   where to_regclass('public.' || t) is null;

  if v_missing is not null then
    raise exception 'RLS migration aborted: tables not found: %', v_missing;
  end if;
end $$;

-- 2) RLS 활성 — 정책 없음(기본 거부).
alter table if exists public.bookings             enable row level security;
alter table if exists public.customer_consents    enable row level security;
alter table if exists public.customers            enable row level security;
alter table if exists public.disputes             enable row level security;
alter table if exists public.payment_transactions enable row level security;
alter table if exists public.price_benchmarks     enable row level security;
alter table if exists public.price_estimates      enable row level security;
alter table if exists public.provider_quotes      enable row level security;
alter table if exists public.provider_service_areas enable row level security;
alter table if exists public.provider_services    enable row level security;
alter table if exists public.providers            enable row level security;
alter table if exists public.quote_items          enable row level security;
alter table if exists public.quote_scorecards     enable row level security;
alter table if exists public.recommendation_runs  enable row level security;
alter table if exists public.refund_requests      enable row level security;
alter table if exists public.reviews              enable row level security;
alter table if exists public.service_categories   enable row level security;
alter table if exists public.service_events       enable row level security;
alter table if exists public.service_requests     enable row level security;
alter table if exists public.settlements          enable row level security;
alter table if exists public.transaction_ledger   enable row level security;

-- 3) 테이블 권한은 그대로 두되, 고객 롤에서 명시적으로 걷어낸다(멱등).
revoke all on table public.bookings               from anon, authenticated;
revoke all on table public.customer_consents      from anon, authenticated;
revoke all on table public.customers              from anon, authenticated;
revoke all on table public.disputes               from anon, authenticated;
revoke all on table public.payment_transactions   from anon, authenticated;
revoke all on table public.price_benchmarks       from anon, authenticated;
revoke all on table public.price_estimates        from anon, authenticated;
revoke all on table public.provider_quotes        from anon, authenticated;
revoke all on table public.provider_service_areas from anon, authenticated;
revoke all on table public.provider_services      from anon, authenticated;
revoke all on table public.providers              from anon, authenticated;
revoke all on table public.quote_items            from anon, authenticated;
revoke all on table public.quote_scorecards       from anon, authenticated;
revoke all on table public.recommendation_runs    from anon, authenticated;
revoke all on table public.refund_requests        from anon, authenticated;
revoke all on table public.reviews                from anon, authenticated;
revoke all on table public.service_categories     from anon, authenticated;
revoke all on table public.service_events         from anon, authenticated;
revoke all on table public.service_requests       from anon, authenticated;
revoke all on table public.settlements            from anon, authenticated;
revoke all on table public.transaction_ledger     from anon, authenticated;

-- 4) 이 트랜잭션 끝에 'RLS가 꺼진 테이블'이 하나라도 남아 있으면 커밋하지 않는다.
--    위 목록에 없던 새 테이블이 방금 생겼다면 여기서 멈추고, 그 테이블을 이 파일에
--    추가하거나 그 테이블을 만든 마이그레이션에서 RLS를 켜야 한다.
do $$
declare
  v_open text;
begin
  select string_agg(c.relname, ', ' order by c.relname) into v_open
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind = 'r'
     and c.relrowsecurity = false;

  if v_open is not null then
    raise exception 'RLS migration aborted: still unprotected: %', v_open;
  end if;
end $$;

commit;

-- 되돌리기: platform/db/migrations/20261215_enable_rls_all_tables_down.sql
-- (같은 21개 테이블의 RLS만 끈다. 데이터·권한은 건드리지 않는다.)
