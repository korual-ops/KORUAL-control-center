/* /api/quote 의 지역 필터 — 입력이 PostgREST 논리 트리를 깨거나 넓히지 않는다.
 *
 * The region is free text a customer types (`#homeRequestRegion`, "필요한 서비스와
 * 지역을 입력해주세요"), and it was interpolated straight into
 * `or=(region.ilike.*<region>*,regions.cs.{<region>})`. PostgREST splits a logic
 * tree at `,` and closes it at `)`, so:
 *   - "인천(중구)" closed the group early → PGRST100 → the endpoint answered 502
 *     for a request that only had punctuation in it;
 *   - "인천*,id.not.is.null" added a condition that is true for every row, so the
 *     region filter disappeared and every verified provider in the category could
 *     be compared;
 *   - "인천, 서울" was read as a second condition.
 * These tests pin the value as data: quoted when PostgREST would read it as
 * syntax, and a comma meaning "these regions", not "one more condition".
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createQuoteHandler, regionOrFilter } from '../api/quote.js';
import { createApiRateLimiter } from '../lib/api-rate-limit.mjs';

const SILENT = { error() {} };
const ENV = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'test-key' };
const CATEGORY = { id: 'eefed753-1b4e-4137-a341-5d8052f05506', slug: 'move-in-cleaning', name: '입주청소', active: true };
const PROVIDER = {
  id: 'p-1',
  business_name: '호텔오라 협력사',
  region: '인천 중구',
  regions: ['인천 중구'],
  rating: 4.6,
  review_count: 12,
  active: true,
  verified: true,
  service_category_ids: [CATEGORY.id],
};
const QUOTE = {
  id: 'q-1',
  provider_id: 'p-1',
  status: 'SUBMITTED',
  total_amount: 120000,
  quality_score: 72,
  quote_expires_at: '2099-01-01T00:00:00.000Z',
};

/** 중첩 없이 or= 그룹의 최상위 조건 수를 센다(따옴표 안의 쉼표는 문법이 아니다). */
function topLevelConditions(filter) {
  const inner = filter.slice(1, -1);
  const conditions = [];
  let quoted = false;
  let current = '';
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];
    if (quoted) {
      current += char;
      if (char === '\\' && index + 1 < inner.length) { current += inner[index + 1]; index += 1; continue; }
      if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') { quoted = true; current += char; continue; }
    if (char === ',') { conditions.push(current); current = ''; continue; }
    current += char;
  }
  conditions.push(current);
  return conditions;
}

/** 따옴표 밖의 괄호만 센다 — 값 안의 괄호는 문법이 아니다. */
function unbalancedGroup(filter) {
  let depth = 0;
  let quoted = false;
  for (let index = 0; index < filter.length; index += 1) {
    const char = filter[index];
    if (quoted) {
      if (char === '\\') { index += 1; continue; }
      if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
  }
  return depth;
}

test('a plain region asks for exactly what it asked before (no behaviour change)', () => {
  assert.equal(
    regionOrFilter('인천 중구'),
    '(region.ilike.*인천 중구*,regions.cs.{인천 중구})'
  );
  assert.equal(regionOrFilter('  인천   중구  '), '(region.ilike.*인천 중구*,regions.cs.{인천 중구})');
});

test('no region means no filter', () => {
  assert.equal(regionOrFilter(''), null);
  assert.equal(regionOrFilter('   '), null);
  assert.equal(regionOrFilter(undefined), null);
});

test('parentheses in a region are data, not the end of the or= group', () => {
  const filter = regionOrFilter('인천(중구)');
  assert.equal(filter, '(region.ilike."*인천(중구)*")');
  assert.equal(unbalancedGroup(filter), 0);
  assert.equal(topLevelConditions(filter).length, 1);
});

test('a comma means two regions to compare, not a second condition', () => {
  assert.equal(
    regionOrFilter('인천, 서울'),
    '(region.ilike.*인천*,regions.cs.{인천},region.ilike.*서울*,regions.cs.{서울})'
  );
  assert.equal(topLevelConditions(regionOrFilter('인천, 서울')).length, 4);
});

test('a filter operator typed into the region cannot add a condition', () => {
  const filter = regionOrFilter('인천*,id.not.is.null');
  const conditions = topLevelConditions(filter);
  // 쉼표는 "지역 여러 개"로 읽히므로 조건이 하나 늘 수는 있다 — 그러나 그 조각도
  // `id.not.is.null` 같은 조건이 아니라 ilike 값 하나로만 들어간다(모든 행을 맞추는
  // 조건이 생겨 지역 필터가 사라지는 일은 없다).
  for (const condition of conditions) {
    assert.match(condition, /^(region\.ilike\.|regions\.cs\.\{)/, `${condition} is not one of our two filters`);
  }
  assert.equal(filter.includes(',id.not.is.null,'), false, 'the operator is not a condition of its own');
  assert.equal(filter, '(region.ilike.*인천**,region.ilike."*id.not.is.null*")');
  assert.equal(unbalancedGroup(filter), 0);
});

test('a quote or a backslash is escaped, so it cannot leave the quoted value', () => {
  const filter = regionOrFilter('인천" 서울');
  assert.equal(filter, '(region.ilike."*인천\\" 서울*")');
  assert.equal(topLevelConditions(filter).length, 1);
  assert.equal(regionOrFilter('인천\\중구'), '(region.ilike."*인천\\\\중구*")');
});

test('a dot or a colon is quoted as well — PostgREST reserves them too', () => {
  assert.equal(regionOrFilter('인천.중구'), '(region.ilike."*인천.중구*")');
  assert.equal(regionOrFilter('인천:중구'), '(region.ilike."*인천:중구*")');
});

test('at most three regions are read from one field', () => {
  const filter = regionOrFilter('인천, 서울, 부산, 대구');
  assert.equal(filter.includes('대구'), false);
  assert.equal(filter.includes('부산'), true);
});

/* ---- 핸들러를 통과했을 때 ------------------------------------------------ */

function stubRest() {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    const table = String(url).split('/rest/v1/')[1].split('?')[0];
    const rows = table === 'service_categories' ? [CATEGORY]
      : table === 'providers' ? [PROVIDER]
        : table === 'provider_quotes' ? [QUOTE]
          : [];
    return { ok: true, status: 200, json: async () => rows };
  };
  impl.calls = calls;
  return impl;
}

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

test('a punctuated region still returns the comparison, and sends a parseable or= filter', async () => {
  const fetchImpl = stubRest();
  const handler = createQuoteHandler({
    env: ENV,
    fetchImpl: fetchImpl,
    limiter: createApiRateLimiter({ env: {}, surface: 'quote', log: SILENT }),
  });

  const res = makeRes();
  await handler.handle({
    method: 'POST',
    headers: {},
    query: {},
    body: { action: 'quotes', request: { service: '입주청소', region: '인천(중구)' } },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.quotes.length, 1, 'the provider and its quote are still compared');
  assert.equal(res.body.quotes[0].total_amount, 120000);

  const providerCall = fetchImpl.calls.find((url) => url.includes('/providers'));
  assert.ok(providerCall, 'providers are still queried');
  const or = new URL(providerCall).searchParams.get('or');
  assert.equal(or, '(region.ilike."*인천(중구)*")');
  assert.equal(or.includes('(중구') && unbalancedGroup(or) !== 0, false);
  // 다른 조건은 그대로다.
  assert.match(providerCall, /active=eq\.true/);
  assert.match(providerCall, /verified=eq\.true/);
});

test('a region with no usable words does not widen the query', async () => {
  const fetchImpl = stubRest();
  const handler = createQuoteHandler({
    env: ENV,
    fetchImpl: fetchImpl,
    limiter: createApiRateLimiter({ env: {}, surface: 'quote', log: SILENT }),
  });

  const res = makeRes();
  await handler.handle({
    method: 'POST',
    headers: {},
    query: {},
    body: { action: 'quotes', request: { service: '입주청소', region: '()' } },
  }, res);

  assert.equal(res.statusCode, 200);
  const providerCall = fetchImpl.calls.find((url) => url.includes('/providers'));
  const or = new URL(providerCall).searchParams.get('or');
  assert.equal(or, '(region.ilike."*()*")', 'a nonsense region stays a literal, not an empty condition list');
  assert.equal(topLevelConditions(or).length, 1);
});
