/* The write path from a confirmed sale to the operating sheet (draft 06).
 *
 * What these tests are about is the boundary, not the happy path: a sale must
 * not reach the sheet through a route that skips the flag, the session, the CSRF
 * token, the audit or the price check.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, SALE } from './helpers/operator-harness.mjs';

test('a confirmed sale becomes exactly one Orders createRecord call', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie, jar } = await app.login('admin@korual.test');

  const response = await app.request('/operator/api/orders', {
    method: 'POST', cookie, csrf: jar.korual_csrf_dev, body: SALE
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.order_id, 'ORD-20261212-ABC123');

  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].action, 'createRecord');
  assert.equal(app.calls[0].payload.entity, 'orders');
  const record = app.calls[0].payload.record;
  assert.deepEqual(Object.keys(record), ['주문ID', '주문일', '채널', 'SKU', '상품명', '수량', '결제금액', '배송상태', '송장번호', '고객연락처', '메모']);
  assert.equal(record['SKU'], 'P000000N');
  assert.equal(record['결제금액'], '42000');
  assert.equal(record['배송상태'], '결제완료');
  assert.equal(record['메모'], '자사몰 주문');

  const audit = app.db.rows('operator_audit_log');
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'createRecord');
  assert.equal(audit[0].entity, 'orders');
  assert.equal(audit[0].record_id, 'ORD-20261212-ABC123');
  assert.equal(audit[0].outcome, 'allowed');
});

test('the order id is generated when the sale does not carry one', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie, jar } = await app.login('admin@korual.test');
  const response = await app.request('/operator/api/orders', {
    method: 'POST', cookie, csrf: jar.korual_csrf_dev,
    body: { channel: 'B2B', quantity: 30, amount: 249000 }
  });
  assert.equal(response.status, 200);
  assert.match(response.body.order_id, /^B2B-20261212-[0-9A-F]{6}$/);
  assert.equal(app.calls[0].payload.record['주문ID'], response.body.order_id);
  assert.equal(app.calls[0].payload.record['주문일'], '2026-12-12', 'the default date is the KST calendar date');
  assert.match(app.calls[0].payload.record['메모'], /VAT 별도·배송 포함/);
});

test('a sale the catalogue cannot justify never reaches the gateway', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie, jar } = await app.login('admin@korual.test');
  const post = (body) => app.request('/operator/api/orders', { method: 'POST', cookie, csrf: jar.korual_csrf_dev, body });

  const cheap = await post(Object.assign({}, SALE, { amount: 39000 }));
  assert.equal(cheap.status, 400);
  assert.equal(cheap.body.error, 'AMOUNT_MISMATCH');
  assert.equal(cheap.body.expected, 42000);

  assert.equal((await post(Object.assign({}, SALE, { quantity: 25 }))).body.error, 'QUANTITY_NOT_PRICED');
  assert.equal((await post(Object.assign({}, SALE, { channel: '당근마켓' }))).body.error, 'INVALID_CHANNEL');
  // A wholesale price may not be recorded as a retail sale.
  assert.equal((await post(Object.assign({}, SALE, { quantity: 30, amount: 249000 }))).body.error, 'CHANNEL_SKU_MISMATCH');
  // Nor a retail SKU under the B2B channel.
  assert.equal((await post(Object.assign({}, SALE, { channel: 'B2B' }))).body.error, 'CHANNEL_SKU_MISMATCH');

  assert.equal(app.calls.length, 0);
  assert.equal(app.db.rows('operator_audit_log').length, 0);
});

test('a browser cannot smuggle sheet columns into the order row', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie, jar } = await app.login('admin@korual.test');
  const response = await app.request('/operator/api/orders', {
    method: 'POST', cookie, csrf: jar.korual_csrf_dev,
    body: Object.assign({}, SALE, {
      record: { '주문ID': 'HACK', '예상순이익': '999999' },
      '예상순이익': '999999',
      entity: 'products'
    })
  });
  assert.equal(response.status, 200);
  const record = app.calls[0].payload.record;
  assert.equal(record['주문ID'], 'ORD-20261212-ABC123');
  assert.equal('예상순이익' in record, false);
  assert.equal(app.calls[0].payload.entity, 'orders');
});

test('order intake needs a session, a CSRF token and the orders permission', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const anonymous = await app.request('/operator/api/orders', { method: 'POST', body: SALE });
  assert.equal(anonymous.status, 401);

  const admin = await app.login('admin@korual.test');
  const noCsrf = await app.request('/operator/api/orders', { method: 'POST', cookie: admin.cookie, body: SALE });
  assert.equal(noCsrf.status, 403);
  assert.equal(noCsrf.body.error, 'CSRF_INVALID');

  // MANAGER may write products and suppliers, never orders.
  const manager = await app.login('manager@korual.test');
  const forbidden = await app.request('/operator/api/orders', {
    method: 'POST', cookie: manager.cookie, csrf: manager.jar.korual_csrf_dev, body: SALE
  });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error, 'ENTITY_FORBIDDEN');
  assert.equal(app.calls.length, 0);
});

test('a retried order with the same idempotency key writes one row', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie, jar } = await app.login('admin@korual.test');
  const send = () => app.request('/operator/api/orders', {
    method: 'POST', cookie, csrf: jar.korual_csrf_dev, headers: { 'idempotency-key': 'order-retry-1' }, body: SALE
  });

  const first = await send();
  const second = await send();
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('idempotency-control'), 'replay');
  assert.equal(app.calls.length, 1, 'Apps Script must be called once');
});

test('the BFF stays closed for order intake until the flag is set', async (t) => {
  const app = await startApp({ env: { KORUAL_OPERATOR_BFF_ENABLED: 'false' } });
  t.after(() => app.close());
  const response = await app.request('/operator/api/orders', { method: 'POST', body: SALE });
  assert.equal(response.status, 503);
  assert.equal(response.body.error, 'BFF_DISABLED');
  assert.equal(app.calls.length, 0);
});
