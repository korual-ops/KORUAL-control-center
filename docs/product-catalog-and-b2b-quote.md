# 상품 카탈로그와 B2B 견적 (2026-12-11 초안)

이 문서는 상품 13(`KORUAL BATH TOWEL`)이 플랫폼 안에서 실제로 존재하게 만든 두 조각을 설명한다.
둘 다 **로컬 초안 브랜치**에만 있고 push·배포·운영 DB 적용은 하지 않았다.

## 1. 왜 필요했나

- 플랫폼 화면은 전부 생활서비스 데모 견적(`KORUAL Demo Recommended` ₩142,000)이었다. 실제로 파는
  상품 13은 코드 어디에도 없었다. 그 상태에서는 "실판매 체크아웃"을 붙일 자리 자체가 없었다.
- B2B 단가표(10/30/50/100장)는 제안서 PDF에만 있었다. 호텔이 장수를 말하면 가격은 회신을 쓰는
  사람이 정했고, 그 숫자가 어디에도 남지 않았다.
- 운영시트 `Orders` 탭은 헤더만 있고 0행이다. 주문이 생겨도 시트에 들어갈 경로가 없었다.

## 2. `platform/lib/catalog.mjs` — 가격의 단일 소스

| SKU | 수량 | 판매가 | 원가 | 수수료 | 공헌이익 | 시트 상태 |
|---|---|---|---|---|---|---|
| P000000N | 1장 | 42,000 | 8,800 | 3.3% | 31,814 (75.7%) | 판매중 |
| P000000N-2 | 2장 세트 | 75,600 | 13,900 | 3.3% | 59,205 | 판매준비 |
| P000000N-4 | 4장 세트 | 142,800 | 24,100 | 3.3% | 113,988 | 판매준비 |
| P000000N-B2B10 | 10장 | 85,000 | 51,000 | 0% | 34,000 | 견적중 |

B2B 단가표: 10장 85,000 / 30장 249,000 / 50장 405,000 / 100장 800,000 — **VAT 별도·배송 포함·결제 후 3영업일 출고**.
30/50/100장은 원가가 확인되지 않아 `unit_cost`가 `null`이다(0으로 채우지 않는다).

규칙:

- `quoteFor(quantity)`는 **정확한 수량만** 가격을 낸다. 3장·25장은 `QUANTITY_NOT_PRICED`로 거절한다.
  근처 단가로 반올림하면 호텔 앞에 대표가 승인하지 않은 가격이 나간다.
- `publicCatalog()`는 원가·수수료·공헌이익·내부 플래그를 **포함하지 않는다**. `operatorCatalog()`만 포함한다.
- B2C 가격의 부가세 포함 여부는 채널별로 확정되지 않아 `vat: null`이다. 모르는 값을 0이나 "포함"으로
  적지 않는다.
- 4장 세트는 5호 박스 내측 부피(2,592cm³)보다 타월 부피(3,840cm³)가 커서 `PACKAGING_VOLUME_EXCEEDED`
  플래그를 단다.

엔드포인트: `GET /api/catalog` — Express(`server.js`)와 Vercel 함수(`platform/api/catalog.js`)가 같은
모듈을 쓴다. 두 호스트가 다른 가격을 말할 수 없다.

## 3. `platform/lib/b2b-quote.mjs` — 서버가 정하는 B2B 견적

`POST /api/b2b-quote`

```jsonc
{ "company": "호텔오라 인천", "contact_name": "김지배", "phone": "032-123-4567",
  "region": "인천 중구 공항대로 1", "quantity": 30, "desired_date": "2026-12-20",
  "memo": "객실 88실, 주 1회 교체", "consent": true }
```

응답 201:

```jsonc
{ "ok": true,
  "quote": { "code": "BQ-20261212-ABC123", "status": "REQUESTED", "sku": "P000000N-B2B30",
             "quantity": 30, "amount": 249000, "unit_price": 8300, "vat": "excluded",
             "shipping": "included", "lead_time_business_days": 3,
             "valid_until": "2026-12-19", "created_at": "...", "note": "VAT 별도·배송 포함 단가입니다..." },
  "consent": { "purpose": "B2B 타월 견적 안내 및 주문 상담", "version": "2026-12-11", "retention_days": 180 } }
```

동작 규칙:

- 수량은 단가표의 값만 받는다(10/30/50/100). 그 밖의 수량은 `QUANTITY_NOT_PRICED`와 함께 허용 목록을 돌려준다.
- 회사명·담당자·지역·메모의 제어문자(`\u0000-\u001f`, `\u007f`)는 제거하고, `<script>`·`<style>` 블록과 HTML 태그·남은 꺾쇠(`<`, `>`)는 정리한 뒤 검증한다. `(주)`, `&`, `-`, `.` 같은 보통 문장부호는 그대로 둔다. 정리 후 값이 최소 길이에 못 미치면 기존 422 코드를 돌려준다.
- `consent: true`가 없으면 저장하지 않는다(`CONSENT_REQUIRED`). 동의 문구 버전과 시각을 행에 남긴다.
- **저장에 실패하면 견적을 보여주지 않는다**(503). 운영자가 볼 수 없는 가격은 지킬 수 없는 가격이다.
- 응답에 회사명·담당자·연락처를 되돌려주지 않는다.
- IP당 10분에 5건(`RATE_LIMITED`).
- 요청코드 충돌(409)은 새 코드로 한 번만 재시도한다.
- 견적 유효기간 7일, 개인정보 보관 180일(`purge_after`).

## 4. 켜기 전에 필요한 것 (대표 결정)

1. `platform/db/migrations/20261211_b2b_quote_requests_v1.sql` 적용 — Supabase SQL Editor, 대표 승인 사항.
2. 개인정보 수집·이용 동의 문구와 180일 보관·파기 방침을 화면에 게시. 그때까지 `KORUAL_B2B_QUOTE_ENABLED=false`.
3. `SUPABASE_URL` / `SUPABASE_SECRET_KEY`가 배포 환경에 있어야 저장소가 구성된다(없으면 503).
4. 파기 작업 `select public.purge_expired_b2b_quotes();` — `CLOSED`·`CANCELLED` 행만 지운다. 진행 중인
   리드는 지우지 않는다. 예약 작업(월 1회)으로 걸어 둔다.

## 5. 주문 → 운영시트

`orderRecord()`가 확정 판매 한 건을 `KORUAL_Operations!Orders`의 11개 쓰기 열과 **정확히 같은 키**로 만든다.
금액은 카탈로그 금액과 같아야 하고(`AMOUNT_MISMATCH`), 채널·배송상태는 시트가 아는 값만 쓴다.
B2B 건은 메모에 `VAT 별도·배송 포함`이 자동으로 붙는다. 운영자 BFF의 `orders` 엔터티 허용 목록과
시트 헤더가 어긋나면 테스트가 먼저 실패한다(`platform/test/catalog.test.js`).

## 6. 화면 연결 (2026-12-12, 초안 06)

| 화면 | 파일 | 무엇을 하나 |
|---|---|---|
| 고객 상품 페이지 | `platform/product.html` + `platform/storefront.js` | `GET /api/catalog`로 상품 13 구성·가격과 B2B 단가표를 그린다. 견적 폼은 `POST /api/b2b-quote`로 보내고, 개인정보 동의 없이는 보낼 수 없다. |
| 운영자 콘솔 | `platform/operator.html` + `platform/operator-ui.js` | 로그인 후 `GET /operator/api/catalog`(실원가·공헌이익), `/b2b-quotes`, `/records/orders`를 읽고, ADMIN이면 `POST /operator/api/orders`로 확정 판매를 기록한다(초안 08). |

- 두 페이지 모두 `platform/build.mjs`가 `dist/`로 복사한다. Vercel은 `/product`·`/operator` rewrite로, Express는 `server.js`의 `PLATFORM_PAGES` 라우트로 같은 파일을 낸다.
- 상품 페이지에는 가격 숫자가 하나도 없다 — 전부 카탈로그 응답에서 온다(테스트가 확인).
- 카탈로그가 HTML(SPA fallback)로 오거나 비어 있으면 **가격을 표시하지 않고** "불러오지 못했습니다"를 보여준다. 0원으로 채우지 않는다.
- 견적 엔드포인트가 꺼져 있으면(`503 FEATURE_DISABLED`) 화면은 "접수되지 않았습니다"라고 말한다.

## 7. 아직 안 한 것

- 결제: 이 플랫폼은 카드 정보를 받지 않는다. 결제는 PG 계약이 있는 채널(Cafe24·스마트스토어)이 한다. 상품 페이지는 확인된 채널로 나가는 링크만 두고 가짜 결제 버튼을 두지 않았다(§8.2).
- `syncProducts`/`syncOrders`가 행 수만 돌려주는 스텁이라는 점은 그대로다(별도 과제).

## 8. 전환율·운영 레버리지 (2026-12-12, 초안 08)

### 8.1 서버가 정하는 "얼마 아끼는지"

`savingsAgainstSingle(amount, quantity)`가 단품 1장(자수·케이스 포함) 가격을 기준으로 장당 절감액·총 절감액·할인율을 계산한다.
`publicCatalog()`의 각 구성과 B2B 단가에 `savings`로 실리고, 페이지는 이 숫자를 **문장으로 옮기기만 한다**(계산하지 않는다).

| 구분 | 장당 | 단품가 대비 |
|---|---|---|
| 2장 세트 | 37,800 | 장당 4,200원 낮음 · 10.0% |
| 4장 세트 | 35,700 | 장당 6,300원 낮음 · 15.0% |
| B2B 10장 | 8,500 | 장당 33,500원 낮음 · 79.8% |
| B2B 30장 | 8,300 | 80.2% |
| B2B 50장 | 8,100 | 80.7% |
| B2B 100장 | 8,000 | 81.0% |

- B2B 단가는 **흰색·무자수**라 단품(자수·케이스)과 구성이 다르다. 그래서 표 옆에 구성 열과 각주를 함께 둔다 — 숫자만 크게 보이면 호텔이 같은 상품으로 읽는다.
- 수량이 1장이거나 금액이 단품 총액보다 크면 `null`(절감 없음)이고, 페이지는 "단품가 기준"으로 쓴다. 모르는 값을 0%로 적지 않는다.

### 8.2 구매 채널은 확인된 곳만

`BUY_CHANNELS`(catalog.mjs)에 채널 URL·상품번호·`verified_at`을 둔다. 현재 한 건:

- `cafe24` · 코루알 공식 스토어 · `https://korual.cafe24.com/product/detail.html?product_no=13` · 2026-12-12 확인(GET 200, 상품명·판매가·단품/세트 옵션)

페이지는 `buy_channels`가 비었거나 URL이 https가 아니면 **링크를 만들지 않는다**. 구성별 `buy.state`는 `buy_now`(판매 중) / `option_pending`(판매 준비 중 — 같은 스토어로 가되 "구성 확인" 문구) / `sold_out`(품절 — 2026-12-25 재고 0 반영, 같은 스토어로 가되 "스토어에서 보기" 문구) / `not_for_sale`이다. 스마트스토어·그립은 상품 13이 없거나 이용정지 상태라 목록에 넣지 않았다.

### 8.3 견적서 (인쇄·PDF)

견적 접수(201) 응답의 `quote`로 `quoteDocument()`가 견적서를 만든다. 값은 전부 서버 응답에서 오고, 발행 주체만 상수다.

| 항목 | 값 |
|---|---|
| 발행 주체 | 코루알(KORUAL) · 대표 김양수 · 사업자등록번호 769-46-00621 · 통신판매업 제2020-전남순천-3267호 · 전남 순천시 해룡면 좌야로 101 · 0507-1342-7713 |
| 발행일 / 유효기간 | `created_at`의 KST 날짜 / `valid_until`(+7일을 두 날짜 차이로 계산) |
| 품목·수량·단가·공급가액 | `quote.sku`·`quantity`·`unit_price`·`amount` |
| 부가세 | **별도** — 10%를 곱해 쓰지 않는다(간이과세자 표기 방식은 대표 확인 사항) |
| 조건 | 배송비 포함 · 결제 후 3영업일 출고 · 견적 유효 7일 |

인쇄는 `@media print`로 견적서만 남기고 나머지를 숨긴다 — 브라우저 인쇄 대화상자의 "PDF로 저장"이 그대로 파일이 된다. 견적 엔드포인트가 꺼져 있으면(`503`) 견적서는 만들어지지 않는다: 없는 견적을 종이로 만들지 않는다.

### 8.4 운영자 콘솔의 확정 판매 기록

- `POST /operator/api/orders` 폼. SKU·금액·수량은 카탈로그에서 오고 **입력란은 readonly**이며, 제출 본문의 금액도 카탈로그 값으로 다시 채운다(화면 값은 경계가 아니다).
- 채널·배송상태 선택지는 `operatorCatalog()`의 `order_channels`·`order_states`에서 온다 — 시트와 화면이 갈라질 수 없다.
- 시도마다 `crypto.randomUUID()` 기반 `Idempotency-Key`(접두 `sale-`)를 붙이고, 성공해야 새 키로 교체한다. 두 번 눌러도 시트에는 한 행이다.
- ADMIN이 아니면 폼은 비활성이고 이유를 문장으로 보여준다. 서버도 MANAGER를 `403 ENTITY_FORBIDDEN`으로 거절한다.
- 200인데 `order_id`가 없으면 성공으로 말하지 않는다("시트를 직접 확인하세요").

## 9. 재고 오버레이 — 시트 `Inventory` → `catalog_inventory` → `/api/catalog` (2026-12-25)

재고 상태는 이제 코드가 아니라 운영시트 `Inventory`가 정한다. 2026-12-25에 재고 0을 맞추려고
`catalog.mjs`를 손으로 고친 PR #98처럼, 재고가 바뀔 때마다 PR을 열 필요가 없다.

```
KORUAL_Operations!Inventory  ──(work/sync_catalog_inventory.py)──▶  Supabase public.catalog_inventory
                                                                    │  (800ms 타임아웃 GET)
                                                                    ▼
                                      GET /api/catalog  ← platform/lib/catalog-inventory.mjs
                                      GET /operator/api/catalog (같은 오버레이)
```

### 9.1 오버레이가 바꾸는 것

`platform/lib/catalog.mjs`의 `applyInventoryOverlay(payload, rows)`는 재고에서 나오는 값만 다시 계산한다.

| 필드 | 규칙 |
|---|---|
| `variants[].availability` | 행의 `availability` (`on_sale` / `preparing` / `sold_out`) |
| `variants[].buy_path` | `on_sale`→`channel`, `sold_out`→`sold_out`, `preparing`→`not_yet_on_sale` |
| `variants[].buy.state` | 기존 `buyState()` 재사용 — `buy_now` / `option_pending` / `sold_out` (`channel_id`는 `cafe24` 유지) |
| `variants[].sheet_status` (운영 카탈로그만) | `판매중` / `판매준비` / `품절` — 검증된 `availability`에서 파생 |
| 운영 `flags` | `on_sale`이면 `NOT_ON_SALE` 제거. `PACKAGING_VOLUME_EXCEEDED`·`COST_UNKNOWN`은 재고와 무관하게 유지 |
| `notes`의 재고 문구 | `stockNote()`가 세 구성 상태로 다시 작성 |

바뀌지 않는 것: 판매가(42,000/75,600/142,800), 원가·수수료·공헌이익, B2B tiers·terms, `buy_channels`,
`catalog_version`(`2026-12-25`은 가격 기준일), `product`. `quote_only`(B2B)는 오버레이 대상이 아니다.
공개 응답은 여전히 `sheet_status`·원가를 싣지 않는다.

### 9.2 fail-safe

아래 어느 경우에도 응답은 **정적 카탈로그와 같다**(가격이 사라지거나 사이트가 깨지지 않는다).

| 상황 | 응답의 `inventory` |
|---|---|
| 정상 오버레이 | `{ source: 'catalog_inventory', synced_at: <최신 updated_at ISO> }` |
| 테이블은 있으나 0행 | `{ source: 'static_catalog', synced_at: null, reason: 'OVERLAY_EMPTY' }` |
| 행은 있으나 쓸 수 있는 행 없음 | `{ source: 'static_catalog', synced_at: null, reason: 'OVERLAY_NO_USABLE_ROWS' }` |
| `SUPABASE_URL`/키 없음(비설정) | `{ source: 'static_catalog', synced_at: null, reason: 'OVERLAY_NOT_CONFIGURED' }` |
| 800ms 타임아웃 | `reason: 'OVERLAY_TIMEOUT'` |
| HTTP 오류(테이블 없음 404 포함)·네트워크 오류 | `reason: 'OVERLAY_UNAVAILABLE'` |
| JSON이 배열이 아님 | `reason: 'OVERLAY_INVALID'` |

`inventory`는 관측용 메타다. 기존 소비자(상품 페이지·운영 콘솔)는 읽지 않는다.
운영 콘솔의 `/operator/api/catalog`는 `loadCatalog` 로더가 실패해도 200으로 정적 카탈로그를 돌려준다.
`/api/catalog`의 `Cache-Control`(`max-age=60, s-maxage=300`)은 그대로라, 시트가 바뀐 뒤 공개 응답에는 최대 5분 안에 반영된다.

### 9.3 동기화 규칙 (`work/sync_catalog_inventory.py`, 저장소 밖 워크스페이스)

| 시트 `Inventory` | `availability` | `sheet_status` |
|---|---|---|
| G 상태 `품절` 또는 E 재고 ≤ 0 | `sold_out` | `품절` |
| 재고 > 0 · 단품 `P000000N` | `on_sale` | `판매중` |
| 재고 > 0 · 세트 `P000000N-2` / `P000000N-4` | `preparing` | `판매준비` |

- 현재 테이블 값과 `availability`·`sheet_status`가 같으면 아무것도 쓰지 않는다. 다를 때만 `on_conflict=sku` upsert + `updated_at=now()`.
- `--dry-run`은 시트·DB 모두 읽기만 하고 계획을 출력한다. `--input values.json`은 gog 대신 파일로 테스트한다.
- 마지막 결과는 `state/catalog_inventory_sync.json`에 남는다.
- 4장 세트의 `PACKAGING_VOLUME_EXCEEDED`(박스 규격)는 동기화가 풀지 않는다 — 별도 결정 사항이다.

### 9.4 머지 후 적용 순서 (운영 DB 변경 = 대표 승인)

1. `platform/db/migrations/20261225_catalog_inventory_overlay_v1.sql` 적용 (RLS 켜짐·anon/authenticated 회수·정책 없음 → 서비스 롤만 읽고 씀).
2. `python3 work/sync_catalog_inventory.py` 1회 실행 → `catalog_inventory` 3행 upsert.
3. `curl -s https://korual-control-center.vercel.app/api/catalog`에서 `inventory.source: "catalog_inventory"`·세 variant `sold_out` 확인. 테이블 적용 전에는 `inventory.reason: "OVERLAY_UNAVAILABLE"`과 정적 카탈로그가 내려온다(이것도 정상).
4. `GET /operator/api/catalog`(ADMIN 로그인)에서 `sheet_status`·`NOT_ON_SALE` 플래그가 오버레이와 맞는지 확인.

### 9.5 되돌리기

- `drop table if exists public.catalog_inventory;` → 즉시 정적 카탈로그로 돌아간다(fail-safe).
- 코드 배포를 되돌리려면 이 PR을 `git revert`한다(테이블은 남아도 API가 읽지 않는다).

## 10. 공개 상품 피드 — `GET /api/catalog/feed` (2026-12-27)

`/api/catalog`이 상품 페이지용 원본 카탈로그라면, `/api/catalog/feed`는 같은 가격·재고에서
나온 **외부 피드 소비자용 표준 JSON**(읽기 전용)이다. 수동 배포·DB 변경·Apps Script 수정은
필요 없다.

- 라우트: Vercel 함수 `platform/api/catalog/feed.js` → `/api/catalog/feed`,
  Express `server.js`에도 같은 경로를 마운트한다. `platform/vercel.json`에 이 경로를 가로채는
  rewrite는 없다(`/api/catalog`은 `platform/api/catalog.js` 그대로).
- 소스: `platform/lib/catalog-feed.mjs`가 `loadPublicCatalogWithRows()`(=`catalog.mjs` +
  `catalog-inventory.mjs` 오버레이, 800ms 타임아웃 fail-safe) 결과를 허용된 공개 필드로만 조립한다.
- 캐시: `/api/catalog`과 같은 `Cache-Control: public, max-age=60, s-maxage=300`.
- 쿼리: `?format=json`(기본). 그 밖의 형식은 `400 UNSUPPORTED_FORMAT`.

응답 예 (2026-12-27, 세 SKU 모두 `sold_out`):

```jsonc
{
  "ok": true,
  "feed_version": "1",
  "catalog_version": "2026-12-25",
  "generated_at": "2026-12-27T00:00:00.000Z",
  "currency": "KRW",
  "store": { "name": "KORUAL", "url": "https://korual.cafe24.com/product/detail.html?product_no=13" },
  "inventory": { "source": "catalog_inventory", "synced_at": "2026-12-25T09:25:13.000Z", "checked_at": "2026-12-26T21:32:02.000Z" },
  "items": [
    {
      "sku": "P000000N",
      "title": "KORUAL BATH TOWEL 1장(케이스 포함)",
      "price": 42000,
      "currency": "KRW",
      "availability": "sold_out",
      "catalog_availability": "sold_out",
      "stock": null,
      "url": "https://korual.cafe24.com/product/detail.html?product_no=13",
      "updated_at": "2026-12-25T09:25:13.000Z"
    }
  ],
  "notes": ["…"]
}
```

| 필드 | 규칙 |
|---|---|
| `items[].sku` / `title` / `price` | 공개 카탈로그의 B2C 옵션(`P000000N`, `-2`, `-4`) 그대로. 가격은 KRW 정수 |
| `items[].availability` | `on_sale` → `in_stock`, 그 밖(`preparing`·`sold_out`) → `sold_out` |
| `items[].catalog_availability` | 원래 카탈로그 값(`on_sale` / `preparing` / `sold_out`) — 정보 손실 없이 남긴다 |
| `items[].stock` | 항상 `null` — `catalog_inventory`에는 재고 수량 열이 없다(모르는 수량을 0으로 적지 않는다) |
| `items[].url` | `buy_channels`의 검증된 https 채널 URL(없으면 `null`) |
| `items[].updated_at` | 그 SKU의 `catalog_inventory.updated_at`(행이 없거나 깨졌으면 `inventory.synced_at`, 둘 다 없으면 `null`) |
| `inventory` | `{ source, synced_at, checked_at, reason? }` — `/api/catalog`과 같은 fail-safe 메타에 확인 시각 `checked_at`을 더한다 |
| `inventory.synced_at` | 재고 **값이 마지막으로 바뀐** 시각(`catalog_inventory.updated_at`). `sync_catalog_inventory.py`는 바뀐 SKU만 upsert하므로 값이 그대로면 멈춰 있을 수 있다 |
| `inventory.checked_at` | 재고가 그대로인지 **마지막으로 확인한** 시각 — Supabase `pilot_log`에서 `script = 'sync_catalog_inventory.py'`인 최신 `ok=true` 행의 `at`(UTC ISO). 환경 미설정·타임아웃(800ms)·오류·기록 없음이면 `null` |

`checked_at` 조회는 재고 오버레이와 **병렬**(각 800ms 타임아웃)로 돌아 피드 응답을 늦추지 않고, 실패해도 피드의 나머지는 그대로 `200`이다.
`checked_at`은 `pilot_log`만 읽으며 서비스 키·원본 행은 응답에 싣지 않는다.

싣지 않는 것: `unit_cost`·`commission`·공헌이익·마진·`sheet_status`·운영 `flags`, B2B 단가표(견적 전용).
fail-safe: DB·테이블·타임아웃·잘못된 행은 모두 정적 카탈로그 기준 `200`으로 떨어진다(`inventory.reason`).
