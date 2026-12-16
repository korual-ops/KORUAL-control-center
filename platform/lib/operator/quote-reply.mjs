/* KORUAL B2B 견적 회신 — 상태 전이표와 입력 검증 (2026-12-16).
 *
 * The quote list route (`GET /operator/api/b2b-quotes`) answers what came in.
 * This module is the rule set behind the reply route: what an operator may
 * change on one `b2b_quote_requests` row, and nothing more.
 *
 *  - Editable columns: `status` and `memo` only. The phone, consent columns,
 *    amounts and quantity are never read from the request body; a body that
 *    names them is refused (`FIELD_NOT_ALLOWED`) instead of silently ignored,
 *    so an operator is never told "saved" for a change that did not happen.
 *  - Status moves only along QUOTE_TRANSITIONS. Asking for the status the row
 *    already has is a no-op answered with 200 (idempotent retry).
 *  - memo is trimmed; an empty memo becomes null (the column allows null or
 *    ≤300 characters); length is counted in code points like Postgres
 *    char_length(), not UTF-16 units.
 *
 * No schema change is involved: the table CHECK already allows the six status
 * values and memo ≤300 (platform/db/migrations/20261211_b2b_quote_requests_v1.sql).
 */

export const QUOTE_STATUSES = Object.freeze([
  'REQUESTED', 'CONTACTED', 'QUOTED', 'ORDERED', 'CLOSED', 'CANCELLED'
]);

// Allowed next statuses. CLOSED and CANCELLED are terminal: a closed lead is
// not reopened (a new request arrives as its own row with its own request_code).
export const QUOTE_TRANSITIONS = Object.freeze({
  REQUESTED: Object.freeze(['CONTACTED', 'QUOTED', 'CLOSED', 'CANCELLED']),
  CONTACTED: Object.freeze(['QUOTED', 'CLOSED', 'CANCELLED']),
  QUOTED: Object.freeze(['ORDERED', 'CLOSED', 'CANCELLED']),
  ORDERED: Object.freeze(['CLOSED', 'CANCELLED']),
  CLOSED: Object.freeze([]),
  CANCELLED: Object.freeze([])
});

export const QUOTE_EDITABLE_KEYS = Object.freeze(['status', 'memo']);
export const QUOTE_MEMO_MAX = 300;
export const QUOTE_CODE_PATTERN = /^BQ-[0-9]{8}-[0-9A-F]{6}$/;

export function isQuoteCode(code) {
  return typeof code === 'string' && QUOTE_CODE_PATTERN.test(code);
}

export function nextStatuses(status) {
  const key = String(status || '').toUpperCase();
  if (!Object.prototype.hasOwnProperty.call(QUOTE_TRANSITIONS, key)) return [];
  return QUOTE_TRANSITIONS[key].slice();
}

export function canTransition(from, to) {
  const a = String(from || '').toUpperCase();
  const b = String(to || '').toUpperCase();
  if (QUOTE_STATUSES.indexOf(a) === -1 || QUOTE_STATUSES.indexOf(b) === -1) return false;
  if (a === b) return true;
  return QUOTE_TRANSITIONS[a].indexOf(b) !== -1;
}

export function memoLength(text) {
  return Array.from(String(text)).length;
}

function cleanMemo(value) {
  return String(value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
}

/**
 * Validate the PATCH body before any database read.
 * @returns {{ok:true, hasStatus:boolean, hasMemo:boolean, status?:string, memo?:string|null}
 *          | {ok:false, code:string, accepted?:string[], allowed?:string[], fields?:string[], max?:number, length?:number}}
 */
export function parseQuoteUpdate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'INVALID_UPDATE' };
  }
  const keys = Object.keys(raw);
  const extra = keys.filter(function (key) { return QUOTE_EDITABLE_KEYS.indexOf(key) === -1; });
  if (extra.length) {
    return { ok: false, code: 'FIELD_NOT_ALLOWED', fields: extra, allowed: QUOTE_EDITABLE_KEYS.slice() };
  }

  const hasStatus = Object.prototype.hasOwnProperty.call(raw, 'status');
  const hasMemo = Object.prototype.hasOwnProperty.call(raw, 'memo');
  if (!hasStatus && !hasMemo) return { ok: false, code: 'EMPTY_UPDATE' };

  let status;
  if (hasStatus) {
    if (typeof raw.status !== 'string') {
      return { ok: false, code: 'INVALID_STATUS', accepted: QUOTE_STATUSES.slice() };
    }
    status = raw.status.trim().toUpperCase();
    if (QUOTE_STATUSES.indexOf(status) === -1) {
      return { ok: false, code: 'INVALID_STATUS', accepted: QUOTE_STATUSES.slice() };
    }
  }

  let memo;
  if (hasMemo) {
    if (raw.memo === null) {
      memo = null;
    } else if (typeof raw.memo !== 'string') {
      return { ok: false, code: 'INVALID_MEMO' };
    } else {
      const cleaned = cleanMemo(raw.memo);
      const length = memoLength(cleaned);
      if (length > QUOTE_MEMO_MAX) {
        return { ok: false, code: 'MEMO_TOO_LONG', max: QUOTE_MEMO_MAX, length: length };
      }
      memo = cleaned || null;
    }
  }

  const parsed = { ok: true, hasStatus: hasStatus, hasMemo: hasMemo };
  if (hasStatus) parsed.status = status;
  if (hasMemo) parsed.memo = memo;
  return parsed;
}

/**
 * Compare a validated update against the row as stored.
 * @returns {{ok:true, patch:object, changedKeys:string[]}
 *          | {ok:false, code:string, from?:string, to?:string, allowed?:string[]}}
 */
export function planQuoteUpdate(current, parsed) {
  if (!current || typeof current !== 'object') return { ok: false, code: 'QUOTE_NOT_FOUND' };
  if (!parsed || parsed.ok !== true) return { ok: false, code: (parsed && parsed.code) || 'INVALID_UPDATE' };

  const currentStatus = String(current.status || '').toUpperCase();
  if (parsed.hasStatus && !canTransition(currentStatus, parsed.status)) {
    return {
      ok: false,
      code: 'INVALID_STATUS_TRANSITION',
      from: currentStatus,
      to: parsed.status,
      allowed: nextStatuses(currentStatus)
    };
  }

  const patch = {};
  const changedKeys = [];
  if (parsed.hasStatus && parsed.status !== currentStatus) {
    patch.status = parsed.status;
    changedKeys.push('status');
  }
  if (parsed.hasMemo) {
    const currentMemo = current.memo === null || current.memo === undefined ? null : String(current.memo);
    if (parsed.memo !== currentMemo) {
      patch.memo = parsed.memo;
      changedKeys.push('memo');
    }
  }
  return { ok: true, patch: patch, changedKeys: changedKeys };
}
