/* /cc 활동 로그 — 순수 변환 (DOM·네트워크·저장소 없음)
 *
 * `GET /api/operator/audit-log`가 돌려준 최근 20건(`{occurred_at, actor_role,
 * action, entity, record_id, outcome, status_code, changed_keys, latency_ms,
 * upstream_status}`)을 화면이 그대로 그릴 수 있는 값으로 바꾼다.
 *
 * 원칙:
 * - 기록이 없으면(아직 운영자 작업이 없거나 테이블 적용 전) 빈 상태 문구를
 *   그대로 돌려준다. 0건을 성공처럼 꾸미지 않는다.
 * - API가 오류를 냈을 때(응답 없음·ok !== true)는 '불러오지 못했습니다'로 구분한다.
 * - `source`·`reason`은 왜 기록이 없는지 한 줄 메모로 남긴다.
 * - 결과(outcome)는 서버가 허용한 네 가지만 그린다. 모르는 값은 버린다.
 */

export const AUDIT_LIMIT = 20;
export const AUDIT_EMPTY_MESSAGE = '활동 기록 없음 — 운영자 작업이 기록되면 여기에 표시됩니다.';
export const AUDIT_UNAVAILABLE_MESSAGE = '활동 로그를 불러오지 못했습니다.';
export const AUDIT_EMPTY_NOTE = '아직 기록된 운영자 활동이 없습니다.';

/** DB check 제약과 같은 네 가지 결과와 화면에 쓰는 말. */
export const AUDIT_OUTCOME_LABELS = Object.freeze({
  allowed: '허용',
  denied: '거부',
  invalid: '잘못된 요청',
  upstream_error: '업스트림 오류'
});

function text(value, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (!max || s.length <= max) return s;
  return s.slice(0, max);
}

function intOrNull(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && Number.isInteger(value)) return value;
  return null;
}

function keysOrEmpty(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const entry of value) {
    const key = text(entry, 40);
    if (key) out.push(key);
    if (out.length >= 40) break;
  }
  return out;
}

/** 실패·빈 상태의 이유 코드를 사람이 읽는 메모로 바꾼다. 모르는 코드는 빈 문자열. */
export function auditReasonNote(reason) {
  switch (text(reason)) {
    case 'AUDIT_LOG_TABLE_MISSING':
      return 'Supabase operator_audit_log 테이블이 아직 없습니다 — 마이그레이션 SQL 적용 후 표시됩니다.';
    case 'AUDIT_LOG_NOT_CONFIGURED':
      return 'Supabase 환경변수가 없어 활동 로그를 읽지 못했습니다.';
    case 'AUDIT_LOG_TIMEOUT':
      return 'Supabase 응답이 늦어 활동 로그를 읽지 못했습니다.';
    case 'AUDIT_LOG_UNAVAILABLE':
      return 'Supabase에 연결하지 못해 활동 로그를 읽지 못했습니다.';
    case 'AUDIT_LOG_INVALID':
      return '활동 로그 응답을 해석하지 못했습니다.';
    case 'AUDIT_LOG_EMPTY':
      return AUDIT_EMPTY_NOTE;
    default:
      return '';
  }
}

function targetOf(entity, recordId) {
  if (entity && recordId) return entity + ' · ' + recordId;
  return entity || recordId || '';
}

/**
 * @param {object|null|undefined} body `/api/operator/audit-log` 응답
 * @returns {{available:boolean, hasData:boolean, message:string, note:string,
 *            checkedAt:string, stats:object|null, items:Array}}
 */
export function auditLogView(body) {
  const unusable = !body || typeof body !== 'object' || body.ok !== true || !Array.isArray(body.items);
  if (unusable) {
    return {
      available: false,
      hasData: false,
      message: AUDIT_UNAVAILABLE_MESSAGE,
      note: auditReasonNote(body && typeof body === 'object' ? body.reason : ''),
      checkedAt: '',
      stats: null,
      items: []
    };
  }

  const checkedAt = text(body.checked_at);
  const note = auditReasonNote(body.reason);
  const items = [];
  for (const row of body.items) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const at = text(row.occurred_at);
    const action = text(row.action, 80);
    const outcome = text(row.outcome).toLowerCase();
    if (!at || !action) continue;
    if (!Object.prototype.hasOwnProperty.call(AUDIT_OUTCOME_LABELS, outcome)) continue;
    const entity = text(row.entity, 40);
    const recordId = text(row.record_id, 120);
    items.push({
      id: intOrNull(row.id),
      at: at,
      role: text(row.actor_role, 20).toUpperCase(),
      action: action,
      entity: entity,
      recordId: recordId,
      target: targetOf(entity, recordId),
      outcome: outcome,
      outcomeLabel: AUDIT_OUTCOME_LABELS[outcome],
      statusCode: intOrNull(row.status_code),
      changedKeys: keysOrEmpty(row.changed_keys),
      latencyMs: intOrNull(row.latency_ms),
      upstreamStatus: intOrNull(row.upstream_status)
    });
    if (items.length >= AUDIT_LIMIT) break;
  }

  if (!items.length) {
    return {
      available: true,
      hasData: false,
      message: AUDIT_EMPTY_MESSAGE,
      note: note || AUDIT_EMPTY_NOTE,
      checkedAt: checkedAt,
      stats: null,
      items: []
    };
  }

  let deniedCount = 0;
  for (const item of items) {
    if (item.outcome !== 'allowed') deniedCount += 1;
  }
  return {
    available: true,
    hasData: true,
    message: '',
    note: note,
    checkedAt: checkedAt,
    stats: {
      total: items.length,
      denied: deniedCount,
      lastAt: items[0].at
    },
    items: items
  };
}
