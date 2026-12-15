import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createFakeSupabase } from './helpers/fake-supabase.mjs';
import { createOperatorApp } from '../platform/lib/operator/serverless.mjs';

/* /cc (KORUAL CONTROL CENTER) → 운영자 BFF 로그인 (2026-12-15)
 *
 * The control center used to be an Apps Script client: `config.js` carried an
 * `/exec` address and `auth.js` kept an operator token in localStorage, which is
 * exactly what test/operator-bundle.test.js refuses. It now uses the same BFF as
 * the rest of the console: an httpOnly session cookie, a CSRF cookie for writes,
 * and nothing in browser storage.
 *
 * The other half of this file guards the Vercel routing: a non-Next project has
 * no catch-all routes, and while `api/operator/[...path].js` was the only entry
 * file every /api/operator/* call came back as index.html with HTTP 200.
 */

const CC = new URL('../platform/public/cc/', import.meta.url);
const read = (name) => readFile(new URL(name, CC), 'utf8');


test('the login page posts to the same-origin operator BFF and stores no token', async () => {
  const config = await read('config.js');
  assert.match(config, /apiBase:\s*'\/api\/operator'/);

  const auth = await read('auth.js');
  assert.match(auth, /cfg\.apiBase \+ "\/session"/);
  assert.match(auth, /method: "POST"/);
  assert.match(auth, /credentials: "include"/);
  assert.match(auth, /cfg\.operatorHeader/);
  assert.equal(auth.includes('localStorage'), false, 'auth.js keeps nothing in localStorage');
  assert.equal(auth.includes('sessionStorage'), false, 'auth.js keeps nothing in sessionStorage');
});

test('the dashboard asks the server for its session instead of trusting a stored token', async () => {
  const app = await read('app.js');
  assert.match(app, /request\("\/session"\)/);
  assert.match(app, /method: "DELETE"/);
  assert.match(app, /credentials: "include"/);
  assert.match(app, /x-korual-csrf/);
  assert.equal(app.includes('localStorage'), false, 'app.js keeps nothing in localStorage');
  assert.equal(app.includes('sessionStorage'), false, 'app.js keeps nothing in sessionStorage');
  // 값이 없는 KPI를 0으로 그리면 없는 매출이 있는 것처럼 보인다.
  assert.match(app, /var dash = "—"/);
});

test('the operator API is one static Vercel function, and the rewrite restores the route', async () => {
  const entryUrl = pathToFileURL(new URL('../platform/api/operator.js', import.meta.url).pathname).href;
  const entry = await import(entryUrl);
  assert.equal(typeof entry.default, 'function', 'the entry file exports a handler');
  assert.equal(entry.createOperatorApp, undefined, 'the adapter stays in lib/, out of api/');

  const cases = [
    ['/api/operator?route=session', '/api/operator/session'],
    ['/api/operator?route=b2b-quotes&status=REQUESTED&limit=20', '/api/operator/b2b-quotes?status=REQUESTED&limit=20'],
    ['/api/operator?route=records/orders', '/api/operator/records/orders'],
    ['/api/operator?route=', '/api/operator/'],
    // Vercel may hand the function the original path instead of the rewrite
    // destination; that call must come through untouched.
    ['/api/operator/session', '/api/operator/session']
  ];
  for (const [input, expected] of cases) {
    assert.equal(entry.restoreRoute({ url: input }), expected, input);
  }

  // Nothing under api/ may carry a bracket name: Vercel's catch-all form is
  // Next.js only and a dynamic file name did not resolve for this project.
  const apiEntries = await readdir(new URL('../platform/api/', import.meta.url), { recursive: true });
  assert.equal(apiEntries.some((entryName) => entryName.includes('[')), false, 'no dynamic file names under api/');
});

test('a rewritten operator call answers JSON, never the marketing page', async () => {
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: 'https://admin.example' };
  const server = await listen(createOperatorApp({ service: fakeService(), env }).app);
  try {
    const entryUrl = pathToFileURL(new URL('../platform/api/operator.js', import.meta.url).pathname).href;
    const entry = await import(entryUrl);
    const response = await fetch(server.base + '/api/operator/capabilities', {
      headers: { 'x-korual-operator': '1', origin: 'https://admin.example' }
    });
    // The router refuses before it routes: 401 JSON, not index.html.
    assert.equal(response.status, 401);
    assert.match(response.headers.get('content-type') || '', /application\/json/);
    assert.equal((await response.json()).error, 'UNAUTHENTICATED');
    assert.equal(typeof entry.default, 'function');
  } finally {
    await server.close();
  }
});

/* ---- the browser's actual calls, against the serverless adapter ---------- */

function seedProfile() {
  return { id: 'u-admin', email: 'korual@korual-platform.example.com', display_name: 'korual', role: 'ADMIN', active: true };
}

function fakeService(seed) {
  const profile = seedProfile();
  return {
    configured: true,
    missing: [],
    db: createFakeSupabase({ seed: seed || {} }),
    authenticate: async ({ username, password }) => (
      username === 'korual' && password === 'admin-pass'
        ? { ok: true, profile }
        : { ok: false, status: 401, code: 'INVALID_CREDENTIALS' }
    ),
    getProfileById: async (id) => (id === profile.id ? profile : null),
    getProfileByIdentifier: async () => profile,
    auditLogin: async () => {}
  };
}

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

test('sign in, read the dashboard, sign out — through the paths /cc calls', async () => {
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: 'https://admin.example' };
  const service = fakeService({
    b2b_quote_requests: [
      { request_code: 'BQ-TEST-1', status: 'REQUESTED', company: '호텔 A', contact_name: '김', phone: '01012345678', quantity: 100, total_amount: 4200000, created_at: '2026-12-15T01:00:00.000Z' },
      { request_code: 'BQ-TEST-2', status: 'CLOSED', company: '호텔 B', contact_name: '이', phone: '01087654321', quantity: 50, total_amount: 2100000, created_at: '2026-12-14T01:00:00.000Z' }
    ]
  });
  const server = await listen(createOperatorApp({ service, env }).app);
  const headers = { 'x-korual-operator': '1', origin: 'https://admin.example' };

  try {
    const login = await fetch(server.base + '/api/operator/session', {
      method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json' }, headers),
      body: JSON.stringify({ username: 'korual', password: 'admin-pass' })
    });
    assert.equal(login.status, 200);
    const body = await login.json();
    assert.equal(body.user.role, 'ADMIN');
    assert.equal(body.user.display_name, 'korual');
    // JS가 읽을 수 있는 것은 CSRF 값 하나뿐이다(더블 서브밋).
    // capabilities는 이 호출자 자신의 역할·엔티티 목록일 뿐 비밀값이 아니며,
    // 콘솔의 ADMIN 전용 폼이 권한을 판단하는 근거라 함께 내려준다(2026-12-15).
    assert.deepEqual(Object.keys(body).sort(), ['capabilities', 'csrf_token', 'expires_at', 'ok', 'user']);
    assert.deepEqual(body.capabilities.entities.orders, ['read', 'write', 'delete']);
    assert.equal(JSON.stringify(body).includes('admin-pass'), false);

    const cookies = login.headers.getSetCookie();
    const sessionCookie = cookies.find((cookie) => cookie.startsWith('korual_op_dev='));
    assert.ok(sessionCookie, 'session cookie is set');
    assert.match(sessionCookie, /HttpOnly/i, 'the session cookie is httpOnly');
    const cookieHeader = cookies.map((cookie) => cookie.split(';')[0]).join('; ');

    const session = await fetch(server.base + '/api/operator/session', { headers: Object.assign({ cookie: cookieHeader }, headers) });
    assert.equal(session.status, 200);
    assert.equal((await session.json()).user.id, 'u-admin');

    const quotes = await fetch(server.base + '/api/operator/b2b-quotes?status=REQUESTED&limit=20', {
      headers: Object.assign({ cookie: cookieHeader }, headers)
    });
    assert.equal(quotes.status, 200);
    const quoteBody = await quotes.json();
    assert.equal(quoteBody.count, 1, 'only the REQUESTED row is a pending quote');
    assert.equal(quoteBody.quotes[0].request_code, 'BQ-TEST-1');
    assert.equal(quoteBody.quotes[0].phone, '01012345678', 'ADMIN sees the whole number');

    const logout = await fetch(server.base + '/api/operator/session', {
      method: 'DELETE',
      headers: Object.assign({ cookie: cookieHeader, 'x-korual-csrf': body.csrf_token }, headers)
    });
    assert.equal(logout.status, 200);

    const after = await fetch(server.base + '/api/operator/session', { headers: Object.assign({ cookie: cookieHeader }, headers) });
    assert.equal(after.status, 401, 'the revoked session is refused and the page sends the browser back to /cc/');
  } finally {
    await server.close();
  }
});

test('a wrong password is a 401 the login form can explain', async () => {
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: 'https://admin.example' };
  const server = await listen(createOperatorApp({ service: fakeService(), env }).app);
  try {
    const response = await fetch(server.base + '/api/operator/session', {
      method: 'POST',
      headers: { 'x-korual-operator': '1', origin: 'https://admin.example', 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'korual', password: 'nope' })
    });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error, 'INVALID_CREDENTIALS');
    assert.equal(response.headers.getSetCookie().length, 0, 'no cookie is issued on failure');
  } finally {
    await server.close();
  }
});
