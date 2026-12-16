# KORUAL Apps Script

Google Sheets CRUD API의 복구 가능한 원본입니다. 비밀값은 소스에 저장하지 않습니다.

## 라이브 프로젝트와 같은 두 파일

| 파일 | 역할 |
| --- | --- |
| `Code.gs` | `doGet`/`doPost` 진입점, 시크릿 검증, 응답 형식 |
| `CRUD.gs` | 시트 읽기·쓰기 함수(레코드 목록·생성·수정·삭제) |

스크립트 파일은 **이 두 개뿐**입니다(저장소에는 매니페스트 `appsscript.json`도 함께
둡니다). 라이브 프로젝트 `KORUAL Automation API`
(scriptId `1bsmTlQME7petvQ5dydYU9n-c53qWpMjadwQ8-waOi0T4J8W3QEDpP1GN`, 소유
kys94607712@gmail.com)의 배포본과 이 저장소의 두 파일은 **바이트 단위로 같습니다**
(2026-12-15 15:40 KST 라이브 버전 5와 대조한 시점 기준 — 이후 라이브를 다시 배포하면
같은 방법으로 재확인). 옛 3파일 구조(`Code.gs`·`CRUD.gs`·`ZZZ_API.gs`가 각자 `doPost`를
정의)는 더 이상 쓰지 않습니다. `ZZZ_API.gs`는 삭제했고 라우팅 `doPost`는 `Code.gs` 하나만
정의합니다.

배포할 때는 두 파일을 그대로 붙여 넣고 새 버전으로 배포한 뒤, 웹 앱 URL을 Vercel
환경변수 `KORUAL_GAS_URL`에 넣습니다. 진입점은 `doPost` 하나이며, 요청 종류는 본문의
`action`으로 구분합니다.

## Script Properties 필수 키

- `KORUAL_SPREADSHEET_ID` — 운영시트 v2 (`1EjzFJIlkbOZ2fW0QLebrLXL-jekYV2KukEBV6H9Te5s`)
- `KORUAL_GAS_SECRET` — 같은 값을 Vercel `KORUAL_GAS_SECRET`에도 설정합니다

## 확인 방법

- `platform/test/apps-script-crud.test.js` — `Code.gs`·`CRUD.gs`를 VM에 올려 `doPost`를
  호출하고 시트 쓰기 계약(수식 보존, 중복 SKU 거부, Orders 행 열)을 고정합니다.
- `platform/test/api-boundary.test.js` — 두 파일이 Script Properties를 읽고 하드코딩된
  시크릿이 없으며 빈 id 행을 버리는지 소스 계약을 고정합니다.
- `platform/test/automation-gateway.test.js` — 이 Apps Script를 부르는 `/api/korual`
  게이트웨이의 허용 action 목록·인증·타임아웃을 고정합니다.

라이브와의 동일성은 저장소 파일과 Apps Script 편집기 내용을 비교해 확인합니다.
