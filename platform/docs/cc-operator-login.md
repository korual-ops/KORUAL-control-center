# /cc 운영자 로그인 — 계정·세션·감사·되돌리기

2026-12-15, `/cc`(KORUAL CONTROL CENTER)의 로그인을 Apps Script 토큰 방식에서
**운영자 BFF 세션 방식**으로 바꿨다. 브라우저는 운영자 토큰을 들고 다니지 않고,
httpOnly 세션 쿠키만 받는다.

```
index.html  ──POST /api/operator/session──▶ flag → origin → header → (로그인) → profiles + auth.signInWithPassword
            ◀── Set-Cookie: __Host-korual_op (HttpOnly) + __Host-korual_csrf ──
dashboard.html ─GET  /api/operator/session──▶ 세션 유효성(만료·폐기·강등) 재확인
               ─GET  /api/operator/b2b-quotes──▶ 대기 견적 패널
               ─DELETE /api/operator/session──▶ 로그아웃(서버측 폐기) + 쿠키 삭제
```

## 1. 계정

| 항목 | 값 |
| --- | --- |
| 로그인 아이디 | `korual` (`public.profiles.display_name`) |
| 비밀번호 | 앱 금고 항목 **`KORUAL_ADMIN_PASSWORD`** (코드·문서·로그에 평문 없음) |
| 권한 | `profiles.role = 'ADMIN'` |
| 연결된 인증 | Supabase Auth 사용자 `korual@korual-platform.example.com` (내부 주소, 메일 수신 없음) |

- `profiles.id`는 **Supabase Auth 사용자 id와 같아야** 한다. 인증은
  `auth.signInWithPassword({ email: profiles.email, password })`로 하므로,
  프로필만 있고 Auth 사용자가 없으면 로그인은 항상 401이다.
- 비밀번호 변경: Supabase Auth 관리 API(`PUT /auth/v1/admin/users/{id}`)로 바꾸고
  금고 항목 `KORUAL_ADMIN_PASSWORD`도 같은 값으로 바꾼다. 대표가 앱에서 직접 볼 수 있는
  유일한 위치가 그 금고 항목이다.
- 새 운영자 추가: Auth 사용자 생성 → `profiles` 행(`display_name`, `role`, `active`) 추가.
  역할은 `ADMIN`·`MANAGER`·`GUEST` 셋뿐이고, 셋 다 아니면 로그인은 403 `ROLE_NOT_OPERATOR`다.

## 2. 로그인 처리에서 서버가 하는 일

1. `KORUAL_OPERATOR_BFF_ENABLED=true`가 아니면 503 `BFF_DISABLED`.
2. `Origin`/`Referer`의 **오리진**이 `ALLOWED_ORIGINS` 항목 또는 같은 호스트가 아니면 403 `ORIGIN_NOT_ALLOWED`.
   문자열 앞부분 비교가 아니라 URL로 파싱한 오리진 비교다(끝 슬래시·경로·기본 포트는 무시, `https://admin.example`은 `https://admin.example.evil.test`를 허용하지 않는다). `Origin: null`(샌드박스 프레임·file://)은 거부하고, 두 헤더가 모두 없는 서버 간 호출은 통과한다(CSRF 검사는 그대로 적용).
3. `x-korual-operator: 1` 헤더가 없으면 403 `OPERATOR_HEADER_REQUIRED`(CSRF 완화가 아니라 표식).
4. `profiles` 조회 → `active=false`면 403 `INACTIVE_USER`, `locked_until > now`면 423 `LOCKED`.
5. Auth 비밀번호 검증 실패 → `fail_count` 증가, `MAX_FAIL`(기본 5)회에서 `locked_until = now + LOCK_MINUTES`(기본 15분), 401 `INVALID_CREDENTIALS`.
6. 성공 → `operator_sessions` 행 1개(토큰은 sha256만), `last_login_at`·`last_ip` 갱신, `login_audit_logs` 1행(`OK`).
7. 레이트리밋: 로그인 IP 10회/15분, 계정 실패 5회/15분, 세션당 60회/분, IP 300회/분
   (`KORUAL_OPERATOR_RATE_LIMIT=postgres`면 서버리스 인스턴스가 여러 개여도 한도는 하나).

## 3. 세션

- 쿠키: `__Host-korual_op`(HttpOnly, Secure, SameSite=Strict, Path=/) + `__Host-korual_csrf`(JS 판독, 더블서브밋).
  `NODE_ENV !== 'production'`이면 `korual_op_dev` / `korual_csrf_dev`(Secure 없음).
- Idle 30분 / Absolute 8시간, `last_seen_at`은 60초에 1회만 갱신, 사용자당 동시 세션 5개(초과 시 최고령 폐기).
- 모든 요청이 DB 행을 다시 읽으므로 로그아웃·만료·권한 강등이 **다음 요청에 즉시** 반영된다.
- 브라우저 저장소(localStorage/sessionStorage)에는 아무것도 남기지 않는다
  (`test/cc-bff-login.test.js`가 검사).

## 4. 감사

| 테이블 | 남는 것 |
| --- | --- |
| `public.login_audit_logs` | 로그인 시도 1건당 1행 — `email`, `user_id`, `success`, `ip`, `user_agent`, `reason`(`NO_USER`·`INACTIVE`·`LOCKED`·`WRONG_PW`·`OK`), `occurred_at` |
| `public.operator_audit_log` | 로그인 후의 모든 운영 호출 — `action`, `entity`, `outcome`(`allowed`/`denied`/`invalid`/`upstream_error`), `status_code`, `payload_hash`, `changed_keys`. 원문 payload는 저장하지 않는다 |

최근 실패 확인:

```sql
select occurred_at, email, reason, ip from public.login_audit_logs
 where success = false order by occurred_at desc limit 20;
```

## 5. 대시보드가 보여 주는 것 / 못 보여 주는 것

- **대기 견적 패널 + 대기 견적 KPI**: `public.b2b_quote_requests`에서 실제 값이 온다(`GET /api/operator/b2b-quotes`).
- **오늘·이번 달 매출/주문/공헌이익, 품절 SKU, 최근 주문·업로드**: 운영시트 요약(`summary`) 게이트웨이가
  아직 이 배포에 연결되지 않아 화면에 `—`로 표시되고 그 사실을 문장으로 적는다. 0으로 채우지 않는다.
  연결되면 같은 BFF 파이프라인에 읽기 전용 라우트 하나를 더해 채우면 된다.

## 6. 되돌리기

| 상황 | 조치 |
| --- | --- |
| 로그인을 잠시 닫기 | Vercel `KORUAL_OPERATOR_BFF_ENABLED=false` → 재배포. 모든 `/api/operator/*`가 503 `BFF_DISABLED`(화면은 이유를 문장으로 표시) |
| 특정 계정 즉시 차단 | `update public.profiles set active = false where display_name = 'korual';` — 다음 요청부터 403 |
| 세션 전체 폐기 | `update public.operator_sessions set revoked_at = now(), revoked_reason = 'manual' where revoked_at is null;` |
| 비밀번호 유출 의심 | Auth 관리 API로 비밀번호 교체 + 위 세션 폐기 + `KORUAL_ADMIN_PASSWORD` 갱신 |
| 로그인 화면 되돌리기 | 코드를 되돌리는 대신 플래그를 끈다. 테이블(`profiles`·`login_audit_logs`)은 남겨도 무해하다 |
| 완전 제거 | `drop table public.login_audit_logs; drop table public.profiles;` (다른 기능이 참조하지 않는다) |

## 7. 환경변수 (Vercel 프로덕션)

| 키 | 값 | 없을 때 |
| --- | --- | --- |
| `SUPABASE_URL` | `https://oycuijyfnzsgyoisldki.supabase.co` | 503 `SERVICE_NOT_CONFIGURED` |
| `SUPABASE_SECRET_KEY` | 서비스 키(sensitive) | 위와 같음 |
| `JWT_SECRET` | 32바이트 랜덤(금고 `JWT_SECRET`) | 위와 같음 (값이 비었거나 `CHANGE_ME`면 미설정 판정) |
| `KORUAL_OPERATOR_BFF_ENABLED` | `true` | 503 `BFF_DISABLED` |
| `ALLOWED_ORIGINS` | `https://korual-control-center.vercel.app` | 같은 호스트 호출은 통과, 교차 출처 관리 UI는 403 |
| `KORUAL_OPERATOR_RATE_LIMIT` | `postgres` | 프로세스 로컬 카운터(서버리스에서 인스턴스마다 따로 셈) |
| `KORUAL_PLATFORM_BASE_URL` | `https://korual-control-center.vercel.app` | 게이트웨이 호출(견적·주문·시트)이 503 `GATEWAY_BASE_NOT_CONFIGURED` — 로그인은 정상 |
| `KORUAL_INTERNAL_API_TOKEN` | 32바이트 이상(기존) | 게이트웨이 호출 503 |

## 8. Vercel 라우팅 주의 (2026-12-15에 고친 것)

Next.js가 아닌 프로젝트에서 `/api` 디렉터리는 **파일 하나가 함수 하나**이고,
catch-all 파일명(`api/operator/[...path].js`)은 Next.js 전용이라 무시된다.
그래서 그 파일만 있던 동안 `/api/operator/session`은 SPA rewrite로 떨어져
`index.html` + HTTP 200으로 돌아왔다(운영 배포 `dpl_8QRj88otYoRdMmjrZGMYG9rUALFy`에서 실측).

Hobby 플랜은 배포당 서버리스 함수가 **12개**까지다. 라우트마다 파일을 두면 14개가 되어 배포가
거부된다(`No more than 12 Serverless Functions can be added to a Deployment on the Hobby plan`,
`dpl_3ctL5rywUx8FKfMUj6DE3JLBzJrW`). 동적 파일명(`[path].js`)도 이 프로젝트에서는 라우팅되지
않았다(`dpl_8Wz4djmrTLKBC3hMgXBfywwwSPm5`에서 `200 text/html`). 그래서 진입점은 **정적 파일 하나**다.

```
platform/api/operator.js              하나뿐인 함수(정적 이름이라 매칭이 확실하다)
platform/lib/operator/serverless.mjs  실제 어댑터(테스트가 직접 import)
```

`platform/vercel.json`이 하위 경로를 쿼리로 옮기고, 진입 파일의 `restoreRoute()`가 되돌린다.

| 요청 | 리라이트 | 함수가 보는 URL |
| --- | --- | --- |
| `/api/operator/session` | `/api/operator?route=session` | `/api/operator/session` |
| `/api/operator/b2b-quotes?status=REQUESTED` | `/api/operator?route=b2b-quotes&status=REQUESTED` | `/api/operator/b2b-quotes?status=REQUESTED` |
| `/operator/api/capabilities` (문서상 별칭) | `/api/operator?route=capabilities` | 같음 |

`api/` 안에는 함수가 아닌 파일을 두지 않는다. `test/cc-bff-login.test.js`가 `restoreRoute()`의
다섯 가지 경우, `api/` 아래 브래킷 파일 부재, 리라이트된 호출이 JSON 401을 돌려주는 것을 검사한다.
