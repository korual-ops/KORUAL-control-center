/* The customer surface: what is shown, what is refused, and what is never collected.
 *
 * Three things could go wrong here and none of them would break the build, so
 * they are pinned by tests:
 *  1. the page quotes a price of its own instead of the catalogue's;
 *  2. a form sends a name and a phone without the 개인정보 동의 the server expects,
 *     or with a consent version that no longer matches the stored one;
 *  3. the deployment answers a broken API with the SPA's index.html and the page
 *     shows an empty price list as if the product had no price.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { publicCatalog } from '../lib/catalog.mjs';
import { CONSENT_VERSION, CONSENT_PURPOSE, RETENTION_DAYS } from '../lib/b2b-quote.mjs';

const context = vm.createContext({});
vm.runInContext(await readFile(new URL('../storefront.js', import.meta.url), 'utf8'), context, { filename: 'storefront.js' });
const store = context.KorualStorefront;

const html = await readFile(new URL('../product.html', import.meta.url), 'utf8');
const source = await readFile(new URL('../storefront.js', import.meta.url), 'utf8');
const build = await readFile(new URL('../build.mjs', import.meta.url), 'utf8');

const CATALOG = publicCatalog();

// Values cross the VM boundary, so they are compared as plain JSON.
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('prices are the catalogue prices, formatted, never a number of the page', () => {
  assert.equal(store.won(42000), '42,000원');
  assert.equal(store.won(null), '확인 중');
  assert.equal(store.won(undefined), '확인 중');
  assert.equal(store.unitPriceText(75600, 2), '37,800원 / 장');

  const rows = store.priceRows(CATALOG);
  assert.deepEqual(plain(rows.map((row) => [row.sku, row.price])), [
    ['P000000N', 42000], ['P000000N-2', 75600], ['P000000N-4', 142800]
  ]);
  assert.equal(rows[0].priceText, '42,000원');
  assert.equal(rows[0].availabilityText, '판매 중');
  assert.equal(rows[1].availabilityText, '판매 준비 중');
  assert.equal(rows[0].buyText, '구매 채널에서 결제');
  assert.equal(rows[1].buyText, '아직 판매 전');

  // No price literal may live in the page: the catalogue is the only source.
  for (const amount of ['42000', '42,000', '75600', '142800', '85000', '249000', '800000']) {
    assert.equal(source.includes(amount), false, `storefront.js hard-codes ${amount}`);
    assert.equal(html.includes(amount), false, `product.html hard-codes ${amount}`);
  }
});

test('the B2B table comes from the catalogue, with the terms a hotel needs in writing', () => {
  const tiers = store.tierRows(CATALOG);
  assert.deepEqual(plain(tiers.map((tier) => [tier.quantity, tier.amount])), [[10, 85000], [30, 249000], [50, 405000], [100, 800000]]);
  assert.equal(tiers[0].unitText, '8,500원 / 장');
  assert.deepEqual(plain(store.tierQuantities(CATALOG)), [10, 30, 50, 100]);
  assert.deepEqual(plain(store.termsLines(CATALOG)), ['VAT 별도', '배송비 포함', '결제 후 3영업일 출고', '견적 유효 7일']);
});

test('a broken or SPA-HTML answer shows no price instead of an empty list', () => {
  for (const broken of [null, undefined, {}, { ok: false }, { ok: true }, { ok: true, variants: [] }, '<!doctype html><html></html>']) {
    const state = store.catalogState(broken);
    assert.equal(state.ok, false, JSON.stringify(broken));
    assert.equal(state.message.includes('가격'), true);
    assert.deepEqual(plain(store.priceRows(broken)), []);
    assert.deepEqual(plain(store.tierRows(broken)), []);
    assert.deepEqual(plain(store.termsLines(broken)), []);
  }
  assert.equal(store.catalogState(CATALOG).ok, true);
});

test('the consent block matches the version the server stores with the quote', () => {
  const block = store.consentBlock();
  assert.equal(block.version, CONSENT_VERSION);
  assert.equal(block.retention_days, RETENTION_DAYS);
  assert.equal(block.lines.find((line) => line.label === '수집 목적').text.indexOf(CONSENT_PURPOSE), 0);
  assert.match(block.sentence, /180일/);
  // ...and the static text in the HTML says the same, so a no-JS visitor reads it.
  assert.match(html, /180일/);
  assert.match(html, /수집 항목/);
  assert.match(html, /동의/);
  assert.match(html, new RegExp(CONSENT_VERSION.replace(/\./g, '\\.')));
});

const FORM = {
  company: '호텔오라 인천',
  contact_name: '김지배',
  phone: '010-1234-5678',
  region: '인천 중구 운서동',
  quantity: '30',
  desired_date: '2026-12-20',
  memo: '로비용 무자수 흰색',
  consent: true
};

test('a valid request produces exactly the body the server validates', () => {
  const prepared = store.quotePayload(FORM, CATALOG);
  assert.equal(prepared.ok, true);
  assert.deepEqual(plain(prepared.body), {
    company: '호텔오라 인천',
    contact_name: '김지배',
    phone: '010-1234-5678',
    region: '인천 중구 운서동',
    quantity: 30,
    desired_date: '2026-12-20',
    memo: '로비용 무자수 흰색',
    consent: true,
    consent_version: CONSENT_VERSION
  });
});

test('no consent, no phone, or a quantity off the price list stops at the form', () => {
  const cases = [
    [Object.assign({}, FORM, { consent: false }), 'CONSENT_REQUIRED'],
    [Object.assign({}, FORM, { consent: 'yes' }), 'CONSENT_REQUIRED'],
    [Object.assign({}, FORM, { company: '호'}), 'INVALID_COMPANY'],
    [Object.assign({}, FORM, { contact_name: '' }), 'INVALID_CONTACT_NAME'],
    [Object.assign({}, FORM, { phone: '010-12' }), 'INVALID_PHONE'],
    [Object.assign({}, FORM, { phone: '010-1234-5678 내선 2' }), 'INVALID_PHONE'],
    [Object.assign({}, FORM, { region: '' }), 'INVALID_REGION'],
    [Object.assign({}, FORM, { quantity: '25' }), 'QUANTITY_NOT_PRICED'],
    [Object.assign({}, FORM, { quantity: '1' }), 'QUANTITY_NOT_PRICED'],
    [Object.assign({}, FORM, { desired_date: '2026/12/20' }), 'INVALID_DESIRED_DATE']
  ];
  for (const [input, code] of cases) {
    const prepared = store.quotePayload(input, CATALOG);
    assert.equal(prepared.ok, false, JSON.stringify(input));
    assert.equal(prepared.error, code);
    assert.ok(prepared.message.length > 0);
    assert.equal(prepared.body, undefined);
  }
  // Without a catalogue there is no price to accept a request against.
  assert.equal(store.quotePayload(FORM, null).error, 'CATALOG_UNAVAILABLE');
});

test('a switched-off endpoint is reported as "not accepted", not as success', () => {
  const disabled = store.quoteOutcome(503, { ok: false, error: 'FEATURE_DISABLED' });
  assert.equal(disabled.ok, false);
  assert.equal(disabled.kind, 'unavailable');
  assert.match(disabled.message, /접수되지 않았습니다/);
  assert.match(disabled.message, /아직 열려 있지 않/);

  assert.equal(store.quoteOutcome(503, { ok: false, error: 'QUOTE_STORE_NOT_CONFIGURED' }).ok, false);
  assert.match(store.quoteOutcome(429, { ok: false, error: 'RATE_LIMITED' }).message, /10분/);
  assert.equal(store.quoteOutcome(400, { ok: false, error: 'CONSENT_REQUIRED' }).ok, false);
  // HTML instead of JSON (catch-all rewrite) must not look like an accepted quote.
  const htmlAnswer = store.quoteOutcome(200, { error: 'BAD_RESPONSE' });
  assert.equal(htmlAnswer.ok, false);
  assert.equal(store.quoteOutcome(200, null).ok, false);
});

test('an accepted quote says the code, the amount and the validity', () => {
  const outcome = store.quoteOutcome(201, {
    ok: true,
    quote: {
      code: 'BQ-20261212-ABC123', quantity: 30, amount: 249000, vat: 'excluded',
      shipping: 'included', lead_time_business_days: 3, valid_until: '2026-12-19'
    }
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.code, 'BQ-20261212-ABC123');
  assert.match(outcome.message, /BQ-20261212-ABC123/);
  const detail = Object.fromEntries(plain(outcome.detail).map((item) => [item.label, item.text]));
  assert.equal(detail['금액'], '249,000원 (VAT 별도)');
  assert.equal(detail['출고'], '결제 후 3영업일');
});

test('the page loads the catalogue and the quote endpoint from the platform, not somewhere else', () => {
  assert.equal(store.CATALOG_ENDPOINT, '/api/catalog');
  assert.equal(store.QUOTE_ENDPOINT, '/api/b2b-quote');
  assert.match(html, /src="\/storefront\.js"/);
  assert.match(html, /id="quoteForm"/);
  assert.match(html, /id="quoteConsent"/);
  assert.equal(/script\.google\.com|supabase\.co\/functions/.test(source), false, 'no direct upstream call from the browser');
  // The submit button starts disabled: nothing can be sent before the catalogue
  // loads and the consent is checked.
  assert.match(html, /id="quoteSubmit" disabled/);
});

test('every element the script looks up exists in the page', () => {
  const ids = [...source.matchAll(/getElementById\('([^']+)'\)/g)].map((match) => match[1]);
  assert.ok(ids.length >= 10, `expected the page wiring to look up its controls, saw ${ids.length}`);
  for (const id of new Set(ids)) {
    assert.match(html, new RegExp('id="' + id + '"'), `product.html is missing #${id}`);
  }
  // The form fields the submit handler reads must be the ones the form has.
  for (const name of ['company', 'contact_name', 'phone', 'region', 'quantity', 'desired_date', 'memo', 'consent']) {
    assert.match(html, new RegExp('name="' + name + '"'), `product.html is missing field ${name}`);
  }
});

test('the build ships the page and its script', () => {
  assert.match(build, /'product\.html'/);
  assert.match(build, /'storefront\.js'/);
  assert.match(build, /'operator\.html'/);
  assert.match(build, /'operator-ui\.js'/);
});

test('quantity changes use the same prices and unit amounts as the public table',()=>{
  for(const row of store.tierRows(CATALOG)){
    const item=store.quantitySummary(CATALOG,String(row.quantity));
    assert.equal(item.amountText,row.amountText);
    assert.equal(item.unitText,row.unitText);
  }
  assert.equal(store.quantitySummary(CATALOG,'13'),null);
});
test('ambiguous or missing prices cannot enable an online quote',()=>{
  const row=CATALOG.b2b.tiers[0];
  for(const tiers of [[row,row],[null],[{...row,amount:0}],[{...row,amount:null}],[{...row,quantity:-1}]]){
    const data={...CATALOG,b2b:{...CATALOG.b2b,tiers}};
    assert.equal(store.tierQuantities(data).length,0);
    assert.equal(store.quantitySummary(data,row.quantity),null);
    assert.equal(store.quotePayload(FORM,data).ok,false);
  }
});
