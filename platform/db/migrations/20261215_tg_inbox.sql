-- 텔레그램 수신 큐 tg_inbox (2026-12-15 초안 — 운영 적용은 대표 승인 사항)
--
-- Why a table: the webhook must answer in about a second, but the answer itself
-- (라우팅·시트 조회·마진 계산·Gemini 초안) takes seconds and sometimes a minute.
-- So the webhook only records the update here and returns; the worker drains
-- this table and answers. The same table lets the 5-minute action work in both
-- modes: polling reads `getUpdates`, webhook mode reads "handled_at is null".
--
-- Design notes:
--  * `update_id` is Telegram's own id and is the primary key. A webhook retry
--    for the same update cannot create a second row, and it cannot be answered
--    twice by accident.
--  * `kind` keeps the button flow equal to polling: `getUpdates` delivers
--    `message` and `callback_query`, and a callback carries `data` (not text)
--    plus the id needed to stop the button spinner. Without these two columns
--    the switch to webhook would silently drop inline buttons.
--  * `handled_at` null = still waiting. The partial index makes the worker's
--    one query cheap no matter how much history piles up.
--  * RLS on with no policy: only the service role (the API and the worker)
--    reads or writes. No anon or authenticated grant is made.
--  * Messages are 대표's own commands. They are read once and answered; the
--    archive is not needed for business records (sheets hold those), so a
--    periodic delete of rows older than 30 days is acceptable and noted in
--    platform/docs/telegram-webhook.md.

create table if not exists public.tg_inbox (
  update_id    bigint primary key,
  chat_id      bigint not null,
  kind         text not null default 'message' check (kind in ('message', 'callback')),
  text         text check (text is null or char_length(text) <= 4000),
  callback_id  text,
  received_at  timestamptz not null default now(),
  handled_at   timestamptz,
  reply        text
);

comment on table public.tg_inbox is
  '텔레그램 웹훅이 접수한 업데이트. handled_at이 비어 있으면 워커가 아직 답하지 않은 건.';
comment on column public.tg_inbox.kind is
  'message=일반 메시지, callback=인라인 버튼 입력(text에 callback data가 들어간다).';
comment on column public.tg_inbox.callback_id is
  'callback일 때만. 워커가 answerCallbackQuery로 버튼 스피너를 끄는 데 쓴다.';
comment on column public.tg_inbox.reply is
  '워커가 실제로 보낸 답(감사·재현용). 길면 잘라 저장한다.';

create index if not exists tg_inbox_unhandled_idx
  on public.tg_inbox (update_id)
  where handled_at is null;

create index if not exists tg_inbox_received_at_idx
  on public.tg_inbox (received_at desc);

alter table public.tg_inbox enable row level security;

-- No policies on purpose: service role bypasses RLS, anon/authenticated see nothing.
revoke all on public.tg_inbox from anon, authenticated;
