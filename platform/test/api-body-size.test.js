/* 공개 API의 본문 크기 상한 — 상한은 바이트다.
 *
 * MAX_BODY_BYTES(8192)는 413 BODY_TOO_LARGE 로 약속된 값인데, 실제 검사는
 * `String.length`(UTF-16 코드 단위)로 셌다. 한글 한 글자는 UTF-8에서 3바이트라,
 * 8KB 상한이 한글 본문 약 24KB까지 통과시켰다: 같은 요청을 바이트로 재는 쪽과
 * 문자로 재는 쪽이 다른 답을 받았다. 텔레그램 웹훅의 32KB 상한도 같은 계산이었다.
 *
 * 여기서 고정하는 것: 상한을 넘는 본문은 바이트로 재어 413(텔레그램은 400)이고,
 * 상한 안의 본문은 한글이라도 그대로 통과한다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createQuoteHandler } from '../api/quote.js';
import { createB2BQuoteHandler } from '../api/b2b-quote.js';
import { createTelegramWebhookHandler } from '../api/telegram.js';
import { createApiRateLimiter } from '../lib/api-rate-limit.mjs';
import { readJsonBody, MAX_BODY_BYTES } from '../lib/api-contract.mjs';

const SILENT = { error() {} };
const ENV = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'test-key' };
const HANGUL = '가'; // 3 bytes in UTF-8, 1 UTF-16 code unit
const HANGUL_BYTES = Buffer.byteLength(HANGUL, 'utf8');
const byteLength = (text) => Buffer.byteLength(String(text), 'utf8');

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function request(body, headers) {
  return { method: 'POST', headers: headers || {}, query: {}, body: body };
}

test('the published cap is in bytes, so a Hangul body over it is refused', () => {
  const text = HANGUL.repeat(3000); // 3,000 characters, 9,000 bytes
  assert.ok(text.length < MAX_BODY_BYTES, 'the old character count said this fits');
  assert.ok(Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES);

  assert.deepEqual(readJsonBody({ body: JSON.stringify({ region: text }) }), { code: 'BODY_TOO_LARGE' });
  assert.deepEqual(readJsonBody({ body: { region: text } }), { code: 'BODY_TOO_LARGE' });
});

test('a Hangul body that fits in the byte budget is still read', () => {
  const text = HANGUL.repeat(2600); // 7,800 bytes
  const body = JSON.stringify({ region: text });
  assert.ok(Buffer.byteLength(body, 'utf8') <= MAX_BODY_BYTES);

  const parsed = readJsonBody({ body: body });
  assert.equal(parsed.code, undefined);
  assert.equal(parsed.value.region.length, 2600);

  const objectForm = readJsonBody({ body: { region: text } });
  assert.equal(objectForm.code, undefined);
});

test('an ASCII body is measured the same way as before', () => {
  const fits = { blob: 'a'.repeat(MAX_BODY_BYTES - 20) };
  const over = { blob: 'a'.repeat(MAX_BODY_BYTES) };
  assert.ok(byteLength(JSON.stringify(fits)) <= MAX_BODY_BYTES);
  assert.ok(byteLength(JSON.stringify(over)) > MAX_BODY_BYTES);

  assert.equal(readJsonBody({ body: fits }).code, undefined);
  assert.deepEqual(readJsonBody({ body: over }), { code: 'BODY_TOO_LARGE' });
  assert.deepEqual(readJsonBody({ body: JSON.stringify(over) }), { code: 'BODY_TOO_LARGE' });
});

test('/api/quote answers 413 for a Korean body over the cap', async () => {
  const handler = createQuoteHandler({
    env: ENV,
    fetchImpl: async () => { throw new Error('the body should be refused before any upstream call'); },
    limiter: createApiRateLimiter({ env: {}, surface: 'quote', log: SILENT }),
  });

  const res = makeRes();
  await handler.handle(request(JSON.stringify({ action: 'quotes', request: { service: '입주청소', raw: HANGUL.repeat(3000) } })), res);

  assert.equal(res.statusCode, 413);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.code, 'BODY_TOO_LARGE');
  assert.equal(res.headers['Cache-Control'], 'no-store');
});

test('/api/b2b-quote answers 413 for a Korean body over the cap', async () => {
  const inserts = [];
  const handler = createB2BQuoteHandler({
    env: { KORUAL_B2B_QUOTE_ENABLED: 'true' },
    store: { configured: true, async insert(record) { inserts.push(record); return { ok: true }; } },
    limiter: createApiRateLimiter({ env: {}, surface: 'b2b', log: SILENT }),
    now: () => new Date('2026-12-17T00:00:00Z'),
  });

  const res = makeRes();
  await handler.handle(request(JSON.stringify({
    company: '호텔오라 인천',
    contact_name: '김지배',
    phone: '032-123-4567',
    region: '인천 중구',
    quantity: 30,
    consent: true,
    memo: HANGUL.repeat(3000),
  })), res);

  assert.equal(res.statusCode, 413);
  assert.equal(res.body.code, 'BODY_TOO_LARGE');
  assert.equal(inserts.length, 0, 'nothing is stored for a refused body');
});

test('the telegram webhook counts its 32KB cap in bytes too', async () => {
  const inserts = [];
  const handler = createTelegramWebhookHandler({
    env: { TELEGRAM_WEBHOOK_SECRET: 's'.repeat(20), TELEGRAM_CHAT_ID: '1234567890', TELEGRAM_BOT_TOKEN: 't' },
    store: { configured: true, async insert(record) { inserts.push(record); return { ok: true, inserted: true }; } },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
  });

  // 11,000 characters = 33,000 bytes: under the character count, over the byte cap.
  const body = JSON.stringify({ update_id: 1, message: { message_id: 2, chat: { id: 1234567890 }, text: HANGUL.repeat(11000) } });
  assert.ok(body.length < 32 * 1024);
  assert.ok(Buffer.byteLength(body, 'utf8') > 32 * 1024);
  assert.ok(HANGUL_BYTES === 3);

  const res = makeRes();
  await handler.handle({ method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 's'.repeat(20) }, body: body }, res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, 'BODY_TOO_LARGE');
  assert.equal(inserts.length, 0);
});

test('the telegram webhook catches malformed JSON getter throws and oversized parsed objects', async () => {
  const inserts = [];
  const handler = createTelegramWebhookHandler({
    env: { TELEGRAM_WEBHOOK_SECRET: 's'.repeat(20), TELEGRAM_CHAT_ID: '1234567890', TELEGRAM_BOT_TOKEN: 't' },
    store: { configured: true, async insert(record) { inserts.push(record); return { ok: true, inserted: true }; } },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
  });

  const badJson = makeRes();
  await handler.handle({
    method: 'POST',
    headers: { 'x-telegram-bot-api-secret-token': 's'.repeat(20) },
    get body() { throw new SyntaxError('Unexpected token'); }
  }, badJson);
  assert.equal(badJson.statusCode, 400);
  assert.equal(badJson.body.error, 'INVALID_JSON');

  const bigObj = makeRes();
  await handler.handle({
    method: 'POST',
    headers: { 'x-telegram-bot-api-secret-token': 's'.repeat(20) },
    body: { update_id: 1, message: { message_id: 2, chat: { id: 1234567890 }, text: HANGUL.repeat(11000) } }
  }, bigObj);
  assert.equal(bigObj.statusCode, 400);
  assert.equal(bigObj.body.error, 'BODY_TOO_LARGE');
  assert.equal(inserts.length, 0);
});
