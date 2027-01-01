-- KORUAL — 재입고 알림 대기 명단 180일 보유기간 파기
-- 개인정보 수집 동의 문구의 보유기간(180일)과 동일하게 동작한다.
-- 적용: Supabase SQL Editor에서 실행.

create or replace function public.purge_expired_restock_waitlist(p_today date)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  deleted_count integer;
begin
  delete from public.restock_waitlist
  where created_at < (p_today - interval '180 days')
     or status = 'cancelled';
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

revoke all on function public.purge_expired_restock_waitlist(date) from public;
revoke all on function public.purge_expired_restock_waitlist(date) from anon, authenticated;

comment on function public.purge_expired_restock_waitlist(date) is
  '재입고 알림 신청 중 created_at이 180일을 넘긴 행과 취소(cancelled) 행을 삭제하고 건수를 반환한다.';
