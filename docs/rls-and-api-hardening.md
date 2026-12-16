# RLS·레이트리밋·헬스 관측성 강화 (2026-12-15)

`work/플랫폼_전구간_진단_20261215.md`의 D11·D12·D15와 "3-2 보안" 항목을 코드로 닫은 작업입니다.
브랜치 `security/rls-rate-limit-health-20261215` — PR 베이스는 `fix/platform-diagnosis-20261215`(PR #57)입니다.

> **2026-12-15 19:24 KST — RLS 마이그레이션 운영 적용 완료.** 이 문서를 쓸 때는 마이그레이션이 파일로만 있었지만, 대표 승인 뒤 같은 날 19:24 KST에 운영 DB(`oycuijyfnzsgyoisldki`)에 파일 그대로 적용했고 실측으로 확인했습니다.
> **public 40개 테이블 전부 `relrowsecurity = true`(40/40), `verify-anon-access.mjs` 21/21 차단(`HTTP 401 / 42501`), `service_role` 회귀 없음, 행 수 변화 없음.**
> 적용·검증 값은 1절 끝 "적용 후 실측"에 있습니다. 플랫폼 코드(레이트리밋·오류 계약·헬스)는 PR #57·#59가 `main`에 머지됐고(19:25·19:30 KST), 프로덕션 배포는 Vercel 계정 일일 한도로 2026-12-16 19:00 KST 이후로 예약된 상태입니다.

## 한 표

| # | 진단 | 전 | 후 | 파일 |
|---|---|---|---|---|
| D11 | 깨진 JSON → 400 빈 본문 | 빈 응답 또는 `UNSUPPORTED_ACTION` | `400 {ok:false,code:"INVALID_JSON"}` | `platform/lib/api-contract.mjs`, `api/quote.js`, `api/b2b-quote.js` |
| D12 | `/api/quote` 공개 POST 무제한 | 25회 연속 200 | 20회까지 200, 21회째 `429 RATE_LIMITED` + `Retry-After` | `platform/lib/api-rate-limit.mjs`, `api/quote.js` |
| — | `/api/b2b-quote` 한도가 인스턴스별 | 인스턴스 수만큼 한도 증가 | `operator_rate_hit()` 공유 카운터 | `platform/lib/api-rate-limit.mjs`, `api/b2b-quote.js` |
| D15 | `/api/health` 200인데 DB가 죽어도 200 | 200 `{ok,upstream}` | 200/503 + `db:{ok,ms,code}` | `platform/api/health.js` |
| 3-2 | 21개 테이블 RLS 꺼짐 | GRANT 한 줄에만 의존 | RLS 전면 활성 — **2026-12-15 19:24 KST 운영 적용 완료(40/40 ON, anon 21/21 차단)** | `platform/db/migrations/20261215_enable_rls_all_tables.sql`, `platform/db/verify-anon-access.mjs` |

## 1. RLS 마이그레이션 — 운영 적용 완료

`platform/db/migrations/20261215_enable_rls_all_tables.sql` (+ `..._down.sql`)

2026-12-15 18:20 실측(Management API, 읽기 전용)으로 근거를 고정했습니다.

| 확인한 것 | 값 |
|---|---|
| `public` 스키마 테이블 | 40개, 그중 **21개 `relrowsecurity = false`** |
| anon·authenticated 테이블 권한 | **0건**(40개 전부) — 지금 노출은 없음 |
| `service_role`, `postgres` | `rolbypassrls = true` → RLS를 켜도 API·BFF·스케줄 작업은 그대로 |
| SECURITY DEFINER 함수 21개 | 전부 `postgres` 소유 → RLS에 막히지 않음 |
| 뷰 3개 | `security_invoker = true` → 뷰를 통한 우회 없음 |

설계: 21개 테이블 `enable row level security` + **정책 없음**(기본 거부). anon·authenticated 권한을 한 번 더 명시적으로 `revoke`(멱등).
공개 읽기가 필요한 테이블은 없습니다 — `service_categories` 6행도 브라우저가 직접 읽지 않고 `/api/catalog`가 코드에서 내려줍니다. 나중에 정말 공개 읽기가 필요하면 GRANT와 정책을 **한 쌍으로** 추가해야 하며, 마이그레이션 주석에 그 사실을 남겼습니다.

안전장치 2개:
- 시작할 때 대상 21개 이름이 실제로 있는지 확인하고, 없으면 **예외로 중단**(`alter table if exists`가 오타를 조용히 넘기지 못하게).
- 커밋 직전에 `relrowsecurity = false`인 테이블이 하나라도 있으면 **예외로 중단**. 목록에 없던 새 테이블이 생겼다면 적용이 멈춥니다.

적용 기록(2026-12-15 19:24 KST, 완료):
1. Management API `POST /v1/projects/oycuijyfnzsgyoisldki/database/query`로 **파일 그대로** 실행 — HTTP 201. 파일의 4단계 가드(대상 없으면 중단, 커밋 직전 열린 테이블이 있으면 중단)를 그대로 통과했으므로, 통과 자체가 21개 전수 확인입니다.
2. `platform/db/verify-anon-access.mjs` 실행 → 아래 "적용 후 실측".
3. `/api/health`·`/api/catalog`·`/api/quote`·`/api/b2b-quote`·`/product`·`/cc/` 응답 확인(서비스 롤은 영향 없음).

되돌리기: `20261215_enable_rls_all_tables_down.sql` (RLS만 끔, 데이터·권한 무변경).

### 적용 후 실측 (2026-12-15 19:24 KST, `oycuijyfnzsgyoisldki`)

| 확인한 것 | 값 |
|---|---|
| 적용 전 | public 테이블 40개 중 **21개 `relrowsecurity = false`** — 마이그레이션 목록과 정확히 일치, 그 21개에는 기존 정책 0개, anon·authenticated 권한 0건 |
| 적용 후 | **40/40 `relrowsecurity = true`, 꺼진 테이블 0** |
| anon 차단 | `verify-anon-access.mjs` → `검사 21 · 차단 21 · 노출 0 · 없음 0 · 예외 0`, 전부 `HTTP 401 / 42501`, RLS 칸 전부 `on`, exit 0 |
| `service_role` 회귀 | 없음(읽기만) — `b2b_quote_requests` 200(0행), `providers` 200(0행), `profiles` 200(1행), `service_categories` 200, `provider_quotes`·`bookings`·`customers`·`transaction_ledger`·`settlements`·`quote_items` 200 |
| 데이터 변화 | 없음 — 적용 전후 행 수 동일(`profiles` 1, `service_categories` 6, 나머지 0) |
| 운영 표면 | `/api/health` 200 `{"ok":true,"service":"korual-platform","upstream":"ready"}`, `/api/catalog` 200, `/api/quote` GET 405, `/api/b2b-quote` GET 405, `/product` 200, `/cc/` 200 |

2026-12-15 19:41 KST 읽기 전용 재확인(Management API `SELECT`, 쓰기 없음):
`pg_class`에서 `public` 일반 테이블 **40개 · `relrowsecurity` ON 40 · OFF 0**, `information_schema.role_table_grants`에서 anon·authenticated의 public 테이블 권한 **0건**(fail-closed 유지).

## 2. 레이트리밋 — 인스턴스가 몇 개든 한 예산

`platform/lib/api-rate-limit.mjs` — 카운터는 이미 있던 `public.operator_rate_windows` + `operator_rate_hit()`(20261211 마이그레이션, 운영 적용돼 있음 — 2026-12-15 실측으로 함수 인자·service_role EXECUTE 권한 확인)를 PostgREST로 호출합니다. 플랫폼 함수는 의도적으로 Supabase SDK를 쓰지 않으므로(quote-store 참고) `fetch` 한 번으로 처리합니다.

| 표면 | 창 | 한도 |
|---|---|---|
| `POST /api/quote` | 10분 | IP당 20회 |
| `POST /api/b2b-quote` | 10분 | IP당 5회 (기존 값 유지) |

실패 정책은 **fail-open이 아닙니다**:
- DB 호출 실패·타임아웃·형식이 다른 응답 → 그 인스턴스의 고정 창 카운터로 내려가고 `degraded:true`. 요청은 **여전히 제한**됩니다(인스턴스 예산까지).
- Supabase 설정이 아예 없을 때(로컬·테스트) → 프로세스 로컬 카운터(`mode:'memory'`).
- `KORUAL_QUOTE_RATE_LIMIT=memory|postgres`로 강제 가능. **미설정이면 Supabase가 설정된 환경에서 자동으로 `postgres`** 이므로 배포 시 추가 환경변수는 필요 없습니다.
- 같은 경고는 60초에 한 번만 로그에 남깁니다.

응답:

```
HTTP/1.1 429
Retry-After: 431
Cache-Control: no-store
{"ok":false,"code":"RATE_LIMITED","error":"RATE_LIMITED","retry_after":431}
```

## 3. 오류 응답 계약 — 두 엔드포인트가 같은 모양

`platform/lib/api-contract.mjs`

| 상황 | 상태 | 본문 |
|---|---|---|
| 본문이 JSON이 아님 | 400 | `{ok:false,code:"INVALID_JSON"}` |
| 본문이 객체가 아님 / 8KB(바이트) 초과 | 400 / 413 | `INVALID_BODY` / `BODY_TOO_LARGE` |
| POST가 아님 | 405 | `METHOD_NOT_ALLOWED` + `Allow: POST` |
| 파싱하지 않는 content-type | 415 | `UNSUPPORTED_MEDIA_TYPE` |
| 필드 검증 실패 | 422 | `{ok:false,code:"VALIDATION_FAILED",error:"INVALID_PHONE",fields:[{field:"phone",code:"INVALID_PHONE"}]}` |
| 한도 초과 | 429 | `RATE_LIMITED` + `Retry-After` |

`error` 필드는 예전 클라이언트(`platform/storefront.js`)를 위해 그대로 두었고, 검증 실패 때는 구체 사유를 담습니다. `/api/quote`의 `GET` 응답 코드도 `POST_REQUIRED` → `METHOD_NOT_ALLOWED`로 통일했습니다(405라는 사실은 같음).

## 4. `/api/health` — DB까지 본다

```
200 {"ok":true,"service":"korual-platform","upstream":"ready","db":{"ok":true,"configured":true,"ms":726}}
503 {"ok":false,...,"db":{"ok":false,"configured":true,"ms":11,"code":"DB_UNREACHABLE"}}
503 {"ok":false,...,"db":{"ok":false,"configured":true,"ms":20,"code":"DB_401"}}
200 {"ok":true,...,"db":{"ok":false,"configured":false,"ms":0,"code":"SUPABASE_NOT_CONFIGURED"},"degraded":true}
```

- 프로브: `service_categories?select=id&limit=1` (서비스 롤, 3초 타임아웃). 행 수·URL·키는 응답에 넣지 않습니다.
- **503**: upstream 설정 누락, 또는 DB가 설정돼 있는데 응답하지 않을 때.
- **200 + `degraded:true`**: DB 설정이 아예 없는 환경(로컬·프리뷰). 여기서 503을 내면 그 환경의 기존 모니터가 전부 빨개지므로 200을 유지하되 `degraded`로 사실을 남깁니다.
- 하위 호환: `ok`·`service`·`upstream` 필드와 200/503 규칙은 그대로. 텔레그램 워커·`automation/engine.mjs`·`platform/src/lib/korualApi.js`는 수정하지 않았습니다. 모니터를 더 엄격하게 하려면 `ok === true && body.db.ok !== false`를 보면 됩니다.
- `KORUAL_HEALTH_DB=off`면 프로브를 건너뜁니다(`db.skipped:true`, 상태에 영향 없음).

## 5. 검증한 것 / 못 한 것

실행한 것:
- `npm test` **293건 통과**(기준 273 + 신규 20). 신규 20건은 `platform/test/api-hardening.test.js`.
- **수정 전 코드에 같은 요청을 던져 차이를 실측**(워크트리 `fff4df9`):

| 요청 | 수정 전 | 수정 후 |
|---|---|---|
| 깨진 JSON (`not json`) | 400 `UNSUPPORTED_ACTION` | 400 `INVALID_JSON` |
| `text/plain` 본문 | 400 `UNSUPPORTED_ACTION` | 415 `UNSUPPORTED_MEDIA_TYPE` |
| B2B 전화번호 형식 오류 | 400 `INVALID_PHONE` | 422 `VALIDATION_FAILED` + `fields[0].field='phone'` |
| 헬스 + DB 무응답 | 200 `ok:true` | 503 `db.code=DB_UNREACHABLE` |
| 같은 IP로 견적 POST 25회 | 200×25 | 200×20, 429×5 |

- `node platform/build.mjs` 성공(41 assets + cc app).
- 실제 `/api/health` 핸들러를 실제 DB로 호출: 정상 200(726ms), 잘못된 URL 503 `DB_UNREACHABLE`, 잘못된 키 503 `DB_401`, DB 미설정 200 `degraded`.
- `platform/db/verify-anon-access.mjs`를 운영에 실행해 **적용 전 상태(21개 전부 차단되지만 RLS는 OFF)** 를 먼저 확인했고, 적용 뒤 같은 스크립트로 **21/21 차단 + RLS 전부 ON(40/40)** 을 다시 확인했습니다(1절 "적용 후 실측").
- 마이그레이션 SQL 2개 파일을 libpg_query(pglast)로 파싱: 각각 21개 `ALTER TABLE`, 21개 `REVOKE`, `BEGIN/COMMIT` — 구문 오류 없음.
- **마이그레이션을 실제 PostgreSQL 17 엔진(PGlite, WASM)에서 실행** — `platform/db/verify-rls-with-pglite.mjs`, 12/12 통과:
  - 적용 전 RLS 꺼진 테이블 21개 → 실행 → 0개
  - anon에게 SELECT를 열어 둔 상태에서 2행을 read → 마이그레이션 후 **GRANT를 다시 열어도 0행**(RLS가 막는 것이지 권한이 없는 것만이 아님), INSERT도 차단
  - `service_role`(BYPASSRLS)은 같은 테이블에서 2행을 그대로 read — API·BFF 경로 무영향
  - 같은 파일 재실행 OK(멱등), 목록에 없는 열린 테이블이 있으면 `still unprotected` 예외로 롤백, 대상 테이블이 없으면 `tables not found`로 사전 중단, 되돌리기로 21개가 다시 꺼짐
  - 실행: `npm i --no-save @electric-sql/pglite && node platform/db/verify-rls-with-pglite.mjs`

못 한 것 / 하지 않은 것:
- 레이트리밋 공유 카운터(`operator_rate_hit`)를 운영 DB로 실제 호출해 보지 않았습니다 — 그 호출은 `operator_rate_windows`에 행을 씁니다. 함수 인자·권한은 읽기 전용 조회로 확인했고, 호출 경로는 스텁 테스트로 고정했습니다. (RLS 적용 뒤 `operator_rate_windows`도 RLS가 켜졌지만 `service_role`은 `BYPASSRLS`이고 함수는 `SECURITY DEFINER`·`postgres` 소유라 경로는 그대로입니다. 실제 429 동작은 배포 뒤 확인 대상입니다.)
- Vercel 프리뷰 배포로 실제 런타임 확인은 못 했습니다(이 저장소의 git push 트리거 배포가 `commit signature couldn't be verified`로 BLOCKED, PR #57과 같은 알려진 문제). `req.body` getter가 깨진 JSON에서 던지는 동작은 Vercel 문서 기준으로 try/catch 처리했고 테스트로 고정했습니다.

## 6. 남은 승인·다음 단계

1. ~~RLS 마이그레이션 적용 승인~~ → **2026-12-15 19:24 KST 적용·검증 완료**(1절).
2. ~~PR 머지~~ → PR #57·#59 `main` 머지 완료(`479e3390`, `a5000ef8`). 남은 것은 **프로덕션 배포**(Vercel 일일 한도로 2026-12-16 19:00 KST 이후 예약).
3. 배포 후 5분 점검: `curl /api/health`에 `db:{ok:true,ms:N}`이 있는지, `/api/quote` 21회째에 429가 나오는지(운영에서는 하지 말 것 — 부하), `/api/b2b-quote` 정상 1건(운영 DB 쓰기이므로 대표 승인 후).
4. 범위 밖으로 남긴 것: ~~D13(서비스 조건 매칭 규칙)~~ → **2026-12-17 구현·PR**(아래 7절), ~~D14(빈 표 행)~~ → **2026-12-17 보강**(아래 8절), CSP 도입.

## 7. `/api/quote` 서비스 매칭 (D13, 2026-12-17)

진단 D13: 견적 조회가 `active`·`verified`·지역만 보고 업체를 골랐고 `request.service`는 응답에 쓰이지 않았다. 업체가 등록되는 순간 "입주청소" 요청에 이사 업체나 타월 B2B 업체가 비교 후보가 될 수 있었다.

- 규칙은 `platform/lib/service-matching.mjs` 한 곳에 있다. 정규화(NFKC·소문자·공백/구두점 제거) → 카테고리 이름·슬러그·동의어 표 대조 → 가장 구체적인 별칭 채택 → 오탐 차단(`청소기`·`공기청정기`·`자동차`·`이사회`).
- 조회는 `service_categories`(활성 6건)에서 요청 서비스의 카테고리를 먼저 정하고, `providers?service_category_ids=cs.{<uuid>}`로 그 서비스를 맡는 업체만 가져온다. 서버 필터가 먹지 않는 경우를 대비해 결과를 JS에서 한 번 더 거르고, `service_category_ids`가 빈 업체는 제외한다.
- 매칭되는 서비스가 없으면 **업체를 조회하지 않고** `notice: SERVICE_NOT_COVERED` + `supported_services`를 돌려준다. 화면은 "아직 지원하지 않는 서비스"로 말하고 지원 목록을 보여준다(`platform/site.js`). 지역만 맞는 무관 업체를 "조건을 조정하라"고 안내하며 보여주던 경로가 사라졌다.
- 업체가 등록돼 있지 않은 서비스는 예전과 같이 `NO_ELIGIBLE_PROVIDER`다.
- 시험: `platform/test/quote-service-matching.test.js` 12건(규칙 7 + 배선 5), 기존 `quote-api.test.js`는 고정 업체에 `service_category_ids`를 넣어 갱신. `npm test` 366건 통과.
- **한계**: 업체가 `service_category_ids`를 채워야 후보가 된다(`service_categories` 텍스트 열만 채운 행은 제외 — 브리프 지정). `'인터넷 강의'`처럼 서비스가 아닌 문장에 `'인터넷'`이 들어 있으면 인터넷/TV로 걸린다(동의어 표로는 막지 못하는 일반어 오탐 — 실제 요청에서는 지역·견적 조건이 함께 걸린다).

## 8. `/operator` 견적 빈 상태(D14)와 `/api/b2b-quote` 입력 정규화 (2026-12-17)

- `/operator` B2B 견적 표: 0건일 때 11개 열 `colspan` 한 행에 "접수된 B2B 견적 요청이 없습니다."를 그린다. 목록 요청이 실패했을 때도 빈 머리글만 남기지 않고 같은 너비의 안내 행을 그린다(`platform/operator-ui.js`).
- `/api/b2b-quote`: 회사명·담당자·연락처·지역·메모·희망일·동의 버전을 저장 전에 정규화한다 — 줄바꿈·탭은 공백, 그 밖의 제어문자는 삭제, `<script>`·`<style>` 블록과 HTML 태그·남은 `<`·`>`는 제거, 연속 공백은 하나로 합친다. `(주)`, `&`, `-`, `.`, 쉼표는 유지한다. 정리 뒤 최소 길이·형식 검증과 기존 422 코드는 그대로다(`platform/lib/b2b-quote.mjs`).
- 시험: `platform/test/b2b-quote.test.js` 3건 추가(제어문자·태그 제거, 문장부호 유지, 태그뿐인 값은 422), `platform/test/b2b-quote-reply-ui.test.js` 읽기 실패 안내 행 1건 추가(기존 D14 시험은 새 문구로 갱신). `npm test` 370건 통과.

## 9. 코드 품질 감사 — 지역 필터·본문 상한·출처 비교 (2026-12-17)

새 기능이 아니라 `platform/api/*`·`platform/lib/*`를 읽고 찾은 결함 셋을 고친 회차다. 셋 다 "고객이/브라우저가 준 값이 문법으로 해석되었다"는 같은 뿌리다.

**(a) `/api/quote` 지역 필터가 PostgREST 논리 트리에 그대로 들어갔다** — `platform/api/quote.js`

- 증상: 지역은 고객이 직접 입력하는 자유 텍스트(`#homeRequestRegion`)인데 `or=(region.ilike.*<region>*,regions.cs.{<region>})`에 그대로 삽입되었다. `인천(중구)` → 그룹이 일찍 닫혀 PGRST100 → 엔드포인트는 502. `인천*,id.not.is.null` → `or` 그룹에 모든 행을 맞추는 조건이 추가되어 지역 필터가 사라짐. `인천, 서울` → 두 번째 **조건**으로 읽힘.
- 수정: `regionOrFilter()`가 값을 데이터로 인용한다 — `,`·`(`·`)`·`.`·`:`·`"`·`\`가 들어 있으면 `"..."`로 감싸고 `\`·`"`는 이스케이프(PostgREST 문서의 PGRST100 회피 규칙). 쉼표는 "지역 여러 개"(최대 3)로 해석해 지역별 `or` 조건을 만들고, `regions.cs.{}` 리터럴에는 평문 지역(글자·숫자·공백·하이픈)만 넣는다. 평문 지역의 필터 문자열은 예전과 같다.
- 시험: `platform/test/quote-region-filter.test.js` 10건(값 인용·이스케이프, 쉼표=다중 지역, 연산자 주입이 조건을 늘리지 않음, 핸들러까지 통과해 견적이 그대로 비교됨).

**(b) 본문 크기 상한을 문자 수로 셌다** — `platform/lib/api-contract.mjs`(8KB), `platform/api/telegram.js`(32KB)

- 증상: 상한은 바이트라고 공개했는데(413 `BODY_TOO_LARGE`) 검사는 `String.length`(UTF-16 코드 단위)였다. 한글 한 글자는 UTF-8 3바이트이므로 8KB 상한이 한글 본문 약 24KB까지 통과시켰다.
- 수정: `Buffer.byteLength(..., 'utf8')`로 계산(없으면 `TextEncoder`). ASCII 본문의 판정은 그대로다.
- 시험: `platform/test/api-body-size.test.js` 6건(한글 9,000바이트 → 413 / 상한 안 한글은 통과 / ASCII 경계 / `/api/quote`·`/api/b2b-quote` 413에 저장 없음 / 텔레그램 33,000바이트 → 400).

**(c) 운영 BFF 출처 게이트가 Referer를 문자열 접두사로 비교했다** — `platform/lib/operator/operator-router.mjs`

- 증상: `ALLOWED_ORIGINS=https://admin.example`일 때 `referer.indexOf(item) === 0`이라 `https://admin.example.evil.test/x`가 통과했다(그 이름은 누구나 자기 도메인 서브도메인으로 만들 수 있다). 반대로 목록 값에 끝 슬래시가 있으면 정상 Origin이 거부됐다.
- 수정: `Origin`/`Referer`를 URL로 파싱해 **오리진만** 비교한다(끝 슬래시·경로·기본 포트 무시). `Origin: null`은 거부하고, 두 헤더가 모두 없는 서버 간 호출은 예전처럼 통과(CSRF 검사 그대로). `platform/docs/cc-operator-login.md` 2절 갱신.
- 시험: `test/operator-origin.test.js` 5건(닮은 호스트 거부, 정상 Referer/Origin 통과, `null` 거부, 끝 슬래시·경로 목록 정규화, 헤더 없는 호출 유지).

**검증**

- 수정 전 코드(`origin/main` 5e88848 워크트리)에 같은 시험 파일 셋을 넣고 실행 → **12건 중 7건 실패**(각 결함이 실제로 재현됨).
- 수정 후 `npm test` **391건 전부 통과**(기준 370 + 신규 21), `node platform/build.mjs` 성공(44 assets + cc app + quote-trust.js + 3 images).
- 하지 않은 것: 운영 DB 쓰기·머지·배포·프로덕션 호출 없음. 새 시험은 네트워크를 쓰지 않는다(스텁 fetch·인메모리 store).

**고치지 않고 남긴 발견**

1. `platform/lib/service-matching.mjs` — 라틴 약어 별칭은 3자 이상만 부분 일치한다. 그래서 `TV 설치`·`TV 교체`가 인터넷/TV로 걸리지 않고 `SERVICE_NOT_COVERED`가 된다(`tv`가 정확 일치일 때만 2002점). 오탐과 맞바꾸는 규칙이라 판단이 필요해 손대지 않았다.
2. `platform/api/b2b-quote.js` — 기능 플래그를 `startsWith('true')`로 본다. `truex`·`true1` 같은 값도 켜진다. 운영 BFF는 `=== 'true'`다. 실제 설정값이 `true`라 지금 동작에는 차이가 없어 결함으로 단정하지 않았다.
3. `platform/lib/idempotency-middleware.mjs` — 핸들러가 `res.json`이 아니라 `res.send`/`res.end`로 답하면 키가 `in_progress`로 남는다(`res.on('close')`는 `writableEnded`면 정리하지 않는다). 현재 라우트는 모두 `res.json`을 쓰므로 잠재 위험이다.
4. `platform/api/quote.js` — `quote_expires_at`이 NULL인 견적은 `gt.now` 조건에 걸리지 않아 비교 목록에서 빠진다. 컬럼은 nullable(20260929 마이그레이션)이지만 `shared/quote-gates.mjs`는 NULL 만료를 `QUOTE_STATE_INVALID`로 다뤄 "만료 없음 = 유효하지 않음"이라는 판단이 이미 있는 것으로 보여 바꾸지 않았다.
5. `platform/api/korual.js` — 상류(GAS) 응답 상태를 200/502로만 전달한다(상류 400·429의 구분이 사라짐). 내부 게이트웨이라 클라이언트 계약에 영향이 없어 남겼다.
