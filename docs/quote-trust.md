# 견적 출처·수수료·만료 게이트 (#29)

추정가를 "가격"처럼 보여주던 경로를 **출처가 표시되는 견적**으로 바꾼다. 판정 로직은 한 벌만 존재한다.

```
shared/quote-trust.mjs   판정 엔진(플래그·라벨·총액·순위). 브라우저/Node/Deno 공용, import 없음
shared/quote-gates.mjs   발급·예약 시점의 결정 함수(annotateEstimateQuote, issuanceDecision, bookingDecision)
platform/quote-trust.js  위 엔진에서 생성되는 브라우저 산출물 (build.mjs, 커밋하지 않음)
```

## 1. 금액 모델

```
base_amount      필수              KRW 정수
mandatory_fees   필수, null 허용    null = 미확인 (0과 다르다)
fee_breakdown    [{code,label,amount,mandatory,tax_included}]
total_amount     base + Σ mandatory, 구성요소가 모두 확인된 경우에만 존재
optional_fees    총액에 포함하지 않음
```

- `Number(x) || 0` 금지. `optionalNumber()`/`money()`는 결측을 `null`로 남긴다.
- 비교는 항상 `total_amount` 기준. 총액이 확인되지 않은 견적은 `base_only` 그룹으로 분리해
  기본가 순으로 뒤에 두고, "최저가" 표기는 총액 확정 그룹에서만 쓴다(`rankByTotal`, `comparisonGroup`).

## 2. 출처 3단

| kind | 조건 | 표시 | 예약 |
|---|---|---|---|
| `sample` | `demo:true` 또는 `source_type:'sample'` | 예시 · 예약 불가 | ❌ |
| `estimate` | 기본값. 벤치마크 추정가 | 서버 계산 예상가 | ✅ (요청) |
| `provider_confirmed` | `source_type:'provider_confirmed'` + `provider_confirmed_at` + 범위/취소조건 | 업체 확인 견적 | ✅ |

`paymentReady`는 `confirmed` + 필수비용 항목화 + 포함범위 + 취소조건까지 모두 있을 때만 true다.

## 3. 3중 게이트

1. **발급** — `quotes` 액션이 후보마다 `annotateEstimateQuote()`로 출처·수수료·`valid_until`을 붙이고,
   `issuanceDecision()`이 금액/구성/만료가 깨진 후보만 shortlist에서 제거한다. 데모 견적은
   "표시는 하되 예약 불가"가 이슈 요구이므로 지우지 않고 라벨만 붙인다.
2. **표시** — `site.js`가 `KorualQuoteTrust.cardCopy()`로 라벨과 비용 구성 한 줄을 렌더링하고,
   `isEligible()`이 만료(`valid_until`)를 확인하며 15초마다 재평가한다.
3. **예약** — `book`/`book_bundle`/`replace_booking` 입구와 `hold_slot`/`hold_bundle_slot`/`availability`가
   `bookingDecision()`을 통과해야 한다. 토큰의 `qid`가 있으면 `provider_quotes` 행을 다시 읽어
   상태·행 만료·총액·업체 일치를 확인한다(행 만료가 토큰 TTL보다 엄격).

토큰(v1)은 하위 호환을 위해 유지하되 `source_type`, `total`, `base`, `fees_total`, `currency`를 함께 서명한다.
`provider_confirmed`는 저장된 행에 묶여 있어야 하며, 행 없는 확정 토큰은 거부된다.

## 4. 플래그

`evaluate()`가 내는 플래그: `INVALID_AMOUNT`, `TOTAL_AMOUNT_MISMATCH`, `LINE_ITEMS_MISMATCH`,
`INVALID_BASE`, `INVALID_FEES`, `FEE_TOTAL_MISMATCH`, `FEES_UNKNOWN`, `FEES_NOT_ITEMIZED`,
`INVALID_EXPIRY`, `EXPIRED`, `DEMO`, `UNVERIFIED_PROVIDER`, `TOKEN_MISSING`,
`DATE_NOT_CONFIRMED`, `SCOPE_MISSING`, `CANCELLATION_MISSING`, `ESTIMATED_NOT_FINAL`.

예약 차단은 금액·구성·만료·데모·미검증·토큰·날짜 플래그만. 항목화/범위/취소조건 누락은 결제 준비만 막는다.

## 5. 스키마

`platform/db/migrations/20261210_quote_provenance_v1.sql` (**미적용**):

- `provider_quotes`: `base_amount`, `mandatory_fees`, `total_amount`, `fee_breakdown`, `optional_fees`,
  `tax_included`, `included_scope`, `excluded_scope`, `source_type`, `provider_confirmed_at`,
  `cancellation_policy`, `ranking_explanation`, `eligibility`, `trust_flags`
- 제약: `source_type ∈ (sample, estimate, provider_confirmed)`, 총액 = 기본 + 필수비용(구성 완비 시),
  확정 견적은 `provider_confirmed_at` 필수
- 백필: 기존 행은 `total_amount = amount` + `FEES_UNKNOWN` (금액은 보존)
- `providers`: `onboarding_status`, `response_sla_minutes`, `last_verified_at`, `quote_validity_minutes`, 약관 동의 시각
- `service_requests(session_id, idempotency_key)` 부분 유니크 인덱스

**넣지 않은 것:** `bookings(provider_id, scheduled_at)` 부분 유니크 인덱스. `provider_availability_rules.capacity`가
최대 20이라 정상적인 동시 예약을 막는다. 이중 예약은 `hold_provider_slot`의
`pg_advisory_xact_lock(provider|starts_at)` + 슬롯 홀드 소비가 이미 막는다.

## 6. 테스트

`platform/test/quote-trust.test.js`(11), `quote-fees`(6), `quote-expiry`(4), `booking-gate`(11),
`quote-trust-parity`(4), `quote-wiring`(5). 패리티 테스트가 ESM 엔진과 브라우저 산출물의 판정이
같은지 확인하므로, UI에서 예약 가능해 보이는데 API가 거부하는 드리프트를 CI에서 잡는다.

## 7. 남은 일

- **파트너 확정 API**(`/api/partner/quotes/:id/confirm`, `submit_partner_quote_v2`)와
  실제 제공자 온보딩→요청→견적→확정 E2E 1건은 스테이징 Supabase가 필요해 이번 범위에 넣지 않았다.
- `estimate`를 "예약 요청만 가능"으로 제한하는 정책은 요청 전용 경로(202 + service_request)를
  새로 만들어야 하므로 대표 결정 후 별도 PR로 다룬다. 현재는 기존 예약 흐름을 유지한다.
- 프로덕션 `provider_quotes` 실제 컬럼 인트로스펙션 후 마이그레이션 적용.
