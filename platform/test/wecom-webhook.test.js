/* 기업위챗 스마트 로봇 콜백 — URL 검증·복호화·큐 저장만 시험한다. */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
  decodeAesKey,
  computeSignature,
  verifySignature,
  decryptWeCom,
  encryptWeCom
} from '../lib/wecom-crypto.mjs';
import { createWeComInboxStore, INBOX_TABLE } from '../lib/wecom-inbox.mjs';
import { createWeComWebhookHandler } from '../api/wecom.js';

const TOKEN = 'callback-token-for-test';
const AES_KEY_TEXT = crypto.randomBytes(32).toString('base64').replace(/=+$/, '');
const AES_KEY = decodeAesKey(AES_KEY_TEXT);
const OWNER = 'yangsookim';
const SECRET_URL = 'https://qyapi.weixin.qq.com/cgi-bin/aibot/response?response_code=test';

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    send(value) { this.body = value; return this; }
  };
}

function fakeStore(outcome) {
  const inserts = [];
  const result = outcome || { ok: true, inserted: true };
  return {
    configured: true,
    inserts,
    async insert(record) {
      inserts.push(record);
      if (typeof result === 'function') return result(record);
      return result;
    }
  };
}

function handlerFor(options) {
  const input = options || {};
  const env = Object.assign({
    WECOM_CALLBACK_TOKEN: TOKEN,
    WECOM_ENCODING_AES_KEY: AES_KEY_TEXT,
    WECOM_ALLOWED_USERID: OWNER
  }, input.env || {});
  return createWeComWebhookHandler({ env, store: input.store || fakeStore(), now: input.now });
}

function signedQuery(encrypt, extra) {
  const timestamp = '1767240000';
  const nonce = 'nonce-1';
  const signature = computeSignature(TOKEN, timestamp, nonce, encrypt);
  return new URLSearchParams(Object.assign({
    msg_signature: signature,
    timestamp,
    nonce,
    echostr: encrypt
  }, extra || {})).toString();
}

function encryptMessage(message) {
  return encryptWeCom({
    plaintext: JSON.stringify(message),
    aesKey: AES_KEY,
    random: Buffer.alloc(16, 7)
  });
}

function textMessage(overrides) {
  return Object.assign({
    msgid: 'msg-1',
    aibotid: 'bot-1',
    chattype: 'single',
    from: { userid: OWNER },
    response_url: SECRET_URL,
    msgtype: 'text',
    text: { content: '오늘 매출 얼마야' }
  }, overrides || {});
}

async function call(handler, request) {
  const res = fakeRes();
  await handler.handle(request, res);
  return res;
}

test('AES key decode and signature helpers', () => {
  assert.equal(INBOX_TABLE, 'wecom_inbox');
  assert.equal(decodeAesKey(AES_KEY_TEXT).length, 32);
  assert.equal(decodeAesKey('short'), null);
  assert.equal(decodeAesKey('a'.repeat(42)), null);
  assert.equal(decodeAesKey('a'.repeat(44)), null);

  const sig = computeSignature(TOKEN, '123', 'n', 'cipher');
  assert.equal(sig.length, 40);
  assert.equal(verifySignature({
    token: TOKEN, msgSignature: sig.toUpperCase(), timestamp: '123', nonce: 'n', encrypt: 'cipher'
  }), true);
  assert.equal(verifySignature({
    token: TOKEN, msgSignature: 'bad', timestamp: '123', nonce: 'n', encrypt: 'cipher'
  }), false);
  assert.equal(verifySignature({
    token: TOKEN, msgSignature: null, timestamp: '123', nonce: 'n', encrypt: 'cipher'
  }), false);
});

test('encrypt/decrypt roundtrip and receiveId mismatch', () => {
  const encrypted = encryptWeCom({
    plaintext: '{"hello":"세상"}',
    aesKey: AES_KEY,
    random: Buffer.alloc(16, 3)
  });
  assert.equal(decryptWeCom({ encrypt: encrypted, aesKey: AES_KEY }), '{"hello":"세상"}');
  assert.throws(() => decryptWeCom({ encrypt: encrypted, aesKey: AES_KEY, receiveId: 'other' }), /RECEIVE_ID_MISMATCH/);
  assert.throws(() => encryptWeCom({ plaintext: 'x', aesKey: null }), /AES_KEY_MISSING/);
  assert.throws(() => encryptWeCom({ plaintext: 'x', aesKey: AES_KEY, random: Buffer.alloc(8) }), /BAD_RANDOM/);
});

test('decrypt rejects malformed input', () => {
  assert.throws(() => decryptWeCom({ encrypt: 'abc', aesKey: null }), /AES_KEY_MISSING/);
  assert.throws(() => decryptWeCom({ encrypt: 'not-base64!!!', aesKey: AES_KEY }), /BAD_CIPHERTEXT|BAD_BASE64/);
  assert.throws(() => decryptWeCom({ encrypt: Buffer.from('short').toString('base64'), aesKey: AES_KEY }), /BAD_CIPHERTEXT/);
  const wrongKey = crypto.randomBytes(32);
  const encrypted = encryptWeCom({ plaintext: 'x', aesKey: AES_KEY, random: Buffer.alloc(16, 1) });
  assert.throws(() => decryptWeCom({ encrypt: encrypted, aesKey: wrongKey }), /DECRYPT_FAILED|BAD_PADDING|BAD_PAYLOAD|BAD_LENGTH|RECEIVE_ID_MISMATCH/);
});

test('inbox store builds PostgREST endpoint and handles responses', async () => {
  const calls = [];
  let reply = { ok: true, status: 200, json: async () => [{ msgid: 'm1' }] };
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (typeof reply === 'function') return reply(url, init);
    return reply;
  };
  const store = createWeComInboxStore({
    env: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_KEY: 'key' },
    fetchImpl
  });
  assert.equal(store.configured, true);
  assert.equal(store.endpoint, 'https://example.supabase.co/rest/v1/wecom_inbox');
  const ok = await store.insert({ msgid: 'm1' });
  assert.deepEqual(ok, { ok: true, inserted: true });
  assert.equal(calls[0].init.headers.apikey, 'key');
  assert.equal(calls[0].init.headers.Prefer, 'return=representation,resolution=ignore-duplicates');

  reply = { ok: true, status: 200, json: async () => [] };
  assert.deepEqual(await store.insert({ msgid: 'm1' }), { ok: true, inserted: false });

  reply = { ok: true, status: 200, json: async () => { throw new Error('not json'); } };
  assert.deepEqual(await store.insert({ msgid: 'm1' }), { ok: true, inserted: false });

  reply = { ok: false, status: 500 };
  assert.deepEqual(await store.insert({ msgid: 'm1' }), { ok: false, code: 'INBOX_UNAVAILABLE', status: 500 });

  reply = async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); };
  assert.deepEqual(await store.insert({ msgid: 'm1' }), { ok: false, code: 'INBOX_TIMEOUT' });

  reply = async () => { throw Object.assign(new Error('down'), { name: 'TypeError' }); };
  assert.deepEqual(await store.insert({ msgid: 'm1' }), { ok: false, code: 'INBOX_UNAVAILABLE' });

  const unconfigured = createWeComInboxStore({ env: {}, fetchImpl });
  assert.equal(unconfigured.configured, false);
  assert.deepEqual(await unconfigured.insert({ msgid: 'm1' }), { ok: false, code: 'INBOX_NOT_CONFIGURED' });

  const badUrl = createWeComInboxStore({
    env: { SUPABASE_URL: 'http://example.com', SUPABASE_SERVICE_KEY: 'key' },
    fetchImpl
  });
  assert.equal(badUrl.configured, false);
  const malformed = createWeComInboxStore({
    env: { SUPABASE_URL: '::not a url::', SUPABASE_SERVICE_KEY: 'key' },
    fetchImpl
  });
  assert.equal(malformed.configured, false);
});

test('GET URL verification returns plaintext echostr', async () => {
  const echo = encryptWeCom({ plaintext: 'echo-验证', aesKey: AES_KEY, random: Buffer.alloc(16, 1) });
  const query = signedQuery(echo);
  const res = await call(handlerFor(), { method: 'GET', url: '/api/wecom?' + query, query: Object.fromEntries(new URLSearchParams(query)) });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, 'echo-验证');
  assert.equal(res.headers['Content-Type'], 'text/plain; charset=utf-8');
});

test('GET reads query values from req.query or the URL', async () => {
  const echo = encryptWeCom({ plaintext: 'ok', aesKey: AES_KEY, random: Buffer.alloc(16, 1) });
  const query = Object.fromEntries(new URLSearchParams(signedQuery(echo)));
  const fromQuery = await call(handlerFor(), { method: 'GET', url: '/api/wecom', query });
  assert.equal(fromQuery.statusCode, 200);
  assert.equal(fromQuery.body, 'ok');
});

test('server without callback config fails closed', async () => {
  const handler = handlerFor({ env: { WECOM_CALLBACK_TOKEN: '', WECOM_ENCODING_AES_KEY: '' } });
  const res = await call(handler, { method: 'GET', url: '/api/wecom' });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, 'NOT_CONFIGURED');
});

test('GET rejects missing params, bad signature, and bad ciphertext', async () => {
  const missing = await call(handlerFor(), { method: 'GET', url: '/api/wecom' });
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.body.error, 'MISSING_PARAMS');

  const badSig = await call(handlerFor(), {
    method: 'GET',
    url: '/api/wecom',
    query: { msg_signature: '0'.repeat(40), timestamp: '1', nonce: 'n', echostr: 'abc' }
  });
  assert.equal(badSig.statusCode, 401);

  const badCrypto = await call(handlerFor(), {
    method: 'GET',
    url: '/api/wecom',
    query: Object.fromEntries(new URLSearchParams(signedQuery('not-valid-cipher')))
  });
  assert.equal(badCrypto.statusCode, 400);
  assert.equal(badCrypto.body.error, 'BAD_ENCRYPT');
});

test('POST stores an owner text message and returns empty 200', async () => {
  const store = fakeStore();
  const encrypted = encryptMessage(textMessage());
  const res = await call(handlerFor({ store, now: () => new Date('2027-01-01T09:00:00Z') }), {
    method: 'POST',
    url: '/api/wecom?' + signedQuery(encrypted),
    body: { encrypt: encrypted }
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, '');
  assert.equal(store.inserts.length, 1);
  assert.deepEqual(store.inserts[0], {
    msgid: 'msg-1',
    userid: OWNER,
    chattype: 'single',
    chatid: null,
    text: '오늘 매출 얼마야',
    response_url: SECRET_URL,
    received_at: '2027-01-01T09:00:00.000Z'
  });
});

test('POST supports mixed, voice and group fields', async () => {
  const store = fakeStore();
  const mixed = textMessage({
    msgid: 'msg-mixed',
    chattype: 'group',
    chatid: 'chat-9',
    msgtype: 'mixed',
    mixed: { msg_item: [{ msgtype: 'text', text: { content: '첫 줄' } }, { msgtype: 'image' }, { msgtype: 'text', text: { content: '둘째 줄' } }] }
  });
  const encrypted = encryptMessage(mixed);
  const res = await call(handlerFor({ store }), {
    method: 'POST',
    url: '/api/wecom?' + signedQuery(encrypted),
    body: JSON.stringify({ encrypt: encrypted })
  });
  assert.equal(res.statusCode, 200);
  assert.equal(store.inserts[0].text, '첫 줄\n둘째 줄');
  assert.equal(store.inserts[0].chatid, 'chat-9');

  const store2 = fakeStore();
  const voice = textMessage({ msgid: 'msg-voice', msgtype: 'voice', voice: { content: '음성 내용' } });
  const enc2 = encryptMessage(voice);
  const res2 = await call(handlerFor({ store: store2 }), {
    method: 'POST',
    url: '/api/wecom?' + signedQuery(enc2),
    query: Object.fromEntries(new URLSearchParams(signedQuery(enc2))),
    body: { encrypt: enc2 }
  });
  assert.equal(res2.statusCode, 200);
  assert.equal(store2.inserts[0].text, '음성 내용');
});

test('POST ignores event, foreign user, empty text and duplicate', async () => {
  const store = fakeStore();
  const eventEnc = encryptMessage({ msgid: 'ev1', msgtype: 'event', event: { eventtype: 'enter_chat' } });
  const eventRes = await call(handlerFor({ store }), {
    method: 'POST', url: '/api/wecom?' + signedQuery(eventEnc), body: { encrypt: eventEnc }
  });
  assert.equal(eventRes.statusCode, 200);
  assert.equal(store.inserts.length, 0);

  const foreignEnc = encryptMessage(textMessage({ from: { userid: 'someone-else' } }));
  const foreignRes = await call(handlerFor({ store }), {
    method: 'POST', url: '/api/wecom?' + signedQuery(foreignEnc), body: { encrypt: foreignEnc }
  });
  assert.equal(foreignRes.statusCode, 200);
  assert.equal(store.inserts.length, 0);

  const emptyEnc = encryptMessage(textMessage({ text: { content: '   ' } }));
  const emptyRes = await call(handlerFor({ store }), {
    method: 'POST', url: '/api/wecom?' + signedQuery(emptyEnc), body: { encrypt: emptyEnc }
  });
  assert.equal(emptyRes.statusCode, 200);
  assert.equal(store.inserts.length, 0);

  const dupStore = fakeStore({ ok: true, inserted: false });
  const dupEnc = encryptMessage(textMessage());
  const dupRes = await call(handlerFor({ store: dupStore }), {
    method: 'POST', url: '/api/wecom?' + signedQuery(dupEnc), body: { encrypt: dupEnc }
  });
  assert.equal(dupRes.statusCode, 200);
  assert.equal(dupStore.inserts.length, 1);
});

test('POST rejects invalid requests and handles store failure', async () => {
  const method = await call(handlerFor(), { method: 'PUT', url: '/api/wecom' });
  assert.equal(method.statusCode, 405);

  const encrypted = encryptMessage(textMessage());
  const stringBody = await call(handlerFor(), {
    method: 'POST', url: '/api/wecom?' + signedQuery(encrypted), body: '{bad json'
  });
  assert.equal(stringBody.statusCode, 400);
  assert.equal(stringBody.body.error, 'INVALID_JSON');

  const largeBody = await call(handlerFor(), {
    method: 'POST', url: '/api/wecom?' + signedQuery(encrypted), body: { pad: 'x'.repeat(70000) }
  });
  assert.equal(largeBody.statusCode, 400);

  const arrayBody = await call(handlerFor(), { method: 'POST', url: '/api/wecom?' + signedQuery(encrypted), body: [] });
  assert.equal(arrayBody.statusCode, 400);
  assert.equal(arrayBody.body.error, 'INVALID_BODY');

  const missingEncrypt = await call(handlerFor(), { method: 'POST', url: '/api/wecom', body: {} });
  assert.equal(missingEncrypt.statusCode, 400);
  assert.equal(missingEncrypt.body.error, 'MISSING_ENCRYPT');

  const missingParams = await call(handlerFor(), { method: 'POST', url: '/api/wecom', body: { encrypt: encrypted } });
  assert.equal(missingParams.statusCode, 400);
  assert.equal(missingParams.body.error, 'MISSING_PARAMS');

  const badSig = await call(handlerFor(), {
    method: 'POST',
    url: '/api/wecom',
    query: { msg_signature: 'f'.repeat(40), timestamp: '1', nonce: 'n' },
    body: { encrypt: encrypted }
  });
  assert.equal(badSig.statusCode, 401);

  const badEncrypt = await call(handlerFor(), {
    method: 'POST',
    url: '/api/wecom',
    query: Object.fromEntries(new URLSearchParams(signedQuery('not-valid-cipher'))),
    body: { encrypt: 'not-valid-cipher' }
  });
  assert.equal(badEncrypt.statusCode, 400);
  assert.equal(badEncrypt.body.error, 'BAD_ENCRYPT');

  const badPayload = encryptWeCom({ plaintext: 'not json', aesKey: AES_KEY, random: Buffer.alloc(16, 1) });
  const invalidMessage = await call(handlerFor(), {
    method: 'POST',
    url: '/api/wecom?' + signedQuery(badPayload),
    body: { encrypt: badPayload }
  });
  assert.equal(invalidMessage.statusCode, 400);
  assert.equal(invalidMessage.body.error, 'INVALID_MESSAGE');

  const noUserConfig = await call(handlerFor({ env: { WECOM_ALLOWED_USERID: '' } }), {
    method: 'POST', url: '/api/wecom?' + signedQuery(encrypted), body: { encrypt: encrypted }
  });
  assert.equal(noUserConfig.statusCode, 503);
  assert.equal(noUserConfig.body.error, 'USER_NOT_CONFIGURED');

  const failStore = fakeStore({ ok: false, code: 'INBOX_UNAVAILABLE' });
  const failed = await call(handlerFor({ store: failStore }), {
    method: 'POST', url: '/api/wecom?' + signedQuery(encrypted), body: { encrypt: encrypted }
  });
  assert.equal(failed.statusCode, 503);
  assert.equal(failed.body.error, 'INBOX_UNAVAILABLE');
});

test('POST accepts req.query values and string bodies', async () => {
  const store = fakeStore();
  const encrypted = encryptMessage(textMessage({ msgid: 'msg-query' }));
  const query = Object.fromEntries(new URLSearchParams(signedQuery(encrypted)));
  const res = await call(handlerFor({ store }), {
    method: 'POST',
    url: '/api/wecom',
    query,
    body: JSON.stringify({ encrypt: encrypted })
  });
  assert.equal(res.statusCode, 200);
  assert.equal(store.inserts[0].msgid, 'msg-query');
});
