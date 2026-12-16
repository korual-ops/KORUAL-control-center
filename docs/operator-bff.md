# 운영자 BFF (#28) — 인증·권한·감사·레이트리밋

이 문서는 이슈 #28의 서버측 BFF 구현을 설명한다. 브라우저는 이제 `/api/korual`을 직접 부르지 않고
`/operator/api/*`만 호출한다. `KORUAL_INTERNAL_API_TOKEN`을 읽는 코드는 두 곳뿐이다
(`platform/lib/operator/operator-gateway.mjs`, `platform/api/korual.js`).

## 1. 요청 파이프라인

```
브라우저 ── POST /operator/api/session        로그인 → DB 세션 + CSRF 쿠키
        ── GET  /operator/api/session         내 세션·권한
        ── DELETE /operator/api/session       로그아웃(서버측 revoke)
        ── GET  /operator/api/capabilities    역할별 허용 액션/엔티티
        ── GET  /operator/api/records/:entity listRecords 단축 경로
        ── GET  /operator/api/catalog         상품 13 + 실원가/공헌이익 (ADMIN·MANAGER)
        ── GET  /operator/api/b2b-quotes      견적 요청 목록 (ADMIN·MANAGER, 전화 마스킹)
        ── PATCH /operator/api/b2b-quotes/:request_code
                                             견적 회신 — 상태·메모 변경 (ADMIN)
        ── POST /operator/api/orders          확정 판매 → Orders createRecord (ADMIN)
        ── POST /operator/api/automation/:action
                     │
                     ▼
   플래그 → Origin → x-korual-operator → 세션(DB) → CSRF → 레이트리밋
        → 정책(역할×액션×엔티티) → payload 화이트리스트 → 감사 → 게이트웨이(Bearer)
```

- 세션: 쿠키에는 256bit 토큰, DB(`operator_sessions`)에는 sha256만. **매 요청 DB 조회**로 폐기·만료·강등이 즉시 반영된다.
- 쿠키: `__Host-korual_op`(HttpOnly, Secure, SameSite=Strict, Path=/) + `__Host-korual_csrf`(JS 판독용, 더블서브밋).
  `NODE_ENV !== 'production'`에서는 `korual_op_dev` / `korual_csrf_dev`.
- Idle 30분 / Absolute 8시간, `last_seen_at`은 60초에 1회만 갱신, 사용자당 동시 세션 5개(초과 시 최고령 폐기).
- 역할은 세션이 아니라 매 요청 `profiles`에서 다시 읽는다(세션 행의 role은 감사용 스냅샷).

## 2. 권한 매트릭스 (`platform/lib/operator/operator-policy.mjs`)

| action | ADMIN | MANAGER | GUEST |
|---|---|---|---|
| `summary`, `listRecords` | 전체 | 전체 | products만 |
| `syncProducts`, `syncShipping`, `dailyReport` | ✅ | ✅ | ❌ |
| `syncOrders` (고객 PII) | ✅ | ❌ | ❌ |
| `createRecord`, `updateRecord` | 전체 | products·suppliers | ❌ |
| `deleteRecord` | ✅ | ❌ | ❌ |
| `admin.users.*`, `operator.sessions.revoke` | ✅ | ❌ | ❌ |
| 필드 마스킹 | 없음 | orders.고객연락처 | orders.고객연락처 |

UI 버튼 노출은 편의일 뿐이며 최종 판정은 서버가 한다. 시트에는 행 단위 소유자 개념이 없으므로
"타인 데이터 차단"은 **엔티티 단위 접근제어 + 필드 마스킹**으로 구현했다(행 단위 스코프는 원본 데이터 모델에 없음).

## 3. 감사 (`operator_audit_log`)

- `allowed` / `denied` / `invalid` / `upstream_error` 모두 기록한다.
- 원문 payload는 저장하지 않는다. 정규화 JSON의 sha256(`payload_hash`)과 `changed_keys`만 남긴다.
- `deleteRecord`는 **감사 삽입 성공 후에만** 업스트림을 호출한다(fail-closed → 503 `AUDIT_UNAVAILABLE`).
- 로그인 자체는 기존 `login_audit_logs`에 남는다.

## 4. 오류 코드

| 상태 | 코드 |
|---|---|
| 401 | `UNAUTHENTICATED`, `SESSION_EXPIRED`, `SESSION_REVOKED` |
| 403 | `ACTION_FORBIDDEN`, `ENTITY_FORBIDDEN`, `ORIGIN_NOT_ALLOWED`, `CSRF_INVALID`, `OPERATOR_HEADER_REQUIRED`, `ACCOUNT_INACTIVE` |
| 400/413/415 | `ENTITY_UNKNOWN`, `ACTION_UNKNOWN`, `INVALID_ID`, `INVALID_RECORD`, `PAYLOAD_TOO_LARGE`, `JSON_REQUIRED` |
| 429 | `RATE_LIMITED` (+ `Retry-After`) |
| 502/503 | `GATEWAY_UNAUTHORIZED`, `UPSTREAM_UNAVAILABLE`, `AUDIT_UNAVAILABLE`, `INTERNAL_AUTH_NOT_CONFIGURED`, `BFF_DISABLED` |

## 5. 레이트리밋

| 대상 | 한도 |
|---|---|
| 로그인 IP | 10회/15분 |
| 로그인 계정(실패만) | 5회/15분 (기존 `fail_count`/`locked_until`과 병행) |
| 세션당 전체 | 60회/분 |
| IP 전체 | 300회/분 |
| `sync*` | 세션당 6회/분 |

두 가지 구현이 같은 계약(`hit(key, cost)` → `{allowed, remaining, retryAfterSeconds, limit, windowMs}`)을 쓴다.

- 기본값(`KORUAL_OPERATOR_RATE_LIMIT` 미설정): **프로세스 로컬** Map. 단일 상시 프로세스(Railway/VM)에서만 정확하다.
- `KORUAL_OPERATOR_RATE_LIMIT=postgres`: `public.operator_rate_windows` 한 행을 `operator_rate_hit()`로 갱신하는 **공유 카운터**.
  서버리스 인스턴스가 몇 개 떠 있든 한도는 하나다. `hit()`이 프로미스이므로 라우터는 두 종류 모두 `await`한다.
- 공유 카운터의 DB 호출이 실패하면 열어주지 않는다(fail-open 아님). 그 인스턴스의 로컬 버킷으로 떨어져
  최악의 경우 인스턴스당 한도까지만 허용하고 `degraded: true`로 표시한다.
- `operator_rate_windows`는 유휴 버킷이 쌓이므로 `operator_rate_sweep()`(기본 1일)을 시간별 작업에서 호출한다.

마이그레이션: `platform/db/migrations/20261211_operator_rate_hit_v1.sql` (함수 2개 + 권한, 테이블은 #28 마이그레이션 것).

## 6. 환경변수

`.env.example` 참조. 추가된 값:

- `KORUAL_INTERNAL_API_TOKEN` (32바이트 이상)
- `KORUAL_PLATFORM_BASE_URL` (BFF가 호출할 `/api/korual`의 절대 URL)
- `KORUAL_OPERATOR_BFF_ENABLED` (`true`가 아니면 모든 `/operator/api`가 503)
- `KORUAL_OPERATOR_RATE_LIMIT` (`postgres`면 공유 카운터, 그 외에는 프로세스 로컬)
- `ALLOWED_ORIGINS` (관리 UI 오리진)

## 7. 배포 순서

1. `platform/db/migrations/20261210_operator_sessions_audit.sql` — 인트로스펙션 후 스테이징 적용.
2. `platform/api/{korual,health}.js` 배포 → 익명 `/api/korual` 401, `/api/health`에 `spreadsheetId` 없음 확인.
3. `KORUAL_INTERNAL_API_TOKEN`·`KORUAL_PLATFORM_BASE_URL` 설정 확인.
4. BFF 배포(플래그 `false`) → 로그인·세션·감사 단위 테스트, 스테이징 스모크.
5. 플래그 `true` 전환 → 관리 UI 재활성화는 그 다음.

5단계 전에 실행할 스모크: `test/e2e/operator-smoke.mjs` (배포 호스트·운영자 계정이 필요하며, 환경변수가 없으면 SKIP).
익명 차단 → 로그인 → 세션 → listRecords → CSRF 거부 → 로그아웃 → 재사용 401 을 한 번에 확인하고 PR 본문에 붙일 수 있다.

롤백: 플래그를 `false`로. 세션·감사 테이블은 남겨도 무해하다. `platform/api/korual.js`를 되돌리면
**무인증 상태로 회귀**하므로 롤백 대상이 아니다.

## 8. 남은 일

- 관리 UI(`platform/src/main.jsx`)의 로그인·만료·권한 화면은 아직 없다. 이 소스는 현재
  `platform/build.mjs` 산출물에 포함되지 않는다(호스팅 방식 결정 필요). 그때까지 관리 컨트롤은 꺼 둔다.
- 운영 DB `profiles`/`admin_actions` 실제 컬럼 인트로스펙션 결과를 PR에 첨부해야 한다.
- 레이트리밋의 Postgres 승격(위 5절)은 코드·마이그레이션 준비 완료, 운영 적용만 남았다.

## 9. 서버리스 배치와 멱등성 (후속 패치)

### 9.1 `/operator/api`를 Vercel에서

BFF 라우터는 호스트에 독립적이지만 모듈이 `platform/` 밖에 있으면 Vercel 함수 번들에 들어가지 않는다.
그래서 `lib/operator-*.mjs`를 `platform/lib/operator/`로 옮기고, 같은 라우터를
`platform/lib/operator/serverless.mjs`가 감싼다(마운트: `/operator/api`와 `/api/operator`).
`platform/vercel.json`의 `/operator/api/(.*) → /api/operator/$1` 리라이트가 catch-all보다 **앞**에 있어야 한다.
뒤로 가면 실패한 호출이 `index.html`과 HTTP 200으로 돌아온다(PR #37이 클라이언트에서 고친 그 문제).

**2026-12-15 정정 — 함수 하나가 여러 라우트를 받는다.** Next.js가 아닌 프로젝트에서 `api/` 디렉터리는
파일 하나가 함수 하나이고, catch-all 파일명(`api/operator/[...path].js`)은 Next.js 전용 기능이라
**무시된다**. 그 파일이 유일한 진입점이던 동안 `/api/operator/*`는 파일시스템에서 매칭되지 않아
SPA rewrite로 떨어졌고, `index.html` + HTTP 200을 돌려줬다(운영 `dpl_8QRj88otYoRdMmjrZGMYG9rUALFy`,
`GET /api/operator/session` → `200 text/html`).

Hobby 플랜은 배포당 서버리스 함수가 **12개**까지이고, 이 프로젝트에서는 동적 파일명(`[path].js`)도
라우팅되지 않았다(둘 다 `200 text/html`로 실측, `dpl_8Wz4djmrTLKBC3hMgXBfywwwSPm5`). 그래서 진입점은
**정적 파일 하나**다.

| 파일 | 역할 |
| --- | --- |
| `platform/api/operator.js` | 하나뿐인 Vercel 함수. `restoreRoute()`로 리라이트된 하위 경로를 되돌린다 |
| `platform/lib/operator/serverless.mjs` | 실제 어댑터(Express·서버리스 공통, 테스트가 직접 import) |

`platform/vercel.json`이 `/api/operator/<route>`를 `/api/operator?route=<route>`로 리라이트하고
(문서상 별칭 `/operator/api/*`도 같은 곳으로), 함수가 `/api/operator/<route>`로 되돌려 Express 마운트에
넘긴다. 호출자의 쿼리(`?status=…&limit=…`)는 그대로 보존된다. `api/` 안에는 함수가 아닌 파일을 두지 않는다.
`test/cc-bff-login.test.js`가 `restoreRoute()`의 다섯 경우, `api/` 아래 브래킷 파일 부재, 리라이트된
호출이 JSON 401을 돌려주는 것을 검사한다.

로그인·프로필·로그인 감사는 `platform/lib/operator/operator-service.mjs` 한 곳에서 나오므로
Express 호스트와 서버리스가 서로 다른 판정을 할 수 없다.

### 9.2 Idempotency-Key

DB 안쪽(`create_beta_booking_v2`, `service_requests_session_idempotency_uidx`)은 이미 재시도를 흡수한다.
HTTP 경계에는 없었으므로 `platform/lib/idempotency*.mjs`가 그 자리를 채운다.

| 지점 | 이전 | 이후 |
|---|---|---|
| `server.js POST /service-requests` | 키 없음, 재시도 시 행 중복 | `Idempotency-Key`(없으면 통과) → 첫 응답 재생, `idempotency_key` 컬럼 기록 |
| `POST /operator/api/automation/{createRecord,updateRecord,deleteRecord}` | 헤더 키 무시 | 헤더 키가 있으면 게이트웨이 1회 호출, 재시도는 저장된 응답 재생 |
| `korual-public-api` `book`·`book_bundle`·`replace_booking` | body의 `idempotency_key`/`operation_key`만 | 헤더 우선 + `Idempotency-Control: replay` 응답 헤더 |

- 키: `[A-Za-z0-9_-]{8,80}`. 같은 키에 다른 body → 422 `IDEMPOTENCY_KEY_REUSED`. 처리 중 → 409 + `Retry-After: 1`.
- 저장: `request_idempotency`(scope, key) 한 행. `request_idempotency_claim()`이 `INSERT … ON CONFLICT DO NOTHING`이라
  두 인스턴스가 동시에 소유권을 갖는 경쟁이 없다. 응답은 **2xx만** 저장하고, 실패는 키를 즉시 반납한다.
- 저장소 호출이 실패하면 503 `IDEMPOTENCY_UNAVAILABLE`로 닫는다(중복을 막으려는 요청을 중복 실행하지 않는다).
  단, 마이그레이션이 아직 없어 RPC가 없는 경우는 예외로, 프로세스 내 저장소로 한 번 강등하고 계속 서비스한다.
- 아직 키가 없는 지점: `cancel_booking`·`reschedule_booking`(Supabase 함수). 같은 저장소를 그쪽에서도 쓰면
  닫히지만 Deno 런타임 스모크가 필요해 이번 초안에서는 제외했다.

## 10. 판매 연결 (2026-12-12, 초안 06)

### 10.1 새 경로 세 개

| 경로 | 권한 | 하는 일 |
|---|---|---|
| `GET /operator/api/catalog` | ADMIN·MANAGER | `operatorCatalog()`를 그대로 돌려준다. 원가·공헌이익·차단 플래그가 들어 있으므로 GUEST는 403 `ROLE_FORBIDDEN`이다. GAS를 부르지 않는다(가격은 코드가 가진 값). |
| `GET /operator/api/b2b-quotes?status=&limit=` | ADMIN·MANAGER | `b2b_quote_requests` 최근 N건(기본 50, 최대 100). 상태 필터는 테이블의 check 제약과 같은 6개만. ADMIN은 연락처 전체, MANAGER는 `maskPhone()`으로 가린다. 테이블이 없으면 503 `B2B_QUOTES_UNAVAILABLE`(빈 목록으로 보이지 않는다). |
| `POST /operator/api/orders` | ADMIN | 요청 본문은 **판매**이지 시트 레코드가 아니다. `platform/lib/operator/order-intake.mjs`가 `catalog.orderRecord()`로 Orders 11열 행을 만들고(금액은 카탈로그 금액이어야 함, B2B 단가·SKU·채널 일치 검사), 그 payload를 `createRecord` 파이프라인(감사·정책·멱등)에 넘긴다. |

- `/orders`도 `Idempotency-Key`를 받는다(있으면 재생, `KORUAL_OPERATOR_REQUIRE_IDEMPOTENCY=true`면 필수). 같은 키로 두 번 보내면 GAS는 한 번만 호출된다.
- 응답에는 라우터가 만든 `order_id`가 붙는다(채널 주문번호는 메모에 `채널주문 …`으로).
- 브라우저가 `record`·`entity`·`예상순이익` 같은 필드를 끼워 넣어도 무시된다 — 라우터가 판매 필드만 읽어 새로 만든다.
- 가격·채널이 카탈로그와 어긋나면 400(`AMOUNT_MISMATCH`·`QUANTITY_NOT_PRICED`·`CHANNEL_SKU_MISMATCH`·`INVALID_CHANNEL`)이고 GAS는 호출되지 않는다.

### 10.2 운영자 콘솔

`platform/operator.html` + `platform/operator-ui.js` — 로그인 화면 하나와 네 패널(카탈로그·견적·주문·확정 판매 기록).
BFF 플래그가 꺼져 있으면 모든 호출이 503 `BFF_DISABLED`이고 화면이 그 사실을 문장으로 보여준다.
`KORUAL_INTERNAL_API_TOKEN`·GAS URL·Supabase 키는 이 파일들에 없다(`test/operator-bundle.test.js`가 검사).

### 10.3 시트 쓰기에서 고친 것

`platform/apps-script/CRUD.gs`의 `createRecord_`는 허용 목록에 없는 열을 `''`로 채워, 새 상품 행의
`예상순이익` 수식(`=F2-E2-(F2*G2)`)과 `수정일`을 지웠다. 이제 첫 데이터 행의 수식(`getFormulas`)을 새 행 번호로
옮겨 쓰고(`shiftFormula_`), `수정일`은 생성 시각을 넣는다. `updateRecord_`도 같은 이유로 수식을 값으로
덮어썼기 때문에 수식을 유지하도록 고쳤다. 회귀 테스트는 `platform/test/apps-script-crud.test.js`가
실제 `.gs` 원본을 VM에서 실행해 확인한다(고치기 전 코드에서는 3건이 실패한다).

### 10.4 확정 판매 기록 폼과 파일럿 재고 (2026-12-12, 초안 08)

| 항목 | 내용 |
|---|---|
| 폼 → API | `POST /operator/api/orders`. SKU·금액·수량은 `GET /operator/api/catalog`에서 오고 readonly. 본문의 금액도 카탈로그 값으로 다시 채워 화면 조작이 가격 경계가 되지 않는다 |
| 채널·배송상태 | `operatorCatalog().order_channels`·`order_states`(=`ORDER_CHANNELS`·`ORDER_STATES`)에서 온다. 시트에 없는 값은 선택지에 없다 |
| 멱등키 | `crypto.randomUUID()` 기반 `sale-<uuid>`(8~80자, `[A-Za-z0-9_-]`). 한 번의 시도 동안 유지되고 성공 뒤 교체된다. 더블클릭·재시도가 한 행이 된다 |
| 권한 | ADMIN만 폼 활성(`canRecordSale`: role=ADMIN + entities.orders에 write). MANAGER·GUEST는 폼이 비활성이고 이유가 표시되며, 서버도 `ENTITY_FORBIDDEN`으로 거절한다 |
| 응답 해석 | 200 + `order_id`만 성공으로 표시. 200인데 `order_id`가 없거나 JSON이 아니면 "시트를 직접 확인하세요"라고 말한다 |
| 재고 경보 | `operatorCatalog().pilot`(50세트·경고 10세트, 실측 2026-12-10 근거) 기반 `inventoryStatus()`. 취소 행은 판매에서 빠지고, 수량을 읽지 못한 행은 따로 센다 |

### 10.5 고객 화면의 전환율 요소 (초안 08)

`savingsAgainstSingle()`·`BUY_CHANNELS`·`quoteDocument()`는 `docs/product-catalog-and-b2b-quote.md` §8에 있다.

## 11. B2B 견적 회신 (2026-12-16)

접수된 견적 요청에 답하는 마지막 단계다. 지금까지는 목록만 볼 수 있었고 상태·메모는 전화/메일 밖에 없었다.
스키마 변경은 없다(`b2b_quote_requests`의 기존 CHECK 안에서만 움직인다).

| 경로 | 권한 | 하는 일 |
|---|---|---|
| `PATCH /operator/api/b2b-quotes/:request_code` | ADMIN | `status`와 `memo`만 바꾼다. MANAGER 이하·GUEST는 403 `ROLE_FORBIDDEN`. 다른 본문 키가 하나라도 있으면 400 `FIELD_NOT_ALLOWED`(무시하지 않는다). |

- 규칙은 `platform/lib/operator/quote-reply.mjs` 한 곳에 있다: `QUOTE_STATUSES`, `QUOTE_TRANSITIONS`, `parseQuoteUpdate()`, `planQuoteUpdate()`.
- 요청번호는 `^BQ-[0-9]{8}-[0-9A-F]{6}$`만 허용(아니면 400 `INVALID_REQUEST_CODE`).
- `memo`는 trim 후 300자(코드 포인트 기준, Postgres `char_length`와 같음) 이하. 초과는 400 `MEMO_TOO_LONG` + `max:300`. 빈 메모는 `null`로 저장.
- `updated_at` 트리거가 스키마에 없으므로 라우트가 `clock()`으로 갱신한다.
- 응답: `{ok:true, changed, changed_keys, quote}`. 같은 상태·같은 메모를 다시 보내면 `changed:false`, DB 쓰기 없이 200(멱등).
- DB가 돌려준 행이 요청한 status·memo와 다르면 성공이라고 답하지 않는다 → 503 `B2B_QUOTE_UPDATE_UNCONFIRMED`.
- 감사(`operator_audit_log`, action `updateB2BQuote`, entity `b2b_quote_requests`, record_id = 요청번호): 기존 관례대로 `payload_hash`와 `changed_keys`만 남기고 phone·메모 원문·기타 컬럼은 넘기지 않는다.

### 11.1 허용 전이표

| 현재 → 다음 | CONTACTED | QUOTED | ORDERED | CLOSED | CANCELLED |
|---|:---:|:---:|:---:|:---:|:---:|
| REQUESTED | ✅ | ✅ | ❌ | ✅ | ✅ |
| CONTACTED | —(현재) | ✅ | ❌ | ✅ | ✅ |
| QUOTED | ❌ | —(현재) | ✅ | ✅ | ✅ |
| ORDERED | ❌ | ❌ | —(현재) | ✅ | ✅ |
| CLOSED | ❌ | ❌ | ❌ | —(현재) | ❌ |
| CANCELLED | ❌ | ❌ | ❌ | ❌ | —(현재) |

- 같은 상태로의 요청은 전이표 밖의 멱등 200이다. CLOSED·CANCELLED는 종료 상태라 다른 상태로 바꿀 수 없지만, 종료 메모는 계속 달 수 있다.
- Disallowed transition: 409 `INVALID_STATUS_TRANSITION` + `{from, to, allowed}`.

### 11.2 오류 코드

| 상태 | 코드 |
|---|---|
| 400 | `INVALID_REQUEST_CODE`, `INVALID_UPDATE`, `FIELD_NOT_ALLOWED`, `EMPTY_UPDATE`, `INVALID_STATUS`, `INVALID_MEMO`, `MEMO_TOO_LONG` |
| 401 | `UNAUTHENTICATED`, `SESSION_EXPIRED`, `SESSION_REVOKED` |
| 403 | `ROLE_FORBIDDEN` (비ADMIN), `CSRF_INVALID`, `ORIGIN_NOT_ALLOWED`, `OPERATOR_HEADER_REQUIRED` |
| 404 | `QUOTE_NOT_FOUND` |
| 409 | `INVALID_STATUS_TRANSITION` |
| 503 | `QUOTE_STORE_NOT_CONFIGURED`, `B2B_QUOTES_UNAVAILABLE`(읽기 실패), `B2B_QUOTE_UPDATE_FAILED`(쓰기 실패), `B2B_QUOTE_UPDATE_UNCONFIRMED`(쓰기 결과 불일치) |

### 11.3 화면

- `/operator` "B2B 견적 요청" 표: ADMIN에게만 상태 select(현재 + 허용된 다음 상태)·메모 입력·저장 버튼이 생긴다. "문구 복사"는 조회 권한이 있으면 누구나 쓸 수 있고, 클립보드가 거부되면 실패를 표시한다. MANAGER는 조회만 한다.
- `/cc` 대기 견적 패널: 응답의 `capabilities.role`이 ADMIN일 때 상태 select·메모·저장 칸이 붙는다. 처리된 견적은 `REQUESTED` 목록에서 빠진다.
- 0건일 때 `/operator` 견적 표에는 11개 열을 합친 "접수된 B2B 견적 요청이 없습니다." 행이 남는다(진단 D14). 목록을 불러오지 못했을 때도 머리글만 남기지 않고 같은 열 너비로 오류 안내 행을 보여준다.
- `/operator`의 쓰기 요청 CSRF 토큰은 로그인 직후에는 응답의 `csrf_token`을, 새로고침으로 세션만 복원한 뒤에는 JS가 읽는 CSRF 쿠키(`__Host-korual_csrf`/`korual_csrf_dev`)를 쓴다 — 이전에는 복원 후 쓰기가 토큰 없이 나갔다.
