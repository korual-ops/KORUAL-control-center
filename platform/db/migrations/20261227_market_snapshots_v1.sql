-- 외부 자료 스냅샷 market_snapshots (2026-12-27 초안 — 운영 적용은 대표 승인 사항)
--
-- Why a table: 워크스페이스의 `work/collect_external.py`가 하루 한 번 X 공개 검색
-- (중복 제거 건수·검색어별 건수) · CNY→KRW 환율 · 공개 카탈로그 피드 상태를
-- `state/bigdata/external/market_YYYY-MM-DD.json`에 남긴다. 이 파일은 워크스페이스
-- 파일이라 Vercel의 `/cc`가 직접 읽을 수 없다. 이 테이블은
-- `work/sync_market_snapshot.py`가 그 JSON을 하루 한 행으로 upsert하는 곳이고,
-- `GET /api/operator/market-snapshots`가 최근 7일을 최신순으로 읽어 `/cc`
-- 04 채널·마케팅의 '외부 자료·환율·피드 상태' 블록에 보여 준다.
--
-- What is NOT here, on purpose: X 게시물 원문·작성자·프로필, 검색 응답 원문,
-- 토큰, 개인정보. 행에는 집계 숫자·시각·출처 이름과, 다시 계산할 수 있게 원본
-- 요약 JSON(`raw`, 객체만)만 둔다. `raw`에는 게시물 원문이 아니라
-- `work/collect_external.py`가 만든 market JSON(환율·피드 상태·x_summary 집계)만
-- 들어간다.
--
-- Design notes:
--  * `snapshot_date`가 기본 키 — 하루 한 행이다. sync가 `on_conflict=snapshot_date`로
--    upsert하므로 같은 날 몇 번을 돌려도 최신 수집값으로 한 행만 남는다.
--  * `collected_at`은 수집 시각(timestamptz). 원본 JSON의 `collected_at`은 오프셋이
--    없는 KST(`YYYY-MM-DD HH:MM:SS`)이므로 sync가 +09:00으로 읽어 UTC로 바꿔 보낸다.
--  * `fx_cny_krw`는 1 CNY → KRW 환율(예: 199.560966). 0 이하·과대값은 check가 막는다.
--    `fx_source`는 고른 출처의 호스트명(예: open.er-api.com)만 80자 이내로 둔다.
--  * `x_queries`는 `{"검색어": 건수}` 객체(jsonb)만 받는다. 배열·문자열은 check가 막는다.
--  * `feed_*`는 공개 `/api/catalog/feed` 응답의 `inventory.checked_at`·`synced_at`과
--    상품 수·품절 수다. 피드 호출이 실패한 날은 null로 둔다(0으로 채우지 않는다).
--  * `updated_at`은 sync가 값을 주지 않으면 now(). API는 `updated_at`을 그대로 싣는다.
--  * RLS는 켜고 정책은 두지 않는다. service role(동기화 스크립트·API)만 읽고
--    쓰며 anon/authenticated는 권한을 회수한다. 브라우저는 운영자 세션을 거친
--    `/api/operator/market-snapshots`로만 읽는다.
--
-- 적용 전 확인 (읽기 전용):
--   select to_regclass('public.market_snapshots');   -- null 이어야 한다
-- 적용 후 확인:
--   select snapshot_date, collected_at, fx_cny_krw, fx_source, x_unique_posts
--     from public.market_snapshots order by snapshot_date desc limit 7;  -- sync 전에는 0행
--   select relrowsecurity from pg_class
--    where oid = 'public.market_snapshots'::regclass;                  -- true
--
-- 적용은 하지 않았다. 운영 DB 변경은 대표 승인 사항이고, 승인 뒤 Supabase SQL
-- Editor에서 이 파일의 begin;~commit; 본문을 그대로 실행한 다음
-- `python3 work/sync_market_snapshot.py`를 한 번 돌린다. 테이블이 없어도 API는
-- 빈 목록과 이유 코드로 답한다(fail-safe).
-- 되돌리기: drop table if exists public.market_snapshots;

begin;

create table if not exists public.market_snapshots (
  snapshot_date       date primary key,
  collected_at        timestamptz not null,
  fx_cny_krw          numeric(12,6)
                      check (fx_cny_krw is null or (fx_cny_krw > 0 and fx_cny_krw < 100000)),
  fx_source           text
                      check (fx_source is null or char_length(fx_source) between 1 and 80),
  x_unique_posts      integer
                      check (x_unique_posts is null or (x_unique_posts >= 0 and x_unique_posts <= 1000000)),
  x_queries           jsonb not null default '{}'::jsonb
                      check (jsonb_typeof(x_queries) = 'object'),
  feed_checked_at     timestamptz,
  feed_synced_at      timestamptz,
  feed_items_count    integer
                      check (feed_items_count is null or (feed_items_count >= 0 and feed_items_count <= 100000)),
  feed_sold_out_count integer
                      check (feed_sold_out_count is null or (feed_sold_out_count >= 0 and feed_sold_out_count <= 100000)),
  raw                 jsonb not null default '{}'::jsonb
                      check (jsonb_typeof(raw) = 'object'),
  updated_at          timestamptz not null default now()
);

comment on table public.market_snapshots is
  '외부 자료 스냅샷(하루 한 행). work/sync_market_snapshot.py가 state/bigdata/external/market_YYYY-MM-DD.json을 upsert하고 /api/operator/market-snapshots가 최근 7일을 읽는다.';
comment on column public.market_snapshots.snapshot_date is
  '수집 기준일(KST 날짜, YYYY-MM-DD). 기본 키라 하루 한 행만 남는다.';
comment on column public.market_snapshots.collected_at is
  '수집 시각(timestamptz). 원본의 오프셋 없는 KST 시각을 sync가 +09:00으로 읽어 UTC로 저장한다.';
comment on column public.market_snapshots.fx_cny_krw is
  '1 CNY → KRW 환율(fx_cny_krw.primary_rate). 예: 199.560966.';
comment on column public.market_snapshots.fx_source is
  '고른 환율 출처 호스트명(fx_cny_krw.primary_source). 예: open.er-api.com.';
comment on column public.market_snapshots.x_unique_posts is
  'X 공개 검색 중복 제거 건수(x_summary.unique_posts). 게시물 원문·작성자는 저장하지 않는다.';
comment on column public.market_snapshots.x_queries is
  '검색어별 건수(x_summary.queries) — {"검색어": 건수} 객체. 최대 20개 키.';
comment on column public.market_snapshots.feed_checked_at is
  '공개 /api/catalog/feed inventory.checked_at — 재고가 그대로인지 마지막으로 확인한 시각.';
comment on column public.market_snapshots.feed_synced_at is
  '공개 /api/catalog/feed inventory.synced_at — catalog_inventory 마지막 동기화 시각.';
comment on column public.market_snapshots.feed_items_count is
  '공개 피드 items 개수. 피드 호출 실패면 null.';
comment on column public.market_snapshots.feed_sold_out_count is
  '공개 피드에서 availability=sold_out인 items 개수. 피드 호출 실패면 null.';
comment on column public.market_snapshots.raw is
  '원본 market JSON 요약(객체). 환율 보조 출처·total_raw 등. API는 SELECT하지 않는다.';
comment on column public.market_snapshots.updated_at is
  '행이 마지막으로 upsert된 시각. sync가 값을 주지 않으면 now().';

alter table public.market_snapshots enable row level security;

-- No policies on purpose: service role bypasses RLS, anon/authenticated see nothing.
revoke all on public.market_snapshots from anon, authenticated;

commit;
