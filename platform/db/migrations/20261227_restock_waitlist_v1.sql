-- 재입고 알림 대기 restock_waitlist (2026-12-27 초안 — 운영 적용은 대표 승인 사항)
--
-- Why a table: KORUAL BATH TOWEL의 B2C 구성 3종(P000000N, P000000N-2, P000000N-4)이
-- 모두 품절(sold_out)이라 상품 페이지 방문자가 구매 대신 이탈한다. 품절 중에
-- 「재입고 알림 신청」을 받아 두면, 입고되는 날 연락할 수 있는 리드가 남는다.
--   * 공개 신청: POST /api/restock-waitlist (상품 페이지 product.html의 미니 폼)
--   * 운영자 조회: GET /api/operator/restock-waitlist (ADMIN·MANAGER 전용, 연락처 마스킹)
--
-- What is stored, and what is NOT:
--   * sku             신청한 구성의 SKU — B2C 구성 3종만 허용한다(check).
--   * contact         이메일(소문자 정규화) 또는 휴대폰(숫자만 정규화).
--                     형식은 서버(platform/lib/restock-waitlist.mjs)가 먼저 검증한다.
--   * contact_type    'email' | 'phone' — 연락처 종류.
--   * consent_version 동의 문구 버전(예: '2026-12-27'). 문구가 바뀌면 값을 올린다.
--   * consent_at      동의 시각(timestamptz).
--   * status          'waiting'(대기) | 'notified'(알림 발송) | 'cancelled'(신청 취소).
--   * created_at      신청 시각(timestamptz default now()).
--   주민등록번호·카드·계좌·상세 주소는 받지 않는다. 결제 정보도 없다.
--
-- Design notes:
--   * 중복 방지: 같은 (sku, contact)가 'waiting'인 동안에는 한 행만 남는다.
--     부분 유니크 인덱스(where status = 'waiting')가 막고, 공개 API는 409 충돌을
--     중복 신청으로 보고 개인정보를 노출하지 않는 같은 성공 응답을 돌려준다.
--     알림을 보내 'notified'가 된 뒤 같은 사람이 다시 신청하는 것은 새 대기 행이다.
--   * RLS는 켜고 정책은 두지 않는다. service role(API)만 읽고 쓰며
--     anon/authenticated는 권한을 회수한다. 브라우저는 공개 POST(/api/restock-waitlist)로
--     신청만 하고, 조회는 운영자 세션을 거친 /api/operator/restock-waitlist로만 한다.
--   * 운영자 응답의 연락처는 서버가 마스킹한 뒤에만 싣는다(원문 연락처는 응답에 없다).
--   * 보유 기간은 180일(문구 버전 2026-12-27)이다. 알림 발송 완료·신청 취소 시에는
--     상태만 바꾸지 않고 행을 지운다(운영자 수동 정리 또는 후속 정리 작업).
--
-- 적용 전 확인 (읽기 전용):
--   select to_regclass('public.restock_waitlist');   -- null 이어야 한다
-- 적용 후 확인:
--   select relrowsecurity from pg_class
--    where oid = 'public.restock_waitlist'::regclass;                 -- true
--   select sku, status, count(*) from public.restock_waitlist
--    group by sku, status order by sku, status;                       -- 신청 전에는 0행
--   select indexname from pg_indexes
--    where tablename = 'restock_waitlist';                            -- 부분 유니크 인덱스 포함
--
-- 적용은 하지 않았다. 운영 DB 변경은 대표 승인 사항이고, 승인 뒤 Supabase SQL
-- Editor에서 이 파일의 begin;~commit; 본문을 그대로 실행한다. 그 전까지 두 API는
-- fail-safe로 답한다 — 공개 POST는 503(WAITLIST_STORE_UNAVAILABLE),
-- 운영자 GET은 available:false(RESTOCK_WAITLIST_TABLE_MISSING) 빈 상태.
-- 되돌리기: drop table if exists public.restock_waitlist;

begin;

create table if not exists public.restock_waitlist (
  id              bigserial primary key,
  sku             text not null
                  check (sku in ('P000000N', 'P000000N-2', 'P000000N-4')),
  contact         text not null
                  check (char_length(contact) between 3 and 254),
  contact_type    text not null
                  check (contact_type in ('email', 'phone')),
  consent_version text not null
                  check (char_length(consent_version) between 1 and 40),
  consent_at      timestamptz not null default now(),
  status          text not null default 'waiting'
                  check (status in ('waiting', 'notified', 'cancelled')),
  created_at      timestamptz not null default now()
);

comment on table public.restock_waitlist is
  '품절 SKU 재입고 알림 신청 대기(waitlist). POST /api/restock-waitlist가 한 행을 넣고, GET /api/operator/restock-waitlist가 마스킹한 목록을 읽는다.';
comment on column public.restock_waitlist.sku is
  '신청한 구성의 SKU — P000000N(1장) / P000000N-2(2장 세트) / P000000N-4(4장 세트).';
comment on column public.restock_waitlist.contact is
  '연락처 — 이메일은 소문자로, 휴대폰은 숫자만 남겨 정규화한 값. 응답에는 마스킹해서만 싣는다.';
comment on column public.restock_waitlist.contact_type is
  '연락처 종류 — email | phone.';
comment on column public.restock_waitlist.consent_version is
  '개인정보 수집·이용 동의 문구 버전(예: 2026-12-27). 문구가 바뀌면 값을 올린다.';
comment on column public.restock_waitlist.consent_at is
  '개인정보 수집·이용에 동의한 시각(timestamptz).';
comment on column public.restock_waitlist.status is
  'waiting(대기 중) | notified(알림 발송) | cancelled(신청 취소). waiting인 행만 중복을 막는다.';
comment on column public.restock_waitlist.created_at is
  '재입고 알림 신청을 접수한 시각(timestamptz).';

-- 같은 (sku, contact)의 'waiting' 행은 하나만 — 중복 신청은 서버가 409로 보고 안전한 성공 응답을 돌려준다.
create unique index if not exists restock_waitlist_waiting_uidx
  on public.restock_waitlist (sku, contact)
  where status = 'waiting';

-- 운영자 화면: 최신 신청 순(created_at desc, id desc).
create index if not exists restock_waitlist_created_idx
  on public.restock_waitlist (created_at desc, id desc);

alter table public.restock_waitlist enable row level security;

-- No policies on purpose: service role bypasses RLS, anon/authenticated see nothing.
revoke all on public.restock_waitlist from anon, authenticated;
revoke all on sequence public.restock_waitlist_id_seq from anon, authenticated;

commit;
