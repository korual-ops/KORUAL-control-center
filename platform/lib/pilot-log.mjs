/* 자동화 파일럿 보드 — `state/pilot_log.jsonl`이 Supabase `pilot_log`를 거쳐
 * `/cc` 06 시스템·보안의 '자동화 파일럿 보드'에 닿는 한 경로.
 *
 * 기록은 워크스페이스의 `work/pilot_dryrun.py` 등이 남긴 JSONL 한 줄
 * (`{at, script, dry_run, summary, ok}`)이고, `work/sync_pilot_log.py`가 새 줄만
 * 이 테이블로 upsert한다. Vercel 함수는 워크스페이스 파일을 읽을 수 없으므로
 * DB에서 최근 20건을 짧게(800 ms) 읽어 최신순으로 돌려준다.
 *
 * Fail-safe: 환경이 없거나, 테이블이 아직 없거나(마이그레이션 전), DB가 느리거나
 * 오류를 내면 **빈 목록**과 이유 코드를 돌려준다. 파일럿 보드는 부가적인
 * 화면이라 DB 장애로 /cc 전체가 깨지면 안 된다. `source`·`reason`이 기록이 왜
 * 없는지 말해 준다.
 *
 * 서비스 키는 서버에서만 쓰고 응답에 싣지 않는다. 테스트는 fetchImpl/env/
 * timeoutMs/now를 주입한다 — 네트워크 없이 모든 분기를 지나간다.
 */

export const PILOT_LOG_TABLE = 'pilot_log';
export const PILOT_LOG_SELECT = 'id,at,script,dry_run,summary,ok,created_at';
/** `/cc` 파일럿 보드에 보여 주는 최근 기록 수. */
export const PILOT_LOG_LIMIT = 20;
/** 짧게 기다린다: 이 값이 지나면 빈 목록으로 답한다. */
export const DEFAULT_PILOT_TIMEOUT_MS = 800;

function supabaseConfig(env) {
  const rawUrl = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const key = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY || '').trim();
  if (!rawUrl || !key) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    const endpoint = new URL(
      '/rest/v1/' + PILOT_LOG_TABLE
        + '?select=' + PILOT_LOG_SELECT
        + '&order=at.desc,id.desc&limit=' + PILOT_LOG_LIMIT,
      parsed
    ).toString();
    return { endpoint: endpoint, key: key };
  } catch (error) {
    return null;
  }
}

/** `at`을 UTC ISO-8601 문자열로 맞춘다. 시각을 읽을 수 없으면 빈 문자열. */
function toIso(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  if (!raw) return '';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toISOString();
}

/**
 * DB 행(또는 같은 모양의 객체)을 화면이 쓰는 다섯 필드로 줄이고, 모르는 모양은
 * 버린다. `dry_run`·`ok`는 DB가 boolean으로 주므로 `true`만 참으로 본다.
 */
export function normalizePilotRows(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const at = toIso(row.at);
    const script = String(row.script === undefined || row.script === null ? '' : row.script).trim().slice(0, 120);
    if (!at || !script) continue;
    const summary = String(row.summary === undefined || row.summary === null ? '' : row.summary).trim().slice(0, 300);
    out.push({
      at: at,
      script: script,
      dry_run: row.dry_run === true,
      summary: summary,
      ok: row.ok === true
    });
    if (out.length >= PILOT_LOG_LIMIT) break;
  }
  return out;
}

/**
 * @param {object} [options] { env, fetchImpl, timeoutMs }
 * @returns {{configured:boolean, endpoint:string|null, read:Function}}
 */
export function createPilotLogReader(options) {
  const input = options || {};
  const env = input.env || process.env;
  const fetchImpl = input.fetchImpl || function () { return globalThis.fetch.apply(null, arguments); };
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_PILOT_TIMEOUT_MS;
  const config = supabaseConfig(env);

  return {
    configured: Boolean(config),
    endpoint: config ? config.endpoint : null,

    /** @returns {Promise<{ok:true, rows:Array}|{ok:false, code:string, rows:Array, status?:number|null}>} */
    async read() {
      if (!config) return { ok: false, code: 'PILOT_LOG_NOT_CONFIGURED', rows: [] };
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
        const code = name === 'TimeoutError' || name === 'AbortError' ? 'PILOT_LOG_TIMEOUT' : 'PILOT_LOG_UNAVAILABLE';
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
          return { ok: false, code: 'PILOT_LOG_TABLE_MISSING', status: response ? response.status : null, rows: [] };
        }
        return { ok: false, code: 'PILOT_LOG_UNAVAILABLE', status: response ? response.status : null, rows: [] };
      }
      let rows;
      try {
        rows = await response.json();
      } catch (error) {
        return { ok: false, code: 'PILOT_LOG_INVALID', rows: [] };
      }
      if (!Array.isArray(rows)) return { ok: false, code: 'PILOT_LOG_INVALID', rows: [] };
      return { ok: true, rows: rows };
    }
  };
}

function unavailable(reason, checkedAt) {
  return { ok: true, source: 'unavailable', reason: reason, checked_at: checkedAt, count: 0, items: [] };
}

/**
 * `/api/operator/pilot-log` 응답을 만든다. 어떤 실패도 던지지 않고 빈 목록과
 * 이유 코드로 답한다.
 * @param {object} [options] { env, fetchImpl, timeoutMs, now }
 */
export async function loadPilotLogView(options) {
  const input = options || {};
  const clock = typeof input.now === 'function' ? input.now : function () { return Date.now(); };
  const checkedAt = new Date(clock()).toISOString();
  let reader;
  try {
    reader = createPilotLogReader(input);
  } catch (error) {
    return unavailable('PILOT_LOG_UNAVAILABLE', checkedAt);
  }
  const result = await reader.read();
  if (result.ok !== true) {
    return unavailable(result.code || 'PILOT_LOG_UNAVAILABLE', checkedAt);
  }
  const items = normalizePilotRows(result.rows);
  return {
    ok: true,
    source: 'pilot_log',
    reason: items.length ? null : 'PILOT_LOG_EMPTY',
    checked_at: checkedAt,
    count: items.length,
    items: items
  };
}

/** 로더가 없거나 실패했을 때 라우터가 그대로 내는 빈 응답. */
export function emptyPilotLogView(reason, nowMs) {
  const at = typeof nowMs === 'number' ? new Date(nowMs) : new Date();
  return unavailable(reason || 'PILOT_LOG_NOT_CONFIGURED', at.toISOString());
}
