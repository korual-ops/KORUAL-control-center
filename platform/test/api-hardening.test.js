/* 표면 강화 — 레이트리밋 경계, 깨진 입력의 응답 모양, 헬스의 DB 판정, RLS 마이그레이션의 계약.
 *
 * These pin the three things the 2026-12-15 diagnosis could not see from outside:
 *  - a public POST with no limit at all (/api/quote) and a limit that only existed
 *    per serverless instance (the shared counter in public.operator_rate_windows);
 *  - a broken JSON body answered 400 with an empty body, and a text/plain body
 *    answered UNSUPPORTED_ACTION instead of 415;
 *  - /api/health answering 200 while the database behind /api/quote was gone.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { createQuoteHandler } from '../api/quote.js';
import { createB2BQuoteHandler } from '../api/b2b-quote.js';
import { createHealthHandler } from '../api/health.js';
import { createApiRateLimiter, API_RATE_LIMITS } from '../lib/api-rate-limit.mjs';

const SILENT = { error() {} };

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function request(overrides) {
  return Object.assign({ method: 'POST', headers: {}, query: {}, body: {} }, overrides);
}

/** PostgREST that answers every table with "no rows". */
function emptyRest() {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    return { ok: true, status: 200, json: async () => [] };
  };
  impl.calls = calls;
  return impl;
}

function fakeStore(outcome) {
  return {
    configured: true,
    inserts: [],
    async insert(record) { this.inserts.push(record); return outcome || { ok: true }; },
  };
}

const B2B_ENV = { KORUAL_B2B_QUOTE_ENABLED: 'true' };
const VALID_B2B = {
  company: '호텔오라 인천',
  contact_name: '김지배',
  phone: '032-123-4567',
  region: '인천 중구 공항대로 1',
  quantity: 30,
  consent: true,
};

/* ---- 레이트리밋 ---------------------------------------------------------- */

test('a limit of N allows N and refuses N+1, on the shared or the local counter', async () => {
  const limiter = createApiRateLimiter({ env: {}, surface: 'quote', max: 3, windowMs: 60000, now: () => 1000, log: SILENT });
  assert.equal(limiter.mode, 'memory');

  const verdicts = [];
  for (let i = 0; i < 4; i += 1) verdicts.push(await limiter.hit('quote:203.0.113.1', 1));

  assert.equal(verdicts[0].allowed, true, '한도−1');
  assert.equal(verdicts[1].allowed, true);
  assert.equal(verdicts[2].allowed, true, '한도');
  assert.equal(verdicts[3].allowed, false, '한도+1');
  assert.equal(verdicts[3].retryAfterSeconds, 60);
  assert.equal(verdicts[3].limit, 3);

  // 한도에 걸린 사람이 다른 사람을 막지 않는다.
  assert.equal((await limiter.hit('quote:203.0.113.2', 1)).allowed, true);
});

test('the counter moves to public.operator_rate_windows when Supabase is configured', async () => {
  const rpcCalls = [];
  const fetchImpl = async (url, init) => {
    rpcCalls.push({ url: String(url), body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ allowed: true, remaining: 9, retry_after_seconds: 0, limit: 10, window_ms: 60000 }) };
  };
  const limiter = createApiRateLimiter({
    env: { SUPABASE_URL: 'https://oycuijyfnzsgyoisldki.supabase.co', SUPABASE_SECRET_KEY: 'service-key' },
    surface: 'b2b', max: 10, windowMs: 60000, fetchImpl: fetchImpl, log: SILENT,
  });

  assert.equal(limiter.mode, 'postgres');
  const verdict = await limiter.hit('b2b:203.0.113.5', 1);

  assert.equal(verdict.allowed, true);
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].url, 'https://oycuijyfnzsgyoisldki.supabase.co/rest/v1/rpc/operator_rate_hit');
  assert.deepEqual(rpcCalls[0].body, { p_key: 'b2b:203.0.113.5', p_window_seconds: 60, p_limit: 10, p_cost: 1 });
});

test('a hung rate-limit RPC times out and falls back to the instance budget', { timeout: 3000 }, async () => {
  const seen = { calls: 0, signal: null };
  const fetchImpl = (url, init) => {
    seen.calls += 1;
    seen.signal = init?.signal || null;
    return new Promise((resolve, reject) => {
      if (!seen.signal) return; // no signal would hang the request forever
      const keepAlive = setTimeout(() => {
        const error = new Error('stub: the abort signal never fired');
        error.name = 'TypeError';
        reject(error);
      }, 2000);
      seen.signal.addEventListener('abort', () => {
        clearTimeout(keepAlive);
        const error = new Error('The operation was aborted due to timeout');
        error.name = 'TimeoutError';
        reject(error);
      });
    });
  };
  const limiter = createApiRateLimiter({
    env: { SUPABASE_URL: 'https://oycuijyfnzsgyoisldki.supabase.co', SUPABASE_SECRET_KEY: 'service-key' },
    surface: 'quote', max: 2, windowMs: 60000, fetchImpl: fetchImpl, log: SILENT, now: () => 12345, rpcTimeoutMs: 40,
  });

  const first = await limiter.hit('quote:203.0.113.20', 1);
  const second = await limiter.hit('quote:203.0.113.20', 1);
  const third = await limiter.hit('quote:203.0.113.20', 1);

  assert.equal(first.allowed, true);
  assert.equal(first.degraded, true, 'the fallback bucket answered after the RPC timed out');
  assert.ok(seen.signal, 'the RPC fetch must carry an abort signal');
  assert.equal(second.allowed, true);
  assert.equal(third.allowed, false, 'still limited, just per instance');
});

test('a broken counter falls back to the instance budget instead of letting everyone through', async () => {
  const fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({ message: 'boom' }) });
  const limiter = createApiRateLimiter({
    env: { SUPABASE_URL: 'https://oycuijyfnzsgyoisldki.supabase.co', SUPABASE_SECRET_KEY: 'service-key' },
    surface: 'quote', max: 2, windowMs: 60000, fetchImpl: fetchImpl, log: SILENT, now: () => 5000,
  });

  const first = await limiter.hit('quote:203.0.113.9', 1);
  const second = await limiter.hit('quote:203.0.113.9', 1);
  const third = await limiter.hit('quote:203.0.113.9', 1);

  assert.equal(first.degraded, true, 'the caller is told the shared counter is unavailable');
  assert.equal(second.allowed, true);
  assert.equal(third.allowed, false, 'the request is still limited, just per instance');
});

test('an answer that is not the documented object is treated as a failure, not as "allowed"', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => [] });
  const limiter = createApiRateLimiter({
    env: { SUPABASE_URL: 'https://oycuijyfnzsgyoisldki.supabase.co', SUPABASE_SECRET_KEY: 'service-key' },
    surface: 'quote', max: 1, windowMs: 60000, fetchImpl: fetchImpl, log: SILENT, now: () => 7000,
  });
  await limiter.hit('quote:203.0.113.11', 1);
  const second = await limiter.hit('quote:203.0.113.11', 1);
  assert.equal(second.degraded, true);
  assert.equal(second.allowed, false);
});

test('/api/quote answers 429 with Retry-After once the caller is over the limit', async () => {
  const limiter = createApiRateLimiter({ env: {}, surface: 'quote', max: 1, windowMs: 60000, now: () => 9000, log: SILENT });
  const env = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'k' };
  const handler = createQuoteHandler({ env: env, fetchImpl: emptyRest(), limiter: limiter });

  const first = makeRes();
  await handler.handle(request({ headers: { 'x-forwarded-for': '203.0.113.20' }, body: { action: 'quotes', request: { service: '입주청소' } } }), first);
  assert.equal(first.statusCode, 200);

  const second = makeRes();
  await handler.handle(request({ headers: { 'x-forwarded-for': '203.0.113.20' }, body: { action: 'quotes', request: { service: '입주청소' } } }), second);
  assert.equal(second.statusCode, 429);
  assert.equal(second.body.ok, false);
  assert.equal(second.body.code, 'RATE_LIMITED');
  assert.equal(second.headers['Retry-After'], '60');
  assert.equal(second.headers['Cache-Control'], 'no-store');

  // /api/quote 의 한도는 /api/b2b-quote 의 한도와 별개다.
  assert.ok(API_RATE_LIMITS.quote.max >= API_RATE_LIMITS.b2b.max);
});

/* ---- 요청 형식 ----------------------------------------------------------- */

test('a body that is not JSON is answered with a JSON 400, not an empty one', async () => {
  const handler = createQuoteHandler({ env: {}, fetchImpl: emptyRest(), limiter: createApiRateLimiter({ env: {}, log: SILENT }) });

  const res = makeRes();
  await handler.handle(request({ headers: { 'content-type': 'application/json' }, body: 'not json' }), res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'INVALID_JSON');
  assert.equal(res.body.ok, false);
});

test('a JSON getter that throws (the Vercel runtime on malformed input) is caught', async () => {
  const handler = createQuoteHandler({ env: {}, fetchImpl: emptyRest(), limiter: createApiRateLimiter({ env: {}, log: SILENT }) });
  const req = { method: 'POST', headers: { 'content-type': 'application/json' }, query: {} };
  Object.defineProperty(req, 'body', { get() { throw new SyntaxError('Unexpected token n'); } });

  const res = makeRes();
  await handler.handle(req, res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'INVALID_JSON');
});

test('a content type the endpoints do not parse is refused with 415', async () => {
  const quote = createQuoteHandler({ env: {}, fetchImpl: emptyRest(), limiter: createApiRateLimiter({ env: {}, log: SILENT }) });
  const quoteRes = makeRes();
  await quote.handle(request({ headers: { 'content-type': 'text/plain' }, body: 'hello' }), quoteRes);
  assert.equal(quoteRes.statusCode, 415);
  assert.equal(quoteRes.body.code, 'UNSUPPORTED_MEDIA_TYPE');

  const b2b = createB2BQuoteHandler({ env: B2B_ENV, store: fakeStore(), now: () => new Date(0), log: SILENT });
  const b2bRes = makeRes();
  await b2b.handle(request({ headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'company=x' }), b2bRes);
  assert.equal(b2bRes.statusCode, 415);
  assert.equal(b2bRes.body.code, 'UNSUPPORTED_MEDIA_TYPE');
});

test('a validation failure is 422 with the field named, and keeps the legacy error code', async () => {
  const handler = createB2BQuoteHandler({ env: B2B_ENV, store: fakeStore(), now: () => new Date('2026-12-15T00:00:00Z'), log: SILENT });

  const res = makeRes();
  await handler.handle(request({ headers: { 'content-type': 'application/json' }, body: { ...VALID_B2B, phone: 'call me' } }), res);

  assert.equal(res.statusCode, 422);
  assert.equal(res.body.code, 'VALIDATION_FAILED');
  assert.equal(res.body.error, 'INVALID_PHONE', 'platform/storefront.js still reads error');
  assert.deepEqual(res.body.fields, [{ field: 'phone', code: 'INVALID_PHONE' }]);

  const quantity = makeRes();
  await handler.handle(request({ body: { ...VALID_B2B, quantity: 25 } }), quantity);
  assert.equal(quantity.statusCode, 422);
  assert.deepEqual(quantity.body.fields, [{ field: 'quantity', code: 'QUANTITY_NOT_PRICED' }]);
  assert.deepEqual(quantity.body.accepted, [10, 30, 50, 100], '고객이 고를 수 있는 수량은 그대로 알려준다');
});

test('a request object that is not an object is a 422 rather than a silent empty comparison', async () => {
  const handler = createQuoteHandler({ env: {}, fetchImpl: emptyRest(), limiter: createApiRateLimiter({ env: {}, log: SILENT }) });
  const res = makeRes();
  await handler.handle(request({ body: { action: 'quotes', request: '입주청소' } }), res);

  assert.equal(res.statusCode, 422);
  assert.equal(res.body.code, 'VALIDATION_FAILED');
  assert.deepEqual(res.body.fields, [{ field: 'request', code: 'INVALID_REQUEST' }]);
});

/* ---- 헬스 ---------------------------------------------------------------- */

const GAS_ENV = {
  KORUAL_GAS_URL: 'https://script.google.com/macros/s/x/exec',
  KORUAL_GAS_SECRET: 'gas-secret',
  KORUAL_INTERNAL_API_TOKEN: 'x'.repeat(32),
};

test('health answers 200 with the database timing when the database answers', async () => {
  let now = 1000;
  const handler = createHealthHandler({
    env: { ...GAS_ENV, SUPABASE_URL: 'https://oycuijyfnzsgyoisldki.supabase.co', SUPABASE_SECRET_KEY: 'k' },
    now: () => (now += 42),
    fetchImpl: async (url) => {
      assert.match(String(url), /\/rest\/v1\/service_categories\?select=id&limit=1$/);
      return { ok: true, status: 200, json: async () => [{ id: 'c-1' }] };
    },
  });

  const res = makeRes();
  await handler.handle({}, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.upstream, 'ready');
  assert.equal(res.body.db.ok, true);
  assert.equal(typeof res.body.db.ms, 'number');
  const serialized = JSON.stringify(res.body);
  assert.equal(serialized.includes('oycuijyfnzsgyoisldki'), false, '헬스 응답에 프로젝트 URL을 노출하지 않는다');
});

test('health answers 503 when the database is configured and does not answer', async () => {
  const handler = createHealthHandler({
    env: { ...GAS_ENV, SUPABASE_URL: 'https://oycuijyfnzsgyoisldki.supabase.co', SUPABASE_SECRET_KEY: 'k' },
    fetchImpl: async () => { throw Object.assign(new Error('fetch failed'), { name: 'TypeError' }); },
  });

  const res = makeRes();
  await handler.handle({}, res);

  assert.equal(res.statusCode, 503);
  assert.equal(res.body.ok, false, '모니터는 ok만 읽으므로 여기서도 false여야 한다');
  assert.equal(res.body.db.ok, false);
  assert.equal(res.body.db.code, 'DB_UNREACHABLE');
});

test('health answers 503 when the database rejects the probe', async () => {
  const handler = createHealthHandler({
    env: { ...GAS_ENV, SUPABASE_URL: 'https://oycuijyfnzsgyoisldki.supabase.co', SUPABASE_SECRET_KEY: 'k' },
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ message: 'Invalid API key' }) }),
  });
  const res = makeRes();
  await handler.handle({}, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.db.code, 'DB_401');
});

test('a database that is not configured keeps health at 200 but says so', async () => {
  const handler = createHealthHandler({ env: GAS_ENV, fetchImpl: async () => { throw new Error('should not be called'); } });
  const res = makeRes();
  await handler.handle({}, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.db.configured, false);
  assert.equal(res.body.degraded, true);
});

test('KORUAL_HEALTH_DB=off skips the probe without failing health', async () => {
  const handler = createHealthHandler({
    env: {
      ...GAS_ENV,
      SUPABASE_URL: 'https://oycuijyfnzsgyoisldki.supabase.co',
      SUPABASE_SECRET_KEY: 'k',
      KORUAL_HEALTH_DB: 'off',
    },
    fetchImpl: async () => { throw new Error('should not be called'); },
  });
  const res = makeRes();
  await handler.handle({}, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.db.skipped, true);
});

test('the old health contract is unchanged: missing upstream configuration is still 503', async () => {
  const handler = createHealthHandler({ env: { ...GAS_ENV, KORUAL_INTERNAL_API_TOKEN: 'short' } });
  const res = makeRes();
  await handler.handle({}, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.upstream, 'not-configured');
  assert.equal(res.body.ok, false);
});

/* ---- RLS 마이그레이션의 계약 ---------------------------------------------- */

const RLS_SQL = await readFile(new URL('../db/migrations/20261215_enable_rls_all_tables.sql', import.meta.url), 'utf8');
const RLS_DOWN = await readFile(new URL('../db/migrations/20261215_enable_rls_all_tables_down.sql', import.meta.url), 'utf8');

const EXPECTED_TABLES = [
  'bookings', 'customer_consents', 'customers', 'disputes', 'payment_transactions',
  'price_benchmarks', 'price_estimates', 'provider_quotes', 'provider_service_areas',
  'provider_services', 'providers', 'quote_items', 'quote_scorecards',
  'recommendation_runs', 'refund_requests', 'reviews', 'service_categories',
  'service_events', 'service_requests', 'settlements', 'transaction_ledger',
];

/** SQL 본문만 본다: 주석에 적힌 말은 계약이 아니다. */
function sqlBody(sql) {
  return sql.replace(/--[^\n]*/g, '');
}

function tablesIn(sql, verb) {
  const re = new RegExp(`alter\\s+table\\s+(?:if\\s+exists\\s+)?public\\.([a-z0-9_]+)\\s+${verb}\\s+row\\s+level\\s+security`, 'gi');
  const names = new Set();
  let match;
  while ((match = re.exec(sql)) !== null) names.add(match[1]);
  return [...names].sort();
}

test('the RLS migration covers exactly the 21 tables that were measured as open', () => {
  const covered = tablesIn(RLS_SQL, 'enable');
  assert.deepEqual(covered, [...EXPECTED_TABLES].sort());
  assert.equal(RLS_SQL.includes('begin;'), true);
  assert.equal(RLS_SQL.includes('commit;'), true);
});

test('the rollback touches the same tables in the other direction', () => {
  assert.deepEqual(tablesIn(RLS_DOWN, 'disable'), [...EXPECTED_TABLES].sort());
});

test('the migration revokes the browser roles and grants nothing back', () => {
  for (const table of EXPECTED_TABLES) {
    assert.match(
      RLS_SQL,
      new RegExp(`revoke all on table public\\.${table}\\s+from anon, authenticated`, 'i'),
      `${table}: anon·authenticated 권한을 걷어내는 줄이 없다`
    );
  }
  // 고객 화면은 이 테이블들을 직접 읽지 않는다. 공개 SELECT 정책이 몰래 들어오면 실패한다.
  const body = sqlBody(RLS_SQL);
  assert.equal(/create\s+policy/i.test(body), false);
  assert.equal(/grant\s+(select|all)/i.test(body), false);
});

test('the migration refuses to commit while any public table is still open', () => {
  assert.match(RLS_SQL, /relrowsecurity = false/);
  assert.match(RLS_SQL, /raise exception 'RLS migration aborted: still unprotected/);
});
