/* 운영자 BFF 라우터의 가장자리 분기 — 실패·거절·기본값 경로.
 *
 * 정상 로그인·조회·견적 회신은 루트 test/operator-*.test.js가 본다. 여기서는
 * 그 테스트가 지나가지 않는 갈래를 고정한다: 잘못된 JSON 모양 판별, 기본
 * 옵션, Origin/Referer 해석, 로그인 실패 매핑과 레이트리밋, 세션 조회·해제
 * 실패, 감사 쓰기 실패, 업스트림 오류 모양, 판매/주문 입력 모양, 견적 표의
 * 읽기·쓰기 실패입니다. 응답이 5xx를 "성공"처럼 감추지 않는지가 핵심이다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';
import { createOperatorRouter, isInvalidJsonBodyError } from '../lib/operator/operator-router.mjs';
import { cookieName } from '../lib/operator/operator-session.mjs';
import { createFakeSupabase } from '../../test/helpers/fake-supabase.mjs';

const ORIGIN = 'https://admin.example';
const PASSWORDS = { 'admin@korual.test': 'admin-pass', 'manager@korual.test': 'manager-pass', 'guest@korual.test': 'guest-pass' };

const USERS = {
  'admin@korual.test': { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true },
  'manager@korual.test': { id: 'u-manager', email: 'manager@korual.test', display_name: '매니저', role: 'MANAGER', active: true },
  'guest@korual.test': { id: 'u-guest', email: 'guest@korual.test', display_name: '게스트', role: 'GUEST', active: true }
};

const CODE_A = 'BQ-20261211-AAAAAA';
const CODE_C = 'BQ-20261211-CCCCCC';

function seedQuotes() {
  return [
    {
      request_code: CODE_A, status: 'REQUESTED', company: '호텔오라 인천', contact_name: '김지배',
      phone: '010-1234-5678', region: '인천 중구', quantity: 30, sku: 'P000000N-B2B30', unit_amount: 8300,
      total_amount: 249000, vat: 'excluded', shipping: 'included', lead_time_business_days: 3,
      desired_date: '2026-12-20', memo: null, consent_version: '2026-12-11',
      consented_at: '2026-12-11T10:00:00Z', valid_until: '2026-12-18', purge_after: '2027-06-09',
      created_at: '2026-12-11T10:00:00Z'
    },
    {
      // memo key absent on purpose: the route must treat undefined as null.
      request_code: CODE_C, status: 'REQUESTED', company: '메모없는 호텔', contact_name: '박담당',
      phone: '010-2222-3333', region: '인천 중구', quantity: 30, sku: 'P000000N-B2B30', unit_amount: 8300,
      total_amount: 249000, vat: 'excluded', shipping: 'included', lead_time_business_days: 3,
      desired_date: null, consent_version: '2026-12-11',
      consented_at: '2026-12-11T10:00:00Z', valid_until: '2026-12-18', purge_after: '2027-06-09',
      created_at: '2026-12-11T10:00:00Z'
    }
  ];
}

const allowHit = async () => ({ allowed: true, remaining: 10, retryAfterSeconds: 0, limit: 100, windowMs: 60000 });

async function startApp(options = {}) {
  const db = options.db || createFakeSupabase({ seed: options.seed || { b2b_quote_requests: seedQuotes() } });
  const env = Object.assign({
    NODE_ENV: 'test',
    KORUAL_OPERATOR_BFF_ENABLED: 'true',
    ALLOWED_ORIGINS: ORIGIN
  }, options.env || {});
  const state = { now: 1_797_003_000_000 };
  const calls = [];
  const gateway = options.gateway || (async (action, payload) => {
    calls.push({ action, payload });
    return { status: 200, body: { ok: true, records: [{ SKU: 'P-1', 고객연락처: '010-1234-5678' }] }, latencyMs: 3 };
  });
  const logs = [];
  const log = options.log || { error: (...args) => logs.push(args.map(String).join(' ')), warn() {}, info() {} };

  const authenticate = options.authenticate || (async ({ username, password }) => {
    const user = USERS[String(username).toLowerCase()];
    if (!user) return { ok: false, status: 401, code: 'INVALID_CREDENTIALS' };
    if (PASSWORDS[user.email] !== password) return { ok: false, status: 401, code: 'INVALID_CREDENTIALS' };
    return { ok: true, profile: user };
  });
  const getProfileById = options.getProfileById || (async (id) => Object.values(USERS).find((user) => user.id === id) || null);

  const app = express();
  if (options.beforeRouter) app.use(options.beforeRouter);
  app.use(express.json({ limit: '1mb', strict: options.strict !== false }));
  app.use(cookieParser());
  app.use('/operator/api', createOperatorRouter({
    db,
    env,
    now: () => state.now,
    gateway,
    limits: Object.assign({ ip: { windowMs: 60000, max: 10_000 }, operator: { windowMs: 60000, max: 1_000 } }, options.limits || {}),
    limiters: options.limiters,
    idempotencyStore: options.idempotencyStore,
    authenticate,
    getProfileById,
    loadCatalog: options.loadCatalog,
    loadPilotLog: options.loadPilotLog,
    loadShopifyStatus: options.loadShopifyStatus,
    log
  }));

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  return {
    db,
    calls,
    logs,
    state,
    base,
    async request(path, { method = 'GET', headers = {}, body, cookie, csrf, rawBody } = {}) {
      const requestHeaders = { 'x-korual-operator': '1', origin: ORIGIN };
      for (const [key, value] of Object.entries(headers)) {
        if (value === null || value === undefined) delete requestHeaders[key];
        else requestHeaders[key] = value;
      }
      if ((body !== undefined || rawBody !== undefined) && !requestHeaders['content-type']) {
        requestHeaders['content-type'] = 'application/json';
      }
      if (cookie) requestHeaders.cookie = cookie;
      if (csrf) requestHeaders['x-korual-csrf'] = csrf;
      const response = await fetch(base + path, {
        method,
        headers: requestHeaders,
        body: rawBody !== undefined ? rawBody : (body === undefined ? undefined : JSON.stringify(body))
      });
      const text = await response.text();
      let parsed;
      try { parsed = JSON.parse(text); } catch (error) { parsed = text; }
      return {
        status: response.status,
        body: parsed,
        headers: response.headers,
        setCookies: response.headers.getSetCookie ? response.headers.getSetCookie() : []
      };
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

function limitersWith(overrides = {}) {
  const base = { ip: { hit: allowHit }, operator: { hit: allowHit }, session: { hit: allowHit }, account: { hit: allowHit }, sync: { hit: allowHit } };
  return Object.assign(base, overrides);
}

test('operator catalogue: injected overlay loader is used, and a failing loader falls back to the static catalogue', async (t) => {
  const custom = await startApp({
    loadCatalog: async () => ({
      ok: true, catalog_version: '2026-12-25', variants: [{ sku: 'P000000N', availability: 'on_sale', sheet_status: '판매중' }],
      inventory: { source: 'catalog_inventory', synced_at: '2026-12-25T09:00:00.000Z' }
    })
  });
  t.after(() => custom.close());
  const admin = await custom.login('admin@korual.test');
  const overlaid = await custom.request('/operator/api/catalog', { cookie: admin.cookie });
  assert.equal(overlaid.status, 200);
  assert.equal(overlaid.body.inventory.source, 'catalog_inventory');
  assert.equal(overlaid.body.variants[0].availability, 'on_sale');

  // 게스트는 오버레이보다 먼저 막힌다(원가·마진).
  const guest = await custom.login('guest@korual.test');
  const denied = await custom.request('/operator/api/catalog', { cookie: guest.cookie });
  assert.equal(denied.status, 403);

  const broken = await startApp({ loadCatalog: async () => { throw new Error('overlay loader blew up'); } });
  t.after(() => broken.close());
  const admin2 = await broken.login('admin@korual.test');
  const fallback = await broken.request('/operator/api/catalog', { cookie: admin2.cookie });
  assert.equal(fallback.status, 200);
  assert.equal(fallback.body.ok, true);
  assert.equal(fallback.body.catalog_version, '2026-12-25');
  assert.equal(fallback.body.variants.find((variant) => variant.sku === 'P000000N').availability, 'sold_out');
  assert.equal(fallback.body.inventory, undefined, 'the static fallback carries no overlay metadata');
  assert.equal(broken.calls.length, 0, 'the catalogue is still served locally, not through the gateway');
});

test('operator catalogue: without a loader the static operator catalogue is served', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const admin = await app.login('admin@korual.test');
  const res = await app.request('/operator/api/catalog', { cookie: admin.cookie });
  assert.equal(res.status, 200);
  assert.equal(res.body.catalog_version, '2026-12-25');
  const one = res.body.variants.find((variant) => variant.sku === 'P000000N');
  assert.equal(one.unit_cost, 8800);
  assert.equal(one.sheet_status, '품절');
});

test('operator pilot-log: injected loader answers recent items, failing loader falls back to an empty list', async (t) => {
  const payload = {
    ok: true, source: 'pilot_log', reason: null, checked_at: '2026-12-25T10:20:00.000Z', count: 1,
    items: [{ at: '2026-12-25T10:19:16.000Z', script: 'sync_automations_sheet.py', dry_run: true, summary: 'dry-run 자동화 active 25 · inactive 14', ok: true }]
  };
  const custom = await startApp({ loadPilotLog: async () => payload });
  t.after(() => custom.close());
  const admin = await custom.login('admin@korual.test');
  const live = await custom.request('/operator/api/pilot-log', { cookie: admin.cookie });
  assert.equal(live.status, 200);
  assert.equal(live.body.source, 'pilot_log');
  assert.equal(live.body.items.length, 1);
  assert.equal(live.body.items[0].script, 'sync_automations_sheet.py');

  const manager = await custom.login('manager@korual.test');
  const managerRead = await custom.request('/operator/api/pilot-log', { cookie: manager.cookie });
  assert.equal(managerRead.status, 200, 'MANAGER may read the pilot board');

  const guest = await custom.login('guest@korual.test');
  const denied = await custom.request('/operator/api/pilot-log', { cookie: guest.cookie });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, 'ROLE_FORBIDDEN');

  // 로더가 던져도 500이 아니라 빈 목록과 이유 코드다.
  const broken = await startApp({ loadPilotLog: async () => { throw new Error('pilot-log loader blew up'); } });
  t.after(() => broken.close());
  const admin2 = await broken.login('admin@korual.test');
  const fallback = await broken.request('/operator/api/pilot-log', { cookie: admin2.cookie });
  assert.equal(fallback.status, 200);
  assert.equal(fallback.body.ok, true);
  assert.equal(fallback.body.source, 'unavailable');
  assert.equal(fallback.body.reason, 'PILOT_LOG_UNAVAILABLE');
  assert.deepEqual(fallback.body.items, []);
  assert.equal(fallback.body.count, 0);

  // 로더 자체가 없으면(테스트 기본값 등) 역시 빈 목록.
  const bare = await startApp();
  t.after(() => bare.close());
  const admin3 = await bare.login('admin@korual.test');
  const unset = await bare.request('/operator/api/pilot-log', { cookie: admin3.cookie });
  assert.equal(unset.status, 200);
  assert.equal(unset.body.reason, 'PILOT_LOG_NOT_CONFIGURED');
  assert.deepEqual(unset.body.items, []);
});

test('operator shopify-status: ADMIN·MANAGER read the snapshot, GUEST is blocked, failures answer nulls with a reason', async (t) => {
  const payload = {
    ok: true, source: 'shopify_status', reason: null, checked_at: '2026-12-25T12:55:00.000Z',
    shop: 'fedwyb-x1.myshopify.com',
    products: { total: 5, published: 1 },
    orders: { queue_pending: 0, last_poll_at: '2026-12-25T12:35:29.000Z' },
    margin_guard: { at: '2026-12-25T12:31:22.000Z', ok: true, apply: false, changes: 0, skipped: 5, min_margin: 0.3 },
    synced_at: '2026-12-25T12:55:00.000Z'
  };
  const custom = await startApp({ loadShopifyStatus: async () => payload });
  t.after(() => custom.close());
  const admin = await custom.login('admin@korual.test');
  const live = await custom.request('/operator/api/shopify-status', { cookie: admin.cookie });
  assert.equal(live.status, 200);
  assert.equal(live.body.source, 'shopify_status');
  assert.equal(live.body.products.published, 1);
  assert.equal(live.body.orders.queue_pending, 0);

  const manager = await custom.login('manager@korual.test');
  const managerRead = await custom.request('/operator/api/shopify-status', { cookie: manager.cookie });
  assert.equal(managerRead.status, 200, 'MANAGER may read the Shopify status');

  const guest = await custom.login('guest@korual.test');
  const denied = await custom.request('/operator/api/shopify-status', { cookie: guest.cookie });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, 'ROLE_FORBIDDEN');
  assert.equal(JSON.stringify(denied.body).includes('products'), false, 'GUEST gets no snapshot');

  // 인증 없이는 세션 단계에서 막힌다.
  const anonymous = await custom.request('/operator/api/shopify-status', {});
  assert.equal(anonymous.status, 401);

  // 로더가 던져도 500이 아니라 숫자 없음과 이유 코드다.
  const broken = await startApp({ loadShopifyStatus: async () => { throw new Error('shopify loader blew up'); } });
  t.after(() => broken.close());
  const admin2 = await broken.login('admin@korual.test');
  const fallback = await broken.request('/operator/api/shopify-status', { cookie: admin2.cookie });
  assert.equal(fallback.status, 200);
  assert.equal(fallback.body.ok, true);
  assert.equal(fallback.body.source, 'unavailable');
  assert.equal(fallback.body.reason, 'SHOPIFY_STATUS_UNAVAILABLE');
  assert.deepEqual(fallback.body.products, { total: null, published: null });
  assert.deepEqual(fallback.body.orders, { queue_pending: null, last_poll_at: null });
  assert.equal(fallback.body.margin_guard, null);

  // 로더가 ok !== true를 돌려주면 그 이유 코드를 그대로 쓴다.
  const reasonOnly = await startApp({ loadShopifyStatus: async () => ({ ok: false, reason: 'SHOPIFY_STATUS_TIMEOUT' }) });
  t.after(() => reasonOnly.close());
  const admin4 = await reasonOnly.login('admin@korual.test');
  const timed = await reasonOnly.request('/operator/api/shopify-status', { cookie: admin4.cookie });
  assert.equal(timed.status, 200);
  assert.equal(timed.body.reason, 'SHOPIFY_STATUS_TIMEOUT');
  assert.equal(timed.body.products.total, null);

  // 로더 자체가 없으면(테스트 기본값 등) 역시 숫자 없음.
  const bare = await startApp();
  t.after(() => bare.close());
  const admin3 = await bare.login('admin@korual.test');
  const unset = await bare.request('/operator/api/shopify-status', { cookie: admin3.cookie });
  assert.equal(unset.status, 200);
  assert.equal(unset.body.reason, 'SHOPIFY_STATUS_NOT_CONFIGURED');
  assert.equal(unset.body.products.total, null);
  assert.equal(unset.body.margin_guard, null);
});

test('isInvalidJsonBodyError recognises the runtime error shapes and nothing else', () => {
  assert.equal(isInvalidJsonBodyError(null), false);
  assert.equal(isInvalidJsonBodyError(undefined), false);
  assert.equal(isInvalidJsonBodyError({ type: 'entity.parse.failed' }), true);

  const syntax = new SyntaxError('Unexpected token');
  syntax.status = 400;
  assert.equal(isInvalidJsonBodyError(syntax), true);
  const syntaxWithoutStatus = new SyntaxError('Unexpected token');
  assert.equal(isInvalidJsonBodyError(syntaxWithoutStatus), false);

  assert.equal(isInvalidJsonBodyError({ type: 'stream.not.readable' }), true);
  assert.equal(isInvalidJsonBodyError({ code: 'ERR_STREAM_PREMATURE_CLOSE' }), true);
  assert.equal(isInvalidJsonBodyError({ code: 'ERR_STREAM_DESTROYED' }), true);

  assert.equal(isInvalidJsonBodyError({ statusCode: 400, message: 'Invalid JSON payload' }), true);
  assert.equal(isInvalidJsonBodyError({ status: 400, message: 'Unexpected end of JSON input' }), true);
  assert.equal(isInvalidJsonBodyError({ statusCode: 400, message: 'something else' }), false);
  assert.equal(isInvalidJsonBodyError({ statusCode: 401, message: 'Unexpected token' }), false);
  assert.equal(isInvalidJsonBodyError({ statusCode: 400 }), false);
});

// createOperatorRouter() without an env option reads process.env on each
// request, so the two tests below hold the variable in place until the request
// settles and restore it afterwards. Restoring before the fetch made the
// flag-off test depend on the caller's environment: it passed in CI, where the
// variable is unset, and failed in the Vercel production build, where it is
// 'true' (#90).

test('createOperatorRouter with no env option reads process.env: a missing flag answers 503 BFF_DISABLED', async (t) => {
  const saved = process.env.KORUAL_OPERATOR_BFF_ENABLED;
  delete process.env.KORUAL_OPERATOR_BFF_ENABLED;
  try {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/operator/api', createOperatorRouter());
    const server = await new Promise((resolve) => {
      const listener = app.listen(0, () => resolve(listener));
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const response = await fetch(`http://127.0.0.1:${server.address().port}/operator/api/session`, {
      headers: { 'x-korual-operator': '1', cookie: 'korual_op_dev=x' }
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { ok: false, error: 'BFF_DISABLED' });
  } finally {
    if (saved === undefined) delete process.env.KORUAL_OPERATOR_BFF_ENABLED;
    else process.env.KORUAL_OPERATOR_BFF_ENABLED = saved;
  }
});

test('createOperatorRouter with no env option reads process.env: an enabled flag reaches the session lookup', async (t) => {
  const saved = process.env.KORUAL_OPERATOR_BFF_ENABLED;
  process.env.KORUAL_OPERATOR_BFF_ENABLED = 'true';
  try {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    // No db is injected, so a request that passes the feature flag falls into
    // the session lookup and fails there instead of at the feature flag.
    app.use('/operator/api', createOperatorRouter({ log: { error() {}, warn() {}, info() {} } }));
    const server = await new Promise((resolve) => {
      const listener = app.listen(0, () => resolve(listener));
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    // The session cookie name follows NODE_ENV (production builds use the
    // __Host- prefix), so read it from the same environment as the router.
    const response = await fetch(`http://127.0.0.1:${server.address().port}/operator/api/session`, {
      headers: { 'x-korual-operator': '1', cookie: `${cookieName(process.env)}=x` }
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { ok: false, error: 'SESSION_LOOKUP_FAILED' });
  } finally {
    if (saved === undefined) delete process.env.KORUAL_OPERATOR_BFF_ENABLED;
    else process.env.KORUAL_OPERATOR_BFF_ENABLED = saved;
  }
});

test('origin guard compares origins: paths in config, odd schemes, referer same-host', async (t) => {
  const app = await startApp({ env: { ALLOWED_ORIGINS: `${ORIGIN}/some/path, not-a-valid-url ,http://localhost:9999` } });
  t.after(() => app.close());

  const allowed = await app.request('/operator/api/capabilities', { headers: { origin: ORIGIN } });
  assert.equal(allowed.status, 401, 'allowed origin passes the origin guard to the session step');

  for (const origin of ['file:///etc/passwd', 'null', 'not a valid url', 'https://admin.example.evil.test']) {
    const blocked = await app.request('/operator/api/capabilities', { headers: { origin } });
    assert.equal(blocked.status, 403, origin);
    assert.equal(blocked.body.error, 'ORIGIN_NOT_ALLOWED', origin);
  }

  const refererAllowed = await app.request('/operator/api/capabilities', { headers: { origin: null, referer: ORIGIN + '/cc' } });
  assert.equal(refererAllowed.status, 401);

  const refererSameHost = await app.request('/operator/api/capabilities', { headers: { origin: null, referer: app.base + '/somewhere' } });
  assert.equal(refererSameHost.status, 401, 'same-host referer is allowed');

  for (const referer of ['https://other.example/x', 'file:///x', 'null']) {
    const blocked = await app.request('/operator/api/capabilities', { headers: { origin: null, referer } });
    assert.equal(blocked.status, 403, referer);
  }

  const noContext = await app.request('/operator/api/capabilities', { headers: { origin: null } });
  assert.equal(noContext.status, 401, 'server-to-server without origin context passes to session step');
});

test('login reads the first forwarded IP, stores a missing user-agent as null', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const login = await app.login('admin@korual.test', 'admin-pass', {
    headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1', 'user-agent': '' }
  });
  assert.equal(login.response.status, 200);
  const session = app.db.rows('operator_sessions').at(-1);
  assert.equal(session.ip, '203.0.113.9');
  assert.equal(session.user_agent, null);
  const audit = app.db.rows('operator_audit_log');
  if (audit.length) assert.equal(audit.at(-1).user_agent, null);
});

test('login input shapes: missing body fields and non-string password are 400 MISSING_CREDENTIALS', async (t) => {
  const app = await startApp({ strict: false });
  t.after(() => app.close());
  for (const rawBody of ['{}', 'null', '[]', JSON.stringify({ username: 'admin@korual.test', password: 123 })]) {
    const res = await app.request('/operator/api/session', { method: 'POST', rawBody });
    assert.equal(res.status, 400, rawBody);
    assert.equal(res.body.error, 'MISSING_CREDENTIALS', rawBody);
  }
});

test('login failures map to distinct statuses and default codes', async (t) => {
  const apps = [];
  t.after(() => Promise.all(apps.map((app) => app.close())));

  const throwing = await startApp({ authenticate: async () => { throw new Error('boom'); } });
  apps.push(throwing);
  const thrown = await throwing.login('admin@korual.test');
  assert.equal(thrown.response.status, 500);
  assert.equal(thrown.response.body.error, 'LOGIN_FAILED');
  assert.match(throwing.logs.join('\n'), /boom/);

  throwing.logs.length = 0;
  const bareThrow = await startApp({ authenticate: async () => { throw {}; } });
  apps.push(bareThrow);
  const bare = await bareThrow.login('admin@korual.test');
  assert.equal(bare.response.status, 500);
  assert.match(bareThrow.logs.join('\n'), /unknown/);

  const nullResult = await startApp({ authenticate: async () => null });
  apps.push(nullResult);
  const nullRes = await nullResult.login('admin@korual.test');
  assert.equal(nullRes.response.status, 401);
  assert.equal(nullRes.response.body.error, 'LOGIN_FAILED');

  const bareResult = await startApp({ authenticate: async () => ({ ok: false }) });
  apps.push(bareResult);
  const bareRes = await bareResult.login('admin@korual.test');
  assert.equal(bareRes.response.status, 401);
  assert.equal(bareRes.response.body.error, 'LOGIN_FAILED');

  const extraResult = await startApp({ authenticate: async () => ({ ok: false, status: 403, code: 'INACTIVE_USER', extra: { locked_until: 'later' } }) });
  apps.push(extraResult);
  const extraRes = await extraResult.login('admin@korual.test');
  assert.equal(extraRes.response.status, 403);
  assert.equal(extraRes.response.body.error, 'INACTIVE_USER');
  assert.equal(extraRes.response.body.locked_until, 'later');

  const nullProfile = await startApp({ authenticate: async () => ({ ok: true, profile: null }) });
  apps.push(nullProfile);
  assert.equal((await nullProfile.login('admin@korual.test', 'pw')).response.status, 403);

  const inactive = await startApp({ authenticate: async () => ({ ok: true, profile: Object.assign({}, USERS['admin@korual.test'], { active: false }) }) });
  apps.push(inactive);
  const inactiveRes = await inactive.login('admin@korual.test');
  assert.equal(inactiveRes.response.status, 403);
  assert.equal(inactiveRes.response.body.error, 'ACCOUNT_INACTIVE');

  const nonOperator = await startApp({ authenticate: async () => ({ ok: true, profile: { id: 'u-9', email: 'x@y', display_name: 'x', role: 'USER', active: true } }) });
  apps.push(nonOperator);
  const roleRes = await nonOperator.login('x@y', 'pw');
  assert.equal(roleRes.response.status, 403);
  assert.equal(roleRes.response.body.error, 'ROLE_NOT_OPERATOR');

  const fallbackProfile = await startApp({ authenticate: async () => ({ ok: true, profile: { id: 'u-8', email: 'nodisplay@example.com', role: 'admin', active: true } }) });
  apps.push(fallbackProfile);
  const okRes = await fallbackProfile.login('nodisplay@example.com', 'pw');
  assert.equal(okRes.response.status, 200);
  assert.equal(okRes.response.body.user.username, 'nodisplay@example.com');
  assert.equal(okRes.response.body.user.display_name, 'nodisplay@example.com');
  assert.equal(okRes.response.body.user.role, 'ADMIN');
});

test('session and account limiters answer 429 with Retry-After', async (t) => {
  const sessionLimited = await startApp({ limits: { session: { windowMs: 60000, max: 1 } } });
  t.after(() => sessionLimited.close());
  assert.equal((await sessionLimited.login('admin@korual.test')).response.status, 200);
  const second = await sessionLimited.login('manager@korual.test');
  assert.equal(second.response.status, 429);
  assert.equal(second.response.body.error, 'RATE_LIMITED');
  assert.ok(second.response.headers.get('retry-after'));

  const accountLimited = await startApp({
    limits: { account: { windowMs: 60000, max: 1 } },
    authenticate: async () => ({ ok: false, status: 401, code: 'INVALID_CREDENTIALS' })
  });
  t.after(() => accountLimited.close());
  assert.equal((await accountLimited.login('admin@korual.test')).response.status, 401);
  const throttled = await accountLimited.login('admin@korual.test');
  assert.equal(throttled.response.status, 429);
  assert.equal(throttled.response.body.error, 'RATE_LIMITED');
});

test('a session insert failure answers 503 SESSION_STORE_FAILED', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const originalFrom = app.db.from.bind(app.db);
  app.db.from = (name) => {
    if (name !== 'operator_sessions') return originalFrom(name);
    return {
      insert() { return this; }, select() { return this; },
      single() { return Promise.resolve({ data: null, error: { message: 'insert refused' } }); }
    };
  };
  const res = await app.login('admin@korual.test');
  assert.equal(res.response.status, 503);
  assert.equal(res.response.body.error, 'SESSION_STORE_FAILED');
});

test('a throwing ip or operator limiter becomes 500 OPERATOR_INTERNAL_ERROR', async (t) => {
  const ipDown = await startApp({ limiters: limitersWith({ ip: { hit: async () => { throw new Error('ip down'); } } }) });
  t.after(() => ipDown.close());
  const ipRes = await ipDown.request('/operator/api/capabilities');
  assert.equal(ipRes.status, 500);
  assert.equal(ipRes.body.error, 'OPERATOR_INTERNAL_ERROR');

  const opDown = await startApp({ limiters: limitersWith({ operator: { hit: async () => { throw new Error('operator down'); } } }) });
  t.after(() => opDown.close());
  const login = await opDown.login('admin@korual.test');
  assert.equal(login.response.status, 200);
  const opRes = await opDown.request('/operator/api/capabilities', { cookie: login.cookie });
  assert.equal(opRes.status, 500);
  assert.equal(opRes.body.error, 'OPERATOR_INTERNAL_ERROR');
});

test('session lookup throw, lookup error result and profile lookup failure are 503 with distinct codes', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const login = await app.login('admin@korual.test');
  assert.equal(login.response.status, 200);

  const originalFrom = app.db.from.bind(app.db);
  app.db.from = (name) => {
    if (name !== 'operator_sessions') return originalFrom(name);
    throw new Error('sessions down');
  };
  const thrown = await app.request('/operator/api/capabilities', { cookie: login.cookie });
  assert.equal(thrown.status, 503);
  assert.equal(thrown.body.error, 'SESSION_LOOKUP_FAILED');

  app.db.from = (name) => {
    if (name !== 'operator_sessions') return originalFrom(name);
    throw {};
  };
  const thrownBare = await app.request('/operator/api/capabilities', { cookie: login.cookie });
  assert.equal(thrownBare.status, 503);

  app.db.from = (name) => {
    if (name !== 'operator_sessions') return originalFrom(name);
    const query = originalFrom(name);
    query.maybeSingle = () => Promise.resolve({ data: null, error: { message: 'lookup error' } });
    return query;
  };
  const errorResult = await app.request('/operator/api/capabilities', { cookie: login.cookie });
  assert.equal(errorResult.status, 503);
  assert.equal(errorResult.body.error, 'SESSION_LOOKUP_FAILED');
  app.db.from = originalFrom;

  const profileDown = await startApp({ getProfileById: async () => { throw new Error('profile down'); } });
  t.after(() => profileDown.close());
  const pLogin = await profileDown.login('admin@korual.test');
  const pRes = await profileDown.request('/operator/api/capabilities', { cookie: pLogin.cookie });
  assert.equal(pRes.status, 503);
  assert.equal(pRes.body.error, 'PROFILE_LOOKUP_FAILED');

  const missingProfile = await startApp({ getProfileById: async () => null });
  t.after(() => missingProfile.close());
  const mLogin = await missingProfile.login('admin@korual.test');
  const mRes = await missingProfile.request('/operator/api/capabilities', { cookie: mLogin.cookie });
  assert.equal(mRes.status, 403);
  assert.equal(mRes.body.error, 'ACCOUNT_INACTIVE');

  const unknownRole = await startApp({ getProfileById: async () => ({ id: 'u-admin', email: 'a@b', display_name: 'x', role: 'USER', active: true }) });
  t.after(() => unknownRole.close());
  const uLogin = await unknownRole.login('admin@korual.test');
  const uRes = await unknownRole.request('/operator/api/capabilities', { cookie: uLogin.cookie });
  assert.equal(uRes.status, 403);
  assert.equal(uRes.body.error, 'ROLE_UNKNOWN');
});

test('a failing last-seen write does not fail the request, but a failing logout revoke does', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const login = await app.login('admin@korual.test');
  const csrf = login.jar.korual_csrf_dev;

  const originalFrom = app.db.from.bind(app.db);
  app.db.from = (name) => {
    const query = originalFrom(name);
    if (name === 'operator_sessions') {
      const originalThen = query.then.bind(query);
      query.then = (resolve, reject) => (query.operation === 'update'
        ? Promise.reject(new Error('update down')).then(resolve, reject)
        : originalThen(resolve, reject));
    }
    return query;
  };

  const onTouch = await app.request('/operator/api/capabilities', { cookie: login.cookie });
  assert.equal(onTouch.status, 200);
  assert.equal(onTouch.body.ok, true);

  const logout = await app.request('/operator/api/session', { method: 'DELETE', cookie: login.cookie, csrf });
  assert.equal(logout.status, 500);
  assert.equal(logout.body.error, 'OPERATOR_INTERNAL_ERROR');
  app.db.from = originalFrom;
});

test('a failed audit write on a destructive action fails closed with 503 AUDIT_UNAVAILABLE', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const login = await app.login('admin@korual.test');
  const csrf = login.jar.korual_csrf_dev;
  const originalFrom = app.db.from.bind(app.db);
  const savedError = console.error;
  console.error = () => {};
  t.after(() => { console.error = savedError; });

  app.db.from = (name) => {
    if (name !== 'operator_audit_log') return originalFrom(name);
    return {
      insert() { return this; }, select() { return this; },
      single() { return Promise.resolve({ data: null, error: { message: 'audit down' } }); }
    };
  };
  const denied = await app.request('/operator/api/automation/deleteRecord', {
    method: 'POST', cookie: login.cookie, csrf, body: { payload: { entity: 'products', id: 'P-1' } }
  });
  assert.equal(denied.status, 503);
  assert.equal(denied.body.error, 'AUDIT_UNAVAILABLE');
  assert.equal(app.calls.length, 0, 'the upstream call must not happen when the audit fails');

  // A read whose audit write fails still answers — the audit is best-effort there.
  const ok = await app.request('/operator/api/automation/listRecords', {
    method: 'POST', cookie: login.cookie, csrf, body: { payload: { entity: 'products' } }
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  app.db.from = originalFrom;
});

test('gateway failures answer 502 with the error code or UPSTREAM_UNAVAILABLE, 503 for auth config', async (t) => {
  const outcomes = [
    [async () => { throw null; }, 502, 'UPSTREAM_UNAVAILABLE'],
    [async () => { throw { code: 'GATEWAY_DOWN' }; }, 502, 'GATEWAY_DOWN'],
    [async () => { const e = new Error('down'); e.code = 'GATEWAY_DOWN'; throw e; }, 502, 'GATEWAY_DOWN'],
    [async () => { const e = new Error('auth'); e.code = 'INTERNAL_AUTH_NOT_CONFIGURED'; throw e; }, 503, 'INTERNAL_AUTH_NOT_CONFIGURED'],
    [async () => ({ status: 401, body: {}, latencyMs: 2 }), 502, 'GATEWAY_UNAUTHORIZED'],
    [async () => ({ status: 503, body: { ok: false }, latencyMs: 2 }), 502, null]
  ];
  for (const [gateway, expectedStatus, expectedError] of outcomes) {
    const app = await startApp({ gateway });
    t.after(() => app.close());
    const login = await app.login('admin@korual.test');
    const csrf = login.jar.korual_csrf_dev;
    const res = await app.request('/operator/api/automation/listRecords', {
      method: 'POST', cookie: login.cookie, csrf, body: { payload: { entity: 'products' } }
    });
    assert.equal(res.status, expectedStatus);
    if (expectedError) assert.equal(res.body.error, expectedError);
  }
});

test('a sync action over its limiter answers 429 before any upstream call', async (t) => {
  const app = await startApp({
    limiters: limitersWith({ sync: { hit: async () => ({ allowed: false, remaining: 0, retryAfterSeconds: 30 }) } })
  });
  t.after(() => app.close());
  const login = await app.login('admin@korual.test');
  const csrf = login.jar.korual_csrf_dev;
  const res = await app.request('/operator/api/automation/syncProducts', {
    method: 'POST', cookie: login.cookie, csrf, body: { payload: {} }
  });
  assert.equal(res.status, 429);
  assert.equal(res.body.error, 'RATE_LIMITED');
  assert.equal(res.headers.get('retry-after'), '30');
  assert.equal(app.calls.length, 0);
});

test('b2b quote list: invalid status, limit clamping, missing data and query failures', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const login = await app.login('admin@korual.test');
  const cookie = login.cookie;

  const badStatus = await app.request('/operator/api/b2b-quotes?status=bogus', { cookie });
  assert.equal(badStatus.status, 400);
  assert.equal(badStatus.body.error, 'INVALID_STATUS');

  const nanLimit = await app.request('/operator/api/b2b-quotes?limit=abc', { cookie });
  assert.equal(nanLimit.status, 200);
  assert.equal(nanLimit.body.limit, 50);

  const zeroLimit = await app.request('/operator/api/b2b-quotes?limit=0', { cookie });
  assert.equal(zeroLimit.body.limit, 1);

  const bigLimit = await app.request('/operator/api/b2b-quotes?limit=999', { cookie });
  assert.equal(bigLimit.body.limit, 100);

  const guest = await app.login('guest@korual.test');
  const forbidden = await app.request('/operator/api/b2b-quotes', { cookie: guest.cookie });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error, 'ROLE_FORBIDDEN');

  const originalFrom = app.db.from.bind(app.db);
  app.db.from = (name) => {
    if (name !== 'b2b_quote_requests') return originalFrom(name);
    const query = originalFrom(name);
    query.then = (resolve) => resolve({ data: null, error: { message: 'quote table down' } });
    return query;
  };
  const failed = await app.request('/operator/api/b2b-quotes', { cookie });
  assert.equal(failed.status, 503);
  assert.equal(failed.body.error, 'B2B_QUOTES_UNAVAILABLE');

  app.db.from = (name) => {
    if (name !== 'b2b_quote_requests') return originalFrom(name);
    const query = originalFrom(name);
    query.then = (resolve) => resolve({ data: null, error: {} });
    return query;
  };
  const failedBare = await app.request('/operator/api/b2b-quotes', { cookie });
  assert.equal(failedBare.status, 503);

  app.db.from = (name) => {
    if (name !== 'b2b_quote_requests') return originalFrom(name);
    const query = originalFrom(name);
    query.then = (resolve) => resolve({ data: null, error: null });
    return query;
  };
  const empty = await app.request('/operator/api/b2b-quotes', { cookie });
  assert.equal(empty.status, 200);
  assert.equal(empty.body.count, 0);
  assert.deepEqual(empty.body.quotes, []);

  for (const thrown of [new Error('order failed'), {}]) {
    app.db.from = (name) => {
      if (name !== 'b2b_quote_requests') return originalFrom(name);
      const query = originalFrom(name);
      query.order = () => { throw thrown; };
      return query;
    };
    const listThrew = await app.request('/operator/api/b2b-quotes', { cookie });
    assert.equal(listThrew.status, 503);
    assert.equal(listThrew.body.error, 'B2B_QUOTES_UNAVAILABLE');
  }
  app.db.from = originalFrom;
});

test('quote reply edge cases: memo-only 404, read/write throws, non-array and absent updates', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const login = await app.login('admin@korual.test');
  const cookie = login.cookie;
  const csrf = login.jar.korual_csrf_dev;
  const patch = (code, body, extra = {}) => app.request('/operator/api/b2b-quotes/' + code, { method: 'PATCH', cookie, csrf, body, ...extra });

  // 404 without a status field (memo-only body).
  const memoMissing = await patch('BQ-20261211-FFFFFF', { memo: '메모만' });
  assert.equal(memoMissing.status, 404);
  assert.equal(memoMissing.body.error, 'QUOTE_NOT_FOUND');

  const originalFrom = app.db.from.bind(app.db);

  // Read throws → caught and reported as 503.
  for (const thrown of [new Error('read boom'), {}]) {
    app.db.from = (name) => {
      if (name !== 'b2b_quote_requests') return originalFrom(name);
      return { select() { return this; }, eq() { return this; }, maybeSingle() { return Promise.reject(thrown); } };
    };
    const res = await patch(CODE_A, { status: 'CONTACTED' });
    assert.equal(res.status, 503);
    assert.equal(res.body.error, 'B2B_QUOTES_UNAVAILABLE');
  }

  // Read error object without a message.
  app.db.from = (name) => {
    if (name !== 'b2b_quote_requests') return originalFrom(name);
    return { select() { return this; }, eq() { return this; }, maybeSingle() { return Promise.resolve({ data: null, error: {} }); } };
  };
  const readErrorBare = await patch(CODE_A, { status: 'CONTACTED' });
  assert.equal(readErrorBare.status, 503);

  // Write throws → 503 B2B_QUOTE_UPDATE_FAILED, audited as upstream error.
  const currentRow = Object.assign({}, app.db.rows('b2b_quote_requests').find((row) => row.request_code === CODE_A));
  for (const thrown of [new Error('write boom'), {}]) {
    app.db.from = (name) => {
      if (name !== 'b2b_quote_requests') return originalFrom(name);
      return {
        select() { return this; }, eq() { return this; },
        maybeSingle() { return Promise.resolve({ data: Object.assign({}, currentRow), error: null }); },
        update() { return this; },
        then(resolve, reject) { Promise.reject(thrown).then(resolve, reject); }
      };
    };
    const res = await patch(CODE_A, { status: 'CONTACTED' });
    assert.equal(res.status, 503);
    assert.equal(res.body.error, 'B2B_QUOTE_UPDATE_FAILED');
  }

  // Write result error without a message.
  app.db.from = (name) => {
    if (name !== 'b2b_quote_requests') return originalFrom(name);
    return {
      select() { return this; }, eq() { return this; },
      maybeSingle() { return Promise.resolve({ data: Object.assign({}, currentRow), error: null }); },
      update() { return this; },
      then(resolve) { resolve({ data: null, error: {} }); }
    };
  };
  const updateErrorBare = await patch(CODE_A, { status: 'CONTACTED' });
  assert.equal(updateErrorBare.status, 503);

  // Data returned as an object instead of an array, with matching values → success.
  app.db.from = (name) => {
    if (name !== 'b2b_quote_requests') return originalFrom(name);
    return {
      select() { return this; }, eq() { return this; },
      maybeSingle() { return Promise.resolve({ data: Object.assign({}, currentRow), error: null }); },
      update() { return this; },
      then(resolve) { resolve({ data: Object.assign({}, currentRow, { status: 'CONTACTED', memo: null }), error: null }); }
    };
  };
  const objectData = await patch(CODE_A, { status: 'CONTACTED' });
  assert.equal(objectData.status, 200);
  assert.equal(objectData.body.changed, true);

  // No row returned → 404 QUOTE_NOT_FOUND.
  app.db.from = (name) => {
    if (name !== 'b2b_quote_requests') return originalFrom(name);
    return {
      select() { return this; }, eq() { return this; },
      maybeSingle() { return Promise.resolve({ data: Object.assign({}, currentRow), error: null }); },
      update() { return this; },
      then(resolve) { resolve({ data: null, error: null }); }
    };
  };
  const noRow = await patch(CODE_A, { status: 'CONTACTED' });
  assert.equal(noRow.status, 404);
  assert.equal(noRow.body.error, 'QUOTE_NOT_FOUND');
  app.db.from = originalFrom;

  // Quote row with no memo key: status-only change treats missing memo as null and succeeds.
  const memoAbsent = await patch(CODE_C, { status: 'CONTACTED' });
  assert.equal(memoAbsent.status, 200);
  assert.equal(memoAbsent.body.quote.status, 'CONTACTED');
});

test('quote reply: an unexpected throw inside the route reaches the error handler', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  // The session is issued on the real clock; the clock then becomes NaN, which
  // makes session reads fall back to Date.now() (still valid) while the reply
  // route's new Date(clock()).toISOString() throws.
  app.state.now = Date.now();
  const login = await app.login('admin@korual.test');
  assert.equal(login.response.status, 200);
  app.state.now = Number.NaN;
  const res = await app.request('/operator/api/b2b-quotes/' + CODE_A, {
    method: 'PATCH', cookie: login.cookie, csrf: login.jar.korual_csrf_dev, body: { status: 'CONTACTED' }
  });
  assert.equal(res.status, 500);
  assert.equal(res.body.error, 'OPERATOR_INTERNAL_ERROR');
});

test('POST /orders accepts body shapes and reports build failures as 400', async (t) => {
  const app = await startApp({ strict: false });
  t.after(() => app.close());
  const login = await app.login('admin@korual.test');
  const cookie = login.cookie;
  const csrf = login.jar.korual_csrf_dev;
  const post = (body, rawBody) => app.request('/operator/api/orders', { method: 'POST', cookie, csrf, body, rawBody });

  for (const rawBody of ['[]', 'null', JSON.stringify({ order: null }), JSON.stringify({ order: 'x' }), JSON.stringify({ order: [1, 2] })]) {
    const res = await post(undefined, rawBody);
    assert.equal(res.status, 400, rawBody);
    assert.equal(res.body.ok, false);
    assert.equal(typeof res.body.error, 'string');
  }

  const mismatch = await post({ channel: '자사몰', quantity: 1, amount: 1 });
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.body.error, 'AMOUNT_MISMATCH');
  assert.equal(typeof mismatch.body.expected, 'number');
  assert.equal(app.calls.length, 0);
});

test('a request for a malformed JSON-shaped body property answers 413 instead of crashing', async (t) => {
  const circular = {};
  circular.self = circular;
  const app = await startApp({
    beforeRouter: (req, _res, next) => {
      if (req.headers['x-test-circular'] === '1') req.body = circular;
      next();
    }
  });
  t.after(() => app.close());
  const res = await app.request('/operator/api/capabilities', { headers: { 'x-test-circular': '1' } });
  assert.equal(res.status, 413);
  assert.equal(res.body.error, 'PAYLOAD_TOO_LARGE');
});
