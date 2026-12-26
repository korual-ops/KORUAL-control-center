/* 운영자 활동 로그 — Supabase `operator_audit_log`가 `/cc` 06 시스템·보안의
 * '활동 로그' 블록에 닿는 한 경로.
 *
 * 기록은 운영자 BFF(operator-audit.mjs)가 남긴다 — 로그인·조회·변경·거절·
 * 업스트림 오류가 한 줄씩 쌓인다. 테이블은 20261210_operator_sessions_audit.sql에
 * 이미 있고 이 화면은 새 마이그레이션이 필요 없다. Vercel 함수는 브라우저 대신
 * DB에서 최근 20건을 짧게(800 ms) 읽어 최신순으로 돌려준다.
 *
 * 개인정보·보안 최소화: 테이블에는 actor_user_id·session_hash·ip·user_agent·
 * request_id·payload_hash도 있지만, 이 모듈은 **그 컬럼들을 SELECT하지 않고**
 * normalizeAuditRows가 허용된 열만 새 객체로 복사한다. DB가 실수로 민감 열을
 * 돌려줘도 응답에는 실리지 않는다. 서비스 키는 서버에서만 쓰고 응답에 싣지 않는다.
 *
 * Fail-safe: 환경이 없거나, 테이블이 아직 없거나(마이그레이션 전), DB가 느리거나
 * 오류를 내면 **빈 목록**과 이유 코드를 돌려준다. 활동 로그는 부가적인 화면이라
 * DB 장애로 /cc 전체가 깨지면 안 된다. `source`·`reason`이 기록이 왜 없는지 말해 준다.
 *
 * 테스트는 fetchImpl/env/timeoutMs/now를 주입한다 — 네트워크 없이 모든 분기를 지나간다.
 */

export const AUDIT_LOG_TABLE = 'operator_audit_log';
/** 응답에 허용하는 컬럼만 고른다 — actor_user_id·session_hash·ip·user_agent·
 *  request_id·payload_hash는 절대 SELECT하지 않는다. */
export const AUDIT_LOG_SELECT = 'id,occurred_at,actor_role,action,entity,record_id,outcome,status_code,changed_keys,latency_ms,upstream_status';
/** `/cc` 활동 로그에 보여 주는 최근 기록 수. */
export const AUDIT_LOG_LIMIT = 20;
/** 짧게 기다린다: 이 값이 지나면 빈 목록으로 답한다. */
export const DEFAULT_AUDIT_LOG_TIMEOUT_MS = 800;
/** DB check 제약과 같은 네 가지 결과만 받는다. */
export const AUDIT_LOG_OUTCOMES = Object.freeze(['allowed', 'denied', 'invalid', 'upstream_error']);
/** changed_keys 한 칸과 개수의 상한 — operator-audit.mjs의 buildEntry와 같다. */
const CHANGED_KEY_MAX = 40;
const CHANGED_KEYS_MAX = 40;

function supabaseConfig(env) {
  const rawUrl = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const key = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY || '').trim();
  if (!rawUrl || !key) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    const endpoint = new URL(
      '/rest/v1/' + AUDIT_LOG_TABLE
        + '?select=' + AUDIT_LOG_SELECT
        + '&order=occurred_at.desc,id.desc&limit=' + AUDIT_LOG_LIMIT,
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
  return s.length > max ? s.slice(0, max) : s;
}

/** `occurred_at`을 UTC ISO-8601 문자열로 맞춘다. 시각을 읽을 수 없으면 ''. */
function toIso(value) {
  const raw = text(value, 64);
  if (!raw) return '';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toISOString();
}

/** 0 이상의 정수만 숫자로 본다(숫자 또는 숫자 문자열). 그 밖(음수·소수·문자·null)은 null. */
function toInt(value, max) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && Number.isInteger(value) && value <= max) return value;
  if (typeof value === 'string' && /^\d{1,9}$/.test(value.trim())) {
    const n = Number(value.trim());
    return n <= max ? n : null;
  }
  return null;
}

/** `changed_keys`는 문자열 배열로만 받는다 — 비배열·빈 문자열·과길이는 버리거나 자른다. */
function toChangedKeys(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const entry of value) {
    if (entry === undefined || entry === null) continue;
    if (typeof entry === 'object') continue;
    const key = text(entry, CHANGED_KEY_MAX);
    if (!key) continue;
    out.push(key);
    if (out.length >= CHANGED_KEYS_MAX) break;
  }
  return out;
}

/**
 * DB 행(또는 같은 모양의 객체)을 화면이 쓰는 필드로 줄인다. 허용된 열만 새 객체로
 * 복사하므로 ip·user_agent·session_hash·actor_user_id 등이 섞여 와도 버려진다.
 * 시각(`occurred_at`)이나 `action`이 없거나 `outcome`이 네 가지 밖이면 버린다.
 */
export function normalizeAuditRows(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const occurredAt = toIso(row.occurred_at);
    const action = text(row.action, 80);
    if (!occurredAt || !action) continue;
    const outcome = text(row.outcome, 40).toLowerCase();
    if (AUDIT_LOG_OUTCOMES.indexOf(outcome) === -1) continue;
    const role = text(row.actor_role, 20).toUpperCase();
    const entity = text(row.entity, 40);
    const recordId = text(row.record_id, 120);
    out.push({
      id: toInt(row.id, 999999999),
      occurred_at: occurredAt,
      actor_role: role || null,
      action: action,
      entity: entity || null,
      record_id: recordId || null,
      outcome: outcome,
      status_code: toInt(row.status_code, 999),
      changed_keys: toChangedKeys(row.changed_keys),
      latency_ms: toInt(row.latency_ms, 999999999),
      upstream_status: toInt(row.upstream_status, 999)
    });
    if (out.length >= AUDIT_LOG_LIMIT) break;
  }
  return out;
}

/**
 * @param {object} [options] { env, fetchImpl, timeoutMs }
 * @returns {{configured:boolean, endpoint:string|null, read:Function}}
 */
export function createAuditLogReader(options) {
  const input = options || {};
  const env = input.env || process.env;
  const fetchImpl = input.fetchImpl || function () { return globalThis.fetch.apply(null, arguments); };
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_AUDIT_LOG_TIMEOUT_MS;
  const config = supabaseConfig(env);

  return {
    configured: Boolean(config),
    endpoint: config ? config.endpoint : null,

    /** @returns {Promise<{ok:true, rows:Array}|{ok:false, code:string, rows:Array, status?:number|null}>} */
    async read() {
      if (!config) return { ok: false, code: 'AUDIT_LOG_NOT_CONFIGURED', rows: [] };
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
        const code = name === 'TimeoutError' || name === 'AbortError' ? 'AUDIT_LOG_TIMEOUT' : 'AUDIT_LOG_UNAVAILABLE';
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
          return { ok: false, code: 'AUDIT_LOG_TABLE_MISSING', status: response ? response.status : null, rows: [] };
        }
        return { ok: false, code: 'AUDIT_LOG_UNAVAILABLE', status: response ? response.status : null, rows: [] };
      }
      let rows;
      try {
        rows = await response.json();
      } catch (error) {
        return { ok: false, code: 'AUDIT_LOG_INVALID', rows: [] };
      }
      if (!Array.isArray(rows)) return { ok: false, code: 'AUDIT_LOG_INVALID', rows: [] };
      return { ok: true, rows: rows };
    }
  };
}

function unavailable(reason, checkedAt) {
  return { ok: true, source: 'unavailable', reason: reason, checked_at: checkedAt, count: 0, items: [] };
}

/**
 * `/api/operator/audit-log` 응답을 만든다. 어떤 실패도 던지지 않고 빈 목록과
 * 이유 코드로 답한다.
 * @param {object} [options] { env, fetchImpl, timeoutMs, now }
 */
export async function loadAuditLogView(options) {
  const input = options || {};
  const clock = typeof input.now === 'function' ? input.now : function () { return Date.now(); };
  const checkedAt = new Date(clock()).toISOString();
  let reader;
  try {
    reader = createAuditLogReader(input);
  } catch (error) {
    return unavailable('AUDIT_LOG_UNAVAILABLE', checkedAt);
  }
  const result = await reader.read();
  if (result.ok !== true) {
    return unavailable(result.code || 'AUDIT_LOG_UNAVAILABLE', checkedAt);
  }
  const items = normalizeAuditRows(result.rows);
  return {
    ok: true,
    source: AUDIT_LOG_TABLE,
    reason: items.length ? null : 'AUDIT_LOG_EMPTY',
    checked_at: checkedAt,
    count: items.length,
    items: items
  };
}

/** 로더가 없거나 실패했을 때 라우터가 그대로 내는 빈 응답. */
export function emptyAuditLogView(reason, nowMs) {
  const at = typeof nowMs === 'number' ? new Date(nowMs) : new Date();
  return unavailable(reason || 'AUDIT_LOG_NOT_CONFIGURED', at.toISOString());
}
