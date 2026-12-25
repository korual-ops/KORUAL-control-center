-- 카탈로그 재고 오버레이 catalog_inventory (2026-12-25 초안 — 운영 적용은 대표 승인 사항)
--
-- Why a table: `/api/catalog` used to learn stock only from `platform/lib/catalog.mjs`.
-- Every time Inventory changed (2026-12-25: 재고 0 → 세 구성 품절) a hand-written
-- PR (#98) was needed to keep the public page from advertising a towel that
-- could not ship. This table carries just the stock-derived values from the
-- operating sheet `Inventory` tab (work/sync_catalog_inventory.py upserts them),
-- and `/api/catalog` overlays them on the static catalogue for availability,
-- buy state, the operator sheet_status and the stock note.
--
-- What is NOT here, on purpose: price, cost, commission, margin, B2B tiers.
-- Those are approved facts and stay in code; this table can only ever change
-- whether a known B2C variant is on_sale / preparing / sold_out.
--
-- Design notes:
--  * `sku` is the primary key: one row per B2C variant. The sync script upserts
--    on sku, and a row for a SKU the catalogue does not know is ignored by the
--    API, never sold.
--  * `availability` is the value the API trusts. `sheet_status` is the catalogue
--    label (품절/판매중/판매준비) shown in the operator console; the check keeps
--    the two columns from drifting into a pair the catalogue never produces.
--  * `updated_at` is written by the sync on every change; the API exposes the
--    newest value as `inventory.synced_at` so a stale sync is visible.
--  * RLS is enabled with no policy and anon/authenticated are revoked: only the
--    service role (the API, the sync script) reads or writes. The browser reads
--    stock only through `/api/catalog`, never from this table.
--
-- 적용 전 확인 (읽기 전용):
--   select to_regclass('public.catalog_inventory');   -- null 이어야 한다
-- 적용 후 확인:
--   select sku, sheet_status, availability, updated_at
--     from public.catalog_inventory order by sku;      -- sync 전에는 0행
--   select relrowsecurity from pg_class
--    where oid = 'public.catalog_inventory'::regclass; -- true
--
-- 적용은 하지 않았다. 운영 DB 변경은 대표 승인 사항이고, 승인 뒤 Supabase SQL
-- Editor(또는 Management API)에서 이 파일을 그대로 실행한 다음
-- `python3 work/sync_catalog_inventory.py`를 한 번 돌린다.
-- 되돌리기: 이 테이블을 지우면 API가 정적 카탈로그로 돌아간다(fail-safe).
--   drop table if exists public.catalog_inventory;

begin;

create table if not exists public.catalog_inventory (
  sku          text primary key
               check (sku ~ '^[A-Z0-9][A-Z0-9-]{3,39}$'),
  sheet_status text not null
               check (sheet_status in ('품절', '판매중', '판매준비')),
  availability text not null
               check (availability in ('sold_out', 'on_sale', 'preparing')),
  updated_at   timestamptz not null default now(),
  constraint catalog_inventory_status_matches_availability check (
    (availability = 'sold_out'  and sheet_status = '품절')   or
    (availability = 'on_sale'   and sheet_status = '판매중') or
    (availability = 'preparing' and sheet_status = '판매준비')
  )
);

comment on table public.catalog_inventory is
  '운영시트 Inventory 재고 상태를 /api/catalog에 얹는 오버레이. 가격·원가는 여기 없다.';
comment on column public.catalog_inventory.sheet_status is
  '운영 콘솔에 보이는 카탈로그 라벨(품절/판매중/판매준비). availability에서 파생된 값만 허용한다.';
comment on column public.catalog_inventory.availability is
  '공개 카탈로그 availability(on_sale/preparing/sold_out). API가 신뢰하는 값은 이 열뿐이다.';
comment on column public.catalog_inventory.updated_at is
  'sync 스크립트가 변경 시각으로 갱신한다. /api/catalog의 inventory.synced_at으로 노출된다.';

alter table public.catalog_inventory enable row level security;

-- No policies on purpose: service role bypasses RLS, anon/authenticated see nothing.
revoke all on public.catalog_inventory from anon, authenticated;

commit;
