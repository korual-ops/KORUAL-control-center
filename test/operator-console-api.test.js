/* The read paths the operator console needs (draft 07):
 *   GET  /operator/api/catalog      — the product 13 catalogue with 실원가
 *   GET  /operator/api/b2b-quotes   — 견적 요청 목록 (phone masked below ADMIN)
 *
 * Both are refused before the BFF flag is on, and both say why when the data
 * behind them is missing instead of showing an empty screen.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seedQuotes } from './helpers/operator-harness.mjs';
import { createFakeSupabase } from './helpers/fake-supabase.mjs';

test('the operator catalogue carries cost and margin, and only for cost roles', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await app.login('admin@korual.test');
  const response = await app.request('/operator/api/catalog', { cookie: admin.cookie });
  assert.equal(response.status, 200);
  assert.equal(response.body.product.id, 13);
  assert.equal(response.body.catalog_version, '2026-12-11');
  const one = response.body.variants.find((variant) => variant.sku === 'P000000N');
  assert.equal(one.unit_cost, 8800);
  assert.equal(one.contribution, 31814);
  assert.equal(one.margin_pct, 75.7);

  const guest = await app.login('guest@korual.test');
  const denied = await app.request('/operator/api/catalog', { cookie: guest.cookie });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, 'ROLE_FORBIDDEN');
  assert.equal(app.calls.length, 0, 'the catalogue is served locally, not through the gateway');
});

test('b2b quote requests are listed newest first, phone masked below ADMIN', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await app.login('admin@korual.test');
  const all = await app.request('/operator/api/b2b-quotes', { cookie: admin.cookie });
  assert.equal(all.status, 200);
  assert.equal(all.body.count, 2);
  assert.equal(all.body.quotes[0].request_code, 'BQ-20261211-AAAAAA');
  assert.equal(all.body.quotes[0].phone, '010-1234-5678', 'ADMIN calls the hotel back');

  const manager = await app.login('manager@korual.test');
  const masked = await app.request('/operator/api/b2b-quotes', { cookie: manager.cookie });
  assert.equal(masked.status, 200);
  assert.equal(masked.body.quotes[0].phone, '010-****-5678');
  assert.equal(masked.body.quotes[0].company !== undefined, true, 'the company is still visible to work the lead');

  const quoted = await app.request('/operator/api/b2b-quotes?status=QUOTED', { cookie: admin.cookie });
  assert.equal(quoted.body.count, 1);
  assert.equal(quoted.body.quotes[0].request_code, 'BQ-20261210-BBBBBB');

  const invalid = await app.request('/operator/api/b2b-quotes?status=PAID', { cookie: admin.cookie });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error, 'INVALID_STATUS');
  assert.deepEqual(invalid.body.accepted, ['REQUESTED', 'CONTACTED', 'QUOTED', 'ORDERED', 'CLOSED', 'CANCELLED']);

  const guest = await app.login('guest@korual.test');
  assert.equal((await app.request('/operator/api/b2b-quotes', { cookie: guest.cookie })).status, 403);
});

test('a failing quote table is reported, never shown as "no requests"', async (t) => {
  const db = createFakeSupabase({ seed: { b2b_quote_requests: seedQuotes() } });
  const app = await startApp({ db });
  t.after(() => app.close());
  const { cookie } = await app.login('admin@korual.test');
  // Only the quote table fails: migration not applied yet is the realistic case.
  const original = db.from.bind(db);
  db.from = (name) => name === 'b2b_quote_requests'
    ? { select() { return this; }, eq() { return this; }, order() { return this; }, limit() { return Promise.resolve({ data: null, error: { message: 'relation does not exist' } }); } }
    : original(name);
  const response = await app.request('/operator/api/b2b-quotes', { cookie });
  assert.equal(response.status, 503);
  assert.equal(response.body.error, 'B2B_QUOTES_UNAVAILABLE');
});
test('the BFF stays closed for the console reads until the flag is set', async (t) => {
  const app = await startApp({ env: { KORUAL_OPERATOR_BFF_ENABLED: 'false' } });
  t.after(() => app.close());
  for (const path of ['/operator/api/catalog', '/operator/api/b2b-quotes']) {
    const response = await app.request(path);
    assert.equal(response.status, 503, path);
    assert.equal(response.body.error, 'BFF_DISABLED');
  }
  assert.equal(app.calls.length, 0);
});
