/* B2B 견적 요청 — 가격은 서버가 정하고, 저장되지 않은 견적은 내보내지 않는다. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validateB2BQuote, buildB2BQuote, publicB2BQuote, requestCode, CONSENT_VERSION, RETENTION_DAYS
} from '../lib/b2b-quote.mjs';
import { createB2BQuoteHandler } from '../api/b2b-quote.js';
import { createSupabaseQuoteStore } from '../lib/quote-store.mjs';

const NOW = new Date('2026-12-12T01:00:00Z');

const validBody = {
  company: '호텔오라 인천',
  contact_name: '김지배',
  phone: '032-123-4567',
  region: '인천 중구 공항대로 1',
  quantity: 30,
  desired_date: '2026-12-20',
  memo: '객실 88실, 주 1회 교체',
  consent: true,
  consent_version: CONSENT_VERSION
};

function fakeStore(outcome) {
  const inserts = [];
  const result = outcome || { ok: true };
  return {
    configured: true,
    inserts: inserts,
    async insert(record) {
      inserts.push(record);
      if (typeof result === 'function') return result(record);
      return result;
    }
  };
}

function fakeRes() {
  const res = {
    statusCode: null,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
  return res;
}

async function call(handler, request) {
  const res = fakeRes();
  await handler.handle(request, res);
  return res;
}

test('a complete request is priced from the 단가표, not from the request', () => {
  const result = validateB2BQuote(validBody, { now: NOW });
  assert.equal(result.error, undefined);
  assert.equal(result.value.priced.amount, 249000);
  assert.equal(result.value.priced.unit_price, 8300);
  assert.equal(result.value.priced.vat, 'excluded');
  assert.equal(result.value.priced.shipping, 'included');
});

test('each field is validated before anything is priced', () => {
  const cases = [
    [{ company: 'A' }, 'INVALID_COMPANY'],
    [{ company: '   ' }, 'INVALID_COMPANY'],
    [{ contact_name: '김' }, 'INVALID_CONTACT_NAME'],
    [{ phone: 'call me' }, 'INVALID_PHONE'],
    [{ phone: '123' }, 'INVALID_PHONE'],
    [{ region: '인' }, 'INVALID_REGION'],
    [{ quantity: 25 }, 'QUANTITY_NOT_PRICED'],
    [{ quantity: 3 }, 'QUANTITY_NOT_PRICE' + 'D'],
    [{ quantity: 1 }, 'QUANTITY_NOT_B2B'],
    // A form posts strings; a numeric string is coerced, anything else is not a quantity.
    [{ quantity: 'abc' }, 'INVALID_QUANTITY'],
    [{ quantity: '30bis' }, 'INVALID_QUANTITY'],
    [{ desired_date: '20/12/2026' }, 'INVALID_DESIRED_DATE'],
    [{ desired_date: '2026-12-01' }, 'DESIRED_DATE_IN_PAST'],
    [{ consent: false }, 'CONSENT_REQUIRED'],
    [{ consent: 'true' }, 'CONSENT_REQUIRED']
  ];
  for (const [patch, code] of cases) {
    const result = validateB2BQuote(Object.assign({}, validBody, patch), { now: NOW });
    assert.equal(result.error, code, JSON.stringify(patch));
  }
  assert.deepEqual(validateB2BQuote(Object.assign({}, validBody, { quantity: 25 }), { now: NOW }).accepted, [10, 30, 50, 100]);
});

test('control characters and HTML tags are removed from every text field', () => {
  const result = validateB2BQuote(Object.assign({}, validBody, {
    company: '호\u0000텔오라\u001f 인천 <script>alert(1)</script>',
    contact_name: '김\u0000지\u007f배',
    region: '인천 <b>중구</b>\n공항대로 1',
    memo: '객실 88실 <img src=x onerror=alert(1)> 주 1회\r\n교체'
  }), { now: NOW });
  assert.equal(result.error, undefined);
  assert.equal(result.value.company, '호텔오라 인천');
  assert.equal(result.value.contactName, '김지배');
  assert.equal(result.value.region, '인천 중구 공항대로 1');
  assert.equal(result.value.memo, '객실 88실 주 1회 교체');
  for (const value of [result.value.company, result.value.contactName, result.value.region, result.value.memo]) {
    assert.equal(/[\u0000-\u001f\u007f<>]/.test(value), false, `unsafe character survived: ${JSON.stringify(value)}`);
  }
});

test('ordinary business punctuation is kept as written', () => {
  const result = validateB2BQuote(Object.assign({}, validBody, {
    company: '(주)호텔&오라-인천. 2호점',
    region: '인천 중구 공항대로 1, 3층',
    memo: '조건 A < B > C'
  }), { now: NOW });
  assert.equal(result.error, undefined);
  assert.equal(result.value.company, '(주)호텔&오라-인천. 2호점');
  assert.equal(result.value.region, '인천 중구 공항대로 1, 3층');
  assert.equal(result.value.memo, '조건 A B C', 'stray angle brackets are removed, not treated as a tag that eats text between them');
});

test('leading formula triggers are neutralised so a spreadsheet cannot run them', () => {
  const cases = [
    ['company', '=IMPORTXML("https://x?a","//a")', '\'=IMPORTXML("https://x?a","//a")', 'company'],
    ['contact_name', '+1+1', "'+1+1", 'contactName'],
    ['region', '-2+3', "'-2+3", 'region'],
    ['memo', '@SUM(A1)', "'@SUM(A1)", 'memo']
  ];
  for (const [field, input, expected, key] of cases) {
    const result = validateB2BQuote(Object.assign({}, validBody, { [field]: input }), { now: NOW });
    assert.equal(result.error, undefined, field);
    assert.equal(result.value[key], expected, field);
    const record = buildB2BQuote(result.value, { now: NOW, code: 'BQ-20261212-ABC123' }).record;
    const recordKey = { company: 'company', contactName: 'contact_name', region: 'region', memo: 'memo' }[key];
    assert.equal(record[recordKey], expected, field + ' stored row');
  }
});

test('every free-text field neutralises each trigger character, and ordinary text is untouched', () => {
  const fields = [['company', 'company'], ['contact_name', 'contactName'], ['region', 'region'], ['memo', 'memo']];
  for (const [field, key] of fields) {
    for (const trigger of ['=', '+', '-', '@']) {
      const result = validateB2BQuote(Object.assign({}, validBody, { [field]: trigger + '1+1' }), { now: NOW });
      assert.equal(result.error, undefined, `${field} ${trigger}`);
      assert.equal(result.value[key], "'" + trigger + '1+1', `${field} ${trigger}`);
    }
  }
  const ordinary = validateB2BQuote(Object.assign({}, validBody, { company: '(주)호텔&오라-인천.' }), { now: NOW });
  assert.equal(ordinary.error, undefined);
  assert.equal(ordinary.value.company, '(주)호텔&오라-인천.');
});

test('an international phone number starting with + stays a valid phone, not neutralised', () => {
  const result = validateB2BQuote(Object.assign({}, validBody, { phone: '+82 10-1234-5678' }), { now: NOW });
  assert.equal(result.error, undefined);
  assert.equal(result.value.phone, '+82 10-1234-5678');
  // Length floors apply to the cleaned text before neutralisation: "=" alone is not a company.
  const tooShort = validateB2BQuote(Object.assign({}, validBody, { company: '=' }), { now: NOW });
  assert.equal(tooShort.error, 'INVALID_COMPANY');
});

test('a field that is only markup becomes empty and still gets its 422', () => {
  const result = validateB2BQuote(Object.assign({}, validBody, { company: '<script></script>' }), { now: NOW });
  assert.equal(result.error, 'INVALID_COMPANY');
});

test('the quote carries the terms a hotel needs in writing', () => {
  const value = validateB2BQuote(validBody, { now: NOW }).value;
  const built = buildB2BQuote(value, { now: NOW, code: 'BQ-20261212-ABC123' });

  assert.deepEqual(Object.keys(built.quote).sort(), [
    'amount', 'code', 'created_at', 'lead_time_business_days', 'note', 'product',
    'quantity', 'shipping', 'sku', 'status', 'unit_price', 'valid_until', 'vat'
  ]);
  assert.equal(built.quote.code, 'BQ-20261212-ABC123');
  assert.equal(built.quote.amount, 249000);
  assert.equal(built.quote.valid_until, '2026-12-19');
  assert.equal(built.quote.vat, 'excluded');
  assert.equal(built.quote.shipping, 'included');
  assert.equal(built.quote.lead_time_business_days, 3);
  assert.match(built.quote.note, /VAT 별도·배송 포함/);
});

test('nothing personal leaves the server in the response', () => {
  const value = validateB2BQuote(validBody, { now: NOW }).value;
  const built = buildB2BQuote(value, { now: NOW, code: 'BQ-20261212-ABC123' });
  const payload = JSON.stringify(publicB2BQuote(built.quote));
  for (const secret of ['호텔오라', '김지배', '032-123-4567', '공항대로']) {
    assert.equal(payload.includes(secret), false, `response leaks ${secret}`);
  }
  assert.match(payload, /retention_days/);
});

test('the stored row keeps the price snapshot and its retention date', () => {
  const value = validateB2BQuote(validBody, { now: NOW }).value;
  const record = buildB2BQuote(value, { now: NOW, code: 'BQ-20261212-ABC123' }).record;
  assert.equal(record.total_amount, 249000);
  assert.equal(record.unit_amount, 8300);
  assert.equal(record.consent_version, CONSENT_VERSION);
  assert.equal(CONSENT_VERSION, '2026-12-20');
  assert.equal(record.consented_at, NOW.toISOString());
  assert.equal(record.purge_after, '2027-06-10');
  assert.equal(RETENTION_DAYS, 180);
  assert.equal(record.status, 'REQUESTED');
});

test('request codes are dated and unique-looking', () => {
  assert.equal(requestCode(NOW, 'ab12cd'), 'BQ-20261212-AB12CD');
  assert.notEqual(requestCode(NOW), requestCode(NOW));
});

test('only an exact true turns the endpoint on', async () => {
  for (const value of ['truex', 'true1', 'true ', 'TRUE', 'yes']) {
    const handler = createB2BQuoteHandler({ env: { KORUAL_B2B_QUOTE_ENABLED: value }, store: fakeStore(), now: () => NOW });
    const res = await call(handler, { method: 'POST', headers: {}, body: validBody });
    assert.equal(res.statusCode, 503, JSON.stringify(value) + ' must stay off');
    assert.equal(res.body.error, 'FEATURE_DISABLED');
  }
});

test('the endpoint stays closed until the flag is on and a store exists', async () => {
  const off = createB2BQuoteHandler({ env: { KORUAL_B2B_QUOTE_ENABLED: 'false' }, store: fakeStore(), now: () => NOW });
  const offRes = await call(off, { method: 'POST', headers: {}, body: validBody });
  assert.equal(offRes.statusCode, 503);
  assert.equal(offRes.body.error, 'FEATURE_DISABLED');

  const noStore = createB2BQuoteHandler({ env: { KORUAL_B2B_QUOTE_ENABLED: 'true' }, store: { configured: false, insert: async () => ({ ok: true }) }, now: () => NOW });
  const noStoreRes = await call(noStore, { method: 'POST', headers: {}, body: validBody });
  assert.equal(noStoreRes.statusCode, 503);
  assert.equal(noStoreRes.body.error, 'QUOTE_STORE_NOT_CONFIGURED');
});

test('a recorded request answers 201 with the quote and no contact details', async () => {
  const store = fakeStore();
  const handler = createB2BQuoteHandler({ env: { KORUAL_B2B_QUOTE_ENABLED: 'true' }, store: store, now: () => NOW });
  const res = await call(handler, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.7' }, body: validBody });

  assert.equal(res.statusCode, 201);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(res.body.quote.amount, 249000);
  assert.equal(store.inserts.length, 1);
  assert.equal(store.inserts[0].phone, '032-123-4567');
  assert.equal(JSON.stringify(res.body).includes('032-123-4567'), false);
});

test('an unrecorded quote is never shown to the customer', async () => {
  const handler = createB2BQuoteHandler({
    env: { KORUAL_B2B_QUOTE_ENABLED: 'true' },
    store: fakeStore({ ok: false, code: 'QUOTE_STORE_UNAVAILABLE' }),
    now: () => NOW
  });
  const res = await call(handler, { method: 'POST', headers: {}, body: validBody });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, 'QUOTE_STORE_UNAVAILABLE');
  assert.equal(res.body.quote, undefined);
});

test('a request code collision is retried once, not surfaced', async () => {
  let calls = 0;
  const store = fakeStore(function () {
    calls += 1;
    return calls === 1 ? { ok: false, code: 'QUOTE_CODE_CONFLICT' } : { ok: true };
  });
  const handler = createB2BQuoteHandler({
    env: { KORUAL_B2B_QUOTE_ENABLED: 'true' }, store: store, now: () => NOW, random: 'abc123'
  });
  const res = await call(handler, { method: 'POST', headers: {}, body: validBody });
  assert.equal(res.statusCode, 201);
  assert.equal(store.inserts.length, 2);
  assert.equal(store.inserts[0].request_code, 'BQ-20261212-ABC123');
  assert.notEqual(store.inserts[1].request_code, store.inserts[0].request_code);
});

test('one IP cannot fill the table', async () => {
  const handler = createB2BQuoteHandler({
    env: { KORUAL_B2B_QUOTE_ENABLED: 'true' }, store: fakeStore(), now: () => NOW, limit: 2, windowMs: 600000
  });
  const request = { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.9' }, body: validBody };
  assert.equal((await call(handler, request)).statusCode, 201);
  assert.equal((await call(handler, request)).statusCode, 201);
  const third = await call(handler, request);
  assert.equal(third.statusCode, 429);
  assert.equal(third.body.error, 'RATE_LIMITED');

  // A different caller is unaffected.
  const other = await call(handler, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.10' }, body: validBody });
  assert.equal(other.statusCode, 201);
});

test('nothing but POST is accepted once the flag is on', async () => {
  const handler = createB2BQuoteHandler({ env: { KORUAL_B2B_QUOTE_ENABLED: 'true' }, store: fakeStore(), now: () => NOW });
  const res = await call(handler, { method: 'GET', headers: {}, body: undefined });
  assert.equal(res.statusCode, 405);
  assert.equal(res.body.error, 'METHOD_NOT_ALLOWED');
});

test('nonexistent calendar dates like 2026-02-31 or 2026-04-31 are rejected as INVALID_DESIRED_DATE', () => {
  for (const badDate of ['2026-02-29', '2026-02-31', '2026-04-31', '2026-13-01']) {
    const result = validateB2BQuote({ ...validBody, desired_date: badDate }, { now: NOW });
    assert.equal(result.error, 'INVALID_DESIRED_DATE', badDate);
  }
  // 2028 is a leap year, so 2028-02-29 is valid.
  const leap = validateB2BQuote({ ...validBody, desired_date: '2028-02-29' }, { now: NOW });
  assert.equal(leap.error, undefined);
});

test('desired_date past check uses KST date, not UTC date', () => {
  // 2026-12-17T23:14:00Z is 2026-12-18 08:14 KST.
  const kstMorning = new Date('2026-12-17T23:14:00Z');
  const yesterdayKst = validateB2BQuote({ ...validBody, desired_date: '2026-12-17' }, { now: kstMorning });
  assert.equal(yesterdayKst.error, 'DESIRED_DATE_IN_PAST');
  const todayKst = validateB2BQuote({ ...validBody, desired_date: '2026-12-18' }, { now: kstMorning });
  assert.equal(todayKst.error, undefined);
});

test('quote-store accepts fallback Supabase env names and reports timeout distinctly', async () => {
  const store = createSupabaseQuoteStore({
    env: {
      NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_KEY: 'service-key'
    },
    timeoutMs: 50,
    fetchImpl: (_url, init) => {
      assert.ok(init.signal instanceof AbortSignal);
      const err = new Error('timed out');
      err.name = 'TimeoutError';
      return Promise.reject(err);
    }
  });
  assert.equal(store.configured, true);
  const res = await store.insert({ request_code: 'BQ-20261218-AAAAAA' });
  assert.deepEqual(res, { ok: false, code: 'QUOTE_STORE_TIMEOUT' });
});
