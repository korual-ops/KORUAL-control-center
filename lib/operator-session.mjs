/* KORUAL operator sessions.
 * A signed JWT cannot be withdrawn, so the operator surface uses an opaque,
 * server-stored session instead. The cookie carries a 256-bit token; the DB
 * stores only its SHA-256 hash. Every request re-reads the row, so logout,
 * demotion and expiry take effect on the next request.
 *
 * The session row also stores a hash of a CSRF token. The CSRF token itself is
 * handed to the operator UI in a non-HttpOnly cookie (double submit), never in
 * a response body that a script could read from another origin.
 */

import { randomBytes, createHash } from 'node:crypto';

export const IDLE_MS = 30 * 60 * 1000;
export const ABSOLUTE_MS = 8 * 60 * 60 * 1000;
export const TOUCH_INTERVAL_MS = 60 * 1000;
export const MAX_ACTIVE_SESSIONS = 5;

function envOf(env) {
  return env || process.env;
}

export function isProduction(env) {
  return envOf(env).NODE_ENV === 'production';
}

export function cookieName(env) {
  return isProduction(env) ? '__Host-korual_op' : 'korual_op_dev';
}

export function csrfCookieName(env) {
  return isProduction(env) ? '__Host-korual_csrf' : 'korual_csrf_dev';
}

export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function newToken() {
  return randomBytes(32).toString('base64url');
}

export function cookieOptions(maxAgeSeconds, env) {
  return {
    httpOnly: true,
    secure: isProduction(env),
    sameSite: 'strict',
    path: '/',
    maxAge: Math.max(0, Number(maxAgeSeconds) || 0) * 1000
  };
}

export function clearCookieOptions(env) {
  const options = cookieOptions(0, env);
  delete options.maxAge;
  return options;
}

export function csrfCookieOptions(maxAgeSeconds, env) {
  return {
    httpOnly: false,
    secure: isProduction(env),
    sameSite: 'strict',
    path: '/',
    maxAge: Math.max(0, Number(maxAgeSeconds) || 0) * 1000
  };
}

/**
 * @param db Supabase client with service-role credentials (server only).
 */
export async function createSession(db, options) {
  const input = options || {};
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const token = newToken();
  const csrf = newToken();
  const row = {
    user_id: input.userId,
    token_hash: hashToken(token),
    csrf_hash: hashToken(csrf),
    role: String(input.role || ''),
    ip: input.ip || null,
    user_agent: input.userAgent || null,
    last_seen_at: new Date(now).toISOString(),
    idle_expires_at: new Date(now + IDLE_MS).toISOString(),
    absolute_expires_at: new Date(now + ABSOLUTE_MS).toISOString()
  };
  const result = await db.from('operator_sessions').insert(row).select('id').single();
  if (result.error) {
    const error = new Error('SESSION_STORE_FAILED');
    error.cause = result.error;
    throw error;
  }
  const sessionRowId = result.data.id;
  await enforceSessionCap(db, input.userId, sessionRowId, now);
  return {
    token: token,
    csrf: csrf,
    sessionRowId: sessionRowId,
    idleSeconds: Math.floor(IDLE_MS / 1000)
  };
}

async function enforceSessionCap(db, userId, keepRowId, now) {
  const active = await db.from('operator_sessions')
    .select('id,created_at')
    .eq('user_id', userId)
    .is('revoked_at', null)
    .gt('absolute_expires_at', new Date(now).toISOString())
    .order('created_at', { ascending: true })
    .limit(50);
  if (active.error || !Array.isArray(active.data)) return;
  const excess = active.data.length - MAX_ACTIVE_SESSIONS;
  if (excess <= 0) return;
  const revoke = active.data.slice(0, excess)
    .map(function (row) { return row.id; })
    .filter(function (id) { return id !== keepRowId; });
  if (!revoke.length) return;
  await db.from('operator_sessions')
    .update({ revoked_at: new Date(now).toISOString(), revoked_reason: 'session_cap' })
    .in('id', revoke);
}

/**
 * @returns {{ok: true, session: object} | {ok: false, code: string}}
 */
export async function loadSession(db, token, now) {
  const at = Number.isFinite(now) ? now : Date.now();
  if (!token) return { ok: false, code: 'UNAUTHENTICATED' };
  const result = await db.from('operator_sessions')
    .select('id,user_id,role,csrf_hash,last_seen_at,idle_expires_at,absolute_expires_at,revoked_at,ip,user_agent')
    .eq('token_hash', hashToken(token))
    .maybeSingle();
  if (result.error) return { ok: false, code: 'SESSION_LOOKUP_FAILED' };
  const row = result.data;
  if (!row) return { ok: false, code: 'SESSION_EXPIRED' };
  if (row.revoked_at) return { ok: false, code: 'SESSION_REVOKED' };
  if (Date.parse(row.absolute_expires_at) <= at || Date.parse(row.idle_expires_at) <= at) {
    await db.from('operator_sessions')
      .update({ revoked_at: new Date(at).toISOString(), revoked_reason: 'expired' })
      .eq('id', row.id);
    return { ok: false, code: 'SESSION_EXPIRED' };
  }
  return { ok: true, session: row };
}

/** Sliding idle window, written at most once per TOUCH_INTERVAL_MS. */
export async function touchSession(db, session, now) {
  const at = Number.isFinite(now) ? now : Date.now();
  const lastSeen = Date.parse(session.last_seen_at || 0);
  if (Number.isFinite(lastSeen) && at - lastSeen < TOUCH_INTERVAL_MS) return;
  const nextIdle = Math.min(at + IDLE_MS, Date.parse(session.absolute_expires_at));
  await db.from('operator_sessions')
    .update({ last_seen_at: new Date(at).toISOString(), idle_expires_at: new Date(nextIdle).toISOString() })
    .eq('id', session.id);
}

export async function revokeSession(db, sessionRowId, reason, now) {
  const at = Number.isFinite(now) ? now : Date.now();
  await db.from('operator_sessions')
    .update({ revoked_at: new Date(at).toISOString(), revoked_reason: String(reason || 'logout') })
    .eq('id', sessionRowId)
    .is('revoked_at', null);
}

export async function revokeAllForUser(db, userId, reason, exceptRowId, now) {
  const at = Number.isFinite(now) ? now : Date.now();
  let query = db.from('operator_sessions')
    .update({ revoked_at: new Date(at).toISOString(), revoked_reason: String(reason || 'revoked') })
    .eq('user_id', userId)
    .is('revoked_at', null);
  if (exceptRowId) query = query.neq('id', exceptRowId);
  await query;
}

export function sameToken(a, b) {
  const left = Buffer.from(String(a || ''), 'utf8');
  const right = Buffer.from(String(b || ''), 'utf8');
  if (!left.length || left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) diff |= left[index] ^ right[index];
  return diff === 0;
}

export function csrfMatches(session, provided) {
  if (!session || !session.csrf_hash || !provided) return false;
  return sameToken(session.csrf_hash, hashToken(provided));
}
