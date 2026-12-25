-- 자동화 파일럿 기록 pilot_log (2026-12-25 초안 — 운영 적용은 대표 승인 사항)
--
-- Why a table: `work/pilot_dryrun.py` 등이 남기는 `state/pilot_log.jsonl`은
-- 워크스페이스 파일이라 Vercel의 `/cc`가 직접 읽을 수 없다. 이 테이블은
-- `work/sync_pilot_log.py`가 JSONL의 새 줄만 upsert하는 곳이고,
-- `GET /api/operator/pilot-log`가 최근 20건을 최신순으로 읽어 `/cc`
-- 06 시스템·보안의 '자동화 파일럿 보드'에 보여 준다.
--
-- What is NOT here, on purpose: 원문 인자, 환경변수, 토큰, 개인정보. 한 줄은
-- `{at, script, dry_run, summary, ok}`뿐이다. summary는 운영시트 건수·커밋
-- 해시 같은 짧은 결과 문장이고, 300자로 제한한다.
--
-- Design notes:
--  * `id`는 bigserial PK — 최신순 정렬의 tie-breaker(같은 초에 두 스크립트가
--    기록되는 경우가 있다: 2026-12-25 19:19:16 두 줄).
--  * `(at, script, summary, ok)` unique — sync가 `on_conflict`로 upsert하므로
--    같은 JSONL 줄을 두 번 보내도 한 행만 남는다. `at`은 timestamptz라
--    오프셋 표기가 달라도(예: +09:00 vs Z) 같은 시각이면 같은 값이다.
--  * RLS는 켜고 정책은 두지 않는다. service role(동기화 스크립트·API)만 읽고
--    쓰며 anon/authenticated는 권한을 회수한다. 브라우저는 운영자 세션을 거친
--    `/api/operator/pilot-log`로만 읽는다.
--
-- 적용 전 확인 (읽기 전용):
--   select to_regclass('public.pilot_log');   -- null 이어야 한다
-- 적용 후 확인:
--   select id, at, script, dry_run, ok, summary
--     from public.pilot_log order by at desc, id desc limit 20;  -- sync 전에는 0행
--   select relrowsecurity from pg_class
--    where oid = 'public.pilot_log'::regclass;              -- true
--
-- 적용은 하지 않았다. 운영 DB 변경은 대표 승인 사항이고, 승인 뒤 Supabase SQL
-- Editor에서 이 파일의 begin;~commit; 본문을 그대로 실행한 다음
-- `python3 work/sync_pilot_log.py`를 한 번 돌린다. 테이블이 없어도 API는
-- 빈 목록으로 답한다(fail-safe).
-- 되돌리기: drop table if exists public.pilot_log;

begin;

create table if not exists public.pilot_log (
  id         bigserial primary key,
  at         timestamptz not null,
  script     text not null
             check (char_length(script) between 1 and 120),
  dry_run    boolean not null default true,
  summary    text not null
             check (char_length(summary) between 1 and 300),
  ok         boolean not null,
  created_at timestamptz not null default now(),
  constraint pilot_log_record_unique unique (at, script, summary, ok)
);

create index if not exists pilot_log_at_desc_idx
  on public.pilot_log (at desc, id desc);

comment on table public.pilot_log is
  '자동화 파일럿 기록(state/pilot_log.jsonl). work/sync_pilot_log.py가 새 줄만 upsert하고 /api/operator/pilot-log가 최근 20건을 읽는다.';
comment on column public.pilot_log.at is
  '파일럿 기록 시각(JSONL at). KST가 아닌 오프셋도 timestamptz로 같은 시각을 가린다.';
comment on column public.pilot_log.script is
  '실행한 스크립트 파일명(예: sync_automations_sheet.py). 경로·인자는 넣지 않는다.';
comment on column public.pilot_log.dry_run is
  'true = 미리보기(--dry-run), false = 실제 실행 기록.';
comment on column public.pilot_log.summary is
  '한 줄 요약(예: dry-run 자동화 active 25 · inactive 14). 최대 300자.';
comment on column public.pilot_log.ok is
  '파일럿 실행이 실패 없이 끝났는지. false면 /cc 보드에서 실패로 보인다.';
comment on column public.pilot_log.created_at is
  '행이 이 테이블에 들어온 시각. sync가 값을 주지 않으면 now().';

alter table public.pilot_log enable row level security;

-- No policies on purpose: service role bypasses RLS, anon/authenticated see nothing.
revoke all on public.pilot_log from anon, authenticated;
revoke all on sequence public.pilot_log_id_seq from anon, authenticated;

commit;
