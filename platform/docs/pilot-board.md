# /cc 자동화 파일럿 보드 — 데이터 경로와 적용 순서

2026-12-25, 자동화를 실제로 켜기 전에 `--dry-run`으로 미리 돌린 결과
(`state/pilot_log.jsonl` 한 줄: `{at, script, dry_run, summary, ok}`)을 `/cc`
06 시스템·보안의 **자동화 파일럿 보드**에 보여 주는 경로를 붙였다.

```
work/pilot_dryrun.py 등 ──▶ state/pilot_log.jsonl (워크스페이스 파일)
                               │  work/sync_pilot_log.py (새 줄만 upsert)
                               ▼
                  Supabase public.pilot_log  (RLS · anon 회수)
                               │  GET /api/operator/pilot-log  (운영자 세션, 최근 20건, 800ms)
                               ▼
                  /cc 06 시스템·보안 ── '자동화 파일럿 보드' (pilot-model.js)
```

## 1. Supabase 테이블 (대표가 SQL Editor에서 1회 실행)

마이그레이션 파일: `platform/db/migrations/20261225_pilot_log_board_v1.sql`

- `public.pilot_log`: `id bigserial PK`, `at timestamptz`, `script`, `dry_run`,
  `summary`, `ok`, `created_at`, `unique (at, script, summary, ok)`.
- RLS 활성 + 정책 없음, `anon`/`authenticated` 권한 회수(service role만 읽고 씀).
- **이 PR은 DB에 아무것도 쓰지 않는다.** SQL Editor에서 파일의 `begin;`~`commit;`
  본문을 그대로 실행한 뒤 `python3 work/sync_pilot_log.py`를 한 번 돌린다.
- 되돌리기: `drop table if exists public.pilot_log;` → API는 빈 목록으로 돌아간다.

## 2. 동기화 스크립트 (저장소 밖, `work/sync_pilot_log.py`)

- `python3 work/sync_pilot_log.py --dry-run` — 계획만 출력(DB 쓰기 없음).
- `python3 work/sync_pilot_log.py` — 테이블에 없는 새 줄만 upsert,
  `state/pilot_log_sync.json`에 결과 기록.
- `at`에 오프셋이 없으면 KST(+09:00)로 보고 UTC로 바꾼다. `dry_run`·`ok`는
  JSON boolean `true`만 참. 파일 안 중복 줄과 재시도는 unique 제약으로 합쳐진다.
- 테이블이 아직 없으면 아무것도 쓰지 않고 `action: blocked`로 이유를 말한다.

## 3. 플랫폼 API — `GET /api/operator/pilot-log`

- 운영자 BFF(`platform/lib/operator/operator-router.mjs`)의 읽기 전용 라우트다.
  같은 세션·origin·헤더·레이트리밋 파이프라인을 지나고 ADMIN·MANAGER만 읽는다
  (GUEST는 403 `ROLE_FORBIDDEN`).
- `platform/lib/pilot-log.mjs`가 Supabase REST를 800ms 타임아웃으로 읽어
  최신순(`at desc, id desc`) 20건을 줄이고 `checked_at`을 붙인다.
- **fail-safe**: env 없음(`PILOT_LOG_NOT_CONFIGURED`), 테이블 없음
  (`PILOT_LOG_TABLE_MISSING`), 타임아웃(`PILOT_LOG_TIMEOUT`), 오류
  (`PILOT_LOG_UNAVAILABLE`·`PILOT_LOG_INVALID`), 빈 배열(`PILOT_LOG_EMPTY`) 모두
  HTTP 200 + `{ok:true, source:'unavailable'|'pilot_log', reason, checked_at,
  count:0, items:[]}`로 답한다. 서비스 키는 응답에 싣지 않는다.
- 응답 모양:
  ```json
  {"ok":true,"source":"pilot_log","reason":null,"checked_at":"2026-12-25T10:20:00.000Z","count":2,
   "items":[{"at":"2026-12-25T10:19:16.000Z","script":"sync_automations_sheet.py","dry_run":true,"summary":"dry-run 자동화 active 25 · inactive 14","ok":true}]}
  ```

## 4. 화면 — `/cc` 06 시스템·보안

- `platform/public/cc/pilot-model.js`(순수 변환): 최근 20건, 시각·스크립트·
  `dry_run`·`summary`·`ok`와 통과/실패 수, `checked_at`(마지막 확인 시각).
- 기록이 없으면(테이블 미적용·동기화 전) 표는
  **"기록 없음 — 통합 점검 0-6 단계를 기다리는 중"**과 이유 메모를 보여 준다.
  0건을 성공으로 꾸미지 않는다.
- 상태는 `menu-model.js`의 system 카테고리 `pilot-board` 항목(live)으로
  드러난다 — 2026-12-26 운영자 로그인 `/cc`에서 최근 20건(통과 19·실패 1) 표시를 확인했다.
- 앱은 열 때와 2분 자동 갱신 때마다 `GET /api/operator/pilot-log`를 부른다.
  이 호출이 실패해도 견적·운영시트 요약 패널은 그대로 동작한다.

## 5. 테스트

- `platform/test/pilot-log.test.js` — reader의 타임아웃·테이블 없음·잘못된 응답,
  행 정규화·20건 상한, 서비스 키 비노출.
- `platform/test/cc-pilot-board.test.js` — 빈 상태 문구·이유 코드·카운트,
  메뉴 항목·대시보드 블록·app.js 배선.
- `platform/test/operator-router-edges.test.js` — 라우트의 주입 로더·실패
  fail-safe·GUEST 403.
