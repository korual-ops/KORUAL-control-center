/* /api/quote 의 나머지 갈래 — ping·메서드·요청 모양·정렬·필터 제외·업스트림 오류.
 *
 * 정상 비교 경로는 quote-api/quote-service-matching 테스트가 본다. 여기서는
 * 고객이 보낼 수 있는 어긋난 입력과 업체·견적 행의 빈 필드가 응답을 500이나
 * 빈 비교표로 만들지 않는지 고정한다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuoteHandler, regionOrFilter } from '../api/quote.js';

const SILENT = { warn() {}, error() {}, info() {} };
const CLEANING = { id: 'eefed753-1b4e-4137-a341-5d8052f05506', slug: 'move-in-cleaning', name: '입주청소', active: true };
const MOVING = { id: '15ff8e50-afc2-4d0c-a8bd-0c7c8610c2b1', slug: 'moving', name: '이사', active: true };
const CATEGORIES = [CLEANING, MOVING];

const PROVIDER = {
  id: 'p-1',
  business_name: '호텔오라 협력사',
  region: '인천 중구',
  regions: ['인천 중구'],
  rating: 4.6,
  review_count: 12,
  verified: true,
  service_category_ids: [CLEANING.id]
};

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

/** A PostgREST stand-in. `tables` may hold arrays or a value to return as-is. */
function stubFetch(tables, calls) {
  return async (url) => {
    calls.push(String(url));
    const table = String(url).split('/rest/v1/')[1].split('?')[0];
    const rows = table === 'service_categories'
      ? (tables.service_categories || CATEGORIES)
      : (table in tables ? tables[table] : []);
    if (rows && rows.__throw) throw rows.__throw;
    if (rows && rows.__status) return { ok: false, status: rows.__status, json: async () => null };
    if (rows && rows.__badJson) return { ok: true, status: 200, json: async () => { throw new Error('not json'); } };
    return { ok: true, status: 200, json: async () => rows };
  };
}

async function call(handler, request) {
  const res = makeRes();
  await handler.handle(request, res);
  return res;
}

function handlerFor(tables, options = {}) {
  const calls = [];
  const handler = createQuoteHandler({
    env: options.env || { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'test-key' },
    fetchImpl: stubFetch(tables, calls),
    log: SILENT,
    now: options.now
  });
  return { handler, calls };
}

const REQUEST_QUOTES = { action: 'quotes', request: { service: '입주청소' } };

test('GET ping answers service metadata and reports the configured state', async () => {
  const { handler } = handlerFor({}, { env: { NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_KEY: 'k' } });
  const res = await call(handler, { method: 'GET', query: { action: 'ping' }, headers: {} });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.service, 'korual-quote');
  assert.equal(res.body.configured, true);
  assert.equal(typeof res.body.rate_limit, 'string');

  const { handler: bare } = handlerFor({}, { env: {} });
  const bareRes = await call(bare, { method: 'GET', query: { action: 'ping' }, headers: {} });
  assert.equal(bareRes.body.configured, false);
});

test('GET without the ping action, GET without query, and other methods answer 405 with Allow', async () => {
  const { handler } = handlerFor({});
  for (const request of [
    { method: 'GET', query: {}, headers: {} },
    { method: 'GET', headers: {} },
    { method: 'PUT', query: { action: 'ping' }, headers: {} }
  ]) {
    const res = await call(handler, request);
    assert.equal(res.statusCode, 405);
    assert.equal(res.body.error, 'METHOD_NOT_ALLOWED');
  }
});

test('POST ping is accepted without touching upstream', async () => {
  const { handler, calls } = handlerFor({});
  const res = await call(handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {},
    body: { action: 'ping' }
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, service: 'korual-quote' });
  assert.equal(calls.length, 0);
});

test('an unknown or missing action is 400 UNSUPPORTED_ACTION', async () => {
  const { handler } = handlerFor({});
  for (const body of [{ action: 'nope' }, {}, { action: 5 }]) {
    const res = await call(handler, {
      method: 'POST', headers: { 'content-type': 'application/json' }, query: {}, body
    });
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.equal(res.body.error, 'UNSUPPORTED_ACTION');
  }
});

test('a request without service or raw text asks for clarification before any upstream read', async () => {
  const { handler, calls } = handlerFor({});
  const res = await call(handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {},
    body: { action: 'quotes' }
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.notice, 'NEEDS_SERVICE_CLARIFICATION');
  assert.equal(res.body.intent_quality, 'needs_info');
  assert.equal(calls.length, 0);

  const nullBody = await call(handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {},
    body: { action: 'quotes', request: null }
  });
  assert.equal(nullBody.body.notice, 'NEEDS_SERVICE_CLARIFICATION');
});

test('a free-text raw request resolves its category; unknown text is SERVICE_NOT_COVERED', async () => {
  const ok = handlerFor({
    providers: [PROVIDER],
    provider_quotes: [{ id: 'q-1', provider_id: 'p-1', total_amount: 100000 }]
  });
  const resolved = await call(ok.handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {},
    body: { action: 'quotes', request: { raw: '20평 아파트 입주청소 견적' } }
  });
  assert.equal(resolved.statusCode, 200);
  assert.equal(resolved.body.quotes.length, 1);

  const none = handlerFor({});
  const uncovered = await call(none.handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {},
    body: { action: 'quotes', request: { raw: '우주여행 예약' } }
  });
  assert.equal(uncovered.body.notice, 'SERVICE_NOT_COVERED');
  assert.deepEqual(uncovered.body.supported_services, ['입주청소', '이사']);
});

test('upstream failures map to 502 with the upstream code, or 503 when Supabase is unset', async () => {
  const { handler: unset } = handlerFor({}, { env: {} });
  const noConfig = await call(unset, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {},
    body: REQUEST_QUOTES
  });
  assert.equal(noConfig.statusCode, 503);
  assert.equal(noConfig.body.error, 'SUPABASE_NOT_CONFIGURED');

  const failing = handlerFor({ service_categories: { __status: 500 } });
  const upstream = await call(failing.handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {},
    body: REQUEST_QUOTES
  });
  assert.equal(upstream.statusCode, 502);
  assert.equal(upstream.body.error, 'UPSTREAM_500');
  assert.equal(upstream.body.code, 'UPSTREAM_500');

  const badJson = handlerFor({ service_categories: { __badJson: true } });
  const quoteFailed = await call(badJson.handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {},
    body: REQUEST_QUOTES
  });
  assert.equal(quoteFailed.statusCode, 502);
  assert.equal(quoteFailed.body.error, 'QUOTE_FAILED');
});

test('a fetch that throws a null or nameless error is still UPSTREAM_UNAVAILABLE', async () => {
  const handler = createQuoteHandler({
    env: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'test-key' },
    fetchImpl: async () => { throw null; },
    log: SILENT
  });
  const res = await call(handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {}, body: REQUEST_QUOTES
  });
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.error, 'UPSTREAM_UNAVAILABLE');
});

test('the quote read still works when AbortSignal.timeout is missing', async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'AbortSignal');
  let seenSignal = 'unset';
  Object.defineProperty(globalThis, 'AbortSignal', { value: {}, configurable: true, writable: true });
  try {
    const handler = createQuoteHandler({
      env: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'test-key' },
      fetchImpl: async (url, init) => {
        if (String(url).includes('/service_categories')) {
          seenSignal = init.signal;
          return { ok: true, status: 200, json: async () => [] };
        }
        return { ok: true, status: 200, json: async () => [] };
      },
      log: SILENT
    });
    const res = await call(handler, {
      method: 'POST', headers: { 'content-type': 'application/json' }, query: {}, body: REQUEST_QUOTES
    });
    assert.equal(res.statusCode, 200);
  } finally {
    if (saved) Object.defineProperty(globalThis, 'AbortSignal', saved);
    else delete globalThis.AbortSignal;
  }
  assert.equal(seenSignal, undefined);
});

test('non-array provider/quote rows and providers without ids do not leak into the comparison', async () => {
  const notArray = handlerFor({ providers: { message: 'unexpected' } });
  const res1 = await call(notArray.handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {}, body: REQUEST_QUOTES
  });
  assert.equal(res1.body.notice, 'NO_ELIGIBLE_PROVIDER');

  const noIds = handlerFor({
    providers: [{ business_name: '이름만', service_category_ids: [CLEANING.id] }],
    provider_quotes: []
  });
  const res2 = await call(noIds.handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {}, body: REQUEST_QUOTES
  });
  assert.equal(res2.body.notice, 'NO_ELIGIBLE_PROVIDER');

  const otherCategory = handlerFor({
    providers: [Object.assign({}, PROVIDER, { service_category_ids: [MOVING.id] })],
    provider_quotes: []
  });
  const res3 = await call(otherCategory.handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {}, body: REQUEST_QUOTES
  });
  assert.equal(res3.body.notice, 'NO_ELIGIBLE_PROVIDER');

  const quotesNotArray = handlerFor({ providers: [PROVIDER], provider_quotes: { nope: true } });
  const res4 = await call(quotesNotArray.handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {}, body: REQUEST_QUOTES
  });
  assert.equal(res4.body.notice, 'NO_ELIGIBLE_PROVIDER');
});

test('quotes with missing amounts fall back to amount/quoted_price or are dropped when unpriced', async () => {
  const { handler } = handlerFor({
    providers: [PROVIDER],
    provider_quotes: [
      { id: 'q-a', provider_id: 'p-1', amount: 111000 },
      { id: 'q-b', provider_id: 'p-1', quoted_price: '222000' },
      { id: 'q-c', provider_id: 'p-1', total_amount: 'not-number' },
      { id: 'q-d', provider_id: 'p-1' }
    ]
  });
  const res = await call(handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {}, body: REQUEST_QUOTES
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.quotes.map((q) => q.total_amount).sort((a, b) => a - b), [111000, 222000]);
});

test('budget_cap and excluded provider keys drop matching quotes only', async () => {
  const tables = {
    providers: [PROVIDER],
    provider_quotes: [
      { id: 'q-1', provider_key: 'keep-key', provider_id: 'p-1', total_amount: 100000 },
      { id: 'q-2', provider_key: 'drop-key', provider_id: 'p-1', total_amount: 100000 },
      { id: 'q-3', provider_key: 'pricey-key', provider_id: 'p-1', total_amount: 900000 }
    ]
  };
  const { handler } = handlerFor(tables);
  const res = await call(handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {},
    body: { action: 'quotes', request: { service: '입주청소', budget_cap: 500000, exclude_provider_keys: ['drop-key', '', 77] } }
  });
  assert.equal(res.statusCode, 200);
  // drop-key excluded, pricey-key over budget, keep-key only.
  assert.equal(res.body.quotes.length, 1);
  assert.equal(res.body.quotes[0].key, 'keep-key');

  const excludedByKey = await call(handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {},
    body: { action: 'quotes', request: { service: '입주청소', exclude_provider_keys: ['keep-key'], budget_cap: 'not a number' } }
  });
  assert.equal(excludedByKey.body.quotes.length, 2);
});

test('sparse quote and provider rows get safe defaults (파트너, null valid_until, demo flags)', async () => {
  const sparseProvider = { id: 'p-2', service_category_ids: [CLEANING.id] };
  const tables = {
    providers: [sparseProvider],
    provider_quotes: [
      // provider_id missing from byId → `p` is {} → provider name default, demo from source_type
      { id: 'q-1', provider_id: 'ghost', total_amount: 1000, source_type: 'SAMPLE' },
      // explicit demo flags on quote and provider
      { id: 'q-2', provider_id: 'p-2', total_amount: 2000, is_demo: true },
      { id: 'q-3', provider_id: 'p-2', total_amount: 3000 }
    ]
  };
  const { handler } = handlerFor(tables);
  const res = await call(handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {}, body: REQUEST_QUOTES
  });
  assert.equal(res.statusCode, 200);
  const byId = Object.fromEntries(res.body.quotes.map((q) => [q.key, q]));
  assert.equal(byId['q-1'].provider_name, '파트너');
  assert.equal(byId['q-1'].demo, true);
  assert.equal(byId['q-1'].valid_until, null);
  assert.equal(byId['q-1'].tax_included, false);
  assert.equal(byId['q-1'].verified, false);
  assert.equal(byId['q-1'].review_count, null);
  assert.deepEqual(byId['q-1'].trust_flags, []);
  assert.equal(byId['q-1'].trust, null);
  assert.equal(byId['q-1'].rating, null);
  assert.equal(byId['q-1'].response_minutes, null);
  assert.equal(byId['q-1'].final_score, null);
  assert.equal(byId['q-1'].recommendation_run_id, null);
  assert.equal(byId['q-1'].source_type, 'SAMPLE');

  // A provider marked demo makes its quotes demo too.
  const demoProvider = handlerFor({
    providers: [Object.assign({}, sparseProvider, { is_demo: true, business_name: '데모업체' })],
    provider_quotes: [{ id: 'q-4', provider_id: 'p-2', total_amount: 4000 }]
  });
  const demoRes = await call(demoProvider.handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {}, body: REQUEST_QUOTES
  });
  assert.equal(demoRes.body.quotes[0].demo, true);
  assert.equal(demoRes.body.quotes[0].provider_name, '데모업체');
});

test('every sort mode orders by its own key and an unknown mode falls back to balanced', async () => {
  const tables = {
    providers: [PROVIDER],
    provider_quotes: [
      { id: 'q-1', provider_id: 'p-1', total_amount: 300, quality_score: 10, estimated_duration_minutes: 50, final_score: 40 },
      { id: 'q-2', provider_id: 'p-1', total_amount: 100, quality_score: 90, estimated_duration_minutes: 10, final_score: 80 },
      { id: 'q-3', provider_id: 'p-1', total_amount: 200, quality_score: 'unknown', estimated_duration_minutes: 'unknown', final_score: 'unknown' }
    ]
  };
  const rank = async (priority_mode) => {
    const { handler } = handlerFor(tables);
    const res = await call(handler, {
      method: 'POST', headers: { 'content-type': 'application/json' }, query: {},
      body: { action: 'quotes', request: { service: '입주청소', priority_mode } }
    });
    return res.body.quotes.map((q) => q.key);
  };
  assert.deepEqual(await rank('price'), ['q-2', 'q-3', 'q-1']);
  assert.deepEqual(await rank('trust'), ['q-2', 'q-1', 'q-3']);
  assert.deepEqual(await rank('speed'), ['q-2', 'q-1', 'q-3']);
  assert.deepEqual(await rank('balanced'), ['q-2', 'q-1', 'q-3']);
  assert.deepEqual(await rank('nonsense'), await rank('balanced'));
});

test('a request list field that is not an array is ignored and bundle strings are trimmed', async () => {
  const { handler, calls } = handlerFor({
    providers: [PROVIDER],
    provider_quotes: [{ id: 'q-1', provider_id: 'p-1', total_amount: 100000 }]
  });
  const res = await call(handler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, query: {},
    body: {
      action: 'quotes',
      request: {
        service: '입주청소', region: '인천 중구',
        bundle: [' 입주청소 ', '', 9, 'a'.repeat(100)],
        exclude_provider_keys: 'not-an-array',
        desired_date: '',
        priority_mode: 'price'
      }
    }
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.quotes.length, 1);
  assert.equal(calls.some((url) => url.includes('region')), true);
  assert.equal(regionOrFilter('인천 중구'), '(region.ilike.*인천 중구*,regions.cs.{인천 중구})');
});
