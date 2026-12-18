/* 텔레그램 웹훅 — 접수는 1초, 답은 워커가. 여기서는 접수만 시험한다.
 *
 * 네트워크는 쓰지 않는다: store와 fetch를 갈아 끼우고, 무엇을 저장했는지
 * 무엇을 보냈는지를 본다. 텔레그램 응답(200)과 대표가 보는 ack가 어긋나면
 * 안 되므로 "저장이 먼저, ack가 나중"도 함께 확인한다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createTelegramWebhookHandler, ACK_TEXT } from '../api/telegram.js';

const SECRET = 'webhook-secret-for-test';
const OWNER = '1234567890';
const TOKEN = 'bot-token-for-test';

function fakeStore(outcome) {
  const inserts = [];
  const result = outcome || { ok: true, inserted: true };
  return {
    configured: true,
    inserts: inserts,
    async insert(record) {
      inserts.push(record);
      if (typeof result === 'function') return result(record, inserts.length);
      return result;
    }
  };
}

function fakeFetch(outcome) {
  const calls = [];
  const result = outcome || { ok: true, status: 200, json: async () => ({ ok: true }) };
  const fn = async function (url, init) {
    calls.push({
      url: url,
      method: init && init.method,
      body: init && typeof init.body === 'string' ? JSON.parse(init.body) : null
    });
    if (typeof result === 'function') return result(url, init);
    return result;
  };
  fn.calls = calls;
  return fn;
}

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

function handlerFor(options) {
  const input = options || {};
  const env = Object.assign(
    { TELEGRAM_WEBHOOK_SECRET: SECRET, TELEGRAM_CHAT_ID: OWNER, TELEGRAM_BOT_TOKEN: TOKEN },
    input.env || {}
  );
  return createTelegramWebhookHandler({ env: env, store: input.store, fetchImpl: input.fetchImpl });
}

function post(updateId, text, extra) {
  return {
    method: 'POST',
    headers: { 'x-telegram-bot-api-secret-token': SECRET },
    body: Object.assign({
      update_id: updateId,
      message: { message_id: 55, chat: { id: Number(OWNER) }, text: text }
    }, extra || {})
  };
}

async function call(handler, request) {
  const res = fakeRes();
  await handler.handle(request, res);
  return res;
}

test('틀린 시크릿은 401이고 아무것도 저장·전송하지 않는다', async () => {
  const store = fakeStore();
  const fetchImpl = fakeFetch();
  const request = { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'wrong' }, body: post(1, 'hi').body };
  const res = await call(handlerFor({ store, fetchImpl }), request);

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.ok, false);
  assert.equal(store.inserts.length, 0);
  assert.equal(fetchImpl.calls.length, 0);
});

test('시크릿 헤더가 없으면 401', async () => {
  const store = fakeStore();
  const request = { method: 'POST', headers: {}, body: post(2, 'hi').body };
  const res = await call(handlerFor({ store: store, fetchImpl: fakeFetch() }), request);
  assert.equal(res.statusCode, 401);
  assert.equal(store.inserts.length, 0);
});

test('서버에 시크릿이 없으면 열지 않는다(fail closed)', async () => {
  const store = fakeStore();
  const request = post(3, 'hi');
  request.headers['x-telegram-bot-api-secret-token'] = '';
  const res = await call(handlerFor({ store: store, fetchImpl: fakeFetch(), env: { TELEGRAM_WEBHOOK_SECRET: '' } }), request);
  assert.equal(res.statusCode, 401);
  assert.equal(store.inserts.length, 0);
});

test('대표가 아닌 chat은 200으로 흘려보내고 저장도 ack도 하지 않는다', async () => {
  const store = fakeStore();
  const fetchImpl = fakeFetch();
  const request = {
    method: 'POST',
    headers: { 'x-telegram-bot-api-secret-token': SECRET },
    body: { update_id: 10, message: { message_id: 1, chat: { id: 999 }, text: '누구세요' } }
  };
  const res = await call(handlerFor({ store, fetchImpl }), request);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ignored, 'foreign_chat');
  assert.equal(store.inserts.length, 0);
  assert.equal(fetchImpl.calls.length, 0);
});

test('허용된 일정 그룹 chat은 큐에 넣고 그 chat으로 ack한다', async () => {
  const store = fakeStore();
  const fetchImpl = fakeFetch();
  const group = '-1001234567890';
  const handler = handlerFor({ store, fetchImpl, env: { TELEGRAM_ALLOWED_CHAT_IDS: group } });
  const request = {
    method: 'POST',
    headers: { 'x-telegram-bot-api-secret-token': SECRET },
    body: { update_id: 11, message: { message_id: 2, chat: { id: Number(group) }, text: '/today' } }
  };
  const res = await call(handler, request);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.queued, true);
  assert.equal(res.body.acked, true);
  assert.equal(store.inserts.length, 1);
  assert.equal(store.inserts[0].chat_id, Number(group));
  assert.equal(fetchImpl.calls[0].body.chat_id, Number(group));
});

test('대표 메시지는 큐에 넣고 짧은 ack를 보낸다', async () => {
  const store = fakeStore();
  const fetchImpl = fakeFetch();
  const res = await call(handlerFor({ store, fetchImpl }), post(20, '오늘 매출 얼마야'));

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.queued, true);
  assert.equal(res.body.acked, true);

  assert.equal(store.inserts.length, 1);
  const row = store.inserts[0];
  assert.equal(row.update_id, 20);
  assert.equal(row.chat_id, Number(OWNER));
  assert.equal(row.kind, 'message');
  assert.equal(row.text, '오늘 매출 얼마야');

  assert.equal(fetchImpl.calls.length, 1);
  const ack = fetchImpl.calls[0];
  assert.match(ack.url, new RegExp('/bot' + TOKEN + '/sendMessage$'));
  assert.equal(ack.method, 'POST');
  assert.equal(ack.body.chat_id, Number(OWNER));
  assert.equal(ack.body.text, ACK_TEXT);
  assert.match(ack.body.text, /받았어요/);
  assert.equal(ack.body.parse_mode, 'HTML');
  assert.equal(ack.body.reply_to_message_id, 55);
});

test('저장이 끝난 뒤에 ack를 보낸다', async () => {
  const order = [];
  const store = fakeStore();
  const wrapped = {
    configured: true,
    async insert(record) {
      order.push('insert:' + record.update_id);
      return { ok: true, inserted: true };
    }
  };
  const fetchImpl = fakeFetch(async () => {
    order.push('ack');
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  });

  await call(handlerFor({ store: wrapped, fetchImpl: fetchImpl }), post(21, '재고'));
  assert.deepEqual(order, ['insert:21', 'ack']);
  assert.equal(store.inserts.length, 0);
});

test('텔레그램이 같은 업데이트를 다시 보내면 200이지만 ack는 한 번만', async () => {
  const store = fakeStore({ ok: true, inserted: false });
  const fetchImpl = fakeFetch();
  const res = await call(handlerFor({ store, fetchImpl }), post(30, '또 보냈어'));

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.queued, false);
  assert.equal(res.body.duplicate, true);
  assert.equal(store.inserts.length, 1);
  assert.equal(fetchImpl.calls.length, 0);
});

test('저장에 실패하면 503으로 재시도를 받고 ack는 보내지 않는다', async () => {
  const store = fakeStore({ ok: false, code: 'INBOX_UNAVAILABLE' });
  const fetchImpl = fakeFetch();
  const res = await call(handlerFor({ store, fetchImpl }), post(40, '이건 큐에 못 들어감'));

  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, 'INBOX_UNAVAILABLE');
  assert.equal(fetchImpl.calls.length, 0);
});

test('인라인 버튼 입력은 callback으로 접수하고 버튼 id를 함께 남긴다', async () => {
  const store = fakeStore();
  await call(handlerFor({ store, fetchImpl: fakeFetch() }), {
    method: 'POST',
    headers: { 'x-telegram-bot-api-secret-token': SECRET },
    body: {
      update_id: 50,
      callback_query: {
        id: 'cb-777',
        data: 'quote:delete:BQ-1',
        message: { message_id: 88, chat: { id: Number(OWNER) } }
      }
    }
  });

  assert.equal(store.inserts.length, 1);
  assert.equal(store.inserts[0].kind, 'callback');
  assert.equal(store.inserts[0].text, 'quote:delete:BQ-1');
  assert.equal(store.inserts[0].callback_id, 'cb-777');
});

test('POST가 아니면 405', async () => {
  const store = fakeStore();
  const res = await call(handlerFor({ store, fetchImpl: fakeFetch() }), { method: 'GET', headers: {} });
  assert.equal(res.statusCode, 405);
  assert.equal(store.inserts.length, 0);
});

test('ack 전송이 실패해도 200이고 행은 남는다', async () => {
  const store = fakeStore();
  const fetchImpl = fakeFetch(async () => {
    throw new Error('network down');
  });
  const res = await call(handlerFor({ store, fetchImpl }), post(60, 'ack 실패'));

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.queued, true);
  assert.equal(res.body.acked, false);
  assert.equal(store.inserts.length, 1);
});

test('긴 문장은 4000자까지만 저장한다', async () => {
  const store = fakeStore();
  await call(handlerFor({ store, fetchImpl: fakeFetch() }), post(70, '가'.repeat(5000)));
  assert.equal(store.inserts[0].text.length, 4000);
});

test('본문이 JSON 문자열로 와도 받는다', async () => {
  const store = fakeStore();
  const request = post(80, '문자열 본문');
  request.body = JSON.stringify(request.body);
  const res = await call(handlerFor({ store, fetchImpl: fakeFetch() }), request);

  assert.equal(res.statusCode, 200);
  assert.equal(store.inserts.length, 1);
  assert.equal(store.inserts[0].update_id, 80);
});

test('edited_message 같은 다른 업데이트는 200으로 무시한다', async () => {
  const store = fakeStore();
  const fetchImpl = fakeFetch();
  const res = await call(handlerFor({ store, fetchImpl }), {
    method: 'POST',
    headers: { 'x-telegram-bot-api-secret-token': SECRET },
    body: { update_id: 90, edited_message: { message_id: 1, chat: { id: Number(OWNER) }, text: '고침' } }
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ignored, 'unsupported_update');
  assert.equal(store.inserts.length, 0);
  assert.equal(fetchImpl.calls.length, 0);
});

test('update_id가 없으면 400', async () => {
  const store = fakeStore();
  const res = await call(handlerFor({ store, fetchImpl: fakeFetch() }), {
    method: 'POST',
    headers: { 'x-telegram-bot-api-secret-token': SECRET },
    body: { message: { chat: { id: Number(OWNER) }, text: 'id 없음' } }
  });
  assert.equal(res.statusCode, 400);
  assert.equal(store.inserts.length, 0);
});
