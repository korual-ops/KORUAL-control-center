/* 운영자 콘솔의 확정 판매 폼과 파일럿 재고 경보 (draft 08).
 *
 * The console gained its one write. What these tests pin is the part that would
 * not fail a build: that the amount can only be the catalogue amount, that a
 * wholesale SKU cannot be filed as a retail sale, that only ADMIN is offered the
 * form, that a double click reuses one idempotency key, and that a stock warning
 * is arithmetic over the sheet's own rows rather than a number in the page.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { operatorCatalog, ORDER_CHANNELS, ORDER_STATES } from '../lib/catalog.mjs';

const context = vm.createContext({});
vm.runInContext(await readFile(new URL('../operator-ui.js', import.meta.url), 'utf8'), context, { filename: 'operator-ui.js' });
const ui = context.KorualOperator;

const html = await readFile(new URL('../operator.html', import.meta.url), 'utf8');
const source = await readFile(new URL('../operator-ui.js', import.meta.url), 'utf8');
const CATALOG = operatorCatalog();

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('the sale form offers exactly the SKUs the catalogue prices, once each', () => {
  const options = plain(ui.orderOptions(CATALOG));
  assert.equal(options.length, 7, '1·2·4장 + 10·30·50·100장');
  const skus = options.map((option) => option.sku);
  assert.equal(new Set(skus).size, skus.length, 'a SKU appears twice — the 10장 tier is a variant row too');

  const ten = options.find((option) => option.quantity === 10);
  assert.equal(ten.sku, 'P000000N-B2B10');
  assert.equal(ten.kind, 'b2b');
  assert.equal(ten.channel, 'B2B');
  assert.equal(ten.amount, 85000);

  const one = options.find((option) => option.sku === 'P000000N');
  assert.equal(one.kind, 'b2c');
  assert.equal(one.channel, '자사몰');
  assert.equal(one.amountText, '42,000원');

  assert.deepEqual(plain(ui.orderOptions(null)), []);
  assert.deepEqual(plain(ui.orderOptions({ ok: false })), []);
  assert.equal(plain(ui.optionBySku(CATALOG, 'P000000N-B2B50')).amount, 405000);
  assert.equal(ui.optionBySku(CATALOG, 'P9999999'), null);
});

test('a sale body is built from the catalogue, never from the typed amount', () => {
  const prepared = plain(ui.salePayload(
    { sku: 'P000000N-B2B30', channel: 'B2B', shipping_state: '결제완료', ordered_at: '2026-12-12', contact: '010-1234-5678', external_id: 'SS-1', memo: '호텔오라' },
    CATALOG
  ));
  assert.equal(prepared.ok, true);
  assert.deepEqual(prepared.body, {
    ordered_at: '2026-12-12',
    channel: 'B2B',
    sku: 'P000000N-B2B30',
    quantity: 30,
    amount: 249000,
    shipping_state: '결제완료',
    contact: '010-1234-5678',
    external_id: 'SS-1',
    memo: '호텔오라'
  });
  // No order id is sent: the server stamps it in KST so two browsers cannot collide.
  assert.equal('order_id' in prepared.body, false);

  // A tampered amount is refused here as the server refuses it there.
  const tampered = plain(ui.salePayload({ sku: 'P000000N-B2B30', channel: 'B2B', amount: 3, ordered_at: '2026-12-12' }, CATALOG));
  assert.equal(tampered.ok, false);
  assert.equal(tampered.code, 'AMOUNT_MISMATCH');
  assert.equal(tampered.body, undefined);

  // The default date is the KST date, not the browser's UTC date.
  const undated = plain(ui.salePayload({ sku: 'P000000N', channel: '자사몰' }, CATALOG, { now: Date.parse('2026-12-11T16:30:00Z') }));
  assert.equal(undated.body.ordered_at, '2026-12-12');
  assert.equal(undated.body.shipping_state, '결제완료');
  assert.equal(ui.todayKst(Date.parse('2026-12-11T14:59:59Z')), '2026-12-11');
});

test('a wholesale SKU and a retail SKU keep to their own channel', () => {
  const cases = [
    [{ sku: 'P000000N-B2B30', channel: '자사몰' }, 'CHANNEL_SKU_MISMATCH'],
    [{ sku: 'P000000N', channel: 'B2B' }, 'CHANNEL_SKU_MISMATCH'],
    [{ sku: 'P000000N', channel: '당근마켓' }, 'INVALID_CHANNEL'],
    [{ sku: 'P9999999', channel: '자사몰' }, 'UNKNOWN_SKU'],
    [{ sku: 'P000000N', channel: '자사몰', shipping_state: '보냈음' }, 'INVALID_SHIPPING_STATE'],
    [{ sku: 'P000000N', channel: '자사몰', ordered_at: '12/12/2026' }, 'INVALID_ORDER_DATE'],
    [{ sku: 'P000000N', channel: '자사몰', contact: 'call me' }, 'INVALID_CONTACT'],
    [{ sku: 'P000000N', channel: '자사몰', tracking: '??' }, 'INVALID_TRACKING']
  ];
  for (const [input, code] of cases) {
    const prepared = plain(ui.salePayload(input, CATALOG));
    assert.equal(prepared.ok, false, JSON.stringify(input));
    assert.equal(prepared.code, code, JSON.stringify(input));
    assert.ok(prepared.message.length > 0);
  }
  // Without a catalogue there is no price to file a sale against.
  assert.equal(plain(ui.salePayload({ sku: 'P000000N', channel: '자사몰' }, null)).code, 'CATALOG_UNAVAILABLE');
});

test('the channel and state lists come from the sheet, through the catalogue', () => {
  assert.deepEqual(plain(CATALOG.order_channels), ORDER_CHANNELS);
  assert.deepEqual(plain(CATALOG.order_states), ORDER_STATES);
  for (const channel of ORDER_CHANNELS) {
    assert.equal(CATALOG.order_channels.includes(channel), true, channel);
  }
});

test('one idempotency key per attempt, shaped the way the API accepts', () => {
  const key = ui.newIdempotencyKey(() => '3F2504E0-4F89-11D3-9A0C-0305E82C3301');
  assert.equal(key, 'sale-3f2504e0-4f89-11d3-9a0c-0305e82c3301', 'a UUID is lowercased and kept whole — hyphens are allowed');
  assert.match(key, /^[A-Za-z0-9_-]{8,80}$/);

  const fallback = ui.newIdempotencyKey(null);
  assert.match(fallback, /^[A-Za-z0-9_-]{8,80}$/);
  assert.notEqual(ui.newIdempotencyKey(null), ui.newIdempotencyKey(null));

  // A key with characters the API rejects is cleaned, not sent as-is.
  assert.match(ui.newIdempotencyKey(() => 'abc def/../../etc'), /^[A-Za-z0-9_-]{8,80}$/);
});

test('only ADMIN is offered the write', () => {
  assert.equal(ui.canRecordSale({ ok: true, role: 'ADMIN', entities: { orders: ['read', 'write'] } }), true);
  assert.equal(ui.canRecordSale({ ok: true, role: 'MANAGER', entities: { products: ['read', 'write'] } }), false);
  assert.equal(ui.canRecordSale({ ok: true, role: 'GUEST', entities: { products: ['read'] } }), false);
  assert.equal(ui.canRecordSale({ ok: true, role: 'ADMIN', entities: { orders: ['read'] } }), false);
  assert.equal(ui.canRecordSale({ ok: true, role: 'ADMIN' }), false);
  assert.equal(ui.canRecordSale(null), false);
});

test('a recorded sale, a replay and every refusal read differently', () => {
  const ok = plain(ui.orderOutcome(200, { ok: true, order_id: 'ORD-20261212-ABC123' }));
  assert.equal(ok.ok, true);
  assert.equal(ok.orderId, 'ORD-20261212-ABC123');
  assert.match(ok.message, /시트에 기록/);

  const replay = plain(ui.orderOutcome(200, { ok: true, order_id: 'ORD-20261212-ABC123' }, { replay: true }));
  assert.match(replay.message, /재생/);
  assert.match(replay.message, /1건만/);

  // A 200 without an id is not a success claim: the row may or may not be there.
  const noId = plain(ui.orderOutcome(200, { ok: true }));
  assert.equal(noId.ok, false);
  assert.equal(noId.code, 'NO_ORDER_ID');
  assert.match(noId.message, /직접 확인/);

  assert.equal(plain(ui.orderOutcome(400, { ok: false, error: 'AMOUNT_MISMATCH' })).code, 'AMOUNT_MISMATCH');
  assert.match(plain(ui.orderOutcome(403, { ok: false, error: 'ENTITY_FORBIDDEN' })).message, /ADMIN만/);
  assert.match(plain(ui.orderOutcome(409, { ok: false, error: 'IDEMPOTENCY_IN_PROGRESS' })).message, /다시 누르지/);
  assert.match(plain(ui.orderOutcome(422, { ok: false, error: 'IDEMPOTENCY_KEY_REUSED' })).message, /새로고침/);
  assert.match(plain(ui.orderOutcome(503, { ok: false, error: 'BFF_DISABLED' })).message, /시트를 확인/);
  assert.equal(plain(ui.orderOutcome(200, null)).ok, false);
  assert.match(plain(ui.orderOutcome(200, null)).message, /JSON이 아닌/);
});

const PILOT = { sets: 50, low_stock_threshold: 10 };

function orders(rows) {
  return {
    ok: true,
    records: rows.map((row) => ({ '수량': String(row.quantity), '결제금액': String(row.amount), '배송상태': row.state || '결제완료' }))
  };
}

test('누적 판매·잔여 재고 is arithmetic over the sheet, with a warning at 10', () => {
  const none = plain(ui.inventoryStatus({ ok: true, records: [] }, PILOT));
  assert.equal(none.sold, 0);
  assert.equal(none.remaining, 50);
  assert.equal(none.level, 'ok');
  assert.equal(none.badge, '재고 정상');

  const sold12 = plain(ui.inventoryStatus(orders([{ quantity: 1, amount: 42000 }, { quantity: 1, amount: 42000 }, { quantity: 10, amount: 85000 }]), PILOT));
  assert.equal(sold12.sold, 12);
  assert.equal(sold12.remaining, 38);
  assert.equal(sold12.revenue, 169000);
  assert.equal(sold12.level, 'ok');

  // 41 sold leaves 9 — the alarm the brief asked for.
  const low = plain(ui.inventoryStatus(orders([{ quantity: 30, amount: 249000 }, { quantity: 10, amount: 85000 }, { quantity: 1, amount: 42000 }]), PILOT));
  assert.equal(low.remaining, 9);
  assert.equal(low.level, 'low');
  assert.equal(low.badge, '재고 경보');
  assert.match(low.text, /재발주를 검토/);

  const out = plain(ui.inventoryStatus(orders([{ quantity: 50, amount: 405000 }]), PILOT));
  assert.equal(out.remaining, 0);
  assert.equal(out.level, 'out');
  assert.match(out.text, /소진/);

  // A cancelled row did not sell, and an unreadable one is reported, not added.
  const mixed = plain(ui.inventoryStatus(orders([
    { quantity: 4, amount: 142800 }, { quantity: 2, amount: 75600, state: '취소' }, { quantity: '-', amount: '' }
  ]), PILOT));
  assert.equal(mixed.sold, 4);
  assert.equal(mixed.cancelled, 2);
  assert.equal(mixed.unreadable, 1);
  assert.equal(mixed.revenue, 142800);
  assert.match(mixed.text, /취소 2세트/);
  assert.match(mixed.text, /읽지 못한 행 1건/);

  // No pilot figure is "확인 중", never a zero stock.
  const unknown = plain(ui.inventoryStatus({ ok: true, records: [] }, null));
  assert.equal(unknown.level, 'unknown');
  assert.equal(unknown.remaining, null);
  assert.match(unknown.text, /불러오지 못했습니다/);
  assert.equal(plain(ui.inventoryStatus(null, PILOT)).sold, 0);
});

test('the console page wires the sale form and the stock badge', () => {
  for (const name of ['sku', 'channel', 'shipping_state', 'ordered_at', 'contact', 'tracking', 'external_id', 'memo']) {
    assert.match(html, new RegExp('name="' + name + '"'), `operator.html is missing field ${name}`);
  }
  assert.match(html, /id="saleKeyLine"/);
  assert.match(html, /id="inventoryBadge"/);
  assert.match(html, /id="inventoryLine"/);
  // The write goes to the API path, and the key travels in a header, not the body.
  assert.match(source, /headers: \{ 'idempotency-key': key \}/);
  assert.match(source, /ENDPOINTS\.sales, \{ method: 'POST'/);
  assert.equal(plain(ui.ENDPOINTS).sales, '/operator/api/orders');
});

test('use full session capabilities only for the matching role', () => {
  const user = {role:'ADMIN', capabilities:['createRecord']};
  const capabilities = {ok:true,role:'ADMIN',entities:{orders:['read','write']}};
  const allowed = data => ui.canRecordSale(ui.normalizeCapabilities(ui.sessionUser(data)));
  assert.equal(allowed({ok:true,user,capabilities}),true);
  assert.equal(allowed({ok:true,user}),false);
  assert.equal(allowed({ok:true,user:{...user,role:'MANAGER'},capabilities}),false);
  assert.equal(allowed({ok:false,user,capabilities}),false);
});

test('quote and cancelled rows do not consume stock or increase revenue', () => {
  const result=ui.inventoryStatus(orders([
    {quantity:10,amount:85000,state:'견적'},
    {quantity:4,amount:142800,state:'취소'},
    {quantity:1,amount:'42,000'}
  ]),PILOT);
  assert.equal(result.sold,1);
  assert.equal(result.revenue,42000);
  assert.equal(result.remaining,49);
  assert.equal(result.estimates,1);
});

test('unknown amounts stay unknown, even for mixed records', () => {
  const data=orders([{quantity:1,amount:''},{quantity:1,amount:'42,000'},{quantity:2,amount:'1,23'}]);
  const result=ui.inventoryStatus(data,PILOT);
  assert.equal(result.missingAmounts,2);
  assert.equal(result.complete,false);
  assert.equal(result.revenue,42000);
  assert.match(result.text,/소계/);
  assert.equal(ui.orderRows(data)[0].amountText,'확인 중');
});
test('no positive stock badge for absent or unrecognised order data', () => {
  for(const payload of [null,{ok:false},orders([{quantity:1,amount:1,state:'미확인'}])]){
    const result=ui.inventoryStatus(payload,PILOT);
    assert.equal(result.remaining,null);
    assert.equal(result.level,'unknown');
  }
});
