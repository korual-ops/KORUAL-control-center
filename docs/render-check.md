# 렌더링 자동 점검 (렌더 오토시뮬레이션)

배포된/빌드된 KORUAL 웹페이지의 주요 화면을 Playwright(Chromium)로 **실제 렌더**해서
데스크톱·모바일 레이아웃 깨짐, 콘솔 오류, 리소스 로드 실패를 자동으로 잡는다.

```
scripts/render-check.mjs       실행 스크립트 (내장 정적 서버 + Playwright 렌더 + 스크린샷)
scripts/render-check-lib.mjs   순수 로직 (페이지·뷰포트 정의, 인자, 판정, 요약표, 리포트)
platform/test/render-check.test.js  위 로직·패키지·워크플로 계약 단위 테스트
.github/workflows/render-check.yml  push/PR(main) + 수동 workflow_dispatch
```

## 점검 대상

| 뷰포트 | 크기 | 설정 |
|---|---|---|
| desktop | 1440×900 | DPR 1 |
| mobile | 390×844 | DPR 2 · 터치 · 모바일 UA |

페이지 8개: `/`, `/product`, `/ai`, `/terms`, `/refund`, `/privacy`, `/lab.html`, `/simulator.html`
→ 8 × 2 = 16회 렌더.

각 렌더마다 검사:

1. **가로 오버플로** — `scrollWidth`가 기준 폭 + 1px 이하. 기준 폭은 `innerWidth`·`clientWidth`·요청한 뷰포트 폭 중
   가장 작은 값이다. 모바일 Chromium은 내용이 넓으면 `window.innerWidth` 자체를 늘려 버려서(예: 390px 기기인데
   `innerWidth=792`) `scrollWidth <= innerWidth`만 보면 진짜 넘침을 놓치기 때문이다.
2. **콘솔 오류** — `console.error`, 잡히지 않은 예외(`pageerror`), 내비게이션 타임아웃.
3. **리소스 로드 실패** — `requestfailed` 또는 HTTP 4xx·5xx 응답.
4. **한글 텍스트 화면 밖 넘침** — 직접 한글 텍스트를 가진 보이는 요소의 경계 상자가 뷰포트 좌우를 넘는지
   (휴리스틱). 뷰포트 안쪽에서 `overflow:hidden/clip/auto/scroll` 조상이 잘라 주는 요소,
   뷰포트와 가로로 겹치지 않는 숨김 요소(예: 포커스 전 `left:-9999px` "본문 바로가기")는 제외한다.

## 로컬 실행

```bash
cd platform
npm install
npx playwright install chromium      # 최초 1회 (Linux는 --with-deps chromium, 한글 폰트 fonts-noto-cjk 권장)
npm run build
npm run render:check                 # 또는 저장소 루트에서: node scripts/render-check.mjs
```

배포된 사이트를 점검할 때(읽기 전용 GET 렌더):

```bash
node scripts/render-check.mjs --base-url https://korual-control-center.vercel.app
```

옵션: `--out-dir <dir>`(기본 `artifacts/render-check`), `--timeout <ms>`(기본 30000), `--help`.

로컬(dist) 모드의 내장 정적 서버는 `platform/vercel.json`의 정적 rewrite(`/product`→`/product.html` 등)를
적용하고, `/api/catalog`는 실제 카탈로그 모듈(`platform/lib/catalog-inventory.mjs`, Supabase 미설정 시 정적
카탈로그)을, `/api/health`·`/api/version`은 최소 200 응답을 돌려준다. 상품·AI 페이지가 API 함수 없이도
가격표까지 렌더된 상태로 점검되게 하기 위해서다.

## 산출물

```
artifacts/render-check/render-check-report.json   페이지×뷰포트별 판정·수치·실패 원인 (gitignored)
artifacts/render-check/desktop/<page>.png         전체 페이지 스크린샷
artifacts/render-check/mobile/<page>.png
```

CI에서는 `render-check-report` 아티팩트로 14일 보관한다. 종료 코드: `0` 모두 통과, `1` 실패 항목 있음,
`2` 설정 오류(빌드 없음·playwright 미설치·인자 오류).

## CI

`.github/workflows/render-check.yml` — `main` 대상 push/PR과 `workflow_dispatch`에서 실행한다.
`workflow_dispatch`의 `base_url`을 채우면 로컬 빌드 대신 그 URL을 점검한다.
아티팩트 업로드는 실패 시에도(`if: always()`) 실행된다.

## 첫 실행 기록 (2027-01-02)

로컬 Chromium(Playwright 1.49.1)으로 `platform/dist`와 프로덕션을 점검한 결과, 16개 중 15개 통과.
**모바일 `/product`에서 가로 넘침 402px 발견** (`scrollWidth 792px > 기준 폭 390px`) — 프로덕션에서도 동일.
원인 분석과 수정은 아래 '같은 PR에서 수정' 참고.

GitHub Actions 첫 실행(PR #154 head `d8a461f`, run 53297832182): 체크아웃·npm ci·Playwright Chromium·한글 폰트 설치·
`npm run build`·아티팩트 업로드(`render-check-report`, 약 14MB)까지 모두 성공. 렌더 점검은 15/16 통과로
`product [mobile]` 1건만 실패 — `scrollWidth 811px > 기준 폭 390px`(+421px), 콘솔 0·네트워크 0·한글 넘침 26건.
CI 러너의 Noto Sans CJK 폰트 메트릭 차이로 로컬(402px)보다 넘침이 421px로 조금 더 크게 측정됐다.

**같은 PR에서 수정(2027-01-02)**: 실제 지배 요소는 `platform/product.html`의
`tbody td:nth-child(2) { white-space: nowrap; }`였다. 가격표의 가격·금액 열만을 위한 규칙인데
`.privacy` 동의 안내 표의 값 열(td)까지 덮어 값이 한 줄(최대 704px)로 늘어났고, 그 min-content가
`.consent`의 `1fr` 트랙과 `form`의 암묵적 열을 타고 770px로 번져 문서 폭이 792~811px가 됐다.
규칙을 `table:not(.privacy) tbody td:nth-child(2)`로 한정해 `.privacy` 값 열은 정상 줄바꿈이 되게 하자
모바일 `/product`가 390px 안에 들어왔다(폼 열 346px, 동의 상자 346px, 표 280px).
데스크톱 `/product` 스크린샷은 수정 전과 픽셀 단위로 동일했고(변경 0px), 로컬 재점검은 16/16 통과.
회귀 방지 테스트: `platform/test/storefront.test.js`의 `.privacy` nowrap 규칙 검사.

## 트러블슈팅

- `Executable doesn't exist` → `npx playwright install chromium` 미실행.
- 컨테이너 `/tmp`가 작으면 렌더러가 페이지 충돌(`Page crashed`)을 낼 수 있다 → `TMPDIR`을 넓은 디스크 경로로 지정.
- 한글이 □로 보이면 한글 폰트 미설치 → `fonts-noto-cjk`.
