-- 180일이 지나면 상태와 관계없이 파기하고, 종료·취소된 요청은 그때 바로 파기한다.
create or replace function public.purge_expired_b2b_quotes(p_today date default current_date)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare deleted integer;
begin
  delete from public.b2b_quote_requests
   where purge_after <= p_today
      or status in ('CLOSED', 'CANCELLED');
  get diagnostics deleted = row_count;
  return deleted;
end;
$$;
revoke all on function public.purge_expired_b2b_quotes(date) from public, anon, authenticated;
