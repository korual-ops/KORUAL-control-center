# KORUAL CONTROL CENTER (`/cc`)

운영자 로그인 + 대시보드. 운영 주소는 `https://korual-control-center.vercel.app/cc/`이고,
화면은 `platform/build.mjs`가 `platform/public/cc/`를 그대로 `dist/cc/`로 내보내 서비스된다.

```
index.html      로그인 화면
dashboard.html  대시보드 (필수 6개 카테고리 메뉴 · KPI · 4단계 주문 파이프라인 · 대기 견적 · 최근 주문 · 최근 업로드)
style.css       블랙·골드 스타일
pipeline.css    주문 파이프라인 보드 배치(데스크톱 4열 → 900px 이하 2열 → 600px 이하 1열)
menu.css        필수 6개 카테고리 메뉴 배치(데스크톱 왼쪽 레일 → 860px 이하 가로 스크롤 탭)
menu-model.js   카테고리 6개·항목·데이터 연결 상태(순수 함수, DOM·네트워크 없음, Node 테스트가 같이 읽는다)
summary-model.js  요약 확장 블록(Briefing·Automations·Decisions·Threads·월별 손익)을 화면 값으로 바꾸는 순수 함수
menu.js         카테고리 탭 전환·해시 주소(#orders)·키보드 이동 (모듈 스크립트, 데이터를 바꾸지 않는다)
pipeline.js     보드 그리기·자료 조회·송장번호 등록 (모듈 스크립트)
pipeline-model.js  단계 판정·집계 순수 함수 (DOM·네트워크 없음, Node 테스트가 같이 읽는다)
restock-model.js  재입고 알림 대기(restock_waitlist) 응답을 02 주문·물류·재고 블록 값으로 바꾸는 순수 함수
quote-print-model.js  B2B 견적 행 → KORUAL B2B 견적서 값(견적번호·발행일·유효기간·공급자·품목·금액·조건, 순수 함수)
quote-sheet.js  견적서 모달 렌더(textContent만)·열기/닫기·「인쇄 / PDF 저장」→ window.print()
quote-print.css  견적서 모달(화면) · @media print A4 세로 인쇄(버튼·메뉴 숨김, 흰 배경 + 얇은 검정·골드 선)
auth.js         로그인 (POST /api/operator/session)
app.js          대시보드 (세션 확인 → 견적 조회 → 2분 자동 갱신, 로그아웃 · /api/version 커밋 배지, 모듈 스크립트)
config.js       ★ API 주소(apiBase = /api/operator), 운영시트·KORUAL_CLOUD 링크
code.gs.txt     (은퇴) 예전 Apps Script 서버 원본 — 배포하지 않는다
```

## 인증 방식 (2026-12-15부터)

브라우저는 운영자 BFF(`/api/operator`)만 호출한다.

- 로그인: `POST /api/operator/session` → httpOnly 세션 쿠키 `__Host-korual_op` + CSRF 쿠키 `__Host-korual_csrf`.
- 세션 확인: 화면을 열 때마다 `GET /api/operator/session`.
- 로그아웃: `DELETE /api/operator/session`(서버측 폐기) + 쿠키 삭제.
- localStorage/sessionStorage에 토큰을 저장하지 않는다. 저장소에 남는 것은 없다.

예전 방식(Apps Script `/exec` + localStorage 토큰)은 저장소 보안 시험이 실패로 잡는 구조라
은퇴시켰다. `code.gs.txt`는 기록용으로만 남아 있고 어디에서도 호출하지 않는다.

계정·세션·감사·되돌리기는 [`platform/docs/cc-operator-login.md`](../docs/cc-operator-login.md) 참고.

## 화면이 보여 주는 데이터

| 패널 | 원천 | 현재 |
| --- | --- | --- |
| 대기 견적, 대기 견적 KPI | `public.b2b_quote_requests` (`GET /api/operator/b2b-quotes`) | 실제 값 |
| 대기 견적 회신 (ADMIN) | `PATCH /api/operator/b2b-quotes/:request_code` | 실제 값 (상태·메모만 변경, 2026-12-16) |
| 오늘·이번 달 매출/주문/공헌이익, 품절 SKU, 최근 주문·업로드 | 운영시트 요약(`summary`) 게이트웨이 (`POST /api/operator/automation/summary` → Vercel `/api/korual` → Apps Script) | 실제 값 · 헤더 `Sheets · Apps Script HH:MM` 배지로 연결 상태 표시 |
| Briefing 핵심 KPI·마감, Automations 스케줄, Decisions 결정 대기, Content Threads 실적 | 위와 같은 `summary`의 `briefing`·`deadlines`·`automations`·`decisions`·`threads` (Apps Script `2026-12-25-v12`) | 2026-12-26 라이브 확인 — 운영자 로그인 `/cc`에서 실제 값 표시(메뉴 상태 `live`, `threads-partners`만 쿠팡파트너스 수익 미연결로 `partial`). 구버전 payload면 `Apps Script 새 버전 배포 후 표시됩니다.` 안내 |
| 월별 손익(최근 6개월) | 위와 같은 `summary`의 `monthly` — 운영시트 `Orders` 탭 `주문일`·`결제금액`·`공헌이익` (Apps Script `2026-12-27-v13`) | 배포 대기 — 라이브가 v12면 `아직 월별 손익 데이터가 없습니다 · Apps Script 새 버전 배포 후 표시됩니다.` 안내(메뉴 상태 `partial`) |
| 4단계 주문 파이프라인 | 운영시트 `Orders`(`GET /api/operator/records/orders`) + `summary`의 `Inventory` 품절·부족 표시 | 실제 값(아래 규칙) |

## 4단계 주문 파이프라인 보드 (2026-12-15)

`1단계 주문 수집 → 2단계 재고 확인·발주 넘김 → 3단계 송장 출력·등록 → 4단계 판매처 배송 상태`를
채널별로 한 화면에 보여 준다. 판정은 시트 값만 쓴다.

| 단계 | 무엇을 세는가 | 시트의 근거 |
| --- | --- | --- |
| 1 주문 수집 | 그 채널의 주문 행 수 | `Orders` 행 |
| 2 재고 확인·발주 | `배송상태=결제완료`(그 밖의 시트 밖 값 포함) | `Inventory`의 품절·부족 표시 |
| 3 송장 출력·등록 | `배송상태=출고준비`인데 `송장번호`가 빈 행 | `Orders` |
| 4 판매처 배송 상태 | `배송중`·`배송완료`, 또는 송장번호가 있는 행 | `Orders` |

- **없는 숫자를 만들지 않는다.** 채널의 주문이 시트에 없으면 `미연동`, 자료를 못 받으면 `—`다.
  채널 API(쿠팡·스마트스토어 등)를 직접 읽지 않으므로 자동 수집 건수를 표시하지 않는다.
- **취소·반품·견적**은 파이프라인에서 빼고, 몇 건을 뺐는지 화면 아래에 적는다.
- 3단계의 입력칸은 새 API를 만들지 않는다. `POST /api/operator/automation/updateRecord`로
  `orders` 행의 `송장번호` 한 칸만 쓴다(ADMIN 전용, CSRF 쿠키 + `Idempotency-Key`).
  재고 수량 전량은 아직 API에 없어, 재고 판정은 요약 API가 주는 품절·부족 표시(최대 5건)까지다.

## 필수 6개 카테고리 메뉴 (2026-12-19)

대시보드를 대표가 정한 운영 카테고리 6개로 나눴다. 왼쪽(모바일 860px 이하는 위쪽 가로 스크롤) 탭으로
옮기고, 주소 해시(`#home`·`#orders`·`#finance`·`#channels`·`#docs`·`#system`)로 바로 열 수 있다.
기존 패널 id와 API 호출은 그대로 두었고, 아직 데이터가 없는 항목은 숫자를 만들지 않고
`준비 중`(또는 `일부 연결`)으로 적는다. 연결 상태의 정의는 `menu-model.js` 한 곳에 있다.

- 영역 라벨 6개는 `홈 · 오늘` / `주문 · 물류 · 재고` / `매출 · 결산 · 경비` / `채널 · 마케팅` / `자료 · 서류함` / `시스템 · 보안`으로 유지한다.
- 각 영역 안의 항목은 연결 상태 순(**live → partial → planned**)으로 정렬하고, 각 블록 첫머리에 상태 배지(`.cat-state` — `연결됨` / `일부 연결` / `준비 중`)를 표시한다(2027-01-02 정리). `dashboard.html`의 블록 순서는 `menu-model.js`의 `items` 순서와 같다.
- 2026-12-27 폐쇄된 Shopify 스토어는 `Shopify 스토어(2026-12-27 폐쇄)` 라벨로 표시한다(상태는 `partial` 유지 — 폐쇄 직전 마지막 스냅샷만 읽음).

| # | 카테고리 | 지금 실제 값이 오는 항목 | 준비 중·일부 연결 항목 |
| --- | --- | --- | --- |
| 01 | 홈 · 오늘 | 오늘 브리핑(오늘 주문·매출·공헌이익 + Briefing 탭 핵심 KPI), 결정 대기(운영시트 Decisions 탭 + 주문 파이프라인 주문 처리 할 일), 정기 자동화 상태(Sheets·BFF 연결 배지), 마감 알림(Briefing 탭 D-·마감 행) | — |
| 02 | 주문 · 물류 · 재고 | 채널별 주문·출고 파이프라인, 송장 출력·등록, B2B 견적·정산(대기 견적 회신), SKU 재고·품절, 최근 주문 | 재입고 알림 대기(일부: 상품 페이지 품절 SKU 3종 신청 → Supabase `restock_waitlist` → `GET`·`PATCH /api/operator/restock-waitlist` — 행의 「알림 보냄」·「취소·삭제」 모두 즉시 삭제, 알림 자동 발송·180일 파기 실행은 연결 전), 송월샵·포장재 발주 |
| 03 | 매출 · 결산 · 경비 | 이번 달 매출 | 일일 매출·매입(일부: 오늘 매출은 홈 · 오늘), 월별 손익(일부: `summary.monthly` 최근 6개월 — Apps Script v13 배포 후 표시, 현재 라이브는 v12), 고정지출(구독·호스팅), 사업용 카드·부가세 매입 증빙 |
| 04 | 채널 · 마케팅 | — | 상품 상태·최근 업로드(일부: 운영시트 Content/Products), Cafe24 자사몰(일부: 공개 `/api/catalog` · Supabase catalog_inventory 30분 동기화 — 상품 13 옵션별 가격·품절 현황, 주문·결제 API는 연결 전 · 리마인드 Me 2027-01-20 종료 점검 메모), Shopify 스토어(2026-12-27 폐쇄, 일부: `shopify_status` 5분 동기화 → `/api/operator/shopify-status`였으나 2026-12-27 00:01 KST 체험 취소·폐쇄 + 00:54 KST 동기화 일시정지로 폐쇄 직전 마지막 스냅샷만 표시), 쓰레드·쿠팡파트너스 실적(일부: Content 탭 Threads 집계 — 2026-12-26 라이브 확인, 쿠팡파트너스 수익은 연결 전), 외부 자료·환율·피드 상태(일부: `market_snapshots` ← `work/collect_external.py`의 `market_YYYY-MM-DD.json`·`work/sync_market_snapshot.py` → `GET /api/operator/market-snapshots` 최근 7일 — 마이그레이션 적용·동기화 후 표시), 와디즈 2027 펀딩(준비중 · 2027-01-01 00:00 이후 오픈 예약 · 12/31 이전 클릭 금지 · 라이트 7% 요금제 · 실행킷 v3: 4장 3단 가격 59,000/69,000/79,000원 · 소액 CPA 테스트 게이트 · 새소식 10건 캘린더) |
| 05 | 자료 · 서류함 | — | 사업자 서류함, KORUAL_CLOUD 구글 드라이브 허브(일부: 폴더 링크 · 본인 2계정 전용 · 비민감 사업 문서 29건(2027-01-01 기준) · 매일 23:00 자동 동기화, 실시간 건수 API는 연결 전), 거래처 연락처, B2B 제안서·견적 양식, B2B 웰컴키트·작업지시서 초안(승인 전 미발송) |
| 06 | 시스템 · 보안 | 자동실행 스케줄(Automations 탭), 자동화 파일럿 보드(pilot_log 최근 20건), 활동 로그(operator_audit_log 최근 20건), 운영시트·DB 연동(Sheets·Apps Script v12·BFF 세션) | 토큰·비밀번호 보관(일부: httpOnly 세션 쿠키 적용) |

- 카테고리 이름·순서·항목 목록은 `dashboard.html`의 `data-category-tab`·`data-category-panel`·`data-item`과
  `menu-model.js`의 `CATEGORIES`가 같은지 테스트(`platform/test/cc-menu.test.js`)가 확인한다.
- '홈 · 오늘'의 할 일을 누르면 '주문 · 물류 · 재고' 패널을 연 뒤 해당 단계 카드로 스크롤한다(`window.KorualCcMenu.reveal`).
- 헤더와 '자료 · 서류함'의 `KORUAL_CLOUD` 링크(`#cloudLink`, `[data-cloud-link]`)는 `config.js`의 `cloudUrl`에서 채운다(운영시트 `sheetUrl`과 같은 방식). `config.js`·`dashboard.html`에는 개인 이메일·전화번호·민감 파일명을 넣지 않는다.

## 운영시트 탭 연결 (2026-12-25-v12, 2026-12-26 라이브 확인)

`platform/apps-script/Code.gs`의 `summary_()`가 운영시트 탭 세 개(Briefing·Automations·Decisions)와
Content의 Threads 실적을 같은 응답에 추가한다. 탭이 없거나 비어 있어도 예외 없이 빈 값으로
돌려주고, 탭 읽기 실패는 블록별 `try/catch`로 막아 기존 요약이 깨지지 않는다.

| 응답 필드 | 원천 | 내용 |
| --- | --- | --- |
| `automations` | `Automations` | 상태 `가동` 수(`active`), `예약` 수(`scheduled`), 안내 행의 일시정지·종료 수(`inactive`, 없으면 null), 상위 20개 `{name, schedule, next, last, state}` |
| `decisions` | `Decisions` | 항목이 있는 행 수(`count`)와 상위 6건 `{date, item, waiting, age}` |
| `briefing` | `Briefing` | `생성 시각`·`기준일`과 `1. 오늘 핵심 KPI` 표의 `{label, value, note}` |
| `deadlines` | `Briefing` | `D-숫자`·`마감`이 있는 행, 또는 제목에 `마감`이 있는 섹션의 날짜 행만 `{label, due, note}`로. 없으면 `[]`(없는 마감을 만들지 않는다) |
| `threads` | `Content` | 채널이 Threads인 행의 게시 수(`posts`), 조회수 수집 행 수(`measured`), 조회·좋아요·댓글·리포스트 합, 평균 조회(`avgViews`, 수집 행 기준), 최근 3건 |

- 2026-12-26 07:36~07:40 운영자(`korual`) 로그인 `/cc` 6개 탭 실측으로 v12(`2026-12-25-v12`) 배포와
  실값 표시를 확인했다 — `briefing`·`deadlines`·`automations`·`decisions`·`threads` 모두 화면에 표시되고,
  `menu-model.js`의 해당 항목은 `live`다(`threads-partners`만 쿠팡파트너스 수익 미연결로 `partial`).
- Apps Script 응답이 구버전 payload(새 블록 없음)면 `/cc`는 숫자 대신
  `Apps Script 새 버전 배포 후 표시됩니다.` 안내를 보여 준다(`summary-model.js`의 `DEPLOY_NOTE` 폴백).
- 앱 배포 순서(참고): Apps Script 편집기에서 `platform/apps-script/Code.gs`·`CRUD.gs`를 붙여넣기 →
  새 버전으로 배포 → `/cc`에서 값 확인.

## 월별 손익 (2026-12-27, Apps Script 2026-12-27-v13 배포 대기)

`platform/apps-script/Code.gs`의 `summary_()`는 이미 읽고 있는 `Orders` 탭 같은 루프에서
최근 6개월 월별 손익을 함께 집계해 `monthly: [{ month, orders, sales, margin }]`를
돌려준다(새 탭·새 DB 없음). 월 키는 KST `YYYY-MM`, 정렬은 최신 월 먼저, 최대 6개월이다.
주문일이 비었거나 월이 되지 않는 행은 월별 집계에서만 빼고, `TEST-` 주문은 기존처럼 빠진다.

| 항목 | 내용 |
| --- | --- |
| 응답 필드 | `monthly: [{ month, orders, sales, margin }]` — `orders` 주문 수, `sales` 결제금액 합, `margin` 공헌이익 합 |
| 화면 | 03 매출·결산·경비 「월별 손익」 표(월 · 주문 · 매출 · 공헌이익 · 이익률). 이익률 = `margin / sales × 100`(소수 첫째 자리), 매출이 0인 달은 `—` |
| 빈 상태 | 라이브 Apps Script가 v12라 `monthly`가 없으면 `아직 월별 손익 데이터가 없습니다 · Apps Script 새 버전 배포 후 표시됩니다.` 안내만 보여 준다(0을 채우지 않는다) |
| 메뉴 상태 | `monthly-pnl`은 `partial` — PR #110(재입고 알림 대기) 기준 `menuSummary()` 합계 `live 14 · partial 10 · planned 8 / 총 32` |
| 남은 일 | 대표가 Apps Script 편집기에 `platform/apps-script/Code.gs`(v13)를 붙여 새 버전 배포 → `/cc` 03 탭에서 실측 → `live` 승격 |

## 재입고 알림 대기 (2026-12-27, 2027-01-02 상태 변경 추가·처리방침 정합)

품절(`sold_out`) 상태인 KORUAL BATH TOWEL 구성 3종(`P000000N`, `P000000N-2`, `P000000N-4`)의
방문자가 구매 대신 이탈하지 않도록, 상품 페이지 「재입고 알림 신청」이 남긴 대기 명단을
운영자가 `/cc` 02 주문·물류·재고에서 보고 처리한다.

| 항목 | 내용 |
| --- | --- |
| 공개 신청 | `POST /api/restock-waitlist` — `platform/api/restock-waitlist.js` + `platform/lib/restock-waitlist.mjs`. 허용 SKU 3종, 이메일(소문자)·휴대폰(숫자만) 정규화, `consent: true` 필수, IP당 5회/10분, 동의 문구 버전 `2026-12-27`·보유 180일 |
| 공개 응답 | `201 { ok, status: 'waiting', sku, message, consent }` — 연락처를 되돌려 주지 않고, 중복 신청(409)도 같은 응답이라 이미 신청한 연락처인지 드러나지 않는다 |
| 운영자 조회 | `GET /api/operator/restock-waitlist` — ADMIN·MANAGER 전용(GUEST 403, 무인증 401, GET 외 405), 800ms fail-safe. 연락처는 서버가 마스킹(`ab***@gmail.com`, `010-****-5678`)한 값만 싣고, 최근 20건 목록과 SKU별 대기 인원·대기/알림 보냄/취소 건수를 돌려준다 |
| 운영자 상태 변경 (2027-01-02, 처리방침 정합 수정) | `PATCH /api/operator/restock-waitlist/:id` — ADMIN·MANAGER 공통(같은 파이프라인: 플래그·origin·`x-korual-operator`·세션·CSRF·rate limit), 본문은 `{ "status": "notified" \| "cancelled" }`만. 둘 다 행을 **즉시 삭제**(`deleted:true`) — 처리방침 "알림 발송을 마치거나 신청을 취소하면 그때 바로 삭제합니다"를 따른다. `notified`(「알림 보냄」)는 `{ ok, id, status:'notified', action:'delete', changed:true, deleted:true, notified:true }`, `cancelled`(「취소·삭제」)는 `{ ok, id, status:'cancelled', action:'delete', changed:true, deleted:true }`로 답하고 연락처는 응답에 없다. 전이는 `waiting`→`notified`·`cancelled` 둘 다 삭제, 이전 코드가 남긴 `notified`·`cancelled` 행은 `cancelled`로만 삭제(정리). `waiting`으로 되돌리기·`cancelled`/`notified`→`notified`·모르는 상태는 409, 이미 지워져 없는 id는 404, 형식 오류는 400. 모든 결과는 `operator_audit_log`(`action: updateRestockWaitlist`, `entity: restock_waitlist`, `record_id`, `changed_keys: ['deleted','notified']` 또는 `['deleted','cancelled']`)에 남고, 삭제는 감사 행이 저장되지 않으면 실행하지 않는다(fail-closed) |
| 화면 | 02 주문·물류·재고 「재입고 알림 대기」 — KPI(대기 인원·알림 보냄·취소), SKU별 대기 표, 최근 신청 마스킹 표(행의 「처리」: 「알림 보냄」·「취소·삭제」 — 두 버튼 모두 연락처를 즉시 삭제하므로 확인 상자 뒤 실행), 처리 결과 문구, 빈 상태 안내, 처리방침 안내 |
| 빈 상태 | 테이블 미적용·DB 미연결이면 `available: false` + 이유 코드(`RESTOCK_WAITLIST_TABLE_MISSING` 등) → KPI는 `—`, 메모에 이유 표시(0을 채우지 않는다) |
| 플래그 | `KORUAL_RESTOCK_WAITLIST_ENABLED=true` + Supabase 환경변수 + `restock_waitlist` 테이블이 모두 있어야 신청을 받는다. 하나라도 없으면 공개 POST는 503(`FEATURE_DISABLED`·`WAITLIST_STORE_NOT_CONFIGURED`·`WAITLIST_STORE_UNAVAILABLE`) |
| 메뉴 상태 | `restock-waitlist`는 `partial` 유지 — 마이그레이션 `20261227_restock_waitlist_v1.sql` 운영 적용·플래그 켜짐(2027-01-01 신청 1건 확인), 상태 변경(즉시 삭제) 연결됨. 알림 자동 발송(이메일·문자)과 180일 파기 실행(`purge_expired_restock_waitlist` RPC)은 아직 `/cc`에 연결 전 |
| 남은 일 | (1) 알림 실제 발송 — 이메일·문자 자동 발송 수단은 아직 연결 전이라 「알림 보냄」은 연산자가 발송을 마쳤다고 표시하면 연락처를 즉시 삭제할 뿐, 자동 발송은 하지 않는다. (2) 180일 파기 실행 연결 — `platform/db/migrations/20270101_restock_waitlist_purge.sql`의 `purge_expired_restock_waitlist(p_today)` RPC가 운영 DB에 적용됐는지 확인하고 정기 실행에 연결. (3) 신청자 본인 취소 경로는 이번 범위에서 보류(공개 취소 토큰은 DB 열 추가와 중복 신청 응답의 비식별성 깨짐 때문에 넣지 않았다). (4) 처리 버튼은 머지·배포 뒤 `/cc` 02 탭에서 실제 행으로 실측 |

## B2B 견적서 원클릭 출력 (2026-12-27)

`/cc` 02 주문·물류·재고 「대기 견적 · B2B 견적·정산」 표의 각 행에 **「견적서 출력」** 버튼이 있다.
누르면 모달에 KORUAL B2B 견적서가 열리고, 툴바의 **「인쇄 / PDF 저장」** 이 `window.print()`를 불러
브라우저 인쇄 대화상자에서 인쇄하거나 PDF로 저장한다(외부 라이브러리·외부 이미지·폰트 없음).

| 항목 | 내용 |
| --- | --- |
| 데이터 | 이미 받아 둔 `GET /api/operator/b2b-quotes` 행의 스냅샷(`request_code`·`created_at`·`valid_until`·`company`·`contact_name`·`phone`·`region`·`quantity`·`sku`·`unit_amount`·`total_amount`·`vat`·`shipping`·`lead_time_business_days`·`desired_date`·`memo`·`status`). 새 API·DB 변경 없음 |
| 견적서 항목 | 견적번호 · 발행일(`created_at` KST) · 유효기간(저장된 `valid_until`, 없으면 `created_at` KST + `B2B_TERMS.quote_valid_days`=7일) · 상태 · 공급자(상호·대표자·사업자등록번호·통신판매업 신고·사업장 주소·연락처·이메일) · 공급받는 곳(회사·담당자·연락처·납품 지역) · 품목/규격/SKU/수량/단가/금액 · 공급가액/부가세/합계 · 희망 납기일 · 메모 · 입금·계약 조건 |
| 금액·조건 | 저장된 금액·단가가 먼저. 없을 때만 단가 = 금액 ÷ 수량(반올림), 금액 = 단가 × 수량으로 계산하고 계산할 수 없으면 `미기재`. 조건은 `B2B_TERMS`(VAT 별도·배송비 포함·결제 후 3영업일 출고·견적 유효 7일)와 같은 값(테스트가 대조) |
| 공급자 정보 | `platform/storefront.js`의 `ISSUER`(공개 상품 페이지 푸터와 같은 값)만 사용. **입금 계좌는 저장소에 확정 상수가 없어 `미기재 — 담당자 확인 후 안내`로 표시**한다(지어내지 않음) |
| 권한 | 기존 `GET /api/operator/b2b-quotes`(ADMIN·MANAGER 전용, GUEST 403·무인증 401) 그대로. MANAGER에게는 서버가 마스킹한 연락처가 찍힌다. ADMIN 전용 회신 칸(상태·메모)은 종전대로 |
| XSS | `quote-sheet.js`는 `createElement` + `textContent`만 사용(`innerHTML`·`insertAdjacentHTML`·`document.write` 없음). 닫을 때 시트 내용을 비운다 |
| 인쇄 CSS | `quote-print.css` — `@page { size: A4 portrait; margin: 14mm }`, `@media print`에서 `body.quote-sheet-open > *` 숨기고 `#quoteSheetModal`만 출력. 툴바·버튼·메뉴·헤더 숨김, 흰 배경 + 얇은 검정·골드 선, `break-inside: avoid` |
| 메뉴 상태 | `quotes`는 `live` 유지(설명만 견적서 출력 추가) — 합계 `live 14 · partial 10 · planned 8 / 총 32` |
| 실측 필요 | 운영 `b2b_quote_requests`가 0건이라 실제 행으로 화면·인쇄 미리보기는 머지·배포 뒤 첫 견적(또는 테스트 행)로 확인해야 한다 |

## 로컬에서 확인

```bash
# 1) platform 디렉터리 빌드 (dist/cc 생성)
cd platform && npm install && npm run build
# 2) 확인
ls dist/cc            # index.html dashboard.html menu.* pipeline.* app.js auth.js config.js style.css
```

브라우저에서 열려면 `/api/operator`가 같은 출처에 있어야 한다. 로컬 정적 서버만으로는
로그인 API가 없으므로, 확인은 배포된 주소(`https://korual-control-center.vercel.app/cc/`)에서 한다.
