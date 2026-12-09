/* KORUAL operator audit trail.
 * Denied and failed attempts are recorded too: an audit that only keeps
 * successes cannot answer "who tried to delete this".
 * Raw payloads are never stored; only a canonical hash and changed keys.
 */

import { createHash } from 'node:crypto';

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(function (key) {
    return JSON.stringify(key) + ':' + canonicalJson(value[key]);
  }).join(',') + '}';
}

export function payloadHash(payload) {
  return createHash('sha256').update(canonicalJson(payload === undefined ? null : payload)).digest('hex');
}

export function newRequestId() {
  return createHash('sha256')
    .update(String(Date.now()) + ':' + String(Math.random()))
    .digest('hex')
    .slice(0, 24);
}

/**
 * Build the audit row. `outcome` is allowed | denied | invalid | upstream_error.
 */
export function buildEntry(input) {
  const source = input || {};
  return {
    request_id: source.requestId || newRequestId(),
    actor_user_id: source.actorUserId || null,
    actor_role: source.actorRole || null,
    session_hash: source.sessionRowId ? createHash('sha256').update(String(source.sessionRowId)).digest('hex') : null,
    action: String(source.action || 'unknown').slice(0, 80),
    entity: source.entity ? String(source.entity).slice(0, 40) : null,
    record_id: source.recordId ? String(source.recordId).slice(0, 120) : null,
    outcome: String(source.outcome || 'allowed'),
    status_code: Number.isFinite(source.statusCode) ? source.statusCode : null,
    payload_hash: source.payload === undefined ? null : payloadHash(source.payload),
    changed_keys: Array.isArray(source.changedKeys) ? source.changedKeys.map(String).slice(0, 40) : [],
    ip: source.ip || null,
    user_agent: source.userAgent ? String(source.userAgent).slice(0, 300) : null,
    latency_ms: Number.isFinite(source.latencyMs) ? source.latencyMs : null,
    upstream_status: Number.isFinite(source.upstreamStatus) ? source.upstreamStatus : null
  };
}

/** Best-effort write for reads and denials. */
export async function writeAudit(db, input) {
  const entry = buildEntry(input);
  let result;
  try {
    result = await db.from('operator_audit_log').insert(entry).select('id').single();
  } catch (error) {
    console.error('KORUAL operator audit write failed:', error && error.message ? error.message : 'unknown');
    return { ok: false, entry: entry };
  }
  if (result.error) {
    console.error('KORUAL operator audit write failed:', result.error.message || 'unknown');
    return { ok: false, entry: entry };
  }
  return { ok: true, id: result.data ? result.data.id : null, entry: entry };
}

/**
 * Fail-closed write for destructive actions: the upstream call must not happen
 * if the audit row cannot be stored.
 */
export async function requireAudit(db, input) {
  const written = await writeAudit(db, input);
  if (!written.ok) {
    const error = new Error('AUDIT_UNAVAILABLE');
    error.code = 'AUDIT_UNAVAILABLE';
    throw error;
  }
  return written;
}

export async function completeAudit(db, id, patch) {
  if (id === null || id === undefined) return;
  const update = {};
  if (patch && Number.isFinite(patch.statusCode)) update.status_code = patch.statusCode;
  if (patch && Number.isFinite(patch.upstreamStatus)) update.upstream_status = patch.upstreamStatus;
  if (patch && Number.isFinite(patch.latencyMs)) update.latency_ms = patch.latencyMs;
  if (patch && patch.outcome) update.outcome = String(patch.outcome);
  if (!Object.keys(update).length) return;
  try {
    await db.from('operator_audit_log').update(update).eq('id', id);
  } catch (error) {
    console.error('KORUAL operator audit completion failed:', error && error.message ? error.message : 'unknown');
  }
}
