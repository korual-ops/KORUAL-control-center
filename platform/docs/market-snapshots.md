# /cc 외부 자료·환율·공개 피드 상태 — 데이터 경로와 적용 순서

2026-12-27, 워크스페이스의 `work/collect_external.py`가 하루 한 번 남기는 외부 자료
스냅샷(X 공개 검색 중복 제거 건수·검색어별 건수, CNY→KRW 환율·출처, 공개
`/api/catalog/feed` 상태)을 `/cc` 04 채널·마케팅의 **외부 자료 · 환율 · 피드 상태**
블록에 보여 주는 경로를 붙였다.

```
work/collect_external.py ──▶ state/bigdata/external/market_YYYY-MM-DD.json
   (X 공개 검색 집계 · open.er-api.com/frankfurter 환율 · /api/catalog/feed 상태)
                               │  work/sync_market_snapshot.py (하루 한 행 upsert)
                               ▼
                  Supabase public.market_snapshots  (snapshot_date PK · RLS · anon 회수)
                               │  GET /api/operator/market-snapshots  (운영자 세션, 800ms)
                               ▼
                  /cc 04 채널·마케팅 ── '외부 자료 · 환율 · 피드 상태' (market-model.js)
```

## 왜 스냅샷 테이블인가

- Vercel 함수는 워크스페이스 `state/bigdata/external/` 파일을 읽을 수 없다.
- 환율 API(`open.er-api.com`·`api.frankfurter.app`)와 X 검색은 워크스페이스에서만
  부를 수 있고, 공개 피드 확인 시각(`inventory.checked_at`)은 `pilot_log`를 거쳐야
  하는 값이다.
- 그래서 워크스페이스 스크립트(`work/sync_market_snapshot.py`)가 market JSON을 하루
  한 행으로 upsert하고, 플랫폼 API는 그 행만 800ms 타임아웃으로 읽는다.
  이는 `pilot_log`(PR #100)·`catalog_inventory`(PR #99)·`shopify_status`(PR #102)와
  같은 경로다.

## 1. Supabase 테이블 (대표가 SQL Editor에서 1회 실행)

마이그레이션 파일: `platform/db/migrations/20261227_market_snapshots_v1.sql`

- `public.market_snapshots`: `snapshot_date date PK`(하루 한 행), `collected_at`,
  `fx_cny_krw numeric(12,6)`, `fx_source text`, `x_unique_posts integer`,
  `x_queries jsonb`(객체만), `feed_checked_at`, `feed_synced_at`,
  `feed_items_count`, `feed_sold_out_count`, `raw jsonb`(객체만), `updated_at`.
- X 게시물 원문·작성자·프로필, 검색 응답 원문, 토큰, 개인정보는 넣지 않는다.
  집계 숫자·시각·출처 이름과, 다시 계산할 원본 요약 JSON(`raw`)뿐이다.
- RLS 활성 + 정책 없음, `anon`/`authenticated` 권한 회수(service role만 읽고 씀).
- **이 PR은 DB에 아무것도 쓰지 않는다.** SQL Editor에서 파일의 `begin;`~`commit;`
  본문을 그대로 실행한 뒤 `python3 work/sync_market_snapshot.py`를 한 번 돌린다.
- 되돌리기: `drop table if exists public.market_snapshots;` → API는 빈 목록과 이유
  코드로 돌아간다.

## 2. 동기화 스크립트 (저장소 밖, `work/sync_market_snapshot.py`)

- `python3 work/sync_market_snapshot.py --dry-run` — `state/bigdata/external/market_*.json`
  (최근 7일)을 읽어 upsert payload만 출력한다(DB·네트워크 없음).
- `python3 work/sync_market_snapshot.py` — 최근 7일 파일 중 새 행(새 날짜 또는 같은
  날짜의 `collected_at`이 달라진 행)만 `on_conflict=snapshot_date`로 upsert하고
  `state/market_snapshot_sync.json`에 결과를 기록한다.
- `--days N`(최근 N일), `--file path.json`(특정 파일 하나·여러 번), `--current rows.json`
  (DB 대신 현재 행 JSON으로 계획 계산).
- 테이블이 아직 없으면 아무것도 쓰지 않고 `action: blocked`로 이유를 말한다(exit 2).

### payload 계약 (market JSON → `market_snapshots` 행)

| 컬럼 | 원본 (`market_YYYY-MM-DD.json`) | 규칙 |
| --- | --- | --- |
| `snapshot_date` | `date` (없으면 파일명) | `YYYY-MM-DD`, 기본 키 |
| `collected_at` | `collected_at` (`2026-12-27 09:05:12`, 오프셋 없는 KST) | KST로 읽어 UTC ISO(`2026-12-27T00:05:12Z`) |
| `fx_cny_krw` | `fx_cny_krw.primary_rate` | 0보다 크고 100000 미만일 때만, 아니면 null |
| `fx_source` | `fx_cny_krw.primary_source` | 80자 이내 문자열, 아니면 null |
| `x_unique_posts` | `x_summary.unique_posts` | 0 이상 정수, 아니면 null |
| `x_queries` | `x_summary.queries` | `{검색어: 건수}` 객체, 최대 20키·검색어 60자 |
| `feed_checked_at` | `catalog_feed.checked_at` | `catalog_feed.ok is True`일 때만, 아니면 null |
| `feed_synced_at` | `catalog_feed.synced_at` | `catalog_feed.ok is True`일 때만, 아니면 null |
| `feed_items_count` | `catalog_feed.items_count` | `catalog_feed.ok is True`일 때만, 아니면 null |
| `feed_sold_out_count` | `catalog_feed.sold_out_count` | `catalog_feed.ok is True`일 때만, 아니면 null |
| `raw` | 원본 JSON 전체(객체) | 32KB를 넘으면 `{"trimmed":true,"date":…,"collected_at":…}` |

예 (2026-12-27 09:05 KST 수집분):

```json
{"snapshot_date":"2026-12-27","collected_at":"2026-12-27T00:05:12Z",
 "fx_cny_krw":199.560966,"fx_source":"open.er-api.com","x_unique_posts":33,
 "x_queries":{"호텔 타월":8,"호텔 타올":9,"호텔타월":9,"호텔 수건":7},
 "feed_checked_at":"2026-12-26T23:32:06Z","feed_synced_at":"2026-12-25T09:25:13Z",
 "feed_items_count":3,"feed_sold_out_count":3,"raw":{…}}
```

## 3. 플랫폼 API — `GET /api/operator/market-snapshots`

- 운영자 BFF(`platform/lib/operator/operator-router.mjs`)의 읽기 전용 라우트다.
  같은 세션·origin·헤더·레이트리밋 파이프라인을 지나고 ADMIN·MANAGER만 읽는다
  (GUEST는 403 `ROLE_FORBIDDEN`).
- **GET만 허용**한다. POST·PUT·PATCH·DELETE는 인증·CSRF 파이프라인을 지난 뒤
  `405 METHOD_NOT_ALLOWED`(`Allow: GET`, `{ok:false, error:'METHOD_NOT_ALLOWED', allow:['GET']}`)로
  답한다.
- `platform/lib/market-snapshots.mjs`가 Supabase REST에서
  `select=…&order=snapshot_date.desc&limit=7`을 800ms 타임아웃으로 읽고, 날짜·숫자·
  시각을 검사해 화면 모양으로 바꾼다. `raw`는 **SELECT하지 않으며** DB가 돌려줘도
  응답에 싣지 않는다. 서비스 키는 요청 헤더에만 있다.
- **fail-safe**: env 없음(`MARKET_SNAPSHOTS_NOT_CONFIGURED`), 테이블 없음
  (`MARKET_SNAPSHOTS_TABLE_MISSING`), 타임아웃(`MARKET_SNAPSHOTS_TIMEOUT`), 오류
  (`MARKET_SNAPSHOTS_UNAVAILABLE`·`MARKET_SNAPSHOTS_INVALID`), 빈 행
  (`MARKET_SNAPSHOTS_EMPTY`) 모두 HTTP 200 +
  `{ok:true, source:'unavailable'|'market_snapshots', reason, checked_at, count:0, items:[]}`
  로 답한다.
- 응답 모양:
  ```json
  {"ok":true,"source":"market_snapshots","reason":null,"checked_at":"2026-12-27T00:30:00.000Z",
   "count":1,
   "items":[{"date":"2026-12-27","collected_at":"2026-12-27T00:05:12.000Z",
             "fx":{"cny_krw":199.560966,"source":"open.er-api.com"},
             "x":{"unique_posts":33,"queries":{"호텔 타월":8}},
             "feed":{"checked_at":"2026-12-26T23:32:06.000Z","synced_at":"2026-12-25T09:25:13.000Z",
                     "items_count":3,"sold_out_count":3},
             "updated_at":"2026-12-27T00:10:00.000Z"}]}
  ```

## 4. 화면 — `/cc` 04 채널·마케팅

- `platform/public/cc/market-model.js`(순수 변환): 최신 스냅샷을 `latest`로, 최근 7일을
  `trend`로 바꾼다. 없는 값(null)은 null 그대로 두고 화면이 `—`로 그린다. 실제 0은
  0으로 보여 준다. 모르는 환율 출처 문자열은 화면에 내보내지 않고 `출처 확인 필요`로
  대신한다.
- 블록 구성: KPI **CNY→KRW 환율 · X 공개 반응(중복 제거) · 공개 피드 품절**, 상태 목록
  **환율 출처 / 수집 시각 / 공개 피드 확인 / 공개 피드 동기화 / X 검색어별 건수**,
  최근 추이 표(**수집일 / CNY→KRW / X 중복 제거 / 공개 피드 품절 / 피드 확인**),
  메모에 마지막 확인·빈 상태 이유.
- 상태는 `menu-model.js`의 channels 카테고리 `market-snapshots` 항목(partial)으로
  드러난다 — 마이그레이션 적용·첫 동기화 전에는 값 대신 빈 상태 안내가 보이며,
  라이브 실측 뒤에 live로 올린다.
- 앱은 열 때와 2분 자동 갱신 때마다 `GET /api/operator/market-snapshots`를 부른다.
  이 호출이 실패해도 견적·운영시트 요약·다른 패널은 그대로 동작한다.

## 5. 테스트

- `platform/test/market-snapshots.test.js` — reader의 800ms 타임아웃·테이블 없음·잘못된
  응답, 행 정규화(0 유지·잘못된 값 null·`raw` 비노출), 서비스 키 비노출, 라우트
  (무인증 401·GUEST 403·ADMIN/MANAGER 200·GET 외 405·로더 실패 fail-safe), serverless 배선.
- `platform/test/cc-market-snapshots.test.js` — 모델 변환·빈 상태·이유 코드, 메뉴 항목,
  대시보드 블록, app.js 배선.
- `platform/test/cc-menu.test.js` — 메뉴 합계 31항목(live 14 · partial 8 · planned 9)과
  dashboard의 `data-item` 일치.
