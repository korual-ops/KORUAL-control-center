import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createFakeSupabase } from './helpers/fake-supabase.mjs';

// The adapter lives in platform/lib/operator/ so nothing but real functions sits
// in `api/` (a Hobby deployment may hold at most 12 functions).
const { createOperatorApp, createHandler } = await import('../platform/lib/operator/serverless.mjs');

const ORIGIN = 'https://admin.example';

function seedProfile() {
  return { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true };
}

function fakeService(overrides = {}) {
  const profile = seedProfile();
  return Object.assign({
    configured: true,
    missing: [],
    db: createFakeSupabase(),
    authenticate: async ({ username, password }) => (
      username === profile.email && password === 'admin-pass'
        ? { ok: true, profile }
        : { ok: false, status: 401, code: 'INVALID_CREDENTIALS' }
    ),
    getProfileById: async (id) => (id === profile.id ? profile : null),
    getProfileByIdentifier: async () => profile,
    auditLogin: async () => {}
  }, overrides);
}

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

function request(base, path, options = {}) {
  const headers = Object.assign({ 'x-korual-operator': '1', origin: ORIGIN }, options.headers || {});
  if (options.body !== undefined && !headers['content-type']) headers['content-type'] = 'application/json';
  return fetch(base + path, {
    method: options.method || 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
}

test('the serverless handler answers the documented /operator/api prefix', async () => {
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: ORIGIN };
  const { app } = createOperatorApp({ service: fakeService(), env });
  const app2 = await listen(app);
  try {
    const response = await request(app2.base, '/operator/api/capabilities');
    assert.equal(response.status, 401, 'no session cookie yet');
    assert.equal((await response.json()).error, 'UNAUTHENTICATED');
    const alias = await request(app2.base, '/api/operator/capabilities');
    assert.equal(alias.status, 401, 'the rewritten path reaches the same router');
  } finally {
    await app2.close();
  }
});

test('login, session read and logout work through the serverless adapter', async () => {
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: ORIGIN };
  const service = fakeService();
  const { app } = createOperatorApp({ service, env });
  const server = await listen(app);
  try {
    const login = await request(server.base, '/operator/api/session', {
      method: 'POST',
      body: { username: 'admin@korual.test', password: 'admin-pass' }
    });
    assert.equal(login.status, 200);
    const body = await login.json();
    assert.equal(body.ok, true);
    assert.equal(body.user.role, 'ADMIN');
    const cookies = login.headers.getSetCookie();
    assert.ok(cookies.some((cookie) => cookie.startsWith('korual_op_dev=')), 'session cookie is set');
    assert.ok(cookies.some((cookie) => cookie.startsWith('korual_csrf_dev=')), 'csrf cookie is set');
    assert.equal(service.db.rows('operator_sessions').length, 1, 'session row is written through the shared store');
    const cookieHeader = cookies.map((cookie) => cookie.split(';')[0]).join('; ');

    const session = await request(server.base, '/operator/api/session', { headers: { cookie: cookieHeader } });
    assert.equal(session.status, 200);
    assert.equal((await session.json()).user.id, 'u-admin');

    const logout = await request(server.base, '/operator/api/session', {
      method: 'DELETE',
      headers: { cookie: cookieHeader, 'x-korual-csrf': body.csrf_token }
    });
    assert.equal(logout.status, 200);
    const after = await request(server.base, '/operator/api/session', { headers: { cookie: cookieHeader } });
    assert.equal(after.status, 401, 'the revoked session is refused');
  } finally {
    await server.close();
  }
});

test('the feature flag switches the serverless endpoint off', async () => {
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'false', ALLOWED_ORIGINS: ORIGIN };
  const { app } = createOperatorApp({ service: fakeService(), env });
  const server = await listen(app);
  try {
    const response = await request(server.base, '/operator/api/capabilities');
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, 'BFF_DISABLED');
  } finally {
    await server.close();
  }
});

test('a deployment without Supabase refuses before routing', async () => {
  const handler = createHandler({
    service: fakeService({ configured: false, missing: ['SUPABASE'], db: null })
  });
  const server = await listen(handler);
  try {
    const response = await request(server.base, '/operator/api/capabilities');
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.error, 'SERVICE_NOT_CONFIGURED');
    assert.deepEqual(body.missing, ['SUPABASE']);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  } finally {
    await server.close();
  }
});

test('an unknown path under the prefix answers JSON 404, never HTML', async () => {
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: ORIGIN };
  const { app } = createOperatorApp({ service: fakeService(), env });
  const server = await listen(app);
  try {
    // Without a session the router refuses at the session step, exactly as it
    // does on Express; either way the answer is JSON, never index.html.
    const anonymous = await request(server.base, '/operator/api/nope');
    assert.equal(anonymous.status, 401);
    assert.match(anonymous.headers.get('content-type') || '', /application\/json/);

    const login = await request(server.base, '/operator/api/session', {
      method: 'POST',
      body: { username: 'admin@korual.test', password: 'admin-pass' }
    });
    const cookie = login.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');
    const notFound = await request(server.base, '/operator/api/nope', { headers: { cookie } });
    assert.equal(notFound.status, 404);
    assert.match(notFound.headers.get('content-type') || '', /application\/json/);
    assert.equal((await notFound.json()).error, 'NOT_FOUND');
  } finally {
    await server.close();
  }
});

test('malformed JSON and oversized payloads answer JSON errors with no-store, never HTML', async () => {
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: ORIGIN };
  const { app } = createOperatorApp({ service: fakeService(), env });
  const server = await listen(app);
  try {
    const badJson = await fetch(server.base + '/operator/api/session', {
      method: 'POST',
      headers: { 'x-korual-operator': '1', origin: ORIGIN, 'content-type': 'application/json' },
      body: '{"username":'
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.headers.get('cache-control'), 'no-store');
    assert.match(badJson.headers.get('content-type') || '', /application\/json/);
    assert.equal((await badJson.json()).error, 'INVALID_JSON');

    const over64k = await fetch(server.base + '/operator/api/orders', {
      method: 'POST',
      headers: { 'x-korual-operator': '1', origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ pad: 'a'.repeat(70 * 1024) })
    });
    assert.equal(over64k.status, 413);
    assert.equal(over64k.headers.get('cache-control'), 'no-store');
    assert.match(over64k.headers.get('content-type') || '', /application\/json/);
    assert.equal((await over64k.json()).error, 'PAYLOAD_TOO_LARGE');

    const over8kSession = await fetch(server.base + '/operator/api/session', {
      method: 'POST',
      headers: { 'x-korual-operator': '1', origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'a'.repeat(9 * 1024), password: 'x' })
    });
    assert.equal(over8kSession.status, 413);
    assert.match(over8kSession.headers.get('content-type') || '', /application\/json/);
    assert.equal((await over8kSession.json()).error, 'PAYLOAD_TOO_LARGE');
  } finally {
    await server.close();
  }
});

test('a pre-drained request stream (Vercel malformed JSON runtime behavior) answers 400 INVALID_JSON', async () => {
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: ORIGIN };
  const { app } = createOperatorApp({ service: fakeService(), env });
  const server = await listen((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => app(req, res));
  });
  try {
    const drainedBad = await fetch(server.base + '/operator/api/session', {
      method: 'POST',
      headers: { 'x-korual-operator': '1', origin: ORIGIN, 'content-type': 'application/json' },
      body: '{bad'
    });
    assert.equal(drainedBad.status, 400);
    assert.equal(drainedBad.headers.get('cache-control'), 'no-store');
    assert.match(drainedBad.headers.get('content-type') || '', /application\/json/);
    assert.equal((await drainedBad.json()).error, 'INVALID_JSON');
  } finally {
    await server.close();
  }
});

test('a Vercel lazy req.body getter that throws ApiError on malformed JSON answers 400 INVALID_JSON', async () => {
  // Live behaviour after PR #71 (2026-12-18): @vercel/node reads the body and
  // defines `req.body` as a getter; malformed JSON throws its ApiError out of
  // it. The class is exactly `class ApiError extends Error { constructor(s, m)
  // { super(m); this.statusCode = s; } }` — `name` stays 'Error', no `type`,
  // no `status`, not a SyntaxError. body-parser touches the getter and the
  // throw lands in the error handler, which answered 500 before this.
  class VercelApiError extends Error {
    constructor(statusCode, message) {
      super(message);
      this.statusCode = statusCode;
    }
  }
  assert.equal(new VercelApiError(400, 'Invalid JSON').name, 'Error', 'the real class does not set a name');
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: ORIGIN };
  const { app } = createOperatorApp({ service: fakeService(), env });
  const server = await listen((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      Object.defineProperty(req, 'body', {
        configurable: true,
        enumerable: true,
        get() {
          let parsed;
          try {
            parsed = raw ? JSON.parse(raw) : {};
          } catch (error) {
            throw new VercelApiError(400, 'Invalid JSON');
          }
          Object.defineProperty(req, 'body', { configurable: true, writable: true, value: parsed });
          return parsed;
        },
        set(value) { Object.defineProperty(req, 'body', { configurable: true, writable: true, value }); }
      });
      app(req, res);
    });
  });
  try {
    const bad = await fetch(server.base + '/operator/api/session', {
      method: 'POST',
      headers: { 'x-korual-operator': '1', origin: ORIGIN, 'content-type': 'application/json' },
      body: '{bad'
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.headers.get('cache-control'), 'no-store');
    assert.match(bad.headers.get('content-type') || '', /application\/json/);
    assert.equal((await bad.json()).error, 'INVALID_JSON');

  } finally {
    await server.close();
  }
});
