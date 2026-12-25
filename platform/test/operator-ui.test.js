/* The operator console (platform/operator.html + operator-ui.js).
 *
 * It is a read-only screen on purpose, so these tests check three things:
 * what it renders from an API answer, what it refuses to invent, and that it
 * never reaches anything except /operator/api (no token, no GAS, no Supabase).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { operatorCatalog } from '../lib/catalog.mjs';

const context = vm.createContext({});
vm.runInContext(await readFile(new URL('../operator-ui.js', import.meta.url), 'utf8'), context, { filename: 'operator-ui.js' });
const ui = context.KorualOperator;

const html = await readFile(new URL('../operator.html', import.meta.url), 'utf8');
const source = await readFile(new URL('../operator-ui.js', import.meta.url), 'utf8');

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

const CATALOG = operatorCatalog();

test('the catalogue panel shows cost, contribution and the flags that block a sale', () => {
  const rows = plain(ui.catalogRows(CATALOG));
  const one = rows.find((row) => row.sku === 'P000000N');
  assert.equal(one.priceText, '42,000원');
  assert.equal(one.unitCostText, '8,800원');
  assert.equal(one.contributionText, '31,814원');
  assert.equal(one.marginText, '75.7%');
  assert.equal(one.commissionText, '3.3%');
  assert.equal(one.flagText, '—');

  const four = rows.find((row) => row.sku === 'P000000N-4');
  assert.equal(four.flagText, 'PACKAGING_VOLUME_EXCEEDED');

  const tiers = plain(ui.tierRows(CATALOG)).map((tier) => [tier.quantity, tier.amountText, tier.unitCostText, tier.contributionText]);
  assert.deepEqual(tiers[0], [10, '85,000원', '51,000원', '34,000원']);
  // 30/50/100장 원가는 확인되지 않았다: 0원이 아니라 '확인 중'.
  assert.deepEqual(tiers[1], [30, '249,000원', '확인 중', '확인 중']);
});

test('an unreadable catalogue renders as empty, never as zero prices', () => {
  for (const broken of [null, undefined, {}, { ok: false }, { ok: true }, { ok: true, variants: 'x' }]) {
    assert.deepEqual(plain(ui.catalogRows(broken)), []);
    assert.deepEqual(plain(ui.tierRows(broken)), []);
  }
  assert.equal(ui.money(null), '확인 중');
  assert.equal(ui.money('42000'), '확인 중', 'a string amount is not formatted as if it were a number');
  assert.equal(ui.percent(undefined), '확인 중');
});

test('quote requests keep what the server sent, including its masking', () => {
  const rows = plain(ui.quoteRows({
    ok: true,
    quotes: [{
      request_code: 'BQ-20261211-AAAAAA', created_at: '2026-12-11T10:00:00Z', company: '호텔오라 인천',
      contact_name: '김지배', phone: '010-****-5678', quantity: 30, total_amount: 249000,
      status: 'REQUESTED', valid_until: '2026-12-18', desired_date: null, memo: null
    }]
  }));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].created, '2026-12-11');
  assert.equal(rows[0].amountText, '249,000원');
  assert.equal(rows[0].phone, '010-****-5678');
  assert.equal(rows[0].memo, '—');
  assert.deepEqual(plain(ui.quoteRows({ ok: false, error: 'B2B_QUOTES_UNAVAILABLE' })), []);
});

test('order rows read the sheet columns the Orders tab actually has', () => {
  const rows = plain(ui.orderRows({
    ok: true,
    records: [{
      '주문ID': 'ORD-20261212-ABC123', '주문일': '2026-12-12', '채널': '자사몰', 'SKU': 'P000000N',
      '상품명': 'KORUAL BATH TOWEL 1장(케이스 포함)', '수량': '1', '결제금액': '42000',
      '배송상태': '결제완료', '송장번호': '', '고객연락처': '010-****-7712', '메모': ''
    }]
  }));
  assert.equal(rows[0].orderId, 'ORD-20261212-ABC123');
  assert.equal(rows[0].amountText, '42,000원');
  assert.equal(rows[0].state, '결제완료');
  assert.equal(rows[0].tracking, '—');
  assert.deepEqual(plain(ui.orderRows({ ok: true })), []);
});

test('the summary counts what an operator acts on: blocking flags, open quotes, shipments', () => {
  const totals = plain(ui.summary(
    CATALOG,
    { ok: true, quotes: [{ status: 'REQUESTED' }, { status: 'QUOTED' }, { status: 'CLOSED' }] },
    { ok: true, records: [{ '배송상태': '출고준비' }, { '배송상태': '배송중' }, { '배송상태': '배송완료' }] }
  ));
  assert.equal(totals.variants, 4);
  assert.equal(totals.notOnSale, 3, '재고 0으로 세 B2C 구성 모두 품절(판매 불가)');
  assert.equal(totals.blockingFlags, 1, '4장 세트는 현재 박스 규격으로 포장할 수 없다');
  assert.equal(totals.quotes, 3);
  assert.equal(totals.openQuotes, 2);
  assert.equal(totals.orders, 3);
  assert.equal(totals.inTransit, 2);
});

test('every failure code the API can answer is explained in words', () => {
  assert.match(ui.errorText(503, { error: 'BFF_DISABLED' }), /KORUAL_OPERATOR_BFF_ENABLED/);
  assert.match(ui.errorText(503, { error: 'SERVICE_NOT_CONFIGURED' }), /SUPABASE_URL/);
  assert.match(ui.errorText(503, { error: 'B2B_QUOTES_UNAVAILABLE' }), /b2b_quote_requests/);
  assert.match(ui.errorText(503, { error: 'INTERNAL_AUTH_NOT_CONFIGURED' }), /내부 토큰/);
  assert.match(ui.errorText(403, { error: 'ROLE_FORBIDDEN' }), /원가·마진/);
  assert.match(ui.errorText(401, { error: 'SESSION_EXPIRED' }), /다시 로그인/);
  assert.match(ui.errorText(500, { error: 'SOMETHING_NEW' }), /SOMETHING_NEW/);
  assert.match(ui.errorText(200, null), /JSON이 아닌/);
});

test('the role line says what the role may actually do', () => {
  assert.match(ui.capabilityText({ ok: true, role: 'ADMIN', actions: ['summary', 'createRecord'], entities: { products: ['read', 'write'], orders: ['read'] } }), /ADMIN/);
  assert.match(ui.capabilityText({ ok: true, role: 'ADMIN', actions: ['summary', 'createRecord'], entities: { products: ['read', 'write'] } }), /쓰기 가능/);
  assert.match(ui.capabilityText({ ok: true, role: 'GUEST', actions: ['summary'], entities: { products: ['read'] } }), /쓰기 없음/);
  // POST /session answers with an action array, GET /session with the object.
  assert.equal(plain(ui.normalizeCapabilities({ role: 'MANAGER', capabilities: ['summary'] })).role, 'MANAGER');
  assert.equal(plain(ui.normalizeCapabilities({ role: 'MANAGER', capabilities: { ok: true, role: 'MANAGER', actions: [], entities: {} } })).ok, true);
});

test('an ADMIN session opens the sales form, whether or not the answer repeats the entity list', () => {
  const serverCaps = {
    ok: true,
    role: 'ADMIN',
    actions: ['summary', 'createRecord'],
    entities: { products: ['read', 'write', 'delete'], orders: ['read', 'write', 'delete'], suppliers: ['read', 'write', 'delete'] }
  };
  // What the console used to do: read only user.capabilities (an action array),
  // lose the entity list, and lock the ADMIN 전용 form for an ADMIN.
  const fromArray = ui.normalizeCapabilities({ role: 'ADMIN', capabilities: serverCaps.actions });
  assert.equal(ui.canRecordSale(fromArray), false);

  // The session object the server puts beside `user` is what the gate reads.
  const merged = ui.normalizeCapabilities(ui.withCapabilities({ role: 'ADMIN', capabilities: serverCaps.actions }, serverCaps));
  assert.equal(ui.canRecordSale(merged), true);
  assert.match(ui.capabilityText(merged), /ADMIN/);
  assert.match(ui.capabilityText(merged), /쓰기 가능/);
  assert.doesNotMatch(ui.capabilityText(merged), /조회 없음/);

  // A role that may only read stays locked, and an object of the wrong shape is ignored.
  assert.equal(ui.canRecordSale(ui.normalizeCapabilities(ui.withCapabilities({ role: 'GUEST', capabilities: ['summary'] }, { ok: true, role: 'GUEST', actions: ['summary'], entities: { products: ['read'] } }))), false);
  assert.equal(plain(ui.withCapabilities({ role: 'ADMIN' }, ['createRecord'])).capabilities, undefined);
});

test('every element the console looks up exists in the page', () => {
  const ids = [...source.matchAll(/getElementById\('([^']+)'\)/g)].map((match) => match[1]);
  assert.ok(ids.length >= 10, `expected the console to look up its panels, saw ${ids.length}`);
  for (const id of new Set(ids)) {
    assert.match(html, new RegExp('id="' + id + '"'), `operator.html is missing #${id}`);
  }
});

test('the console reaches only /operator/api, and holds no secret', () => {
  for (const endpoint of Object.values(plain(ui.ENDPOINTS))) {
    assert.match(endpoint, /^\/operator\/api\//, endpoint);
  }
  assert.equal(/script\.google\.com|supabase\.co|KORUAL_INTERNAL_API_TOKEN\s*=|GAS_SECRET\s*=/.test(source), false);
  assert.equal(source.includes('fetch('), true);
  /* Draft 08 gives the console its write — the same `POST /operator/api/orders`
   * the API tests already cover — but only behind an ADMIN gate: the form exists,
   * it starts disabled in the markup, and the page says who may use it. The old
   * assertion ("no write button in this draft") described draft 07; what has to
   * hold now is that no anonymous or MANAGER call can reach it. */
  assert.match(html, /id="saleForm"/);
  assert.match(html, /id="saleSubmit" disabled/);
  assert.match(html, /ADMIN 전용/);
  assert.match(html, /POST \/operator\/api\/orders/);
  assert.equal(/onclick=/.test(html), false, 'no inline handler may bypass the gated submit');
  assert.match(html, /src="\/operator-ui\.js"/);
  assert.match(html, /id="loginForm"/);
  assert.match(html, /noindex/);
});
