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
| 운영자 콘솔 | `platform/operator.html` + `platform/operator-ui.js` | 로그인 후 `GET /operator/api/catalog`(실원가·공헌이익), `/b2b-quotes`, `/records/orders`를 읽는다. 읽기 전용. |

- 두 페이지 모두 `platform/build.mjs`가 `dist/`로 복사한다. Vercel은 `/product`·`/operator` rewrite로, Express는 `server.js`의 `PLATFORM_PAGES` 라우트로 같은 파일을 낸다.
- 상품 페이지에는 가격 숫자가 하나도 없다 — 전부 카탈로그 응답에서 온다(테스트가 확인).
- 카탈로그가 HTML(SPA fallback)로 오거나 비어 있으면 **가격을 표시하지 않고** "불러오지 못했습니다"를 보여준다. 0원으로 채우지 않는다.
- 견적 엔드포인트가 꺼져 있으면(`503 FEATURE_DISABLED`) 화면은 "접수되지 않았습니다"라고 말한다.

## 7. 아직 안 한 것

- 결제: 이 플랫폼은 카드 정보를 받지 않는다. 결제는 PG 계약이 있는 채널(Cafe24·스마트스토어)이 한다. 상품 페이지는 채널 링크 자리만 비워 두고 가짜 결제 버튼을 두지 않았다.
- `syncProducts`/`syncOrders`가 행 수만 돌려주는 스텁이라는 점은 그대로다(별도 과제).
- 운영자 콘솔의 쓰기 화면: 확정 판매 기록은 `POST /operator/api/orders` API로만 있고 화면 버튼은 없다(대표가 API를 한 번 써 본 뒤 결정).
