/* Idempotency-Key — the rules, shared by every host.
 *
 * The database already refuses a second booking for the same
 * (session_id, idempotency_key) and the same quote token cannot be spent twice.
 * What was missing is the HTTP layer: a retried request had no key unless the
 * caller put one in the JSON body, nothing remembered the first response, and a
 * cancel/reschedule call had no key at all. So a client that retried after a
 * timeout (or a user who pressed 결제 twice) saw a 409 or a duplicate row
 * instead of the result it had already produced.
 *
 * This module is pure: no express, no node built-ins, no Supabase. The Deno edge
 * function, the Express host and the Vercel function all decide the same way.
 *
 * Contract
 *   key       Idempotency-Key header (preferred) or a documented body field,
 *             8-80 of [A-Za-z0-9_-]. Shorter/longer/other → 400.
 *   scope     what the key is unique within, e.g. 'service-request' or
 *             'operator:createRecord:<session id>'.
 *   fingerprint  sha256 of method + path + canonical body. Same key with a
 *             different body is a caller bug → 422, never silently replayed.
 *   state     in_progress → 409 (+Retry-After) while the first call runs,
 *             completed → the stored status/body is replayed with
 *             Idempotency-Control: replay, failed/expired → the key may be used
 *             again.
 */

export const IDEMPOTENCY_HEADER = 'idempotency-key';
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,80}$/;
export const DEFAULT_TTL_SECONDS = 24 * 60 * 60;

export function normalizeKey(value) {
  if (value === undefined || value === null) return { ok: false, code: 'IDEMPOTENCY_KEY_REQUIRED' };
  const candidates = Array.isArray(value) ? value : [value];
  for (const candidate of candidates) {
    const text = String(candidate === undefined || candidate === null ? '' : candidate).trim();
    if (!text) continue;
    if (!IDEMPOTENCY_KEY_PATTERN.test(text)) return { ok: false, code: 'IDEMPOTENCY_INVALID' };
    return { ok: true, value: text };
  }
  return { ok: false, code: 'IDEMPOTENCY_KEY_REQUIRED' };
}

/** First present key wins: header, then the body fields a caller may use. */
export function readKey(headerValue, body, bodyFields) {
  // An invalid header is a caller bug, not a reason to fall back to the body:
  // two different keys for one request must never be guessed between.
  if (headerValue !== undefined && headerValue !== null && String(headerValue).trim() !== '') {
    return normalizeKey(headerValue);
  }
  const fields = Array.isArray(bodyFields) ? bodyFields : ['idempotency_key', 'operation_key'];
  const source = body && typeof body === 'object' ? body : {};
  for (const field of fields) {
    const fromBody = normalizeKey(source[field]);
    if (fromBody.ok) return fromBody;
  }
  return { ok: false, code: 'IDEMPOTENCY_KEY_REQUIRED' };
}

/** Stable JSON: object keys sorted, so {a,b} and {b,a} fingerprint the same. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value).sort().map(function (key) {
    return JSON.stringify(key) + ':' + canonicalJson(value[key]);
  }).join(',') + '}';
}

const encoder = new TextEncoder();

export async function fingerprintRequest(parts, subtle) {
  const input = parts || {};
  const body = canonicalJson(input.body === undefined ? null : input.body);
  const text = String(input.method || 'POST').toUpperCase() + '\n' + String(input.path || '') + '\n' + body;
  const cryptoImpl = subtle || (globalThis.crypto && globalThis.crypto.subtle);
  if (!cryptoImpl) {
    // Node < 19 without globalThis.crypto: a hash is a guard, not a secret.
    const { createHash } = await import('node:crypto');
    return createHash('sha256').update(text).digest('hex');
  }
  const digest = await cryptoImpl.digest('SHA-256', encoder.encode(text));
  return [...new Uint8Array(digest)].map(function (byte) { return byte.toString(16).padStart(2, '0'); }).join('');
}

function isLive(record, nowMs) {
  if (!record || record.state !== 'completed') return false;
  if (!record.expires_at) return true;
  const expires = new Date(record.expires_at).getTime();
  return Number.isFinite(expires) ? expires > nowMs : true;
}

/**
 * What to do with a claimed record.
 * @returns {{action:'proceed'}|{action:'replay',status:number,body:any}|{action:'conflict',code:string}|{action:'in_progress',code:string}}
 */
export function replayDecision(record, fingerprint, nowMs) {
  const at = Number.isFinite(nowMs) ? nowMs : Date.now();
  if (!record) return { action: 'proceed' };
  if (record.fingerprint && fingerprint && record.fingerprint !== fingerprint) {
    return { action: 'conflict', code: 'IDEMPOTENCY_KEY_REUSED' };
  }
  if (record.state === 'in_progress') {
    if (record.expires_at && new Date(record.expires_at).getTime() <= at) return { action: 'proceed' };
    return { action: 'in_progress', code: 'IDEMPOTENCY_IN_PROGRESS' };
  }
  if (isLive(record, at)) {
    return {
      action: 'replay',
      status: Number.isFinite(Number(record.status_code)) ? Number(record.status_code) : 200,
      body: record.response_body === undefined ? null : record.response_body
    };
  }
  // failed, or completed and expired: the caller may try again under the same key.
  return { action: 'proceed' };
}

export function isReplayable(status) {
  return Number(status) >= 200 && Number(status) < 300;
}
