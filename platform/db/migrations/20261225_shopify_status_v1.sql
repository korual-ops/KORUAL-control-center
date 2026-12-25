-- Shopify 연동 현황 스냅샷 shopify_status (2026-12-25 초안 — 운영 적용은 대표 승인 사항)
--
-- Why a table: `/cc` 04 채널·마케팅의 'Shopify 스토어' 블록이 보여 줄 값은
-- 두 곳에서 온다.
--   1) Shopify Admin API — 상품 수(productsCount), 공개 상품 수(published_status:published)
--   2) 워크스페이스 state 파일 — 위탁 대기열 pending 수(state/dropship_orders_queue.json),
--      마진 가드 마지막 실행(state/shopify_margin_guard.json),
--      마지막 주문 폴링 시각(scheduled-actions/🛍️-shopify-주문-텔레그램/meta.json)
-- Vercel 함수는 워크스페이스 파일을 읽을 수 없고, Shopify Admin API 토큰은
-- client_credentials로 받은 뒤 하루가 지나면 만료된다. 그래서 워크스페이스의
-- `work/sync_shopify_status.py`가 토큰을 갱신해 두 곳을 읽고 이 테이블의 **한 행**
-- (id = 1)에 스냅샷을 upsert하면, `GET /api/operator/shopify-status`가 그 행을
-- 800ms 타임아웃으로 읽어 `/cc`에 보여 준다.
--
-- What is NOT here, on purpose: 주문자 이름·주소·연락처·이메일, 주문 원문, 토큰,
-- Shop 도메인 계정 정보. 여기에는 집계 숫자와 시각만 있다.
--
-- 적용 전 확인 (읽기 전용):
--   select to_regclass('public.shopify_status');   -- null 이어야 한다
-- 적용 후 확인:
--   select * from public.shopify_status;            -- sync 전에는 0행
--   select relrowsecurity from pg_class
--    where oid = 'public.shopify_status'::regclass; -- true
--
-- 적용은 하지 않았다. 운영 DB 변경은 대표 승인 사항이고, 승인 뒤 Supabase SQL
-- Editor에서 이 파일의 begin;~commit; 본문을 그대로 실행한 다음
-- `python3 work/sync_shopify_status.py`를 한 번 돌린다. 테이블이 없어도 API는
-- 숫자 없이(화면 '—') 이유 코드로 답한다(fail-safe).
-- 되돌리기: drop table if exists public.shopify_status;

begin;

create table if not exists public.shopify_status (
  id                      smallint primary key default 1 check (id = 1),
  shop                    text check (char_length(shop) between 1 and 120),
  products_total          integer check (products_total >= 0),
  products_published      integer check (products_published >= 0),
  queue_pending           integer check (queue_pending >= 0),
  last_order_poll_at      timestamptz,
  margin_guard_at         timestamptz,
  margin_guard_ok         boolean,
  margin_guard_apply      boolean,
  margin_guard_changes    integer check (margin_guard_changes >= 0),
  margin_guard_skipped    integer check (margin_guard_skipped >= 0),
  margin_guard_min_margin numeric(5,4) check (margin_guard_min_margin >= 0 and margin_guard_min_margin <= 1),
  synced_at               timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

comment on table public.shopify_status is
  'Shopify(KORUAL) 연동 현황 단일 행 스냅샷. work/sync_shopify_status.py가 upsert하고 /api/operator/shopify-status가 읽는다.';
comment on column public.shopify_status.id is
  '단일 행 고정 키. 항상 1이다(id = 1 check).';
comment on column public.shopify_status.shop is
  '스토어 도메인(예: fedwyb-x1.myshopify.com). 주문자 개인정보는 넣지 않는다.';
comment on column public.shopify_status.products_total is
  'Shopify Admin API productsCount — 초안·비공개 포함 전체 상품 수.';
comment on column public.shopify_status.products_published is
  'Shopify Admin API productsCount(query: "published_status:published") — 공개 판매 중 상품 수.';
comment on column public.shopify_status.queue_pending is
  '위탁소싱 대기열(state/dropship_orders_queue.json) pending 개수. 파일이 없으면 0.';
comment on column public.shopify_status.last_order_poll_at is
  '주문 폴러(🛍️ Shopify 주문 → 텔레그램 예약 작업)의 마지막 실행 종료 시각.';
comment on column public.shopify_status.margin_guard_at is
  '마진 가드(state/shopify_margin_guard.json) 마지막 실행 시각. 파일이 없으면 null.';
comment on column public.shopify_status.margin_guard_ok is
  '마진 가드 실행이 성공했는지(state ok).';
comment on column public.shopify_status.margin_guard_apply is
  'true = --apply로 실제 가격을 바꿈, false = dry-run.';
comment on column public.shopify_status.margin_guard_changes is
  '마진 가드가 인상한 SKU 수(changes 길이).';
comment on column public.shopify_status.margin_guard_skipped is
  '마진 가드가 건너뛴 SKU 수(skipped 길이).';
comment on column public.shopify_status.margin_guard_min_margin is
  '마진 가드 최소 마진율(0.30 = 30%).';
comment on column public.shopify_status.synced_at is
  '동기화 스크립트가 스냅샷을 만든 시각.';

alter table public.shopify_status enable row level security;

-- No policies on purpose: service role bypasses RLS, anon/authenticated see nothing.
revoke all on public.shopify_status from anon, authenticated;

commit;
