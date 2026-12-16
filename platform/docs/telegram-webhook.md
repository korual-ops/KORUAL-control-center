# 텔레그램 즉답 웹훅 (2026-12-15 전환 완료)

대표가 텔레그램으로 보낸 말에 **접수 확인(ack)을 약 1초 안에** 답하게 하는 경로.
2026-12-15 PR #51(`a86abfc`)로 `main`에 머지됐고, 같은 날 14:23 KST에 운영 전환을
마쳤다. 그전에는 5분마다 `getUpdates`를 확인하는 폴링뿐이라 답이 최대 5분 늦었고,
예약 작업의 간격 하한이 5분이라 폴링으로는 더 줄일 수 없었다.

지금은 이렇게 동작한다.

- **접수**(`POST /api/telegram`, 즉시): 검증·대표 chat 확인 뒤 `tg_inbox`에 update를
  저장하고 짧은 ack을 보낸다.
- **답장**(5분 주기 예약 작업): 워커가 `tg_inbox`의 `handled_at IS NULL` 행을 꺼내
  기존 라우팅(`work/korual.py`)으로 답하고 `handled_at`을 기록한다. **실제 답장은
  여전히 최대 5분 지연**이다.
- 대기 행이 없으면 같은 `check.sh`가 `work/quote_watch.py check`로 새 B2B 견적 요청을
  본다(2026-12-15 17:47 추가).

## 구조 — 답은 웹훅이 하지 않는다

```
텔레그램 → POST /api/telegram
             1) X-Telegram-Bot-Api-Secret-Token 검증 (틀리면 401)
             2) TELEGRAM_CHAT_ID의 chat만 통과 (남의 chat은 200으로 무시)
             3) tg_inbox에 update 저장 (update_id 기본키 → 재전송 중복 없음)
             4) sendMessage로 짧은 ack ("받았어요 — 확인하고 바로 답할게요")
             5) 200 응답 (텔레그램 재시도 방지)
                          ↓
예약 작업(5분) check.sh → 모드가 webhook이면 tg_inbox의 handled_at IS NULL 확인
                          ↓ 대기 행이 없으면 work/quote_watch.py check
work/telegram_inbox.py worker → 기존 라우팅(work/korual.py)으로 답 → handled_at 기록
```

답을 웹훅 안에서 하지 않는 이유: 라우터가 시트 조회·마진 계산·Gemini 초안을 하느라
수 초에서 수십 초 걸린다. 텔레그램은 그 전에 웹훅 호출을 끊고 재시도하므로, 안에서
답하면 같은 일을 여러 번 하거나 타임아웃이 난다. 접수(1초)와 답변(워커)을 나눈다.

부수 효과로 명령 하나에 메시지가 두 번 온다(ack + 실제 답). 즉답이 목적이므로 의도된
동작이다.

## 파일과 현재 상태

| 파일 | 역할 | 상태 (2026-12-15 14:23 KST 전환 시점) |
| --- | --- | --- |
| `platform/api/telegram.js` | 웹훅 엔드포인트(검증·저장·ack) | `main` 머지(#51)·프로덕션 배포. `GET /api/telegram` 405 확인 |
| `platform/lib/telegram-inbox.mjs` | tg_inbox 저장소(PostgREST) | `main` 머지(#51)·배포 |
| `platform/db/migrations/20261215_tg_inbox.sql` | 테이블·RLS·인덱스 | **운영 적용 완료** — Management API 201, `count(*)`=0, `relrowsecurity`=true, PostgREST 200 `[]` |
| `platform/test/telegram-webhook.test.js` | 15개 시험(네트워크 없음) | `main` 머지, 통과 |
| `work/telegram_inbox.py` | 웹훅 모드 큐 소비자(`mode`·`check`·`worker`·`pending`) | 작업공간 운영 스크립트 |
| `work/check_tg_inbox.sh` | 듀얼 모드 check.sh 초안 | 작업공간 파일. 운영 `check.sh`는 이 초안을 바탕으로 교체된 판본(아래) |
| `work/tg_webhook.py` | 웹훅 등록·조회·삭제(`set`·`info`·`delete`) | 작업공간 운영 스크립트 |

`work/` 파일들은 저장소 밖 운영 스크립트다(`work/korual.py`와 같은 자리). 표의 "운영"
값은 전환 시점 실측이고, 그 뒤 상태(웹훅 등록·환경변수)는 `python3 work/tg_webhook.py info`로
다시 확인한다.

## 운영 전환 기록 — 2026-12-15 14:23 KST 완료

아래 1~6은 그날 순서대로 끝냈다. 재전환하거나 새 환경에 올릴 때는 **대표 승인 뒤에**
같은 순서를 지킨다.

1. **SQL 적용** (프로젝트 ref `oycuijyfnzsgyoisldki`) — 완료
   - `platform/db/migrations/20261215_tg_inbox.sql`을 Management API로 실행(HTTP 201).
   - 확인: `select count(*) from public.tg_inbox;` → 0, `relrowsecurity` = true,
     PostgREST 200 `[]`.
   - Management API 방법: `POST https://api.supabase.com/v1/projects/oycuijyfnzsgyoisldki/database/query`
     (헤더 `Authorization: Bearer $SUPABASE_ACCESS_TOKEN`, 본문 `{"query": "<파일 내용>"}`).
2. **Vercel 환경변수 3건 추가** (프로젝트 `korual-control-center`, production) — 완료
   - `TELEGRAM_WEBHOOK_SECRET` — `openssl rand -hex 32` (앞에 `A-Za-z0-9_-`만 쓴다. 텔레그램 secret_token 규칙)
   - `TELEGRAM_BOT_TOKEN` — 금고의 `TELEGRAM_BOT_TOKEN` 값
   - `TELEGRAM_CHAT_ID` — 금고의 `TELEGRAM_CHAT_ID` 값
   - 이미 있던 `SUPABASE_URL`·`SUPABASE_SECRET_KEY`는 그대로 쓴다.
3. **배포** — 완료
   - `dpl_8QRj88otYoRdMmjrZGMYG9rUALFy` READY → PROMOTED.
   - `/api/health` 200, `/api/telegram` GET → 405 확인.
4. **수신 모드 전환** — 완료
   - `scheduled-actions/🔔-주문-견적-알림/check.sh`를 `work/check_tg_inbox.sh` 계열로 교체,
     이전 판본은 `state/check.sh.polling.bak`에 백업했다.
   - `action.md`의 worker 명령을 `python3 work/telegram_inbox.py worker`로 바꿨다.
   - `state/telegram_transport.json`에 `{"mode": "webhook"}`을 썼다.
   - 교체 직후 `check.sh`가 `SUPABASE_SERVICE_KEY`를 넘기지 않아 exit 2로 한 번 실패했다.
     `check.sh`가 그 값을 넘기도록 고쳐 조용한 상태(exit 1)로 돌아온 것을 확인했다.
   - 17:47에는 웹훅 전환으로 새 주문·견적 알림이 열릴 계기가 사라진 것을 발견해, 대기
     행이 없을 때 `work/quote_watch.py check`를 부르도록 `check.sh`를 다시 이었다.
5. **웹훅 등록** — 완료
   ```
   python3 work/tg_webhook.py set
   ```
   또는 직접:
   ```
   curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
     -d url="https://korual-control-center.vercel.app/api/telegram" \
     -d secret_token="$TELEGRAM_WEBHOOK_SECRET" \
     -d 'allowed_updates=["message","callback_query"]'
   ```
   응답 `{"ok":true,"result":true,"description":"Webhook was set"}` 확인.
6. **검증** — 전환 시점 확인 항목
   - `getWebhookInfo`: `url` 등록, `pending_update_count` 0, `last_error_message` 없음.
   - 보안 실측(사용자 방에 시험 메시지는 보내지 않음): 시크릿 없이 POST 401, 틀린 64자
     시크릿 401, 맞는 시크릿 + 남의 chat(`999999999`)은 200 `{"ok":true,"ignored":"foreign_chat"}`
     이고 저장·ack 없음, `tg_inbox` 0행 유지.
   - 대표가 직접 텔레그램에 한 줄 보낸 뒤: 1초 안에 ack이 오고, 다음 워커 회차(최대 5분)에
     실제 답이 오는지.
   - `select update_id, kind, text, received_at, handled_at from tg_inbox order by update_id desc limit 5;`

## 되돌리기 (폴링으로 복귀)

1. `python3 work/tg_webhook.py delete` (또는
   `curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/deleteWebhook"`) — 이후
   `getUpdates`가 다시 동작한다(409 해소).
2. `state/telegram_transport.json`을 지우거나 `{"mode": "polling"}`으로 바꾼다.
3. 예약 작업 폴더에서 `cp state/check.sh.polling.bak check.sh`, `action.md`의 worker 줄을
   `python3 work/korual.py tg worker`로 되돌린다.
4. 웹훅으로 이미 접수된 행은 `tg_inbox`에 남아 있지만, 폴링 모드에서는 아무도 읽지 않는다.
   필요하면 그 행들의 `text`를 보고 수동으로 답하거나 그대로 둔다(30일 뒤 정리 대상).
5. 텔레그램은 웹훅으로 넘긴 업데이트를 확정 처리하므로, 복귀 뒤 `getUpdates`가 같은
   메시지를 다시 주지는 않는다. `state/telegram_offset.json`은 그대로 둬도 된다.
   `state/answered.json`이 update_id로 한 번 더 막아 준다.

## 위험과 한계 (전환 중 메시지 누락·중복)

- **누락**: 웹훅 접수는 저장이 성공해야 ack를 보낸다. 저장 실패면 ack 없이 503으로
  응답해 텔레그램이 재시도하게 한다. 재시도가 모두 실패하면 그 메시지는 큐에 없다
  (대표는 ack을 못 받았으므로 다시 보낼 수 있다). `update_id`가 기본키라 재시도가
  중복 행을 만들지 않는다.
- **중복**: 워커가 답을 보낸 뒤 `handled_at` 기록이 실패하면 다음 회차에 같은 행을 다시
  답한다(답이 두 번). 지금 폴링 워커도 `answered.json` 저장이 실패하면 같은 일이 생긴다.
  웹훅 모드에서는 `handled_at`이 그 역할을 하고, `answered.json`도 함께 쓴다.
- **전환 창**: 4번(모드 전환)과 5번(웹훅 등록) 사이에는 check.sh가 getUpdates도
  tg_inbox도 아니고 아무것도 보지 않는다. 그 사이 메시지는 텔레그램이 보관하다가
  등록 순간 웹훅으로 들어오므로 잃지 않는다. 반대로 5번을 4번보다 먼저 하면
  getUpdates가 409로 실패해 5분마다 오류 실행이 열린다(메시지는 웹훅으로 가므로 손실은 없다).
- **5분 지연은 남는다**: ack은 1초지만 실제 답은 여전히 워커 회차(최대 5분)다. 답까지
  1초로 만들려면 라우터를 Vercel 함수에서 돌려야 하고, 그건 시트·Gemini 자격증명을
  Vercel로 옮기는 별도 결정이다. 이 웹훅은 그 결정을 하지 않는다.
- **보관**: `tg_inbox`에는 대표 명령 문장이 쌓인다. 업무 기록은 시트에 있으므로
  30일 지난 행은 지워도 된다(`delete from public.tg_inbox where received_at < now() - interval '30 days';`).
- **비밀**: `TELEGRAM_WEBHOOK_SECRET`이 Vercel에 없으면 모든 요청이 401이다(fail closed).
  텔레그램은 그때 `last_error_message: "Wrong response from the webhook: 401 Unauthorized"`를
  보여 준다 — 그것이 보이면 환경변수부터 확인한다.

## 열린 항목

- **봇 토큰 교체 권고**: 봇 토큰이 채팅에 그대로 노출됐다. @BotFather `/revoke`로 교체하라고
  권고해 두었고, 2026-12-15 시점까지 교체 확인은 없다. 교체하면 Vercel의 `TELEGRAM_BOT_TOKEN`과
  작업공간 환경변수도 같은 값으로 바꿔야 한다(교체 여부·시점 확인 필요).
- **worker HTTP 400 간헐 실패**: 2026-12-15 14:37 한 건에서 worker가
  `HTTP Error 400: Bad Request`로 실패했는데, 같은 payload를 수동 전송하면 성공했다.
  원인은 아직 확인되지 않았다.
