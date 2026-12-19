import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
// Resolve dependencies from the caller's package root so the harness runs both in
// the root test job (express in root node_modules) and in the platform-only CI job.
const requireFromCwd = createRequire(path.join(process.cwd(), 'package.json'));
const express = requireFromCwd('express');
const cookieParser = requireFromCwd('cookie-parser');
import { createOperatorRouter } from '../platform/lib/operator/operator-router.mjs';
import { createFakeSupabase } from './helpers/fake-supabase.mjs';

const ORIGIN = 'https://admin.example';
const PASSWORDS = { 'admin@korual.test': 'admin-pass', 'manager@korual.test': 'manager-pass', 'guest@korual.test': 'guest-pass' };

function seedUsers() {
  return {
    'admin@korual.test': { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true },
    'manager@korual.test': { id: 'u-manager', email: 'manager@korual.test', display_name: '매니저', role: 'MANAGER', active: true },
    'guest@korual.test': { id: 'u-guest', email: 'guest@korual.test', display_name: '게스트', role: 'GUEST', active: true }
  };
}

async function startApp(options = {}) {
  const db = options.db || createFakeSupabase();
  const users = options.users || seedUsers();
  const env = Object.assign({
    NODE_ENV: 'test',
    KORUAL_OPERATOR_BFF_ENABLED: 'true',
    ALLOWED_ORIGINS: ORIGIN
  }, options.env || {});
  const calls = [];
  const state = { now: 1_791_534_000_000 };
  const gateway = options.gateway || (async (action, payload) => {
    calls.push({ action, payload });
    return { status: 200, body: { ok: true, records: [{ SKU: 'P-1', 고객연락처: '010-1234-5678' }], id: payload && payload.id }, latencyMs: 5 };
  });

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use('/operator/api', createOperatorRouter({
    db,
    env,
    now: () => state.now,
    gateway,
    limits: Object.assign({ ip: { windowMs: 60_000, max: 10_000 }, operator: { windowMs: 60_000, max: 1_000 } }, options.limits || {}),
    authenticate: async ({ username, password }) => {
      const user = users[String(username).toLowerCase()];
      if (!user) return { ok: false, status: 401, code: 'INVALID_CREDENTIALS' };
      if (!user.active) return { ok: false, status: 403, code: 'INACTIVE_USER' };
      if (PASSWORDS[user.email] !== password) return { ok: false, status: 401, code: 'INVALID_CREDENTIALS', extra: { fail_count: 1 } };
      return { ok: true, profile: user };
    },
    getProfileById: async (id) => Object.values(users).find((user) => user.id === id) || null,
    log: { error() {} }
  }));

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    db,
    users,
    calls,
    state,

    async request(path, { method = 'GET', headers = {}, body, cookie, csrf } = {}) {
      const requestHeaders = Object.assign({ 'x-korual-operator': '1', origin: ORIGIN }, headers);
      if (body !== undefined && !requestHeaders['content-type']) requestHeaders['content-type'] = 'application/json';
      if (cookie) requestHeaders.cookie = cookie;
      if (csrf) requestHeaders['x-korual-csrf'] = csrf;
      const response = await fetch(base + path, {
        method,
        headers: requestHeaders,
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const text = await response.text();
      let parsed;
      try { parsed = JSON.parse(text); } catch (error) { parsed = text; }
      return { status: response.status, body: parsed, headers: response.headers, setCookies: response.headers.getSetCookie ? response.headers.getSetCookie() : [] };
    },

    async login(email, password = PASSWORDS[email], extra = {}) {
      const response = await this.request('/operator/api/session', { method: 'POST', body: { username: email, password }, ...extra });
      const jar = {};
      for (const header of response.setCookies) {
        const [pair] = header.split(';');
        const [name, value] = pair.split('=');
        jar[name] = value;
      }
      return { response, cookie: Object.entries(jar).map(([name, value]) => `${name}=${value}`).join('; '), jar };
    },

    close() {
      return new Promise((resolve) => server.close(resolve));
    }
  };
}

test('anonymous automation calls are rejected before any upstream call', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  for (const [method, path] of [
    ['GET', '/operator/api/capabilities'],
    ['GET', '/operator/api/records/products'],
    ['POST', '/operator/api/automation/listRecords'],
    ['POST', '/operator/api/automation/deleteRecord']
  ]) {
    const response = await app.request(path, { method, body: method === 'POST' ? { payload: { entity: 'products' } } : undefined });
    assert.equal(response.status, 401, `${method} ${path}`);
    assert.equal(response.body.error, 'UNAUTHENTICATED');
  }
  assert.equal(app.calls.length, 0);
  assert.equal(app.db.rows('operator_audit_log').length, 0);
  assert.equal(app.db.rows('operator_sessions').length, 0);
});

test('login requires the operator header and an allowed origin', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const noHeader = await app.request('/operator/api/session', {
    method: 'POST', body: { username: 'admin@korual.test', password: 'admin-pass' }, headers: { 'x-korual-operator': 'off' }
  });
  assert.equal(noHeader.status, 403);
  assert.equal(noHeader.body.error, 'OPERATOR_HEADER_REQUIRED');

  const badOrigin = await app.request('/operator/api/session', {
    method: 'POST', body: { username: 'admin@korual.test', password: 'admin-pass' }, headers: { origin: 'https://evil.example' }
  });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.body.error, 'ORIGIN_NOT_ALLOWED');

  const formPost = await app.request('/operator/api/session', {
    method: 'POST', body: { username: 'admin@korual.test', password: 'admin-pass' }, headers: { 'content-type': 'text/plain' }
  });
  assert.equal(formPost.status, 415);
});

test('a valid login issues an HttpOnly session cookie and a CSRF cookie, never a token in JSON', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { response, jar } = await app.login('admin@korual.test');
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.user.role, 'ADMIN');
  assert.deepEqual(response.body.user.capabilities, ['summary', 'listRecords', 'createRecord', 'updateRecord', 'deleteRecord', 'syncProducts', 'syncOrders', 'syncShipping', 'dailyReport']);
  // The console gates the ADMIN-only sales form on the entity list, so the login
  // answer has to carry the same object GET /session returns (2026-12-15).
  assert.deepEqual(response.body.capabilities.entities.orders, ['read', 'write', 'delete']);
  assert.equal(response.body.capabilities.role, 'ADMIN');
  assert.ok(jar.korual_op_dev);
  assert.ok(jar.korual_csrf_dev);

  const sessionCookie = response.setCookies.find((value) => value.startsWith('korual_op_dev='));
  assert.match(sessionCookie, /HttpOnly/i);
  assert.match(sessionCookie, /SameSite=Strict/i);
  const csrfCookie = response.setCookies.find((value) => value.startsWith('korual_csrf_dev='));
  assert.doesNotMatch(csrfCookie, /HttpOnly/i);
  assert.equal(JSON.stringify(response.body).includes(jar.korual_op_dev), false);

  const stored = app.db.rows('operator_sessions');
  assert.equal(stored.length, 1);
  assert.equal(stored[0].user_id, 'u-admin');
  assert.equal(stored[0].role, 'ADMIN');
});

test('a wrong password and an unknown account fail without creating a session', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const wrong = await app.login('admin@korual.test', 'nope');
  assert.equal(wrong.response.status, 401);
  assert.equal(wrong.response.body.error, 'INVALID_CREDENTIALS');
  const unknown = await app.login('ghost@korual.test', 'x');
  assert.equal(unknown.response.status, 401);
  assert.equal(app.db.rows('operator_sessions').length, 0);
});

test('the session endpoint returns the caller role and capabilities', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie } = await app.login('guest@korual.test');
  const response = await app.request('/operator/api/session', { cookie });
  assert.equal(response.status, 200);
  assert.equal(response.body.user.role, 'GUEST');
  assert.deepEqual(response.body.capabilities.actions, ['summary', 'listRecords']);
  assert.deepEqual(response.body.capabilities.entities, { products: ['read'] });
});

test('ADMIN automation passes, is audited, and returns whitelisted data', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie, jar } = await app.login('admin@korual.test');
  const response = await app.request('/operator/api/automation/listRecords', {
    method: 'POST', cookie, csrf: jar.korual_csrf_dev, body: { payload: { entity: 'products' } }
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.deepEqual(app.calls, [{ action: 'listRecords', payload: { entity: 'products' } }]);

  const audit = app.db.rows('operator_audit_log');
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'listRecords');
  assert.equal(audit[0].outcome, 'allowed');
  assert.equal(audit[0].actor_user_id, 'u-admin');
  assert.equal(audit[0].actor_role, 'ADMIN');
  assert.equal(audit[0].status_code, 200);
});

test('MANAGER cannot delete and the refusal is audited with no side effect', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie, jar } = await app.login('manager@korual.test');
  const response = await app.request('/operator/api/automation/deleteRecord', {
    method: 'POST', cookie, csrf: jar.korual_csrf_dev, body: { payload: { entity: 'products', id: 'P-1' } }
  });
  assert.equal(response.status, 403);
  assert.equal(response.body.error, 'ACTION_FORBIDDEN');
  assert.equal(app.calls.length, 0);
  const audit = app.db.rows('operator_audit_log');
  assert.equal(audit.length, 1);
  assert.equal(audit[0].outcome, 'denied');
  assert.equal(audit[0].status_code, 403);
});

test('GUEST cannot write, read orders or sync; MANAGER cannot sync orders', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const guest = await app.login('guest@korual.test');
  const guestWrite = await app.request('/operator/api/automation/createRecord', {
    method: 'POST', cookie: guest.cookie, csrf: guest.jar.korual_csrf_dev, body: { payload: { entity: 'products', record: { SKU: 'P-9' } } }
  });
  assert.equal(guestWrite.status, 403);
  const guestOrders = await app.request('/operator/api/automation/listRecords', {
    method: 'POST', cookie: guest.cookie, csrf: guest.jar.korual_csrf_dev, body: { payload: { entity: 'orders' } }
  });
  assert.equal(guestOrders.status, 403);
  assert.equal(guestOrders.body.error, 'ENTITY_FORBIDDEN');

  const manager = await app.login('manager@korual.test');
  const managerSync = await app.request('/operator/api/automation/syncOrders', {
    method: 'POST', cookie: manager.cookie, csrf: manager.jar.korual_csrf_dev, body: { payload: {} }
  });
  assert.equal(managerSync.status, 403);
  assert.equal(app.calls.length, 0);
});

test('CSRF, content type and payload size are enforced', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie, jar } = await app.login('admin@korual.test');

  const noCsrf = await app.request('/operator/api/automation/listRecords', {
    method: 'POST', cookie, body: { payload: { entity: 'products' } }
  });
  assert.equal(noCsrf.status, 403);
  assert.equal(noCsrf.body.error, 'CSRF_INVALID');

  const wrongCsrf = await app.request('/operator/api/automation/listRecords', {
    method: 'POST', cookie, csrf: 'not-the-token', body: { payload: { entity: 'products' } }
  });
  assert.equal(wrongCsrf.status, 403);
  assert.equal(wrongCsrf.body.error, 'CSRF_INVALID');

  const tooLarge = await app.request('/operator/api/automation/createRecord', {
    method: 'POST', cookie, csrf: jar.korual_csrf_dev,
    body: { payload: { entity: 'products', record: { SKU: 'P-1', 상품명: 'x'.repeat(70 * 1024) } } }
  });
  assert.equal(tooLarge.status, 413);

  const missingEntity = await app.request('/operator/api/automation/listRecords', {
    method: 'POST', cookie, csrf: jar.korual_csrf_dev, body: { payload: { entity: 'payments' } }
  });
  assert.equal(missingEntity.status, 400);
  assert.equal(missingEntity.body.error, 'ENTITY_UNKNOWN');
  assert.equal(app.calls.length, 0);
});

test('GET records is a read-only alias of listRecords and needs no CSRF header', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie } = await app.login('admin@korual.test');
  const response = await app.request('/operator/api/records/products', { cookie });
  assert.equal(response.status, 200);
  assert.equal(response.body.records.length, 1);
  assert.deepEqual(app.calls[0], { action: 'listRecords', payload: { entity: 'products' } });
});

test('logout revokes the session server-side; the old cookie stops working', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie, jar } = await app.login('admin@korual.test');
  const logout = await app.request('/operator/api/session', { method: 'DELETE', cookie, csrf: jar.korual_csrf_dev });
  assert.equal(logout.status, 200);
  const reused = await app.request('/operator/api/capabilities', { cookie });
  assert.equal(reused.status, 401);
  assert.equal(reused.body.error, 'SESSION_REVOKED');
  assert.equal(app.db.rows('operator_sessions')[0].revoked_reason, 'logout');
});

test('an idle-expired session is rejected and revoked', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie } = await app.login('admin@korual.test');
  app.state.now += 31 * 60 * 1000;
  const response = await app.request('/operator/api/capabilities', { cookie });
  assert.equal(response.status, 401);
  assert.equal(response.body.error, 'SESSION_EXPIRED');
  assert.equal(app.db.rows('operator_sessions')[0].revoked_reason, 'expired');
});

test('deactivating an operator invalidates the live session at the next request', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie } = await app.login('admin@korual.test');
  app.users['admin@korual.test'].active = false;
  const response = await app.request('/operator/api/capabilities', { cookie });
  assert.equal(response.status, 403);
  assert.equal(response.body.error, 'ACCOUNT_INACTIVE');
  assert.equal(app.db.rows('operator_sessions')[0].revoked_reason, 'account_inactive');
});

test('the BFF stays closed until the feature flag is set', async (t) => {
  const app = await startApp({ env: { KORUAL_OPERATOR_BFF_ENABLED: 'false' } });
  t.after(() => app.close());
  const response = await app.request('/operator/api/capabilities');
  assert.equal(response.status, 503);
  assert.equal(response.body.error, 'BFF_DISABLED');
  const login = await app.login('admin@korual.test');
  assert.equal(login.response.status, 503);
});

test('rate limits answer 429 with Retry-After', async (t) => {
  const app = await startApp({ limits: { operator: { windowMs: 60_000, max: 1 } } });
  t.after(() => app.close());
  const { cookie } = await app.login('admin@korual.test');
  const first = await app.request('/operator/api/capabilities', { cookie });
  assert.equal(first.status, 200);
  const second = await app.request('/operator/api/capabilities', { cookie });
  assert.equal(second.status, 429);
  assert.equal(second.body.error, 'RATE_LIMITED');
  assert.ok(Number(second.headers.get('retry-after')) >= 0);
});

test('a missing upstream token and upstream 401/5xx are contained', async (t) => {
  let mode = 'missing-token';
  const app = await startApp({
    gateway: async () => {
      if (mode === 'missing-token') {
        const error = new Error('INTERNAL_AUTH_NOT_CONFIGURED');
        error.code = 'INTERNAL_AUTH_NOT_CONFIGURED';
        throw error;
      }
      if (mode === 'unauthorized') return { status: 401, body: { ok: false }, latencyMs: 1 };
      return { status: 503, body: { ok: false, error: 'UPSTREAM' }, latencyMs: 1 };
    }
  });
  t.after(() => app.close());
  const { cookie, jar } = await app.login('admin@korual.test');
  const call = () => app.request('/operator/api/automation/summary', { method: 'POST', cookie, csrf: jar.korual_csrf_dev, body: { payload: {} } });

  const missing = await call();
  assert.equal(missing.status, 503);
  assert.equal(missing.body.error, 'INTERNAL_AUTH_NOT_CONFIGURED');

  mode = 'unauthorized';
  const unauthorized = await call();
  assert.equal(unauthorized.status, 502);
  assert.equal(unauthorized.body.error, 'GATEWAY_UNAUTHORIZED');

  mode = 'failing';
  const failing = await call();
  assert.equal(failing.status, 502);

  const audit = app.db.rows('operator_audit_log');
  assert.equal(audit.filter((row) => row.outcome === 'upstream_error').length, 2);
});

test('the internal token and upstream body internals never reach the response', async (t) => {
  const token = 'internal-token-'.padEnd(48, 'x');
  const app = await startApp({
    gateway: async () => ({ status: 200, body: { ok: true, records: [], internal: token, spreadsheetId: '1-XY' }, latencyMs: 1 })
  });
  t.after(() => app.close());
  const { cookie, jar } = await app.login('admin@korual.test');
  const response = await app.request('/operator/api/automation/listRecords', {
    method: 'POST', cookie, csrf: jar.korual_csrf_dev, body: { payload: { entity: 'products' } }
  });
  assert.equal(response.status, 200);
  assert.equal(JSON.stringify(response.body).includes(token), false);
  assert.equal(JSON.stringify(response.body).includes('spreadsheetId'), false);
});
