import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cookieName, csrfCookieName, cookieOptions, csrfCookieOptions, createSession, loadSession,
  revokeSession, revokeAllForUser, touchSession, csrfMatches, hashToken, sameToken, IDLE_MS, ABSOLUTE_MS
} from '../platform/lib/operator/operator-session.mjs';
import { createFakeSupabase } from './helpers/fake-supabase.mjs';

const NOW = 1_791_534_000_000;

function newDb() {
  return createFakeSupabase();
}

test('issued cookies differ between production and development', () => {
  assert.equal(cookieName({ NODE_ENV: 'production' }), '__Host-korual_op');
  assert.equal(cookieName({ NODE_ENV: 'development' }), 'korual_op_dev');
  assert.equal(csrfCookieName({ NODE_ENV: 'production' }), '__Host-korual_csrf');
  assert.equal(csrfCookieName({ NODE_ENV: 'development' }), 'korual_csrf_dev');
  const prod = cookieOptions(600, { NODE_ENV: 'production' });
  assert.equal(prod.secure, true);
  assert.equal(prod.httpOnly, true);
  assert.equal(prod.sameSite, 'strict');
  assert.equal(prod.path, '/');
  assert.equal(prod.maxAge, 600 * 1000);
  assert.equal(cookieOptions(600, { NODE_ENV: 'development' }).secure, false);
  assert.equal(csrfCookieOptions(600, { NODE_ENV: 'production' }).httpOnly, false);
});

test('a session stores only hashes of the token and the CSRF secret', async () => {
  const db = newDb();
  const issued = await createSession(db, { userId: 'user-1', role: 'ADMIN', now: NOW, ip: '10.0.0.1' });
  const [row] = db.rows('operator_sessions');
  assert.ok(issued.token.length >= 40);
  assert.equal(row.token_hash, hashToken(issued.token));
  assert.equal(row.csrf_hash, hashToken(issued.csrf));
  assert.equal(JSON.stringify(db.rows('operator_sessions')).includes(issued.token), false);
  assert.equal(JSON.stringify(db.rows('operator_sessions')).includes(issued.csrf), false);
  assert.equal(row.idle_expires_at, new Date(NOW + IDLE_MS).toISOString());
  assert.equal(row.absolute_expires_at, new Date(NOW + ABSOLUTE_MS).toISOString());

  const loaded = await loadSession(db, issued.token, NOW + 1000);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.session.user_id, 'user-1');
  assert.equal(csrfMatches(loaded.session, issued.csrf), true);
  assert.equal(csrfMatches(loaded.session, 'wrong'), false);
});

test('unknown, revoked and expired sessions are rejected with distinct codes', async () => {
  const db = newDb();
  assert.deepEqual(await loadSession(db, null, NOW), { ok: false, code: 'UNAUTHENTICATED' });
  assert.deepEqual(await loadSession(db, 'never-issued', NOW), { ok: false, code: 'SESSION_EXPIRED' });

  const issued = await createSession(db, { userId: 'user-1', role: 'ADMIN', now: NOW });
  await revokeSession(db, issued.sessionRowId, 'logout', NOW + 10);
  assert.deepEqual(await loadSession(db, issued.token, NOW + 20), { ok: false, code: 'SESSION_REVOKED' });

  const second = await createSession(db, { userId: 'user-2', role: 'ADMIN', now: NOW });
  const idleExpired = await loadSession(db, second.token, NOW + IDLE_MS + 1);
  assert.deepEqual(idleExpired, { ok: false, code: 'SESSION_EXPIRED' });
  const stored = db.rows('operator_sessions').find((row) => row.id === second.sessionRowId);
  assert.equal(stored.revoked_reason, 'expired');

  const third = await createSession(db, { userId: 'user-3', role: 'ADMIN', now: NOW });
  const absoluteExpired = await loadSession(db, third.token, NOW + ABSOLUTE_MS + 1);
  assert.deepEqual(absoluteExpired, { ok: false, code: 'SESSION_EXPIRED' });
});

test('the idle window slides at most once per minute and never past the absolute limit', async () => {
  const db = newDb();
  const issued = await createSession(db, { userId: 'user-1', role: 'ADMIN', now: NOW });
  const loaded = await loadSession(db, issued.token, NOW + 10_000);
  await touchSession(db, loaded.session, NOW + 10_000);
  const untouched = db.rows('operator_sessions')[0];
  assert.equal(untouched.last_seen_at, new Date(NOW).toISOString());

  await touchSession(db, loaded.session, NOW + 70_000);
  const touched = db.rows('operator_sessions')[0];
  assert.equal(touched.last_seen_at, new Date(NOW + 70_000).toISOString());
  assert.equal(touched.idle_expires_at, new Date(NOW + 70_000 + IDLE_MS).toISOString());

  const absoluteSession = { id: issued.sessionRowId, last_seen_at: new Date(0).toISOString(), absolute_expires_at: new Date(NOW + ABSOLUTE_MS).toISOString() };
  await touchSession(db, absoluteSession, NOW + ABSOLUTE_MS - 1000);
  const clamped = db.rows('operator_sessions')[0];
  assert.equal(clamped.idle_expires_at, new Date(NOW + ABSOLUTE_MS).toISOString());
});

test('the oldest session is revoked when the per-user cap is exceeded', async () => {
  const db = newDb();
  const issued = [];
  for (let index = 0; index < 6; index += 1) {
    issued.push(await createSession(db, { userId: 'user-1', role: 'ADMIN', now: NOW + index * 1000 }));
  }
  const rows = db.rows('operator_sessions');
  assert.equal(rows.length, 6);
  assert.equal(rows.filter((row) => row.revoked_at).length, 1);
  assert.equal(rows[0].revoked_reason, 'session_cap');
  assert.deepEqual(await loadSession(db, issued[0].token, NOW + 10_000), { ok: false, code: 'SESSION_REVOKED' });
  assert.equal((await loadSession(db, issued[5].token, NOW + 10_000)).ok, true);
});

test('revoking every session for a user keeps only the named one', async () => {
  const db = newDb();
  const first = await createSession(db, { userId: 'user-1', role: 'ADMIN', now: NOW });
  const second = await createSession(db, { userId: 'user-1', role: 'ADMIN', now: NOW + 1000 });
  await revokeAllForUser(db, 'user-1', 'admin_revoke', second.sessionRowId, NOW + 2000);
  assert.deepEqual(await loadSession(db, first.token, NOW + 3000), { ok: false, code: 'SESSION_REVOKED' });
  assert.equal((await loadSession(db, second.token, NOW + 3000)).ok, true);
});

test('constant-time comparison helpers reject empty and different values', () => {
  assert.equal(sameToken('abc', 'abc'), true);
  assert.equal(sameToken('abc', 'abd'), false);
  assert.equal(sameToken('', ''), false);
  assert.equal(sameToken('abc', 'abcd'), false);
  assert.equal(csrfMatches(null, 'x'), false);
});
