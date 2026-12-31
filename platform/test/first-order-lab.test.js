/**
 * 첫 주문 연습실(/lab.html) — the three scenarios the operator named, plus the
 * wiring that makes the page reachable from home. Everything here is mock data:
 * no order, payment, stock or settlement system is touched.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  LAB_UNIT_PRICE,
  LAB_FEE_RATE,
  LAB_MAX_QTY,
  createLabState,
  placeOrder,
  shipOrder,
  confirmPayout,
  refundOrder,
  resetLab,
  settlement,
  pipeline,
  requestAccommodationQuote,
  formatWon,
} from '../lab-engine.js';

const html = readFileSync(new URL('../lab.html', import.meta.url), 'utf8');
const script = readFileSync(new URL('../lab.js', import.meta.url), 'utf8');
const engine = readFileSync(new URL('../lab-engine.js', import.meta.url), 'utf8');
const home = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const build = readFileSync(new URL('../build.mjs', import.meta.url), 'utf8');
const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));

function started(qty = 1, stock = 1) {
  const init = createLabState({ stock });
  const outcome = placeOrder(init, qty);
  return { init, outcome, state: outcome.state };
}

test('the practice amounts split exactly: ₩44,500 paid, ₩1,335 fee, ₩43,165 payout', () => {
  const { state } = started();
  const total = settlement(state);
  assert.equal(LAB_UNIT_PRICE, 44500);
  assert.equal(LAB_FEE_RATE, 0.03);
  assert.equal(total.charged, 44500);
  assert.equal(total.fee, 1335);
  assert.equal(total.payout, 43165);
  assert.equal(formatWon(total.charged), '₩44,500');
  assert.equal(formatWon(total.fee), '₩1,335');
  assert.equal(formatWon(total.payout), '₩43,165');
});

test('normal flow: 주문 → 예약(−1) → 출고 → 정산, payment and payout stay separate', () => {
  const init = createLabState({ stock: 1 });
  const ordered = placeOrder(init, 1);
  assert.equal(ordered.ok, true);
  assert.equal(ordered.code, 'RESERVED');
  assert.equal(ordered.state.stock, 0, '재고가 1 줄어야 한다');
  assert.equal(ordered.state.order.status, 'reserved');
  // 결제와 입금은 다른 값으로 따로 보관된다.
  assert.equal(ordered.state.order.charged, 44500);
  assert.equal(ordered.state.order.payout, 43165);

  const beforeShip = settlement(ordered.state);
  assert.equal(beforeShip.payoutStatus, '미확인');
  assert.equal(beforeShip.revenue, 0, '출고 전에는 매출 집계 0');

  const shipped = shipOrder(ordered.state);
  assert.equal(shipped.ok, true);
  assert.equal(shipped.state.order.status, 'shipped');
  assert.equal(settlement(shipped.state).payoutStatus, '미확인', '입금 확인 전에는 미확인');
  assert.equal(settlement(shipped.state).revenue, 44500);

  const settled = confirmPayout(shipped.state);
  assert.equal(settled.ok, true);
  assert.equal(settled.state.order.status, 'settled');
  assert.equal(settled.state.order.payoutConfirmed, true);
  const done = settlement(settled.state);
  assert.equal(done.payoutStatus, '확인');
  assert.equal(done.netPaid, 44500);
  assert.equal(done.payout, 43165);
});

test('the four steps light up one at a time', () => {
  const { init, state } = started();
  assert.deepEqual(
    pipeline(init).map((step) => step.state),
    ['current', 'pending', 'pending', 'pending'],
  );
  assert.deepEqual(
    pipeline(state).map((step) => step.state),
    ['done', 'done', 'current', 'pending'],
  );
  const shipped = shipOrder(state).state;
  assert.deepEqual(
    pipeline(shipped).map((step) => step.state),
    ['done', 'done', 'done', 'current'],
  );
  const settled = confirmPayout(shipped).state;
  assert.deepEqual(
    pipeline(settled).map((step) => step.state),
    ['done', 'done', 'done', 'done'],
  );
});

test('case short: no reservation, no stock movement, no ship or settlement', () => {
  const init = createLabState({ stock: 1 });
  const short = placeOrder(init, 2);
  assert.equal(short.ok, false);
  assert.equal(short.code, 'STOCK_SHORT');
  assert.equal(short.state.stock, 1, '재고가 줄지 않아야 한다');
  assert.equal(short.state.order.status, 'blocked');
  assert.match(short.message, /케이스 부족/);

  const total = settlement(short.state);
  assert.equal(total.charged, 0);
  assert.equal(total.payout, 0);
  assert.equal(total.revenue, 0);

  assert.deepEqual(
    pipeline(short.state).map((step) => step.state),
    ['done', 'blocked', 'pending', 'pending'],
    '주문은 시도, 예약에서 막힘, 출고·정산은 도달하지 않음',
  );
  assert.equal(shipOrder(short.state).ok, false, '출고로 진행되지 않는다');
  assert.equal(shipOrder(short.state).code, 'NOT_RESERVED');
  assert.equal(confirmPayout(short.state).ok, false, '정산으로 진행되지 않는다');
  assert.equal(refundOrder(short.state).ok, false, '환불할 결제가 없다');
  assert.equal(short.state.stock, 1);
});

test('a short case can be retried with a smaller quantity', () => {
  const init = createLabState({ stock: 1 });
  const short = placeOrder(init, 3);
  const retry = placeOrder(short.state, 1);
  assert.equal(retry.ok, true);
  assert.equal(retry.state.stock, 0);
  assert.equal(retry.state.order.status, 'reserved');
});

test('refund before shipping: reservation released, stock restored, net payment ₩0', () => {
  const { init, state } = started(1, 2);
  assert.equal(state.stock, 1);

  const refunded = refundOrder(state);
  assert.equal(refunded.ok, true);
  assert.equal(refunded.code, 'REFUNDED');
  assert.equal(refunded.state.stock, init.stock, '재고가 원래대로 돌아온다');
  assert.equal(refunded.state.order.status, 'refunded');

  const total = settlement(refunded.state);
  assert.equal(total.netPaid, 0);
  assert.equal(total.charged, 44500);
  assert.equal(total.refunded, 44500);
  assert.equal(total.revenue, 0, '매출 집계에 잡히지 않는다');
  assert.equal(total.payout, 0);
  assert.equal(total.payoutStatus, '해당 없음');
});

test('refund after shipping is refused and changes nothing', () => {
  const { state } = started();
  const shipped = shipOrder(state).state;
  const refunded = refundOrder(shipped);
  assert.equal(refunded.ok, false);
  assert.equal(refunded.code, 'SHIPPED_REFUND');
  assert.equal(refunded.state, shipped);
  assert.equal(refunded.state.stock, 0);
});

test('an invalid quantity is refused and leaves the state untouched', () => {
  const init = createLabState();
  assert.equal(placeOrder(init, 0).code, 'INVALID_QTY');
  assert.equal(placeOrder(init, 1.5).code, 'INVALID_QTY');
  assert.equal(placeOrder(init, LAB_MAX_QTY + 1).code, 'INVALID_QTY');
  assert.equal(init.stock, 1);
  assert.equal(init.order, null);
});

test('reset returns the practice room to its first state', () => {
  const { state } = started();
  const fresh = resetLab(shipOrder(state).state);
  assert.equal(fresh.stock, 1);
  assert.equal(fresh.order, null);
  assert.equal(settlement(fresh).charged, 0);
});

test('accommodation delivery quotes never raise stock or revenue', () => {
  const init = createLabState({ stock: 1 });
  const quoted = requestAccommodationQuote(init, 12);
  assert.equal(quoted.ok, true);
  assert.equal(quoted.state.quotes.length, 1);
  assert.equal(quoted.state.quotes[0].cases, 12);
  assert.equal(quoted.state.stock, 1, '숙소 납품 경로는 재고를 예약하지 않는다');
  assert.equal(settlement(quoted.state).revenue, 0, 'B2B 견적은 매출로 집계하지 않는다');
  assert.equal(requestAccommodationQuote(init, 0).code, 'INVALID_CASES');
});

test('the personal gift path and the accommodation path are shown apart', () => {
  assert.match(html, /개인 선물 구매/);
  assert.match(html, /숙소 납품/);
  assert.match(html, /매출 집계 제외/);
  assert.match(html, /data-panel="gift"/);
  assert.match(html, /data-panel="stay"/);
  // Each path has its own states; neither number leaks into the other.
  assert.match(engine, /requestAccommodationQuote/);
});

test('the practice room says out loud that it is mock data', () => {
  assert.match(html, /모의 데이터/);
  assert.match(html, /실제 주문·결제·재고·정산 시스템과 연결되어 있지 않습니다/);
  assert.equal((html.match(/lab-badge/g) || []).length >= 3, true);
});

test('the page and its scripts reach the built site', () => {
  assert.match(build, /'lab\.html'/);
  assert.match(build, /'lab\.js'/);
  assert.match(build, /'lab-engine\.js'/);
  assert.match(html, /<script type="module" src="\/lab\.js">/);
  assert.match(html, /href="\/premium\.css"/);
  const rewrites = vercel.rewrites.map((rule) => `${rule.source} ${rule.destination}`);
  assert.ok(rewrites.includes('/lab /lab.html'), 'vercel.json opens /lab as /lab.html');
  assert.ok(rewrites.includes('/lab/ /lab.html'), 'vercel.json opens /lab/ as /lab.html');
  // The static file is served as-is; the old catch-all to index.html was removed on 2026-12-31
  // so an unknown path now answers HTTP 404 (dist/404.html).
  assert.equal(rewrites.includes('/(.*) /index.html'), false, 'no catch-all rewrite');
});

test('home links into the practice room', () => {
  assert.match(home, /href="\/lab\.html"/);
  assert.match(home, /첫 주문 연습실/);
  assert.match(home, /lab-entry/);
});

test('the practice room makes no network call and touches no real system', () => {
  for (const source of [script, engine]) {
    assert.doesNotMatch(source, /\bfetch\s*\(/, 'no fetch');
    assert.doesNotMatch(source, /XMLHttpRequest/);
    assert.doesNotMatch(source, /WebSocket/);
    assert.doesNotMatch(source, /supabase/i);
    assert.doesNotMatch(source, /https?:\/\//, 'no endpoint baked into the page');
    assert.doesNotMatch(source, /localStorage|sessionStorage/);
  }
});
