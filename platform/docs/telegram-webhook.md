# 텔레그램 즉답 웹훅 (2026-12-15 초안 — 배포 전)

대표가 텔레그램으로 보낸 말에 **1초 안에** 반응하게 만드는 경로. 지금은 5분마다
`getUpdates`를 확인하는 폴링뿐이라 답이 최대 5분 늦고, 예약 작업의 간격 하한이
5분이라 폴링으로는 더 줄일 수 없다. 웹훅만이 이 한계를 없앤다.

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
                          ↓
work/telegram_inbox.py worker → 기존 라우팅(work/korual.py)으로 답 → handled_at 기록
```

답을 웹훅 안에서 하지 않는 이유: 라우터가 시트 조회·마진 계산·Gemini 초안을 하느라
수 초에서 수십 초 걸린다. 텔레그램은 그 전에 웹훅 호출을 끊고 재시도하므로, 안에서
답하면 같은 일을 여러 번 하거나 타임아웃이 난다. 접수(1초)와 답변(워커)을 나눈다.

부수 효과로 명령 하나에 메시지가 두 번 온다(ack + 실제 답). 즉답이 목적이므로 의도된
동작이다.

## 파일

| 파일 | 역할 | 상태 |
| --- | --- | --- |
| `platform/api/telegram.js` | 웹훅 엔드포인트(검증·저장·ack) | 이 PR |
| `platform/lib/telegram-inbox.mjs` | tg_inbox 저장소(PostgREST) | 이 PR |
| `platform/db/migrations/20261215_tg_inbox.sql` | 테이블·RLS·인덱스 (**미적용**) | 이 PR |
| `platform/test/telegram-webhook.test.js` | 15개 시험(네트워크 없음) | 이 PR |
| `work/telegram_inbox.py` | 웹훅 모드 큐 소비자(`mode`·`check`·`worker`·`pending`) | 작업공간 초안 |
| `work/check_tg_inbox.sh` | 듀얼 모드 check.sh 초안 | 작업공간 초안 |

`work/` 두 파일은 저장소 밖 운영 스크립트다(`work/korual.py`와 같은 자리). 이 PR은
그 내용을 바꾸지 않는다 — 아래 전환 단계에서 대표 승인 뒤에 쓴다.

초안의 검증(이 PR을 만든 환경): `python3 work/test_platform.py` 52 통과·0 실패,
`node platform/test/telegram-webhook.test.js` 15 통과·0 실패, 그리고 SQL을 적용하지 않은
상태에서 `work/telegram_inbox.py check`와 웹훅 모드 `check.sh`가 조용히 1이 아니라
2(확인 실패)로 끝나는 것을 확인했다 — 테이블이 없을 때 침묵하지 않는다.

## 배포 순서

아래는 전부 **대표 승인 뒤**에 한다. 1~6은 순서를 바꾸지 않는다.

1. **SQL 적용** (프로젝트 ref `oycuijyfnzsgyoisldki`)
   - Supabase 대시보드 SQL 편집기에 `platform/db/migrations/20261215_tg_inbox.sql`을 붙여 실행하거나,
   - Management API로: `POST https://api.supabase.com/v1/projects/oycuijyfnzsgyoisldki/database/query`
     (헤더 `Authorization: Bearer $SUPABASE_ACCESS_TOKEN`, 본문 `{"query": "<파일 내용>"}`).
   - 확인: `select count(*) from public.tg_inbox;` → 0, `relrowsecurity` = true.
2. **Vercel 환경변수 3건 추가** (프로젝트 `korual-control-center`, production)
   - `TELEGRAM_WEBHOOK_SECRET` — 새로 만든다: `openssl rand -hex 32` (앞에 `A-Za-z0-9_-`만 쓴다. 텔레그램 secret_token 규칙)
   - `TELEGRAM_BOT_TOKEN` — 금고의 `TELEGRAM_BOT_TOKEN` 값
   - `TELEGRAM_CHAT_ID` — 금고의 `TELEGRAM_CHAT_ID` 값
   - 이미 있는 `SUPABASE_URL`·`SUPABASE_SECRET_KEY`는 그대로 쓴다(이번에 추가하지 않는다).
3. **배포** — `/api/telegram`이 라이브가 되어야 5번이 의미가 있다.
   무료 하루 배포 100회 한도(`api-deployments-free-per-day`)를 확인하고 승격한다.
   `/api/health` 200, `/api/telegram` GET → 405(웹훅 살아 있음, 비밀 없이도 401/405로 응답) 확인.
4. **수신 모드 전환** (워커 입력을 getUpdates → tg_inbox로)
   - `cp scheduled-actions/🔔-주문-견적-알림/check.sh scheduled-actions/🔔-주문-견적-알림/state/check.sh.polling.bak`
   - `cp work/check_tg_inbox.sh scheduled-actions/🔔-주문-견적-알림/check.sh`
   - `scheduled-actions/🔔-주문-견적-알림/action.md`의 `python3 work/korual.py tg worker`를
     `python3 work/telegram_inbox.py worker`로 바꾼다(1곳).
   - `state/telegram_transport.json`에 `{"mode": "webhook"}`을 쓴다.
   - check.sh는 예약 작업 폴더를 cwd로 실행되므로, 초안은 `$0` 기준으로 작업 루트를 찾아
     `work/telegram_inbox.py`를 부른다(경로가 어긋나면 모드가 비어 폴링으로 떨어진다 —
     실행 뒤 `TELEGRAM_TRANSPORT=webhook sh check.sh; echo $?`로 2가 나오는지 먼저 확인).
   - 작업 루트에서 `python3 work/telegram_inbox.py worker`를 한 번 손으로 돌려
     "없으면 0, 있으면 답"인지 확인한다(이 시점에는 대기 행이 없어 조용해야 한다).
   - 이 시점부터 check.sh는 getUpdates를 부르지 않는다(웹훅 등록 전 메시지는 텔레그램이
     보관하다가 등록 순간 웹훅으로 밀어 준다 — `drop_pending_updates`는 쓰지 않는다).
5. **웹훅 등록**
   ```
   curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
     -d url="https://korual-control-center.vercel.app/api/telegram" \
     -d secret_token="$TELEGRAM_WEBHOOK_SECRET" \
     -d 'allowed_updates=["message","callback_query"]'
   ```
   응답 `{"ok":true,"result":true,"description":"Webhook was set"}` 확인.
6. **검증** (대표가 직접 텔레그램에 한 줄 보낸다)
   - 1초 안에 ack이 오는지, 그 뒤 워커 회차에 실제 답이 오는지.
   - `getWebhookInfo` → `url`이 채워지고 `last_error_message`가 없는지.
   - `select update_id, kind, text, received_at, handled_at from tg_inbox order by update_id desc limit 5;`

## 되돌리기 (폴링으로 복귀)

1. `curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/deleteWebhook"` — 이후
   `getUpdates`가 다시 동작한다(409 해소).
2. `state/telegram_transport.json`을 지우거나 `{"mode": "polling"}`으로 바꾼다.
3. `cp state/check.sh.polling.bak check.sh`, `action.md`의 worker 줄을 `python3 work/korual.py tg worker`로 되돌린다.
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
  Vercel로 옮기는 별도 결정이다. 이 PR은 그 결정을 하지 않는다.
- **보관**: `tg_inbox`에는 대표 명령 문장이 쌓인다. 업무 기록은 시트에 있으므로
  30일 지난 행은 지워도 된다(`delete from public.tg_inbox where received_at < now() - interval '30 days';`).
- **비밀**: `TELEGRAM_WEBHOOK_SECRET`이 Vercel에 없으면 모든 요청이 401이다(fail closed).
  텔레그램은 그때 `last_error_message: "Wrong response from the webhook: 401 Unauthorized"`를
  보여 준다 — 그것이 보이면 환경변수부터 확인한다.
