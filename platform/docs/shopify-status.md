# /cc Shopify 스토어 연동 현황 — 데이터 경로와 적용 순서

2026-12-25, Shopify 스토어 **KORUAL**(`fedwyb-x1.myshopify.com`)을 열고 상품 1개를
공개 판매·위탁소싱 자동화(마진 가드·주문 대기열)를 붙인 뒤, 그 현황을 `/cc`
04 채널·마케팅의 **Shopify 스토어** 블록에 보여 주는 경로를 붙였다.

```
Shopify Admin API ──▶ 상품 수(productsCount)·공개 상품(published_status:published)
state/shopify_margin_guard.json ─▶ 마진 가드 마지막 실행(at·ok·apply·changes·skipped·min_margin)
state/dropship_orders_queue.json ─▶ 위탁 대기열 pending 수
scheduled-actions/🛍️-shopify-주문-텔레그램/meta.json ─▶ 마지막 주문 폴링 시각
                               │  work/sync_shopify_status.py (두 곳을 읽어 한 행 upsert)
                               ▼
                  Supabase public.shopify_status  (단일 행 id = 1 · RLS · anon 회수)
                               │  GET /api/operator/shopify-status  (운영자 세션, 800ms)
                               ▼
                  /cc 04 채널·마케팅 ── 'Shopify 스토어' (shopify-model.js)
```

## 왜 스냅샷 테이블인가

- Vercel 함수는 워크스페이스 state 파일을 읽을 수 없다.
- Shopify Admin API 토큰은 `client_credentials`로 받은 뒤 하루가 지나면 만료되고,
  금고의 토큰을 Vercel 환경변수에 직접 넣어도 매일 갱신되지 않는다.
- 그래서 토큰을 갱신할 수 있는 워크스페이스 스크립트(`work/sync_shopify_status.py`)가
  두 출처를 읽어 한 행으로 upsert하고, 플랫폼 API는 그 행만 800ms 타임아웃으로 읽는다.
  이는 `pilot_log`(PR #100)·`catalog_inventory`(PR #99)와 같은 경로다.

## 1. Supabase 테이블 (대표가 SQL Editor에서 1회 실행)

마이그레이션 파일: `platform/db/migrations/20261225_shopify_status_v1.sql`

- `public.shopify_status`: `id smallint PK check (id = 1)`, `shop`,
  `products_total`, `products_published`, `queue_pending`, `last_order_poll_at`,
  `margin_guard_at`, `margin_guard_ok`, `margin_guard_apply`, `margin_guard_changes`,
  `margin_guard_skipped`, `margin_guard_min_margin`, `synced_at`, `updated_at`.
- 주문자 이름·주소·연락처·주문 원문·토큰은 넣지 않는다. 집계 숫자와 시각뿐이다.
- RLS 활성 + 정책 없음, `anon`/`authenticated` 권한 회수(service role만 읽고 씀).
- **이 PR은 DB에 아무것도 쓰지 않는다.** SQL Editor에서 파일의 `begin;`~`commit;`
  본문을 그대로 실행한 뒤 `python3 work/sync_shopify_status.py`를 한 번 돌린다.
- 되돌리기: `drop table if exists public.shopify_status;` → API는 숫자 없이 `—`로 돌아간다.

## 2. 동기화 스크립트 (저장소 밖, `work/sync_shopify_status.py`)

- `python3 work/sync_shopify_status.py --dry-run` — 두 출처를 읽어 payload만 출력(DB 쓰기 없음).
- `python3 work/sync_shopify_status.py` — `shopify_status` 한 행 upsert,
  `state/shopify_status_sync.json`에 결과 기록.
- `--no-shopify` — Shopify Admin API를 부르지 않고 state 파일만 읽는다.
- Shopify 읽기는 GraphQL query `productsCount` 두 개뿐이다(읽기 전용). 토큰은
  `work/shopify_dropship.py`의 `ensure_token()`으로 갱신하며 값은 출력하지 않는다.
- `state/dropship_orders_queue.json`이 없으면 위탁 대기 `0`건(대기 중인 주문 없음)이다.
  마진 가드 파일이 없으면 마진 가드 칸은 `null`이다.
- 테이블이 아직 없으면 아무것도 쓰지 않고 `action: blocked`로 이유를 말한다(exit 2).
- 갱신 주기: 주문 폴러(🛍️ Shopify 주문 → 텔레그램 예약 작업)가 돌 때 함께 부르면
  마지막 주문 폴링 시각이 항상 최신으로 유지된다.

## 3. 플랫폼 API — `GET /api/operator/shopify-status`

- 운영자 BFF(`platform/lib/operator/operator-router.mjs`)의 읽기 전용 라우트다.
  같은 세션·origin·헤더·레이트리밋 파이프라인을 지나고 ADMIN·MANAGER만 읽는다
  (GUEST는 403 `ROLE_FORBIDDEN` — 채널 매출·마진 정보라서).
- `platform/lib/shopify-status.mjs`가 Supabase REST에서 `id=eq.1&limit=1`을
  800ms 타임아웃으로 읽고, 숫자·시각·불리언을 검사해 화면 모양으로 바꾼다.
- **fail-safe**: env 없음(`SHOPIFY_STATUS_NOT_CONFIGURED`), 테이블 없음
  (`SHOPIFY_STATUS_TABLE_MISSING`), 타임아웃(`SHOPIFY_STATUS_TIMEOUT`), 오류
  (`SHOPIFY_STATUS_UNAVAILABLE`·`SHOPIFY_STATUS_INVALID`), 빈 행
  (`SHOPIFY_STATUS_EMPTY`) 모두 HTTP 200 +
  `{ok:true, source:'unavailable', reason, checked_at, shop:null,
  products:{total:null,published:null}, orders:{queue_pending:null,last_poll_at:null},
  margin_guard:null, synced_at:null}`로 답한다. 서비스 키는 응답에 싣지 않는다.
- 응답 모양:
  ```json
  {"ok":true,"source":"shopify_status","reason":null,"checked_at":"2026-12-25T12:55:00.000Z",
   "shop":"fedwyb-x1.myshopify.com","products":{"total":5,"published":1},
   "orders":{"queue_pending":0,"last_poll_at":"2026-12-25T12:35:29.000Z"},
   "margin_guard":{"at":"2026-12-25T12:31:22.000Z","ok":true,"apply":false,"changes":0,"skipped":5,"min_margin":0.3},
   "synced_at":"2026-12-25T12:55:00.000Z"}
  ```

## 4. 화면 — `/cc` 04 채널·마케팅

- `platform/public/cc/shopify-model.js`(순수 변환): 값이 없으면 null 그대로 두고
  화면이 `—`로 그린다. 실제 0(예: 위탁 대기 0건)은 0으로 보여 준다.
- 블록 구성: KPI **상품 수·공개 상품·위탁 대기 주문**, 상태 목록 **마진 가드 마지막
  실행 / 마지막 주문 폴링 / 상태 스냅샷 동기화**, 메모에 스토어 도메인·마지막 확인·
  이유 코드.
- 상태는 `menu-model.js`의 channels 카테고리 `shopify-store` 항목(live)으로
  드러난다 — 2026-12-26 운영자 로그인 `/cc`에서 실값 표시(상품 5·공개 1·위탁 대기 0·마진 가드·마지막 폴링·스냅샷 07:24)를 확인했다.
- 앱은 열 때와 2분 자동 갱신 때마다 `GET /api/operator/shopify-status`를 부른다.
  이 호출이 실패해도 견적·운영시트 요약 패널은 그대로 동작한다.

## 5. 테스트

- `platform/test/shopify-status.test.js` — reader의 타임아웃·테이블 없음·잘못된 응답,
  행 정규화(0 유지·잘못된 값 null), 서비스 키 비노출.
- `platform/test/cc-shopify-status.test.js` — 없음/빈 값 표시, 이유 코드, 메뉴 항목·
  대시보드 블록·app.js 배선.
- `platform/test/operator-router-edges.test.js` — 라우트의 주입 로더·실패 fail-safe·
  GUEST 403·비인증 401.
