/* The bridge from a confirmed sale to the operator's Orders write.
 * `catalog.test.js` already pins the row mapping; this file pins the decisions
 * the bridge itself makes: which id, which date, and what it refuses to build.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOrderPayload, kstDate } from '../lib/operator/order-intake.mjs';
import { ORDER_COLUMNS } from '../lib/catalog.mjs';

const NOW = new Date('2026-12-11T15:30:00Z'); // 2026-12-12 00:30 KST

test('the sheet date and the generated id use the KST calendar date', () => {
  assert.equal(kstDate(NOW), '2026-12-12');
  const built = buildOrderPayload({ channel: '자사몰', quantity: 1, amount: 42000 }, { now: NOW, random: 'ab12cd' });
  assert.equal(built.ok, true);
  assert.equal(built.order_id, 'ORD-20261212-AB12CD');
  assert.equal(built.record['주문일'], '2026-12-12');
});

test('a sale carries its own id and date when it has them', () => {
  const built = buildOrderPayload({
    order_id: 'B2B-20261210-XY9Z01', ordered_at: '2026-12-10', channel: 'B2B', quantity: 10, amount: 85000, external_id: 'H-7781'
  }, { now: NOW });
  assert.equal(built.ok, true);
  assert.equal(built.order_id, 'B2B-20261210-XY9Z01');
  assert.equal(built.record['주문일'], '2026-12-10');
  assert.equal(built.kind, 'b2b');
  assert.equal(built.record['SKU'], 'P000000N-B2B10');
  assert.match(built.record['메모'], /VAT 별도·배송 포함 · 채널주문 H-7781/);
});

test('the payload is exactly an orders createRecord, no extra keys', () => {
  const built = buildOrderPayload({ channel: '스마트스토어', quantity: 2, amount: 75600, shipping_state: '배송중', tracking_number: '1234-5678-9012' }, { now: NOW });
  assert.equal(built.ok, true);
  assert.deepEqual(Object.keys(built.payload), ['entity', 'record']);
  assert.equal(built.payload.entity, 'orders');
  assert.deepEqual(Object.keys(built.record), ORDER_COLUMNS);
  assert.equal(built.record['배송상태'], '배송중');
  assert.equal(built.record['송장번호'], '1234-5678-9012');
});

test('nothing is built for a sale the catalogue cannot justify', () => {
  const cases = [
    [{ channel: '자사몰', quantity: 1, amount: 39900 }, 'AMOUNT_MISMATCH'],
    [{ channel: '자사몰', quantity: 3, amount: 126000 }, 'QUANTITY_NOT_PRICED'],
    [{ channel: 'B2B', quantity: 1, amount: 42000 }, 'CHANNEL_SKU_MISMATCH'],
    [{ channel: '자사몰', quantity: 10, amount: 85000 }, 'CHANNEL_SKU_MISMATCH'],
    [{ channel: '중고나라', quantity: 1, amount: 42000 }, 'INVALID_CHANNEL'],
    [{}, 'INVALID_CHANNEL']
  ];
  for (const [sale, code] of cases) {
    const built = buildOrderPayload(sale, { now: NOW, random: 'ab12cd' });
    assert.equal(built.ok, false, JSON.stringify(sale));
    assert.equal(built.code, code, JSON.stringify(sale));
    assert.equal(built.payload, undefined);
  }
  const mismatch = buildOrderPayload({ channel: '자사몰', quantity: 1, amount: 39900 }, { now: NOW, random: 'ab12cd' });
  assert.equal(mismatch.expected, 42000, 'the refused amount must say what the catalogue holds');
});
