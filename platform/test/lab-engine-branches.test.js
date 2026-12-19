/* 첫 주문 연습실(lab-engine.js)의 거절·재시도·기본값 갈래. */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LAB_UNIT_PRICE, LAB_FEE_RATE, LAB_MAX_CASES,
  createLabState, placeOrder, shipOrder, confirmPayout, refundOrder, resetLab,
  settlement, pipeline, requestAccommodationQuote, formatWon
} from '../lab-engine.js';

test('createLabState rejects invalid stock, unit price and fee rate', () => {
  assert.throws(() => createLabState({ stock: 1.5 }), TypeError);
  assert.throws(() => createLabState({ stock: -1 }), TypeError);
  assert.throws(() => createLabState({ unitPrice: 0 }), TypeError);
  assert.throws(() => createLabState({ unitPrice: Number.NaN }), TypeError);
  assert.throws(() => createLabState({ feeRate: 1 }), TypeError);
  assert.throws(() => createLabState({ feeRate: -0.01 }), TypeError);
  assert.throws(() => createLabState({ feeRate: Number.NaN }), TypeError);

  const free = createLabState({ stock: 0, feeRate: 0 });
  assert.equal(free.stock, 0);
  assert.equal(free.feeRate, 0);
  const defaults = createLabState();
  assert.equal(defaults.unitPrice, LAB_UNIT_PRICE);
  assert.equal(defaults.feeRate, LAB_FEE_RATE);
});

test('an order already in progress blocks a second one until it is closed or refunded', () => {
  const init = createLabState({ stock: 3 });

  const reserved = placeOrder(init, 1);
  const second = placeOrder(reserved.state, 1);
  assert.equal(second.ok, false);
  assert.equal(second.code, 'ORDER_IN_PROGRESS');

  const shipped = shipOrder(reserved.state);
  assert.equal(placeOrder(shipped.state, 1).code, 'ORDER_IN_PROGRESS');

  const settled = confirmPayout(shipped.state);
  assert.equal(placeOrder(settled.state, 1).code, 'ORDER_IN_PROGRESS');

  const refunded = refundOrder(reserved.state);
  assert.equal(placeOrder(refunded.state, 1).ok, true, 'after a refund a new order may start');
});

test('invalid quantities include non-integers and out-of-range values', () => {
  const init = createLabState({ stock: 5 });
  for (const qty of [0, 4, 1.5, '1', null]) {
    const res = placeOrder(init, qty);
    assert.equal(res.ok, false, String(qty));
    assert.equal(res.code, 'INVALID_QTY', String(qty));
  }
});

test('ship, payout and refund explain what is missing in every wrong state', () => {
  const empty = createLabState({ stock: 2 });
  assert.equal(shipOrder(empty).code, 'NO_ORDER');
  assert.equal(confirmPayout(empty).code, 'NO_ORDER');
  assert.equal(refundOrder(empty).code, 'NO_ORDER');

  const reserved = placeOrder(empty, 1).state;
  assert.equal(confirmPayout(reserved).code, 'NOT_SHIPPED');
  assert.equal(refundOrder(reserved).ok, true);

  const refunded = refundOrder(reserved).state;
  assert.equal(shipOrder(refunded).code, 'NOT_RESERVED');
  assert.equal(confirmPayout(refunded).code, 'NOT_SETTLEABLE');
  assert.equal(refundOrder(refunded).code, 'ALREADY_REFUNDED');

  const shipped = shipOrder(reserved).state;
  assert.equal(shipOrder(shipped).code, 'ALREADY_SHIPPED');
  assert.equal(refundOrder(shipped).code, 'SHIPPED_REFUND');

  const settled = confirmPayout(shipped).state;
  assert.equal(shipOrder(settled).code, 'ALREADY_SHIPPED');
  assert.equal(confirmPayout(settled).code, 'ALREADY_CONFIRMED');
  assert.equal(refundOrder(settled).code, 'SHIPPED_REFUND');

  const blocked = placeOrder(createLabState({ stock: 0 }), 1).state;
  assert.equal(shipOrder(blocked).code, 'NOT_RESERVED');
  assert.equal(confirmPayout(blocked).code, 'NOT_SETTLEABLE');
  assert.equal(refundOrder(blocked).code, 'NO_CHARGE');
});

test('pipeline marks refunded steps as void and settled as all done', () => {
  const reserved = placeOrder(createLabState({ stock: 2 }), 1).state;
  const refunded = refundOrder(reserved).state;
  assert.deepEqual(pipeline(refunded).map((s) => s.state), ['done', 'void', 'void', 'void']);

  const settled = confirmPayout(shipOrder(reserved).state).state;
  assert.deepEqual(pipeline(settled).map((s) => s.state), ['done', 'done', 'done', 'done']);

  const blocked = placeOrder(createLabState({ stock: 0 }), 1).state;
  assert.deepEqual(pipeline(blocked).map((s) => s.state), ['done', 'blocked', 'pending', 'pending']);

  assert.deepEqual(pipeline(createLabState()).map((s) => s.state), ['current', 'pending', 'pending', 'pending']);
});

test('settlement reads refunded, blocked, reserved and settled orders distinctly', () => {
  const reserved = placeOrder(createLabState({ stock: 2 }), 1).state;
  const reservedSettlement = settlement(reserved);
  assert.equal(reservedSettlement.revenue, 0);
  assert.equal(reservedSettlement.payoutStatus, '미확인');

  const refunded = settlement(refundOrder(reserved).state);
  assert.equal(refunded.status, 'refunded');
  assert.equal(refunded.netPaid, 0);
  assert.equal(refunded.revenue, 0);

  const settled = settlement(confirmPayout(shipOrder(reserved).state).state);
  assert.equal(settled.payoutConfirmed, true);
  assert.equal(settled.payoutStatus, '확인');
  assert.equal(settled.revenue, settled.netPaid);

  const blocked = settlement(placeOrder(createLabState({ stock: 0 }), 1).state);
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.charged, 0);

  assert.equal(settlement(createLabState()).status, 'none');
});

test('accommodation quotes refuse out-of-range cases and number sequentially', () => {
  const init = createLabState({ stock: 1 });
  for (const cases of [0, LAB_MAX_CASES + 1, 1.5, '5']) {
    const res = requestAccommodationQuote(init, cases);
    assert.equal(res.ok, false, String(cases));
    assert.equal(res.code, 'INVALID_CASES', String(cases));
  }

  const first = requestAccommodationQuote(init, 10);
  assert.equal(first.ok, true);
  const second = requestAccommodationQuote(first.state, LAB_MAX_CASES);
  assert.equal(second.state.quotes.length, 2);
  assert.equal(second.state.quotes[0].id, 'LAB-B2B-01');
  assert.equal(second.state.quotes[1].id, 'LAB-B2B-02');
  assert.equal(second.state.stock, 1, 'quotes never move stock');
});

test('resetLab restores the configured stock, price and fee, and formatWon groups numbers', () => {
  const custom = createLabState({ stock: 4, unitPrice: 50000, feeRate: 0.1 });
  const ordered = placeOrder(custom, 2).state;
  assert.equal(ordered.order.amount, 100000);
  assert.equal(ordered.order.fee, 10000);
  assert.equal(ordered.order.payout, 90000);
  const reset = resetLab(ordered);
  assert.equal(reset.stock, 4);
  assert.equal(reset.unitPrice, 50000);
  assert.equal(reset.feeRate, 0.1);
  assert.equal(reset.order, null);

  assert.equal(formatWon(0), '₩0');
  assert.equal(formatWon(-1234567), '₩-1,234,567');
  assert.equal(formatWon('abc'), '₩0');
});
