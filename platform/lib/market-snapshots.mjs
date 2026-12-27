/* 외부 자료·환율·공개 피드 상태 — Supabase `market_snapshots`가 `/cc` 04 채널·마케팅의
 * '외부 자료·환율·피드 상태' 블록에 닿는 한 경로.
 *
 * 기록은 워크스페이스의 `work/collect_external.py`가 하루 한 번 남기는
 * `state/bigdata/external/market_YYYY-MM-DD.json`이다 — X 공개 검색(중복 제거 건수·
 * 검색어별 건수), CNY→KRW 환율(출처 포함), 공개 `/api/catalog/feed` 상태
 * (inventory 확인·동기화 시각, 상품 수·품절 수). Vercel 함수는 워크스페이스 파일을
 * 읽을 수 없으므로 `work/sync_market_snapshot.py`가 이 JSON을 테이블에 하루 한 행으로
 * upsert하고, 이 모듈은 DB에서 최근 7일을 짧게(800 ms) 읽어 최신순으로 돌려준다.
 *
 * 최소 수집: 테이블의 `raw`는 다시 계산할 원본 요약 JSON이라 **SELECT하지 않고**,
 * normalizeMarketRows가 허용된 필드만 새 객체로 복사한다. X 게시물 원문·작성자·
 * 프로필은 테이블에도 응답에도 없다. 서비스 키는 서버에서만 쓰고 응답에 싣지 않는다.
 *
 * Fail-safe: 환경이 없거나, 테이블이 아직 없거나(마이그레이션 전), DB가 느리거나
 * 오류를 내면 **빈 목록**과 이유 코드를 돌려준다. 외부 자료 패널은 부가적인 카드라
 * DB 장애로 /cc 전체가 깨지면 안 된다. `source`·`reason`이 기록이 왜 없는지 말해 준다.
 *
 * 테스트는 fetchImpl/env/timeoutMs/now를 주입한다 — 네트워크 없이 모든 분기를 지나간다.
 */

export const MARKET_SNAPSHOTS_TABLE = 'market_snapshots';
/** 응답에 허용하는 컬럼만 고른다 — `raw`는 SELECT하지 않는다. */
export const MARKET_SNAPSHOTS_SELECT = [
  'snapshot_date', 'collected_at', 'fx_cny_krw', 'fx_source', 'x_unique_posts', 'x_queries',
  'feed_checked_at', 'feed_synced_at', 'feed_items_count', 'feed_sold_out_count', 'updated_at'
].join(',');
/** `/cc`에 보여 주는 최근 일수(하루 한 행). */
export const MARKET_SNAPSHOTS_LIMIT = 7;
/** 짧게 기다린다: 이 값이 지나면 빈 목록과 이유 코드로 답한다. */
export const DEFAULT_MARKET_SNAPSHOTS_TIMEOUT_MS = 800;
/** `x_queries`에서 받는 검색어 수와 한 검색어 길이의 상한. */
const MAX_QUERIES = 20;
const MAX_QUERY_LENGTH = 60;

function supabaseConfig(env) {
  const rawUrl = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const key = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY || '').trim();
  if (!rawUrl || !key) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    // 필터 없이 최신 7일만 — snapshot_date desc(기본 키 인덱스)로 정렬한다.
    const endpoint = new URL(
      '/rest/v1/' + MARKET_SNAPSHOTS_TABLE
        + '?select=' + MARKET_SNAPSHOTS_SELECT
        + '&order=snapshot_date.desc&limit=' + MARKET_SNAPSHOTS_LIMIT,
      parsed
    ).toString();
    return { endpoint: endpoint, key: key };
  } catch (error) {
    return null;
  }
}

function text(value, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (!s) return '';
  return max && s.length > max ? s.slice(0, max) : s;
}

/** 시각을 UTC ISO-8601 문자열로 맞춘다. 문자열이 아니거나 시각을 읽을 수 없으면 ''. */
function toIso(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw || raw.length > 64) return '';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toISOString();
}

/** `YYYY-MM-DD` 날짜만 받는다. 달력에 없는 날(2026-02-31)은 빈 문자열. */
function toDate(value) {
  const raw = text(value, 64);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return '';
  const time = Date.parse(raw + 'T00:00:00Z');
  if (!Number.isFinite(time)) return '';
  return new Date(time).toISOString().slice(0, 10) === raw ? raw : '';
}

/** 0보다 크고 100000 미만인 환율만 숫자로 본다(숫자 또는 숫자 문자열). 그 밖은 null. */
function toRate(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n >= 100000) return null;
  return Math.round(n * 1e6) / 1e6;
}

/** 0 이상의 정수만 숫자로 본다(숫자 또는 숫자 문자열). 그 밖(음수·소수·문자·null)은 null. */
function toCount(value, max) {
  if (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0 && value <= max) return value;
  if (typeof value === 'string' && /^\d{1,9}$/.test(value.trim())) {
    const n = Number(value.trim());
    return n <= max ? n : null;
  }
  return null;
}

/** `x_queries`는 `{검색어: 건수}` 객체만 받는다 — 배열·문자열·잘못된 값은 버린다. */
function toQueries(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  let kept = 0;
  for (const key of Object.keys(value)) {
    const name = text(key, MAX_QUERY_LENGTH);
    const n = toCount(value[key], 1000000);
    if (!name || n === null) continue;
    if (Object.prototype.hasOwnProperty.call(out, name)) continue;
    out[name] = n;
    kept += 1;
    if (kept >= MAX_QUERIES) break;
  }
  return out;
}

/**
 * DB 행(또는 같은 모양의 객체)을 화면이 쓰는 모양으로 줄인다. 날짜나 수집 시각이
 * 없으면 버리고, 숫자 칸은 각각 검사해 잘못된 값은 null로 둔다(0으로 바꾸지 않는다).
 */
export function normalizeMarketRows(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const date = toDate(row.snapshot_date);
    const collectedAt = toIso(row.collected_at);
    if (!date || !collectedAt) continue;
    out.push({
      date: date,
      collected_at: collectedAt,
      fx: {
        cny_krw: toRate(row.fx_cny_krw),
        source: text(row.fx_source, 80) || null
      },
      x: {
        unique_posts: toCount(row.x_unique_posts, 1000000),
        queries: toQueries(row.x_queries)
      },
      feed: {
        checked_at: toIso(row.feed_checked_at) || null,
        synced_at: toIso(row.feed_synced_at) || null,
        items_count: toCount(row.feed_items_count, 100000),
        sold_out_count: toCount(row.feed_sold_out_count, 100000)
      },
      updated_at: toIso(row.updated_at) || null
    });
    if (out.length >= MARKET_SNAPSHOTS_LIMIT) break;
  }
  return out;
}

/**
 * @param {object} [options] { env, fetchImpl, timeoutMs }
 * @returns {{configured:boolean, endpoint:string|null, read:Function}}
 */
export function createMarketSnapshotsReader(options) {
  const input = options || {};
  const env = input.env || process.env;
  const fetchImpl = input.fetchImpl || function () { return globalThis.fetch.apply(null, arguments); };
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
    ? input.timeoutMs : DEFAULT_MARKET_SNAPSHOTS_TIMEOUT_MS;
  const config = supabaseConfig(env);

  return {
    configured: Boolean(config),
    endpoint: config ? config.endpoint : null,

    /** @returns {Promise<{ok:true, rows:Array}|{ok:false, code:string, rows:Array, status?:number|null}>} */
    async read() {
      if (!config) return { ok: false, code: 'MARKET_SNAPSHOTS_NOT_CONFIGURED', rows: [] };
      let response;
      try {
        const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(timeoutMs)
          : undefined;
        response = await fetchImpl(config.endpoint, {
          method: 'GET',
          headers: {
            apikey: config.key,
            Authorization: 'Bearer ' + config.key,
            Accept: 'application/json'
          },
          redirect: 'error',
          signal: signal
        });
      } catch (error) {
        const name = String(error && error.name || '');
        const code = name === 'TimeoutError' || name === 'AbortError'
          ? 'MARKET_SNAPSHOTS_TIMEOUT' : 'MARKET_SNAPSHOTS_UNAVAILABLE';
        return { ok: false, code: code, rows: [] };
      }
      if (!response || !response.ok) {
        let body = null;
        try {
          if (response && typeof response.json === 'function') body = await response.json();
        } catch (error) {
          body = null;
        }
        const tableMissing = Boolean(
          body && typeof body === 'object' &&
          (body.code === 'PGRST205' || /schema cache/i.test(String(body.message || '')))
        );
        if (tableMissing || (response && response.status === 404)) {
          return { ok: false, code: 'MARKET_SNAPSHOTS_TABLE_MISSING', status: response ? response.status : null, rows: [] };
        }
        return { ok: false, code: 'MARKET_SNAPSHOTS_UNAVAILABLE', status: response ? response.status : null, rows: [] };
      }
      let rows;
      try {
        rows = await response.json();
      } catch (error) {
        return { ok: false, code: 'MARKET_SNAPSHOTS_INVALID', rows: [] };
      }
      if (!Array.isArray(rows)) return { ok: false, code: 'MARKET_SNAPSHOTS_INVALID', rows: [] };
      return { ok: true, rows: rows };
    }
  };
}

function unavailable(reason, checkedAt) {
  return { ok: true, source: 'unavailable', reason: reason, checked_at: checkedAt, count: 0, items: [] };
}

/**
 * `/api/operator/market-snapshots` 응답을 만든다. 어떤 실패도 던지지 않고
 * 빈 목록과 이유 코드로 답한다.
 * @param {object} [options] { env, fetchImpl, timeoutMs, now }
 */
export async function loadMarketSnapshotsView(options) {
  const input = options || {};
  const clock = typeof input.now === 'function' ? input.now : function () { return Date.now(); };
  const checkedAt = new Date(clock()).toISOString();
  let reader;
  try {
    reader = createMarketSnapshotsReader(input);
  } catch (error) {
    return unavailable('MARKET_SNAPSHOTS_UNAVAILABLE', checkedAt);
  }
  const result = await reader.read();
  if (result.ok !== true) {
    return unavailable(result.code || 'MARKET_SNAPSHOTS_UNAVAILABLE', checkedAt);
  }
  const items = normalizeMarketRows(result.rows);
  return {
    ok: true,
    source: MARKET_SNAPSHOTS_TABLE,
    reason: items.length ? null : 'MARKET_SNAPSHOTS_EMPTY',
    checked_at: checkedAt,
    count: items.length,
    items: items
  };
}

/** 로더가 없거나 실패했을 때 라우터가 그대로 내는 빈 응답. */
export function emptyMarketSnapshotsView(reason, nowMs) {
  const at = typeof nowMs === 'number' ? new Date(nowMs) : new Date();
  return unavailable(reason || 'MARKET_SNAPSHOTS_NOT_CONFIGURED', at.toISOString());
}
