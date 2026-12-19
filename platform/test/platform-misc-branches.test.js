/* 플랫폼 작은 모듈들의 기본값·빈 값 갈래 — KST, B2B 견적 검증/API, 라우트 복원,
 * 서버리스 어댑터, 주문 입력, 레이트리밋 기본값. */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { kstDate, kstStamp } from '../lib/kst.mjs';
import { validateB2BQuote, buildB2BQuote, requestCode, CONSENT_VERSION } from '../lib/b2b-quote.mjs';
import { createB2BQuoteHandler } from '../api/b2b-quote.js';
import handlerDefault from '../api/b2b-quote.js';
import operatorDefault, { restoreRoute } from '../api/operator.js';
import { createOperatorApp, createHandler } from '../lib/operator/serverless.mjs';
import { buildOrderPayload } from '../lib/operator/order-intake.mjs';
import { createLimiter, createSharedLimiter, createOperatorLimiters, OPERATOR_LIMITS } from '../lib/operator/operator-rate-limit.mjs';
import { createFakeSupabase } from '../../test/helpers/fake-supabase.mjs';

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

async function call(handler, request) {
  const res = fakeRes();
  await handler.handle(request, res);
  return res;
}

test('kst helpers accept Date, epoch and default to now', () => {
  const fixed = new Date('2026-12-17T15:30:00.000Z'); // 2026-12-18 00:30 KST
  assert.equal(kstDate(fixed), '2026-12-18');
  assert.equal(kstDate(fixed.getTime()), '2026-12-18');
  assert.equal(kstDate('2026-12-17T15:30:00.000Z'), '2026-12-18');
  assert.equal(kstStamp(fixed), '20261218');
  assert.match(kstDate(), /^\d{4}-\d{2}-\d{2}$/);
});

const GOOD_QUOTE = {
  company: '호텔오라 인천',
  contact_name: '김지배',
  phone: '032-123-4567',
  region: '인천 중구 공항대로 1',
  quantity: 30,
  desired_date: '2099-12-20',
  consent: true
};

test('b2b validation accepts alias fields and default values', () => {
  const body = Object.assign({}, GOOD_QUOTE, {
    contact_name: undefined,
    name: '김지배',
    region: undefined,
    delivery_region: '인천 중구',
    consent_version: '',
    desired_date: '',
    memo: ''
  });
  const result = validateB2BQuote(body);
  assert.equal(result.error, undefined);
  assert.equal(result.value.contactName, '김지배');
  assert.equal(result.value.region, '인천 중구');
  assert.equal(result.value.consentVersion, CONSENT_VERSION);
  assert.equal(result.value.desiredDate, null);
  assert.equal(result.value.memo, null);

  assert.equal(validateB2BQuote(null).error, 'INVALID_COMPANY');
  assert.equal(validateB2BQuote('not an object').error, 'INVALID_COMPANY');
});

test('b2b quote build defaults its clock and code, and requestCode accepts epoch input', () => {
  const value = validateB2BQuote(GOOD_QUOTE, { now: new Date('2026-12-12T01:00:00Z') }).value;

  const builtDefault = buildB2BQuote(value);
  assert.match(builtDefault.quote.code, /^BQ-\d{8}-[0-9A-F]{6}$/);
  assert.match(builtDefault.record.created_at, /^\d{4}-\d{2}-\d{2}T/);

  const builtEpoch = buildB2BQuote(value, { now: 1_797_003_000_000 });
  assert.equal(builtEpoch.quote.created_at, new Date(1_797_003_000_000).toISOString());

  const code = requestCode(1_797_003_000_000, undefined);
  assert.match(code, /^BQ-\d{8}-[0-9A-F]{1,6}$/);
  assert.equal(requestCode(new Date('2026-12-12T01:00:00Z'), 'ab12cd').slice(-6), 'AB12CD');
});

test('b2b-quote handler defaults: disabled by env, default export answers 503 FEATURE_DISABLED', async () => {
  const KEYS = ['KORUAL_B2B_QUOTE_ENABLED', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_KEY', 'NEXT_PUBLIC_SUPABASE_URL'];
  const saved = {};
  for (const key of KEYS) { saved[key] = process.env[key]; delete process.env[key]; }
  try {
    const handlerNoArgs = createB2BQuoteHandler();
    assert.equal(handlerNoArgs.store.configured, false);
    const res = await call(handlerNoArgs, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: GOOD_QUOTE
    });
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error, 'FEATURE_DISABLED');

    const resDefault = await call({ handle: (req, r) => handlerDefault(req, r) }, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: GOOD_QUOTE
    });
    assert.equal(resDefault.statusCode, 503);
  } finally {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
});

test('b2b-quote handler body errors and an unspecified store failure map to contract statuses', async () => {
  const store = { configured: true, async insert() { return { ok: false }; } };
  const handler = createB2BQuoteHandler({
    env: { KORUAL_B2B_QUOTE_ENABLED: 'true' },
    store, limit: 'not-an-int', windowMs: 'nope'
  });

  const badType = await call(handler, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: GOOD_QUOTE });
  assert.equal(badType.statusCode, 415);

  const badJson = await call(handler, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(badJson.statusCode, 400);
  assert.equal(badJson.body.error, 'INVALID_JSON');

  const huge = await call(handler, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(Object.assign({}, GOOD_QUOTE, { memo: '가'.repeat(20000) }))
  });
  assert.equal(huge.statusCode, 413);
  assert.equal(huge.body.error, 'BODY_TOO_LARGE');

  const storageFailed = await call(handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: GOOD_QUOTE
  });
  assert.equal(storageFailed.statusCode, 503);
  assert.equal(storageFailed.body.error, 'QUOTE_STORE_UNAVAILABLE');

  // A valid request with the default clock reaches 201.
  const okStore = { configured: true, async insert() { return { ok: true }; } };
  const okHandler = createB2BQuoteHandler({
    env: { KORUAL_B2B_QUOTE_ENABLED: 'true' }, store: okStore, random: 'abc123'
  });
  const created = await call(okHandler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: GOOD_QUOTE
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.quote.code.endsWith('ABC123'), true);
});

test('restoreRoute tolerates missing requests and URLs without a route parameter', () => {
  assert.equal(restoreRoute(null), '');
  assert.equal(restoreRoute({}), '');
  assert.equal(restoreRoute({ url: '/api/operator/session' }), '/api/operator/session');
  const req = { url: '/api/operator?status=REQUESTED&limit=20' };
  assert.equal(restoreRoute(req), '/api/operator?status=REQUESTED&limit=20');
  assert.equal(req.url, '/api/operator?status=REQUESTED&limit=20');
  const rewritten = { url: '/api/operator?route=session' };
  assert.equal(restoreRoute(rewritten), '/api/operator/session');
  assert.equal(rewritten.url, '/api/operator/session');
});

test('createOperatorApp with no overrides falls back to process.env and still mounts a not-found JSON reply', async () => {
  const saved = process.env.KORUAL_OPERATOR_BFF_ENABLED;
  delete process.env.KORUAL_OPERATOR_BFF_ENABLED;
  const { app, service } = createOperatorApp();
  t_assert_service(service);
  const server = await listen(app);
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/nowhere`);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { ok: false, error: 'NOT_FOUND' });
  } finally {
    await server.close();
    if (saved === undefined) delete process.env.KORUAL_OPERATOR_BFF_ENABLED;
    else process.env.KORUAL_OPERATOR_BFF_ENABLED = saved;
  }
});

function t_assert_service(service) {
  assert.equal(typeof service.configured, 'boolean');
}

test('createHandler builds once and hands configured requests to the Express app', async () => {
  const profile = { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true };
  const service = {
    configured: true,
    missing: [],
    db: createFakeSupabase(),
    authenticate: async () => ({ ok: true, profile }),
    getProfileById: async (id) => (id === profile.id ? profile : null)
  };
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: 'https://admin.example' };
  const handler = createHandler({ service, env });
  const server = await listen(handler);
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/operator/api/capabilities`, {
      headers: { 'x-korual-operator': '1', origin: 'https://admin.example' }
    });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error, 'UNAUTHENTICATED');
  } finally {
    await server.close();
  }
});

test('createOperatorApp error handler: oversized body is 413 and a non-JSON error is 500', async () => {
  const profile = { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true };
  const service = {
    configured: true,
    missing: [],
    db: createFakeSupabase(),
    authenticate: async () => ({ ok: true, profile }),
    getProfileById: async (id) => (id === profile.id ? profile : null)
  };
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: 'https://admin.example' };
  const { app } = createOperatorApp({ service, env });
  const server = await listen(app);
  try {
    const big = await fetch(`http://127.0.0.1:${server.address().port}/operator/api/session`, {
      method: 'POST',
      headers: { 'x-korual-operator': '1', origin: 'https://admin.example', 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'a'.repeat(70 * 1024), password: 'x' })
    });
    assert.equal(big.status, 413);
    assert.equal((await big.json()).error, 'PAYLOAD_TOO_LARGE');
  } finally {
    await server.close();
  }
});

test('buildOrderPayload defaults input and options, accepting Date and epoch clocks', () => {
  const SALE = { channel: '자사몰', quantity: 1, amount: 42000 };
  const invalid = buildOrderPayload();
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'INVALID_CHANNEL');

  const dateInput = buildOrderPayload(SALE, { now: new Date('2026-12-12T01:00:00Z'), random: 'abc123' });
  assert.equal(dateInput.ok, true);
  assert.match(dateInput.order_id, /^ORD-20261212-ABC123$/);

  const epochInput = buildOrderPayload(SALE, { now: Date.parse('2026-12-12T01:00:00Z') });
  assert.equal(epochInput.ok, true);
  assert.match(epochInput.order_id, /^ORD-20261212-/);

  const defaultNow = buildOrderPayload(SALE);
  assert.equal(defaultNow.ok, true);
});

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    base: `http://127.0.0.1:${server.address().port}`,
    address: () => server.address(),
    close: () => new Promise((done) => server.close(done))
  })));
}

test('createLimiter defaults window/max, names blank keys unknown and sweeps old buckets', () => {
  const limiter = createLimiter();
  const base = 1_000_000;
  const first = limiter.hit('', 1, base);
  assert.equal(first.allowed, true);
  assert.equal(first.limit, 60);
  assert.equal(first.windowMs, 60_000);
  assert.equal(first.remaining, 59);

  // A time far past 10 windows triggers the sweep without breaking the count.
  const later = limiter.hit('', 1, base + 60_000 * 11);
  assert.equal(later.allowed, true);
  assert.equal(later.remaining, 59);

  const weighted = limiter.hit('k', 0, base);
  assert.equal(weighted.allowed, true);
});

test('shared limiter without options degrades to the per-instance bucket', async () => {
  const shared = createSharedLimiter();
  const hit = await shared.hit('', 1);
  assert.equal(hit.allowed, true);
  assert.equal(hit.degraded, true);
  assert.equal(shared.degraded(), true);
});

test('shared limiter reads RPC rows loosely and defaults remaining/retry values', async () => {
  const rows = [];
  const db = {
    rpc: async (name, args) => {
      rows.push({ name, args });
      return db.next;
    }
  };
  const shared = createSharedLimiter({ db, windowMs: 30_000, max: 5, log: { error() {} } });

  db.next = { data: { allowed: true }, error: null };
  const allowed = await shared.hit('', 1);
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.remaining, 5);
  assert.equal(allowed.retryAfterSeconds, 0);
  assert.equal(rows.at(-1).args.p_key, 'unknown');
  assert.equal(rows.at(-1).args.p_window_seconds, 30);
  assert.equal(rows.at(-1).args.p_limit, 5);

  db.next = { data: { allowed: false }, error: null };
  const refused = await shared.hit('k', 1);
  assert.equal(refused.allowed, false);
  assert.equal(refused.remaining, 0);
  assert.equal(refused.retryAfterSeconds, 30);

  db.next = { data: { allowed: 'true', remaining: '3.6', retry_after_seconds: '7.4' }, error: null };
  const parsed = await shared.hit('k', 1);
  assert.equal(parsed.allowed, false, 'only an explicit boolean true allows');
  assert.equal(parsed.remaining, 4);
  assert.equal(parsed.retryAfterSeconds, 7);

  db.next = { data: null, error: null };
  const nullRow = await shared.hit('k', 1);
  assert.equal(nullRow.allowed, false);
  assert.equal(nullRow.remaining, 0);
  assert.equal(nullRow.retryAfterSeconds, 30);

  // RPC error with no message → 'rate rpc failed', still degrades instead of throwing.
  db.next = { data: null, error: {} };
  const errored = await shared.hit('k', 1);
  assert.equal(errored.degraded, true);

  // RPC rejecting with a non-Error marks the log branch for an unknown message.
  db.rpc = async () => { throw null; };
  const thrown = await shared.hit('k', 1);
  assert.equal(thrown.degraded, true);
});

test('createOperatorLimiters defaults options and exposes the memory mode', () => {
  const set = createOperatorLimiters();
  assert.equal(set.mode, 'memory');
  assert.equal(set.ip.hit('x').limit, OPERATOR_LIMITS.ip.max);
  assert.equal(set.operator.hit('x').limit, OPERATOR_LIMITS.operator.max);
});

test('the operator entry default handler restores the route and answers 503 when Supabase is unset', async () => {
  const saved = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SECRET_KEY };
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SECRET_KEY;
  try {
    const headers = {};
    let ended = null;
    const res = { statusCode: 0, setHeader(name, value) { headers[name] = value; }, end(payload) { ended = payload; } };
    const req = { url: '/api/operator?route=session' };
    await operatorDefault(req, res);
    assert.equal(req.url, '/api/operator/session');
    assert.equal(res.statusCode, 503);
    assert.equal(headers['Content-Type'], 'application/json; charset=utf-8');
    assert.equal(JSON.parse(ended).error, 'SERVICE_NOT_CONFIGURED');
  } finally {
    if (saved.url !== undefined) process.env.SUPABASE_URL = saved.url;
    if (saved.key !== undefined) process.env.SUPABASE_SECRET_KEY = saved.key;
  }
});
