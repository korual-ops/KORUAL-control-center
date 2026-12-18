/* /api/quote — the customer's quote comparison.
 *
 * It was dead on arrival and the emptiness looked like missing data: the query
 * asked provider_quotes for status = 'available', a value the table's CHECK does
 * not allow (INVITED, SUBMITTED, SHORTLISTED, ACCEPTED, REJECTED, EXPIRED), so no
 * row could ever match and every request answered NO_ELIGIBLE_PROVIDER.
 *
 * These tests pin the query to the schema's own status list, so the two cannot
 * drift apart again, and check what the endpoint answers when there is nothing
 * to compare.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import handler, { QUOTABLE_STATUSES } from '../api/quote.js';

const schema = await readFile(new URL('../db/marketplace-schema.sql', import.meta.url), 'utf8');

const ALLOWED = [...(schema.match(/status text NOT NULL DEFAULT 'SUBMITTED' CHECK \(status IN \(([^)]+)\)\)/) || [, ''])[1]
  .matchAll(/'([A-Z_]+)'/g)].map((match) => match[1]);

/** Answers PostgREST calls by table name; records each URL it was asked for. */
function stubFetch(tables, calls) {
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const table = String(url).split('/rest/v1/')[1].split('?')[0];
    // /api/quote resolves the requested service before it looks for providers (D13).
    const rows = table === 'service_categories' ? CATEGORIES : tables[table] || [];
    return { ok: true, status: 200, json: async () => rows };
  };
}

function call(body) {
  const res = {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
  return handler({ method: 'POST', body, query: {}, headers: {} }, res).then(() => res);
}

const CLEANING = { id: 'eefed753-1b4e-4137-a341-5d8052f05506', slug: 'move-in-cleaning', name: '입주청소', active: true };
const CATEGORIES = [CLEANING];

const PROVIDER = {
  id: 'p-1', business_name: '호텔오라 협력사', region: '인천 영종도', regions: ['인천'], rating: 4.6,
  review_count: 12, active: true, verified: true, service_category_ids: [CLEANING.id]
};

test('the schema allows only the statuses the query asks for', () => {
  assert.ok(ALLOWED.length >= 4, 'schema status list should be readable');
  for (const status of QUOTABLE_STATUSES) {
    assert.ok(ALLOWED.includes(status), `${status} is not one of ${ALLOWED.join(', ')}`);
  }
  assert.equal(ALLOWED.includes('available'), false, "'available' is not a status this table has");
});

test('a stored quote is returned, and the query names a status the table can hold', async () => {
  const calls = [];
  stubFetch({
    providers: [PROVIDER],
    provider_quotes: [{
      id: 'q-1', provider_id: 'p-1', status: 'SUBMITTED', total_amount: 120000, base_amount: 110000,
      mandatory_fees: 10000, currency: 'KRW', tax_included: false, quality_score: 72,
      estimated_duration_minutes: 180, quote_expires_at: '2099-01-01T00:00:00.000Z',
      base_amount_is_null: false, trust_flags: []
    }]
  }, calls);
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SECRET_KEY = 'test-key';

  const res = await call({ action: 'quotes', request: { service: '입주청소', region: '인천 영종도' } });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.quotes.length, 1);
  assert.equal(res.body.quotes[0].total_amount, 120000);
  assert.equal(res.body.quotes[0].provider_name, '호텔오라 협력사');
  assert.equal(res.body.quotes[0].presentation_order, 1);
  // The comparison screen hides quotes with verified=false by default, and
  // reads `verified`/`demo` straight from the API payload.
  assert.equal(res.body.quotes[0].verified, true);
  assert.equal(res.body.quotes[0].demo, false);

  const quoteCall = calls.find((url) => url.includes('/provider_quotes'));
  assert.ok(quoteCall, 'the endpoint should read provider_quotes');
  const status = new URL(quoteCall).searchParams.get('status');
  assert.equal(status, 'in.(SUBMITTED,SHORTLISTED)');
  const requested = status.slice(4, -1).split(',');
  for (const value of requested) assert.ok(ALLOWED.includes(value), value + ' would violate the CHECK');
  assert.match(calls.find((url) => url.includes('/providers')), /active=eq\.true/);
});

test('a demo provider is flagged so the comparison screen cannot offer it as bookable', async () => {
  const calls = [];
  stubFetch({
    providers: [{ ...PROVIDER, is_demo: true }],
    provider_quotes: [{
      id: 'q-demo', provider_id: 'p-1', status: 'SUBMITTED', total_amount: 149000,
      base_amount: 149000, mandatory_fees: 0, currency: 'KRW', tax_included: true,
      quality_score: 64, estimated_duration_minutes: 180,
      quote_expires_at: '2099-01-01T00:00:00.000Z', source_type: 'sample'
    }]
  }, calls);
  const res = await call({ action: 'quotes', request: { service: '입주청소', region: '인천 영종도' } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.quotes.length, 1);
  assert.equal(res.body.quotes[0].demo, true);
  assert.equal(res.body.quotes[0].verified, true);
});

test('no verified provider is said plainly, not as if the customer had no options', async () => {
  const calls = [];
  stubFetch({ providers: [], provider_quotes: [] }, calls);
  const res = await call({ action: 'quotes', request: { service: '입주청소', region: '인천' } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.quotes, []);
  assert.equal(res.body.notice, 'NO_ELIGIBLE_PROVIDER');
  assert.equal(res.body.intent_quality, 'ok');
});

test('an expired quote is not offered', async () => {
  const calls = [];
  stubFetch({ providers: [PROVIDER], provider_quotes: [] }, calls);
  const res = await call({ action: 'quotes', request: { service: '입주청소' } });
  assert.deepEqual(res.body.quotes, []);
  const quoteCall = calls.find((url) => url.includes('/provider_quotes'));
  const expires = new URL(quoteCall).searchParams.get('quote_expires_at');
  assert.match(expires, /^gt\.\d{4}-\d{2}-\d{2}T/, 'the expiry gate stays on the query');
});
