/* The console's sale form and the sale API, end to end (draft 08).
 *
 * `operator-orders.test.js` already proves the API side. This test takes the
 * body the browser actually builds (`platform/operator-ui.js` in a VM, fed by
 * the same catalogue `GET /operator/api/catalog` returns) and sends it through a
 * live router on a socket — so a change to either side that makes them disagree
 * about the amount, the SKU, the channel or the idempotency key fails here,
 * before an operator meets it in front of a real sheet.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { operatorCatalog } from '../platform/lib/catalog.mjs';
import { startApp } from './helpers/operator-harness.mjs';

const context = vm.createContext({});
vm.runInContext(await readFile(new URL('../platform/operator-ui.js', import.meta.url), 'utf8'), context, { filename: 'operator-ui.js' });
const ui = context.KorualOperator;
const CATALOG = operatorCatalog();

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

async function adminApp(t) {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie, jar } = await app.login('admin@korual.test');
  return { app, cookie, csrf: jar.korual_csrf_dev };
}

test('the form body the browser builds is a sale the API records as one row', async (t) => {
  const { app, cookie, csrf } = await adminApp(t);
  assert.equal(ui.canRecordSale({ ok: true, role: 'ADMIN', entities: plain(CATALOG.variants).length ? { orders: ['read', 'write'] } : {} }), true);

  const prepared = plain(ui.salePayload({
    sku: 'P000000N-B2B30',
    channel: 'B2B',
    shipping_state: '결제완료',
    ordered_at: '2026-12-12',
    contact: '010-1234-5678',
    external_id: 'SS-20261212-1',
    memo: '호텔오라 인천 30장'
  }, CATALOG));
  assert.equal(prepared.ok, true);

  const key = ui.newIdempotencyKey(() => '3f2504e0-4f89-11d3-9a0c-0305e82c3301');
  const response = await app.request('/operator/api/orders', {
    method: 'POST', cookie, csrf, headers: { 'idempotency-key': key }, body: prepared.body
  });

  assert.equal(response.status, 200);
  assert.match(response.body.order_id, /^B2B-20261212-[0-9A-F]{6}$/);
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].action, 'createRecord');
  assert.equal(app.calls[0].payload.entity, 'orders');
  const record = app.calls[0].payload.record;
  assert.equal(record['SKU'], 'P000000N-B2B30');
  assert.equal(record['수량'], '30');
  assert.equal(record['결제금액'], '249000');
  assert.equal(record['채널'], 'B2B');
  assert.equal(record['배송상태'], '결제완료');
  assert.equal(record['고객연락처'], '010-1234-5678');
  assert.match(record['메모'], /VAT 별도·배송 포함/);
  assert.match(record['메모'], /채널주문 SS-20261212-1/);

  const outcome = plain(ui.orderOutcome(response.status, response.body));
  assert.equal(outcome.ok, true);
  assert.equal(outcome.orderId, response.body.order_id);
});

test('a double click with the same key writes one row, and the page says so', async (t) => {
  const { app, cookie, csrf } = await adminApp(t);
  const prepared = plain(ui.salePayload({ sku: 'P000000N', channel: '자사몰', ordered_at: '2026-12-12' }, CATALOG));
  const key = ui.newIdempotencyKey(() => '9c8b7a65-4321-0fed-cba9-876543210fed');
  const send = () => app.request('/operator/api/orders', {
    method: 'POST', cookie, csrf, headers: { 'idempotency-key': key }, body: prepared.body
  });

  const first = await send();
  const second = await send();
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('idempotency-control'), 'replay');
  assert.equal(app.calls.length, 1, 'Apps Script must be called once for one sale');

  const replay = plain(ui.orderOutcome(second.status, second.body, { replay: true }));
  assert.equal(replay.ok, true);
  assert.match(replay.message, /재생/);
  assert.match(replay.message, /1건만/);
});

test('a MANAGER who presses the button is refused by the server, not by CSS', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  // The page would not enable the form for MANAGER (products/suppliers only).
  assert.equal(ui.canRecordSale({ ok: true, role: 'MANAGER', entities: { products: ['read', 'write'], suppliers: ['read', 'write'] } }), false);

  const manager = await app.login('manager@korual.test');
  const prepared = plain(ui.salePayload({ sku: 'P000000N', channel: '자사몰', ordered_at: '2026-12-12' }, CATALOG));
  const response = await app.request('/operator/api/orders', {
    method: 'POST', cookie: manager.cookie, csrf: manager.jar.korual_csrf_dev, body: prepared.body
  });
  assert.equal(response.status, 403);
  assert.equal(response.body.error, 'ENTITY_FORBIDDEN');
  assert.equal(app.calls.length, 0);
  assert.match(plain(ui.orderOutcome(response.status, response.body)).message, /ADMIN만/);

  const guest = await app.login('guest@korual.test');
  const guestTry = await app.request('/operator/api/orders', {
    method: 'POST', cookie: guest.cookie, csrf: guest.jar.korual_csrf_dev, body: prepared.body
  });
  assert.equal(guestTry.status, 403);
  assert.equal(app.calls.length, 0);
});

test('a tampered amount never leaves the page', async (t) => {
  const { app, cookie, csrf } = await adminApp(t);
  const tampered = plain(ui.salePayload({ sku: 'P000000N', channel: '자사몰', amount: 1000, ordered_at: '2026-12-12' }, CATALOG));
  assert.equal(tampered.ok, false);
  assert.equal(tampered.code, 'AMOUNT_MISMATCH');

  // And if it did leave, the server would refuse it without calling the gateway.
  const response = await app.request('/operator/api/orders', {
    method: 'POST', cookie, csrf, body: { sku: 'P000000N', channel: '자사몰', quantity: 1, amount: 1000, ordered_at: '2026-12-12' }
  });
  assert.equal(response.status, 400);
  assert.equal(response.body.error, 'AMOUNT_MISMATCH');
  assert.equal(app.calls.length, 0);
});

test('a wholesale SKU filed as a retail sale fails on both sides', async (t) => {
  const { app, cookie, csrf } = await adminApp(t);
  const local = plain(ui.salePayload({ sku: 'P000000N-B2B50', channel: '자사몰', ordered_at: '2026-12-12' }, CATALOG));
  assert.equal(local.ok, false);
  assert.equal(local.code, 'CHANNEL_SKU_MISMATCH');

  const response = await app.request('/operator/api/orders', {
    method: 'POST', cookie, csrf,
    body: { sku: 'P000000N-B2B50', channel: '자사몰', quantity: 50, amount: 405000, ordered_at: '2026-12-12' }
  });
  assert.equal(response.status, 400);
  assert.equal(response.body.error, 'CHANNEL_SKU_MISMATCH');
  assert.equal(app.calls.length, 0);
});
