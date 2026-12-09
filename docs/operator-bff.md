# 운영자 BFF (#28) — 인증·권한·감사·레이트리밋

이 문서는 이슈 #28의 서버측 BFF 구현을 설명한다. 브라우저는 이제 `/api/korual`을 직접 부르지 않고
`/operator/api/*`만 호출한다. `KORUAL_INTERNAL_API_TOKEN`을 읽는 코드는 두 곳뿐이다
(`lib/operator-gateway.mjs`, `platform/api/korual.js`).

## 1. 요청 파이프라인

```
브라우저 ── POST /operator/api/session        로그인 → DB 세션 + CSRF 쿠키
        ── GET  /operator/api/session         내 세션·권한
        ── DELETE /operator/api/session       로그아웃(서버측 revoke)
        ── GET  /operator/api/capabilities    역할별 허용 액션/엔티티
        ── GET  /operator/api/records/:entity listRecords 단축 경로
        ── POST /operator/api/automation/:action
                     │
                     ▼
   플래그 → Origin → x-korual-operator → 세션(DB) → CSRF → 레이트리밋
        → 정책(역할×액션×엔티티) → payload 화이트리스트 → 감사 → 게이트웨이(Bearer)
```

- 세션: 쿠키에는 256bit 토큰, DB(`operator_sessions`)에는 sha256만. **매 요청 DB 조회**로 폐기·만료·강등이 즉시 반영된다.
- 쿠키: `__Host-korual_op`(HttpOnly, Secure, SameSite=Strict, Path=/) + `__Host-korual_csrf`(JS 판독용, 더블서브밋).
  `NODE_ENV !== 'production'`에서는 `korual_op_dev` / `korual_csrf_dev`.
- Idle 30분 / Absolute 8시간, `last_seen_at`은 60초에 1회만 갱신, 사용자당 동시 세션 5개(초과 시 최고령 폐기).
- 역할은 세션이 아니라 매 요청 `profiles`에서 다시 읽는다(세션 행의 role은 감사용 스냅샷).

## 2. 권한 매트릭스 (`lib/operator-policy.mjs`)

| action | ADMIN | MANAGER | GUEST |
|---|---|---|---|
| `summary`, `listRecords` | 전체 | 전체 | products만 |
| `syncProducts`, `syncShipping`, `dailyReport` | ✅ | ✅ | ❌ |
| `syncOrders` (고객 PII) | ✅ | ❌ | ❌ |
| `createRecord`, `updateRecord` | 전체 | products·suppliers | ❌ |
| `deleteRecord` | ✅ | ❌ | ❌ |
| `admin.users.*`, `operator.sessions.revoke` | ✅ | ❌ | ❌ |
| 필드 마스킹 | 없음 | orders.고객연락처 | orders.고객연락처 |

UI 버튼 노출은 편의일 뿐이며 최종 판정은 서버가 한다. 시트에는 행 단위 소유자 개념이 없으므로
"타인 데이터 차단"은 **엔티티 단위 접근제어 + 필드 마스킹**으로 구현했다(행 단위 스코프는 원본 데이터 모델에 없음).

## 3. 감사 (`operator_audit_log`)

- `allowed` / `denied` / `invalid` / `upstream_error` 모두 기록한다.
- 원문 payload는 저장하지 않는다. 정규화 JSON의 sha256(`payload_hash`)과 `changed_keys`만 남긴다.
- `deleteRecord`는 **감사 삽입 성공 후에만** 업스트림을 호출한다(fail-closed → 503 `AUDIT_UNAVAILABLE`).
- 로그인 자체는 기존 `login_audit_logs`에 남는다.

## 4. 오류 코드

| 상태 | 코드 |
|---|---|
| 401 | `UNAUTHENTICATED`, `SESSION_EXPIRED`, `SESSION_REVOKED` |
| 403 | `ACTION_FORBIDDEN`, `ENTITY_FORBIDDEN`, `ORIGIN_NOT_ALLOWED`, `CSRF_INVALID`, `OPERATOR_HEADER_REQUIRED`, `ACCOUNT_INACTIVE` |
| 400/413/415 | `ENTITY_UNKNOWN`, `ACTION_UNKNOWN`, `INVALID_ID`, `INVALID_RECORD`, `PAYLOAD_TOO_LARGE`, `JSON_REQUIRED` |
| 429 | `RATE_LIMITED` (+ `Retry-After`) |
| 502/503 | `GATEWAY_UNAUTHORIZED`, `UPSTREAM_UNAVAILABLE`, `AUDIT_UNAVAILABLE`, `INTERNAL_AUTH_NOT_CONFIGURED`, `BFF_DISABLED` |

## 5. 레이트리밋

| 대상 | 한도 |
|---|---|
| 로그인 IP | 10회/15분 |
| 로그인 계정(실패만) | 5회/15분 (기존 `fail_count`/`locked_until`과 병행) |
| 세션당 전체 | 60회/분 |
| IP 전체 | 300회/분 |
| `sync*` | 세션당 6회/분 |

현재 구현은 **프로세스 로컬**이다. 서버리스 다중 인스턴스에서는 인스턴스마다 버킷이 따로 놀므로,
트래픽이 생기면 `operator_rate_windows`(마이그레이션에 생성됨) 기반으로 승격해야 한다.

## 6. 환경변수

`.env.example` 참조. 추가된 값:

- `KORUAL_INTERNAL_API_TOKEN` (32바이트 이상)
- `KORUAL_PLATFORM_BASE_URL` (BFF가 호출할 `/api/korual`의 절대 URL)
- `KORUAL_OPERATOR_BFF_ENABLED` (`true`가 아니면 모든 `/operator/api`가 503)
- `ALLOWED_ORIGINS` (관리 UI 오리진)

## 7. 배포 순서

1. `platform/db/migrations/20261210_operator_sessions_audit.sql` — 인트로스펙션 후 스테이징 적용.
2. `platform/api/{korual,health}.js` 배포 → 익명 `/api/korual` 401, `/api/health`에 `spreadsheetId` 없음 확인.
3. `KORUAL_INTERNAL_API_TOKEN`·`KORUAL_PLATFORM_BASE_URL` 설정 확인.
4. BFF 배포(플래그 `false`) → 로그인·세션·감사 단위 테스트, 스테이징 스모크.
5. 플래그 `true` 전환 → 관리 UI 재활성화는 그 다음.

5단계 전에 실행할 스모크: `test/e2e/operator-smoke.mjs` (배포 호스트·운영자 계정이 필요하며, 환경변수가 없으면 SKIP).
익명 차단 → 로그인 → 세션 → listRecords → CSRF 거부 → 로그아웃 → 재사용 401 을 한 번에 확인하고 PR 본문에 붙일 수 있다.

롤백: 플래그를 `false`로. 세션·감사 테이블은 남겨도 무해하다. `platform/api/korual.js`를 되돌리면
**무인증 상태로 회귀**하므로 롤백 대상이 아니다.

## 8. 남은 일

- 관리 UI(`platform/src/main.jsx`)의 로그인·만료·권한 화면은 아직 없다. 이 소스는 현재
  `platform/build.mjs` 산출물에 포함되지 않는다(호스팅 방식 결정 필요). 그때까지 관리 컨트롤은 꺼 둔다.
- 운영 DB `profiles`/`admin_actions` 실제 컬럼 인트로스펙션 결과를 PR에 첨부해야 한다.
- 레이트리밋의 Postgres 승격(위 5절).
