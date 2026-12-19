/* 텔레그램 웹훅의 경계 분기 — 본문 모양, 업데이트 모양, 허용 chat, ack 실패.
 *
 * 기본 테스트는 정상 경로를 본다. 여기서는 잘못된 본문·이상한 업데이트·
 * ack 거절·토큰 누락처럼 "200으로 흘려보내거나 400으로 거절"해야 하는 갈래를
 * 고정해, 잘못된 입력이 저장이나 전송으로 이어지지 않게 한다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import telegram, { createTelegramWebhookHandler } from '../api/telegram.js';

const SECRET = 'webhook-secret-for-test';
const OWNER = '1234567890';

function fakeStore(outcome) {
  const inserts = [];
  const result = outcome || { ok: true, inserted: true };
  return {
    inserts,
    async insert(record) {
      inserts.push(record);
      if (typeof result === 'function') return result(record, inserts.length);
      return result;
    }
  };
}

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    setHeader() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

function handlerFor(options = {}) {
  const env = Object.assign(
    { TELEGRAM_WEBHOOK_SECRET: SECRET, TELEGRAM_CHAT_ID: OWNER, TELEGRAM_BOT_TOKEN: 'bot-token' },
    options.env || {}
  );
  return createTelegramWebhookHandler({
    env,
    store: options.store || fakeStore(),
    fetchImpl: options.fetchImpl || (async () => ({ ok: true, status: 200 })),
    now: options.now
  });
}

function req(body, { headers = { 'x-telegram-bot-api-secret-token': SECRET }, method = 'POST' } = {}) {
  return { method, headers, body };
}

async function call(handler, request) {
  const res = fakeRes();
  await handler.handle(request, res);
  return res;
}

test('a string body that is not JSON is 400 INVALID_JSON and stores nothing', async () => {
  const store = fakeStore();
  const res = await call(handlerFor({ store }), req('{not json'));
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, 'INVALID_JSON');
  assert.equal(store.inserts.length, 0);
});

test('an empty string body parses as an empty update and is rejected as INVALID_UPDATE', async () => {
  const res = await call(handlerFor(), req(''));
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, 'INVALID_UPDATE');
});

test('missing or null body is treated as an empty update', async () => {
  for (const body of [undefined, null]) {
    const res = await call(handlerFor(), req(body));
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, 'INVALID_UPDATE');
  }
});

test('array and scalar bodies are 400 INVALID_BODY', async () => {
  for (const body of [[1, 2], 7, 0, false]) {
    const res = await call(handlerFor(), req(body));
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.equal(res.body.error, 'INVALID_BODY', JSON.stringify(body));
  }
});

test('a body that cannot be serialised is INVALID_BODY, not a crash', async () => {
  const circular = {};
  circular.self = circular;
  const res = await call(handlerFor(), req(circular));
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, 'INVALID_BODY');
});

test('a string body over 32KB in bytes is 400 BODY_TOO_LARGE', async () => {
  const res = await call(handlerFor(), req(JSON.stringify({ update_id: 1, pad: '가'.repeat(12000) })));
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, 'BODY_TOO_LARGE');
});

test('a JSON null body or non-positive / non-integer update_id is INVALID_UPDATE', async () => {
  for (const body of ['null', { update_id: -1 }, { update_id: 1.5 }, { update_id: 'abc' }, { update_id: 0 }]) {
    const res = await call(handlerFor(), req(body));
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.equal(res.body.error, 'INVALID_UPDATE', JSON.stringify(body));
  }
});

test('a message with no chat or no text is dropped as foreign_chat without a reply target', async () => {
  const store = fakeStore();
  const noChat = await call(handlerFor({ store }), req({ update_id: 101, message: { message_id: 1, text: 'hi' } }));
  assert.equal(noChat.statusCode, 200);
  assert.equal(noChat.body.ignored, 'foreign_chat');
  assert.equal(store.inserts.length, 0);

  // Owner chat but text is not a string and message_id is not a safe integer.
  const fetchCalls = [];
  const odd = await call(handlerFor({
    store,
    fetchImpl: async (url, init) => { fetchCalls.push(JSON.parse(init.body)); return { ok: true, status: 200 }; }
  }), req({ update_id: 102, message: { message_id: 'x', chat: { id: Number(OWNER) }, text: 42 } }));
  assert.equal(odd.statusCode, 200);
  assert.equal(odd.body.acked, true);
  assert.equal(store.inserts[0].text, '');
  assert.equal(store.inserts[0].messageId, undefined);
  assert.equal('reply_to_message_id' in fetchCalls[0], false);

  // A non-finite chat id (object without id) is null, not NaN.
  const weird = await call(handlerFor({ store }), req({ update_id: 103, message: { chat: {} } }));
  assert.equal(weird.body.ignored, 'foreign_chat');
});

test('a callback without its message, data or id is accepted with nulls and no reply target', async () => {
  const store = fakeStore();
  const seen = [];
  const res = await call(handlerFor({
    store,
    fetchImpl: async (url, init) => { seen.push(JSON.parse(init.body)); return { ok: true, status: 200 }; }
  }), req({ update_id: 110, callback_query: { message: { chat: { id: Number(OWNER) } } } }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.queued, true);
  assert.equal(store.inserts[0].kind, 'callback');
  assert.equal(store.inserts[0].text, '');
  assert.equal(store.inserts[0].callback_id, null);
  assert.equal('reply_to_message_id' in seen[0], false);

  // callback_query.message that is not an object is treated as absent.
  const odd = await call(handlerFor({ store }), req({
    update_id: 111,
    callback_query: { id: '', data: 5, message: 'not-an-object' }
  }));
  assert.equal(odd.statusCode, 200);
  assert.equal(odd.body.ignored, 'foreign_chat');
});

test('callback_query without message but numeric message fields resolves chat null', async () => {
  const res = await call(handlerFor(), req({ update_id: 112, callback_query: { id: 'cb', data: 'x' } }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ignored, 'foreign_chat');
});

test('TELEGRAM_SCHEDULE_CHAT_ID also admits a chat, and blank list entries are ignored', async () => {
  const store = fakeStore();
  const group = '-1009988776655';
  const handler = handlerFor({
    store,
    env: { TELEGRAM_SCHEDULE_CHAT_ID: ' , ' + group + ' ,' },
    fetchImpl: async () => ({ ok: true, status: 200 })
  });
  const res = await call(handler, req({
    update_id: 120,
    message: { message_id: 5, chat: { id: Number(group) }, text: '일정' }
  }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.queued, true);
  assert.equal(store.inserts[0].chat_id, Number(group));
});

test('without TELEGRAM_CHAT_ID the webhook queues nothing and reports CHAT_NOT_CONFIGURED', async () => {
  const store = fakeStore();
  const handler = createTelegramWebhookHandler({
    env: { TELEGRAM_WEBHOOK_SECRET: SECRET, TELEGRAM_CHAT_ID: '', TELEGRAM_BOT_TOKEN: 'bot-token' },
    store,
    fetchImpl: async () => ({ ok: true, status: 200 })
  });
  const res = await call(handler, req({ update_id: 130, message: { message_id: 1, chat: { id: Number(OWNER) }, text: 'hi' } }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: false, error: 'CHAT_NOT_CONFIGURED' });
  assert.equal(store.inserts.length, 0);
});

test('request without a headers object is 401, not a crash', async () => {
  const res = await call(handlerFor(), { method: 'POST', body: { update_id: 140 } });
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.error, 'UNAUTHORIZED');
});

test('a missing bot token still queues the row and reports acked:false', async () => {
  const store = fakeStore();
  const calls = [];
  const res = await call(handlerFor({
    store,
    env: { TELEGRAM_BOT_TOKEN: '' },
    fetchImpl: async (...args) => { calls.push(args); return { ok: true, status: 200 }; }
  }), req({ update_id: 150, message: { message_id: 1, chat: { id: Number(OWNER) }, text: 'hi' } }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.queued, true);
  assert.equal(res.body.acked, false);
  assert.equal(calls.length, 0);
  assert.equal(store.inserts.length, 1);
});

test('a rejected ack, a null response and a thrown ack all keep the 200 and the queued row', async () => {
  for (const outcome of [
    async () => ({ ok: false, status: 429 }),
    async () => null,
    async () => { throw new Error('down'); }
  ]) {
    const store = fakeStore();
    const res = await call(handlerFor({ store, fetchImpl: outcome }), req({
      update_id: 160, message: { message_id: 2, chat: { id: Number(OWNER) }, text: 'hi' }
    }));
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.queued, true);
    assert.equal(res.body.acked, false);
    assert.equal(store.inserts.length, 1);
  }
});

test('a runtime without AbortController still sends the ack without a signal', async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'AbortController');
  Object.defineProperty(globalThis, 'AbortController', { value: undefined, configurable: true, writable: true });
  let signal = 'unset';
  try {
    const res = await call(handlerFor({
      fetchImpl: async (_url, init) => { signal = init.signal; return { ok: true, status: 200 }; }
    }), req({ update_id: 170, message: { message_id: 3, chat: { id: Number(OWNER) }, text: 'hi' } }));
    assert.equal(res.body.acked, true);
  } finally {
    if (saved) Object.defineProperty(globalThis, 'AbortController', saved);
    else delete globalThis.AbortController;
  }
  assert.equal(signal, undefined);
});

test('the injected clock stamps received_at and the default clock produces an ISO time', async () => {
  const store = fakeStore();
  const fixed = new Date('2026-12-19T00:00:00.000Z');
  await call(handlerFor({ store, now: () => fixed }), req({
    update_id: 180, message: { message_id: 4, chat: { id: Number(OWNER) }, text: '시각' }
  }));
  assert.equal(store.inserts[0].received_at, fixed.toISOString());

  await call(handlerFor({ store }), req({
    update_id: 181, message: { message_id: 4, chat: { id: Number(OWNER) }, text: '지금' }
  }));
  assert.match(store.inserts[1].received_at, /^\d{4}-\d{2}-\d{2}T/);
});

test('the default export delegates to a process-env handler and fails closed without the secret', async () => {
  const res = fakeRes();
  await telegram({ method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'definitely-wrong' }, body: { update_id: 190 } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.error, 'UNAUTHORIZED');
});

test('a custom ack text is sent verbatim', async () => {
  const seen = [];
  const handler = createTelegramWebhookHandler({
    env: { TELEGRAM_WEBHOOK_SECRET: SECRET, TELEGRAM_CHAT_ID: OWNER, TELEGRAM_BOT_TOKEN: 't' },
    store: fakeStore(),
    fetchImpl: async (_url, init) => { seen.push(JSON.parse(init.body)); return { ok: true, status: 200 }; },
    ackText: '확인'
  });
  await call(handler, req({ update_id: 200, message: { message_id: 1, chat: { id: Number(OWNER) }, text: 'x' } }));
  assert.equal(seen[0].text, '확인');
});
