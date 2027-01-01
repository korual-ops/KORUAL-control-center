-- 기업위챗(WeCom) 스마트 로봇 콜백 수신 큐 wecom_inbox (2027-01-01)
--
-- Why a table: WeCom expects the callback URL to answer quickly, while the
-- KORUAL router (sheet reads, margin calculations, AI fallback) takes longer.
-- The callback stores the message and the one-use response_url; the existing
-- five-minute worker drains the queue and replies through response_url.
--
-- Design notes:
--  * msgid is WeCom's own callback id and the primary key. A retried callback
--    cannot create a second row or send the answer twice.
--  * response_url is a temporary credential valid for one hour and one use.
--    Only the service role can read this table (RLS on, no policies).
--  * handled_at null = still waiting. Older rows can be deleted after 30 days.
create table if not exists public.wecom_inbox (
  msgid         text primary key,
  userid        text not null,
  chattype      text,
  chatid        text,
  text          text check (text is null or char_length(text) <= 4000),
  response_url  text not null,
  received_at   timestamptz not null default now(),
  handled_at    timestamptz,
  reply         text
);

comment on table public.wecom_inbox is
  '기업위챗 스마트 로봇 콜백이 접수한 메시지. handled_at이 비어 있으면 워커가 아직 답하지 않은 건.';
comment on column public.wecom_inbox.response_url is
  'WeCom이 메시지마다 준 1회용 응답 URL(1시간 유효). 워커가 답을 보내는 데만 쓴다.';

create index if not exists wecom_inbox_unhandled_idx
  on public.wecom_inbox (received_at)
  where handled_at is null;

create index if not exists wecom_inbox_received_at_idx
  on public.wecom_inbox (received_at desc);

alter table public.wecom_inbox enable row level security;
revoke all on public.wecom_inbox from anon, authenticated;
