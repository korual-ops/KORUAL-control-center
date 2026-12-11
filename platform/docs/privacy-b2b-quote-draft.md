---
title: "B2B 견적 요청 개인정보 수집·이용 안내 (초안 2026-12-12)"
status: draft
---

# B2B 견적 요청 — 개인정보 수집·이용 안내 (초안)

- 작성: 2026-12-12, KORUAL 운영 보조
- 목적: `POST /api/b2b-quote`(B2B 타월 견적 접수)와 `platform/product.html`의 견적 폼을 **켜기 전에** 필요한 최소한의 고지·동의 문구를 확정하기 위한 초안
- 상태: **게시 전 대표 확인 필요.** 이 파일은 초안이며, 확정 전에는 `KORUAL_B2B_QUOTE_ENABLED`를 켜지 않습니다(코드 기본값 `false`).
- 근거: `platform/lib/b2b-quote.mjs`의 `CONSENT_VERSION = '2026-12-11'`, `CONSENT_PURPOSE`, `RETENTION_DAYS = 180`, 그리고 `platform/db/migrations/20261211_b2b_quote_requests_v1.sql`의 `purge_after`·`purge_expired_b2b_quotes()`

---

## 1. 폼에 그대로 표시되는 문구 (동의 문장)

> **위 개인정보 수집·이용 안내를 확인했으며, 견적 안내를 위한 수집·이용에 동의합니다. (보유 180일)**

체크박스는 기본 해제 상태이며, 동의하지 않으면 서버가 `CONSENT_REQUIRED`로 저장하지 않습니다. 동의 시점과 문구 버전(`consent_version = 2026-12-11`)이 행에 함께 기록되어, 나중에 "어떤 문구에 동의했는지"를 확인할 수 있습니다.

## 2. 수집·이용 내역

| 구분 | 내용 |
|---|---|
| 수집 항목 | 회사·숙소명, 담당자 성명, 연락처(전화), 납품 지역, 희망 납품일(선택), 요청 수량, 요청 내용(선택) |
| 수집 목적 | B2B 타월 견적 안내 및 주문 상담 — 단가 산정, 납품 일정 확인, 회신 연락 |
| 수집하지 않는 것 | 주민등록번호, 계좌·카드 정보, 상세 주소, 여권 정보. 결제는 이 화면에서 발생하지 않습니다. |
| 보유 기간 | 접수일로부터 **180일** (`purge_after`). 기간이 지나면 파기합니다. |
| 파기 방법 | `public.purge_expired_b2b_quotes()`가 `purge_after <= 오늘` 이고 상태가 `CLOSED`·`CANCELLED`인 행을 삭제합니다. 진행 중(`REQUESTED`·`CONTACTED`·`QUOTED`·`ORDERED`)인 요청은 상담이 끝날 때까지 보존합니다. |
| 동의 거부 권한 | 동의를 거부할 수 있습니다. 다만 회사명·연락처가 없으면 견적을 산정해 회신할 수 없습니다. |
| 처리 위탁 | 저장: Supabase(Postgres). 접근 권한은 서비스 역할 키를 가진 서버(BFF)와 운영자 콘솔의 ADMIN·MANAGER에게만 있습니다. 테이블은 RLS를 켜고 정책을 두지 않아 anon/authenticated 키로는 읽을 수 없습니다. |
| 문의처 | **확정 필요** — 대표 연락처·이메일을 게시 문구에 넣어야 합니다. |

## 3. 운영자 화면에서의 취급

- 연락처는 ADMIN에게 전체, MANAGER에게 가운데 자리가 가린 형태(`010-****-5678`)로 표시됩니다. 상담에 필요한 최소 노출입니다.
- 회사명·담당자·연락처는 견적 응답(API 응답)에 되돌려 보내지 않습니다. 호텔이 자기 정보를 다시 받는 것 외에는 브라우저에 남지 않습니다.
- 견적 접수 이력은 운영자 감사 로그(`operator_audit_log`)와 별개이며, 견적 행 자체의 `consent_version`·`consented_at`·`purge_after`가 근거입니다.

## 4. 게시 전에 대표가 확정해야 하는 것

1. **사업자 정보 표기** — 상호, 대표자, 사업자등록번호, 통신판매업 신고번호, 사업장 주소. (통신판매업 신고는 2026-12-10 영업재개 신고 접수 기록이 있으나, 게시 문구에는 신고번호를 그대로 적어야 합니다.)
2. **개인정보 보호책임자** — 이름·직책·연락처.
3. **개인정보 처리방침 URL** — 현재 `platform/privacy.js`는 브라우저 저장 상태 정리용 스크립트이며 처리방침 문서가 아닙니다. 처리방침 페이지를 만들고 이 폼에서 링크해야 합니다.
4. **Supabase 리전** — 국외 이전에 해당하는지 확인. 리전이 국내가 아니면 국외 이전 고지 항목이 추가로 필요합니다.
5. **파기 스케줄** — `purge_expired_b2b_quotes()`를 월 1회 실행하는 예약(스케줄러) 등록.
6. **문구 버전 확정** — 위 문구를 고치면 `platform/storefront.js`의 `CONSENT.version`과 `platform/lib/b2b-quote.mjs`의 `CONSENT_VERSION`을 함께 올려야 합니다(테스트가 두 값이 같은지 확인합니다).

## 5. 켜는 순서 (승인 후)

1. `platform/db/migrations/20261211_b2b_quote_requests_v1.sql` 적용 (Supabase SQL Editor)
2. 개인정보 문구 게시 + 처리방침 링크
3. 배포 환경에 `SUPABASE_URL` · `SUPABASE_SECRET_KEY` 설정
4. `KORUAL_B2B_QUOTE_ENABLED=true`
5. 파기 예약 등록
6. 접수 → 운영자 콘솔의 견적 목록에 행이 보이는지 확인

켜지 않은 상태에서 폼을 제출하면 서버는 `503 FEATURE_DISABLED`로 답하고, 화면은 "접수되지 않았습니다"라고 표시합니다.
