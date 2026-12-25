/* The catalogue is the price a customer is quoted, so these tests pin it to the
 * operating sheet rather than to itself: expected values below are copied from
 * `KORUAL_Operations!Products` (A2:M5, read 2026-12-11) and from the B2B
 * 단가표 in `KORUAL_영종도_B2B_호텔타월_제안서.pdf`. Statuses follow the sheet on
 * 2026-12-25: `Inventory` 재고 0 for all three B2C SKUs and `Products.상태` is a
 * formula that now evaluates to 품절.
 *
 * If someone changes a price here, one of these tests has to be changed on
 * purpose — which is the point.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  VARIANTS, B2B_TIERS, PRODUCT, ORDER_COLUMNS, ORDER_CHANNELS, CATALOG_VERSION,
  quoteFor, variantEconomics, publicCatalog, operatorCatalog, orderRecord, orderId, variantBySku
} from '../lib/catalog.mjs';

const SHEET_PRODUCTS = [
  { sku: 'P000000N', name: 'KORUAL BATH TOWEL 1장(케이스 포함)', cost: 8800, price: 42000, commission: 0.033, profit: 31814, status: '품절' },
  { sku: 'P000000N-2', name: 'KORUAL BATH TOWEL 2장 세트', cost: 13900, price: 75600, commission: 0.033, profit: 59205, status: '품절' },
  { sku: 'P000000N-4', name: 'KORUAL BATH TOWEL 4장 세트', cost: 24100, price: 142800, commission: 0.033, profit: 113988, status: '품절' },
  { sku: 'P000000N-B2B10', name: 'KORUAL BATH TOWEL B2B 10장(흰색·무자수)', cost: 51000, price: 85000, commission: 0, profit: 34000, status: '견적중' }
];

// Orders!A1:K1 as read from the sheet on 2026-12-11.
const SHEET_ORDER_HEADERS = ['주문ID', '주문일', '채널', 'SKU', '상품명', '수량', '결제금액', '배송상태', '송장번호', '고객연락처', '메모'];

test('every variant matches the operating sheet row it came from', () => {
  assert.equal(VARIANTS.length, SHEET_PRODUCTS.length);
  for (const row of SHEET_PRODUCTS) {
    const variant = variantBySku(row.sku);
    assert.ok(variant, `missing ${row.sku}`);
    assert.equal(variant.name, row.name);
    assert.equal(variant.unit_cost, row.cost);
    assert.equal(variant.price, row.price);
    assert.equal(variant.commission, row.commission);
    assert.equal(variant.sheet_status, row.status);
    // The sheet computes 예상순이익 as =F-E-(F*G); the margin must agree to the won.
    assert.equal(variantEconomics(variant).contribution, row.profit, `${row.sku} 공헌이익`);
  }
});

test('every B2C variant is sold out and says so to the public catalogue', () => {
  assert.equal(CATALOG_VERSION, '2026-12-25');
  const payload = publicCatalog();
  assert.equal(payload.catalog_version, '2026-12-25');
  assert.equal(payload.variants.length, 3);
  for (const variant of payload.variants) {
    assert.equal(variant.availability, 'sold_out', variant.sku);
    assert.equal(variant.buy_path, 'sold_out', variant.sku);
    assert.equal(variant.buy.state, 'sold_out', variant.sku);
    // The channel id stays so a buyer can check the 품절 state in the store.
    assert.equal(variant.buy.channel_id, 'cafe24', variant.sku);
  }
  // Prices and B2B tiers are untouched: 품절 is a stock fact, not a price change.
  assert.deepEqual(payload.variants.map((variant) => variant.price), [42000, 75600, 142800]);
  assert.deepEqual(payload.b2b.tiers.map((tier) => tier.amount), [85000, 249000, 405000, 800000]);
  assert.match(payload.notes.join(' '), /품절/);
  assert.equal(payload.notes.join(' ').includes('판매 준비 중'), false);
});

test('the operator catalogue keeps the NOT_ON_SALE flags and the packaging flag', () => {
  const catalog = operatorCatalog();
  for (const sku of ['P000000N', 'P000000N-2', 'P000000N-4']) {
    const row = catalog.variants.find((variant) => variant.sku === sku);
    assert.equal(row.availability, 'sold_out', sku);
    assert.equal(row.sheet_status, '품절', sku);
    assert.ok(catalog.flags.includes(sku + ':NOT_ON_SALE'), sku + ' must stay flagged NOT_ON_SALE');
  }
  assert.ok(catalog.flags.includes('P000000N-4:PACKAGING_VOLUME_EXCEEDED'));
  const b2b10 = catalog.variants.find((variant) => variant.sku === 'P000000N-B2B10');
  assert.equal(b2b10.availability, 'quote_only');
  assert.ok(catalog.flags.includes('P000000N-B2B10:NOT_ON_SALE'));
});

test('product 13 is the product the catalogue describes', () => {
  assert.equal(PRODUCT.id, 13);
  assert.equal(PRODUCT.name, 'KORUAL BATH TOWEL');
  assert.equal(PRODUCT.code, 'P000000N');
});

test('public catalogue never carries cost, commission or margin', () => {
  const payload = JSON.stringify(publicCatalog());
  for (const key of ['unit_cost', 'commission', 'contribution', 'margin_pct', 'sheet_status']) {
    assert.equal(payload.includes('"' + key + '"'), false, `public payload exposes ${key}`);
  }
  assert.equal(payload.includes('51000'), false, 'public payload exposes a cost amount');
  assert.equal(payload.includes('8800'), false, 'public payload exposes a cost amount');
});

test('operator catalogue does carry the economics the sheet holds', () => {
  const catalog = operatorCatalog();
  const one = catalog.variants.find(function (variant) { return variant.sku === 'P000000N'; });
  assert.equal(one.unit_cost, 8800);
  assert.equal(one.contribution, 31814);
  assert.equal(one.margin_pct, 75.7);
  // 4장 세트는 5호 박스에 들어가지 않는다 — 운영 화면에서 표시되어야 한다.
  assert.ok(catalog.flags.includes('P000000N-4:PACKAGING_VOLUME_EXCEEDED'));
  // 30/50/100장 단가는 원가가 확인되지 않았다. 0으로 채우지 않는다.
  const tier30 = catalog.b2b.tiers.find(function (tier) { return tier.quantity === 30; });
  assert.equal(tier30.unit_cost, null);
  assert.equal(tier30.contribution, null);
  assert.ok(catalog.flags.includes('P000000N-B2B30:COST_UNKNOWN'));
});

test('B2C quantities are priced exactly and nothing else is guessed', () => {
  assert.deepEqual(
    quoteFor(1),
    { ok: true, sku: 'P000000N', kind: 'b2c', quantity: 1, amount: 42000, unit_price: 42000, availability: 'sold_out', vat: null, shipping: null, lead_time_business_days: null }
  );
  assert.equal(quoteFor(2).amount, 75600);
  assert.equal(quoteFor(4).amount, 142800);

  for (const quantity of [0, -1, 3, 5, 12, 25, 1.5, '4', null, undefined]) {
    const result = quoteFor(quantity);
    assert.equal(result.ok, false, `quantity ${String(quantity)} must not be priced`);
    assert.ok(['INVALID_QUANTITY', 'QUANTITY_NOT_PRICED'].includes(result.code));
    assert.deepEqual(result.accepted, [1, 2, 4, 10, 30, 50, 100]);
  }
});

test('B2B tiers follow the 제안서: VAT 별도, 배송 포함, 3영업일', () => {
  const expected = [[10, 85000], [30, 249000], [50, 405000], [100, 800000]];
  for (const [quantity, amount] of expected) {
    const quote = quoteFor(quantity);
    assert.equal(quote.ok, true);
    assert.equal(quote.kind, 'b2b');
    assert.equal(quote.amount, amount);
    assert.equal(quote.unit_price, Math.round(amount / quantity));
    assert.equal(quote.vat, 'excluded');
    assert.equal(quote.shipping, 'included');
    assert.equal(quote.lead_time_business_days, 3);
  }
  assert.equal(B2B_TIERS.length, 4);
});

test('a confirmed B2B sale becomes exactly one Orders row', () => {
  // A near-miss id from another alphabet is refused rather than written to the sheet.
  assert.equal(orderRecord({
    order_id: 'B2B-20261212-АBC123', ordered_at: '2026-12-12', channel: 'B2B', quantity: 30, amount: 249000
  }).code, 'INVALID_ORDER_ID');

  const ok = orderRecord({
    order_id: 'B2B-20261212-ABC123',
    ordered_at: '2026-12-12',
    channel: 'B2B',
    quantity: 30,
    amount: 249000,
    memo: '호텔오라 인천 30장'
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(Object.keys(ok.record), SHEET_ORDER_HEADERS, 'record keys must equal the sheet headers');
  assert.deepEqual(ok.record, {
    '주문ID': 'B2B-20261212-ABC123',
    '주문일': '2026-12-12',
    '채널': 'B2B',
    'SKU': 'P000000N-B2B30',
    '상품명': 'KORUAL BATH TOWEL B2B 30장(흰색·무자수)',
    '수량': '30',
    '결제금액': '249000',
    '배송상태': '결제완료',
    '송장번호': '',
    '고객연락처': '',
    '메모': '호텔오라 인천 30장 · VAT 별도·배송 포함'
  });
});

test('an order row fails closed on a price, sku or channel it cannot justify', () => {
  const base = {
    order_id: 'ORD-20261212-ABC123',
    ordered_at: '2026-12-12',
    channel: '자사몰',
    quantity: 1,
    amount: 42000
  };

  assert.equal(orderRecord(Object.assign({}, base, { amount: 39000 })).code, 'AMOUNT_MISMATCH');
  assert.equal(orderRecord(Object.assign({}, base, { amount: 42600 })).code, 'AMOUNT_MISMATCH');
  assert.equal(orderRecord(Object.assign({}, base, { amount: '42000' })).code, 'INVALID_AMOUNT');
  assert.equal(orderRecord(Object.assign({}, base, { amount: 42000.5 })).code, 'INVALID_AMOUNT');
  assert.equal(orderRecord(Object.assign({}, base, { channel: '당근마켓' })).code, 'INVALID_CHANNEL');
  assert.equal(orderRecord(Object.assign({}, base, { shipping_state: '보냈음' })).code, 'INVALID_SHIPPING_STATE');
  assert.equal(orderRecord(Object.assign({}, base, { order_id: 'x' })).code, 'INVALID_ORDER_ID');
  assert.equal(orderRecord(Object.assign({}, base, { ordered_at: '12/12/2026' })).code, 'INVALID_ORDER_DATE');
  assert.equal(orderRecord(Object.assign({}, base, { quantity: 2, sku: 'P000000N', amount: 75600 })).code, 'QUANTITY_MISMATCH');
  assert.equal(orderRecord(Object.assign({}, base, { quantity: 25 })).code, 'QUANTITY_NOT_PRICED');
  assert.equal(orderRecord(Object.assign({}, base, { sku: 'P9999999' })).code, 'UNKNOWN_SKU');
  assert.equal(orderRecord(Object.assign({}, base, { contact: 'call me' })).code, 'INVALID_CONTACT');
  assert.equal(orderRecord(Object.assign({}, base, { contact: '010-9460-7712' })).ok, true);
});

test('order ids are sortable, unique-looking and channel-labelled', () => {
  const now = new Date('2026-12-12T03:04:05Z');
  assert.equal(orderId({ now, random: 'ab12cd' }), 'ORD-20261212-AB12CD');
  assert.equal(orderId({ now, random: 'ab12cd', kind: 'b2b' }), 'B2B-20261212-AB12CD');
  assert.notEqual(orderId({ now }), orderId({ now }));
});

test('every channel and state the sheet knows is accepted, nothing else', () => {
  assert.deepEqual(ORDER_CHANNELS, ['자사몰', '스마트스토어', '그립', 'G마켓', '옥션', '판판대로', 'B2B']);
  assert.deepEqual(ORDER_COLUMNS, SHEET_ORDER_HEADERS);
});
