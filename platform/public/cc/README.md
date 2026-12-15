# KORUAL CONTROL CENTER (`/cc`)

운영자 로그인 + 대시보드. 운영 주소는 `https://korual-control-center.vercel.app/cc/`이고,
화면은 `platform/build.mjs`가 `platform/public/cc/`를 그대로 `dist/cc/`로 내보내 서비스된다.

```
index.html      로그인 화면
dashboard.html  대시보드 (KPI · 대기 견적 · 최근 주문 · 최근 업로드)
style.css       블랙·골드 스타일
auth.js         로그인 (POST /api/operator/session)
app.js          대시보드 (세션 확인 → 견적 조회 → 2분 자동 갱신, 로그아웃)
config.js       ★ API 주소(apiBase = /api/operator)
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
| 오늘·이번 달 매출/주문/공헌이익, 품절 SKU, 최근 주문·업로드 | 운영시트 요약(`summary`) 게이트웨이 | 미연결 → `—`와 안내 문구 |

## 로컬에서 확인

```bash
# 1) platform 디렉터리 빌드 (dist/cc 생성)
cd platform && npm install && npm run build
# 2) 확인
ls dist/cc            # index.html dashboard.html app.js auth.js config.js style.css
```

브라우저에서 열려면 `/api/operator`가 같은 출처에 있어야 한다. 로컬 정적 서버만으로는
로그인 API가 없으므로, 확인은 배포된 주소(`https://korual-control-center.vercel.app/cc/`)에서 한다.
