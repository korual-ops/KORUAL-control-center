# 플랫폼 소스 구조 — 토큰 · partial · 조립 (2027-01-02)

`platform/` 공개 페이지의 소스 구성을 정리한 1단계다. 페이지 디자인·문구·가격·링크는
바꾸지 않았고, **법률 3페이지(`terms`·`refund`·`privacy`)만 파일럿**으로 옮겼다.

## 계층 규칙

```
platform/src/tokens.css        디자인 토큰(색·폰트·간격·radius·그림자) + keep-all 베이스 규칙 + @font-face
platform/src/legal.css         법률 페이지 공통 컴포넌트(헤더·푸터·표·목차·본문 타이포)
platform/src/partials/*.html   공통 조각: head(메타·OG·RSS·공통 CSS 링크), JSON-LD, 헤더, 푸터
platform/src/pages/*.html      페이지 소스(내용 + vars + include 마커). 여기만 편집한다.
platform/src/assemble.mjs      의존성 없는 조립기(Node 내장 모듈만): vars·include 치환
platform/build.mjs             plain 파일 복사 + src/pages 조립 → platform/dist
platform/dist/                 배포 산출물(정적 HTML + CSS + JS). 직접 편집하지 않는다.
```

별도 레이어(이 규칙 밖, 기존 구조 유지):

- **SPA `/cc`** — `platform/public/cc/`의 대시보드(`app.js`, `*-model.js`, `style.css`). 빌드가 `dist/cc/`로 복사만 한다.
- **API `/api`** — `platform/api/*.js` 서버리스 함수와 `platform/lib/`, `shared/`. 정적 조립과 무관하다.
- **정적 페이지(아직 미이전)** — `index.html`·`product.html`·`ai.html`·`lab.html`·`operator.html`·`simulator.html`·`404.html`은
  아직 `platform/` 루트에 인라인 CSS를 품은 채로 남아 있다(점진 이전 대상).

의존 방향은 한쪽이다: `tokens.css → legal.css → partials → pages → build → dist`.
페이지·partial은 토큰을 `var(--…)`로만 참조하고 값을 새로 적지 않는다.

## 페이지 소스 문법 (`platform/src/pages/*.html`)

```html
<!-- vars
{ "title": "이용약관 — KORUAL", "description": "…", "path": "/terms",
  "datePublished": "2026-12-31", "dateModified": "2027-01-02", "versionLabel": "…" }
-->
<!doctype html>
<html lang="ko" data-theme="dark">
<head>
  <!-- include: partials/head.html -->
  <!-- include: partials/legal-jsonld.html -->
</head>
<body>
  <!-- include: partials/legal-header.html -->
    <main id="main"> …페이지 내용… </main>
  <!-- include: partials/legal-footer.html -->
</body>
</html>
```

- `<!-- vars {json} -->` — 페이지 변수(맨 위, 선택). `{{name}}`로 partial에 채워진다. 기본값은 `assemble.mjs`의 `DEFAULT_VARS`(사이트 주소, 현재 페이지 표시, 기본 문의 줄).
- `<!-- include: partials/x.html -->` — 한 줄 전체를 partial 내용으로 치환. 중첩 가능.
- 변수 이름 오타, 잘못된 vars JSON, `src/` 밖 include는 빌드를 실패시킨다(빈 문자열로 조용히 넘어가지 않는다).
- 페이지 전용 스타일만 `<style>`에 남긴다(예: `privacy.html`의 `.request` 카드 3줄).
- 조립 결과는 인라인 `<style>`·외부 `<link>` 모두 포함한 **완전한 단독 정적 HTML**이다.
- `node src/assemble.mjs [outDir]`로 수동 조립할 수 있다(기본 `platform/dist`).

## 빌드 흐름

```bash
cd platform
npm test                 # 테스트(조립 페이지는 assembleFile로 조립해 검사)
node build.mjs           # plain 복사 + src/pages 조립 → dist + tokens.css·legal.css 복사
node ../scripts/postbuild-verify.mjs   # dist 필수 파일·참조·용량 예산
node ../scripts/ci-gate.mjs            # 구문·비밀·필수 파일
```

`build.mjs`는 `terms.html`·`refund.html`·`privacy.html`을 더 이상 plain 복사하지 않는다.
`assemblePages()`가 `src/pages/*.html`을 조립해 `dist/`에 쓰고, `src/tokens.css`·`src/legal.css`를
`dist/tokens.css`·`dist/legal.css`로 복사한다. `platform/` 루트의 같은 이름 HTML은 제거했으므로
**소스는 `src/pages/` 한 곳**이다.

## 디자인 토큰

- `:root` 토큰: 현재 공개 페이지 색(`--ink #0B0B0C`, `--gold #C8A96A`, `--paper #F5F1E8` 등), 브랜드 기준 참조값(`--brand-black #141414`, `--brand-gold #B08A4E`, `--brand-ivory #F2EEE5`), 폰트(`--serif`, `--sans`), 간격(`--space-1`…`--space-8`), `--radius-*`, `--shadow-soft`.
- 이번 단계는 **시각 변화 0**이 목표라 법률 페이지는 기존 값을 그대로 쓴다. 브랜드 기준값은 `/brand`와 다음 이전 페이지가 공유할 수 있게 참조용으로만 기록해 두었다.
- 베이스 규칙: `word-break: keep-all` + `overflow-wrap: anywhere`(body), 코드류 예외(`pre, code, kbd, samp, .mono, textarea[inputmode] { word-break: normal; }`).
- 토큰을 바꿀 때는 `src/tokens.css` 한 곳만 고치고 `korean-text-wrap.test.js`·`platform-assembly.test.js`·렌더 점검(`scripts/render-check.mjs`)을 돌린다.

## 새 페이지를 만들 때 (예: `/brand`, `/about`)

1. `platform/src/pages/<name>.html`을 만들고 맨 위에 `<!-- vars {json} -->`(title·description·path·날짜 등)를 적는다.
2. 공통 조각은 `<!-- include: partials/head.html -->`(head 메타·OG·RSS·`/tokens.css`·`/legal.css` 링크),
   `partials/legal-jsonld.html`(필요한 스키마로 교체하거나 별도 partial 추가), `partials/legal-header.html`, `partials/legal-footer.html`을 쓴다.
   새 레이아웃이 필요하면 `src/partials/`에 조각을 추가하고, 공통 컴포넌트 스타일은 `src/legal.css` 또는 새 컴포넌트 CSS로 뺀다.
3. 새 CSS 파일을 만들면 `build.mjs`의 복사 목록에 추가한다(`tokens.css`·`legal.css`처럼 `src/` → `dist/`).
4. 라우팅: `platform/vercel.json`에 `/name`, `/name/` → `/name.html` rewrite를 추가한다(기존 예시와 동일한 쌍).
5. 공개 페이지 목록에 넣는다: `platform/test/korean-text-wrap.test.js`(페이지 수), `platform/public/feed.xml`·`sitemap.xml`(필요 시), `llms.txt`.
6. 검증: `npm test && node build.mjs && node ../scripts/postbuild-verify.mjs && node ../scripts/ci-gate.mjs`,
   가능하면 `node ../scripts/render-check.mjs`(로컬 dist 렌더 점검).

## 남은 이전 대상 (예상 순서)

1. `404.html` — 법률 페이지와 같은 self-contained 구조라 partial·토큰 재사용이 가장 쉽다.
2. `lab.html` · `simulator.html` · `ai.html` — 페이지별 CSS가 섞여 있어 `src/styles/*.css` 분리 필요.
3. `operator.html` — 운영자 콘솔(별도 색 체계 `--gold #d4af37`), 자체 `operator-ui.js`와 함께 별도 토큰 세트로 분리.
4. `product.html` — 인라인 CSS·JSON-LD(Product·FAQPage)가 커서 별도 `partials/product-*.html`과 `src/styles/product.css`로 단계 분리.
5. `index.html` — 가장 큰 페이지(45KB, 다국어·동적 섹션). 기존 `style.css`·`premium.css`와 토큰 정렬 후 마지막에 이전.
6. `/brand`(Draft PR #155) — 머지 후 `src/pages/brand.html`로 옮기고 브랜드 기준값(`--brand-*`)을 토큰에서 사용.
