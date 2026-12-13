# KORUAL CONTROL CENTER — 필수 프로그램

예시 파일(`[연동성공] KORUAL 컨트롤 센터`)의 구조(HTML + CSS + app.js + Apps Script) 그대로,
데이터 원천만 **운영시트 v2**(`1EjzFJIlkbOZ2fW0QLebrLXL-jekYV2KukEBV6H9Te5s`)로 바꾼 버전입니다.

```
index.html      로그인 화면
dashboard.html  대시보드 (KPI · 견적 · 주문 · 업로드)
style.css       블랙·골드 프리미엄 스타일 (라이트/다크 자동)
app.js          대시보드 로직 + 2분 자동 갱신
auth.js         로그인 처리
config.js       ★ API 주소 넣는 곳
code.gs         Apps Script API 서버
```

## 설치 순서

### 1. Apps Script (서버)
1. <https://script.google.com> → 새 프로젝트 → 이름 `KORUAL Control API`
2. `code.gs` 내용 전체를 붙여넣기
3. 편집기에서 `setupAdmin('korual', '원하는비밀번호')` 를 **한 번 실행** → 권한 승인
   - 스크립트 속성에 `ADMIN_USER`, `ADMIN_HASH` 가 저장됩니다(비밀번호 원문은 저장되지 않음)
4. 배포 → **웹 앱** → 실행 계정: 나 / 액세스: **모든 사용자** → 배포
5. 나오는 `https://script.google.com/macros/s/…/exec` 주소를 복사

확인: 브라우저에서 `<주소>?target=ping` → `{"ok":true,...}` 가 보이면 성공.

### 2. 프런트 (GitHub Pages 또는 로컬)
1. `config.js` 의 `apiBase` 에 위 주소를 넣기
2. 파일 6개(`index.html`, `dashboard.html`, `style.css`, `app.js`, `auth.js`, `config.js`)를 같은 폴더에 두고 열기
   - GitHub Pages: 저장소 `Settings → Pages → Source: main /(root)` 후 `https://korual-ops.github.io/KORUAL-control-center/`
3. `index.html` → 로그인 → `dashboard.html`

## API

| 메서드 | 호출 | 결과 |
| --- | --- | --- |
| GET | `?target=ping` | 헬스 체크 |
| GET | `?target=dashboard&token=…` | 오늘/이번달 KPI, 주문·견적·업로드 |
| GET | `?target=sheet&name=Orders&token=…` | 탭 원본(headers, rows) |
| POST | `{target:"login", username, password}` | `{user, token}` (8시간) |
| POST | `{target:"logout", token}` | 세션 종료 |

토큰은 Apps Script `CacheService`에 8시간 보관되고, 만료되면 다시 로그인하면 됩니다.

## 보안
- 비밀번호는 **SHA-256 해시**로만 저장(스크립트 속성). 평문을 코드·시트에 두지 않습니다.
- `secret` 값을 프런트에 두지 않습니다(예시 파일의 `KORUAL-ONLY` 방식 대신 토큰 방식).
- 시트 접근은 서버에서만: 브라우저는 시트 ID를 모릅니다.

## 확장(다음 단계)
- `updateRow` / `deleteRow` 로 시트 편집 (주문 배송상태 변경, 견적 회신)
- `POST` 로그 기록 → `Settings` 탭에 감사 로그
- 알림: 신규 견적·주문 시 메일/푸시
