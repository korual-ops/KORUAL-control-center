/* 멱등성 규칙·저장소·미들웨어의 남은 갈래.
 *
 * 루트 test/idempotency.test.js가 재생·충돌·진행 중의 기본을 본다. 여기서는
 * 기본값(옵션 없음, process 기본 시계, 누락 필드), 메모리 저장소의 만료,
 * Supabase RPC 오류 분류, 미들웨어의 res.end 모양과 저장소 실패 처리를 본다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeKey, readKey, canonicalJson, fingerprintRequest, replayDecision, isReplayable
} from '../lib/idempotency.mjs';
import {
  createMemoryIdempotencyStore, createSupabaseIdempotencyStore, isUniqueViolation
} from '../lib/idempotency-store.mjs';
import { idempotency } from '../lib/idempotency-middleware.mjs';

async function withGlobalAsync(name, value, fn) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  try {
    return await fn();
  } finally {
    if (saved) Object.defineProperty(globalThis, name, saved);
    else delete globalThis[name];
  }
}

test('normalizeKey accepts the first usable value of a list and rejects blanks', () => {
  assert.deepEqual(normalizeKey(['', undefined, null, 'key_12345']), { ok: true, value: 'key_12345' });
  assert.deepEqual(normalizeKey(['short', 'long-enough-key']), { ok: false, code: 'IDEMPOTENCY_INVALID' });
  assert.deepEqual(normalizeKey(['', '   ']), { ok: false, code: 'IDEMPOTENCY_KEY_REQUIRED' });
  assert.deepEqual(normalizeKey([]), { ok: false, code: 'IDEMPOTENCY_KEY_REQUIRED' });
});

test('readKey falls back to body fields only when the header is absent or blank', () => {
  assert.deepEqual(readKey('  ', { idempotency_key: 'body-key-1' }), { ok: true, value: 'body-key-1' });
  assert.deepEqual(readKey(null, { operation_key: 'body-key-2' }), { ok: true, value: 'body-key-2' });
  assert.deepEqual(readKey(undefined, null, ['custom_key']), { ok: false, code: 'IDEMPOTENCY_KEY_REQUIRED' });
  assert.deepEqual(readKey(undefined, { custom_key: 'custom-key-1' }, ['custom_key']), { ok: true, value: 'custom-key-1' });
  assert.deepEqual(readKey(undefined, 'not-an-object'), { ok: false, code: 'IDEMPOTENCY_KEY_REQUIRED' });
  assert.deepEqual(readKey(undefined, { idempotency_key: 'short' }), { ok: false, code: 'IDEMPOTENCY_KEY_REQUIRED' });
  assert.deepEqual(readKey('bad', { idempotency_key: 'body-key-1' }), { ok: false, code: 'IDEMPOTENCY_INVALID' });
});

test('canonicalJson is stable for nested arrays and null', () => {
  assert.equal(canonicalJson(null), 'null');
  assert.equal(canonicalJson([{ b: 1, a: [true, null] }, 'x']), '[{"a":[true,null],"b":1},"x"]');
});

test('fingerprintRequest defaults missing fields and can use an injected subtle or node crypto', async () => {
  const withDefault = await fingerprintRequest();
  const withExplicit = await fingerprintRequest({ method: 'POST', path: '', body: null });
  assert.equal(withDefault, withExplicit);
  assert.match(withDefault, /^[0-9a-f]{64}$/);

  const fakeSubtle = {
    digest: async (algorithm, data) => {
      assert.equal(algorithm, 'SHA-256');
      assert.ok(data.length > 0);
      return new Uint8Array([0x0a, 0xff]).buffer;
    }
  };
  assert.equal(await fingerprintRequest({ method: 'get', path: '/x', body: { a: 1 } }, fakeSubtle), '0aff');

  const withoutGlobalCrypto = await withGlobalAsync('crypto', undefined, () => fingerprintRequest({ method: 'post', path: '/p', body: { b: 2 } }));
  assert.match(withoutGlobalCrypto, /^[0-9a-f]{64}$/);
});

test('replayDecision treats missing or unparseable expiries as live and defaults the replayed status', () => {
  assert.deepEqual(replayDecision(null, 'fp'), { action: 'proceed' });
  assert.deepEqual(
    replayDecision({ state: 'completed', status_code: 'not-a-number', response_body: undefined }, 'fp'),
    { action: 'replay', status: 200, body: null }
  );
  assert.deepEqual(
    replayDecision({ state: 'completed', status_code: 201, response_body: { ok: true } }, 'fp', 1_000),
    { action: 'replay', status: 201, body: { ok: true } }
  );
  // Missing expires_at → no expiry.
  assert.equal(replayDecision({ state: 'completed', status_code: 200 }, 'fp', 1_000).action, 'replay');
  // Unparseable expires_at → treated as live.
  assert.equal(replayDecision({ state: 'completed', expires_at: 'not a date' }, 'fp', 1_000).action, 'replay');
  // Expired in_progress can be taken over.
  assert.deepEqual(
    replayDecision({ state: 'in_progress', expires_at: new Date(500).toISOString() }, 'fp', 1_000),
    { action: 'proceed' }
  );
  // A live in_progress without expiry stays in progress.
  assert.equal(replayDecision({ state: 'in_progress' }, 'fp', 1_000).action, 'in_progress');
  // No stored fingerprint does not conflict.
  assert.equal(replayDecision({ state: 'completed', fingerprint: '', status_code: 200 }, 'fp', 1_000).action, 'replay');
  // Non-finite now falls back to Date.now().
  assert.equal(replayDecision({ state: 'completed', expires_at: '2999-01-01T00:00:00Z' }, 'fp', Number.NaN).action, 'replay');
});

test('isReplayable accepts only 2xx numbers', () => {
  assert.equal(isReplayable(200), true);
  assert.equal(isReplayable('299'), true);
  assert.equal(isReplayable(199), false);
  assert.equal(isReplayable(300), false);
  assert.equal(isReplayable(undefined), false);
});

test('memory store: expiry frees a key, missing records are tolerated, completed answers stay on release', async () => {
  let now = 1_000_000;
  const store = createMemoryIdempotencyStore({ now: () => now });
  assert.equal(store.size(), 0);

  const first = await store.claim('scope', 'key-a', 'fp1');
  assert.equal(first.claimed, true);
  assert.equal(first.record.expires_at, new Date(now + 86_400 * 1000).toISOString());

  // A second claim while live is refused with the same record.
  const second = await store.claim('scope', 'key-a', 'fp1');
  assert.equal(second.claimed, false);

  // Advance past the TTL: the record is dropped and the key can be claimed again.
  now += 86_400 * 1000 + 1;
  const reclaimed = await store.claim('scope', 'key-a', 'fp1');
  assert.equal(reclaimed.claimed, true);

  assert.equal(await store.complete('scope', 'missing-key', 200, { ok: true }), null);
  const completed = await store.complete('scope', 'key-a', 200, undefined);
  assert.equal(completed.state, 'completed');
  assert.equal(completed.response_body, null);
  assert.equal(completed.expires_at, new Date(now + 86_400 * 1000).toISOString());

  await store.release('scope', 'key-a');
  assert.equal(store.size(), 1, 'a completed record is not released');

  await store.claim('scope', 'key-b', 'fp2', 30);
  await store.release('scope', 'key-b');
  assert.equal(store.size(), 1, 'an in-progress record is released');
  await store.release('scope', 'never-existed');
  assert.equal(store.size(), 1);
});

test('memory store defaults its clock and ttl', async () => {
  const store = createMemoryIdempotencyStore();
  const res = await store.claim('s', 'k', 'f', 0);
  assert.equal(res.claimed, true);
  assert.ok(Date.parse(res.record.expires_at) > Date.now());
  const done = await store.complete('s', 'k', 201, { x: 1 }, 0);
  assert.deepEqual(done.response_body, { x: 1 });
});

test('isUniqueViolation recognises duplicate-key shapes', () => {
  assert.equal(isUniqueViolation(null), false);
  assert.equal(isUniqueViolation({ code: '23505' }), true);
  assert.equal(isUniqueViolation({ code: '409' }), true);
  assert.equal(isUniqueViolation({ message: 'duplicate key value violates unique constraint' }), true);
  assert.equal(isUniqueViolation({ message: 'relation already exists' }), true);
  assert.equal(isUniqueViolation({ code: '42P01', message: 'no' }), false);
  assert.equal(isUniqueViolation({}), false);
});

function rpcDb(responses) {
  const calls = [];
  return {
    calls,
    rpc: async (name, args) => {
      calls.push({ name, args });
      const next = responses[name];
      if (typeof next === 'function') return next(name, args);
      return next;
    }
  };
}

test('supabase store falls back when no rpc client exists and when the migration is missing', async () => {
  const noDb = createSupabaseIdempotencyStore();
  assert.equal(noDb.usingFallback(), true);
  assert.equal((await noDb.claim('s', 'k', 'f')).claimed, true);

  const logs = [];
  const db = rpcDb({
    request_idempotency_claim: { data: null, error: { code: 'PGRST202', message: 'could not find the function' } },
    request_idempotency_complete: { data: null, error: { code: '42883', message: 'function does not exist' } },
    request_idempotency_release: { data: null, error: { code: 'PGRST202' } }
  });
  const store = createSupabaseIdempotencyStore({ db, log: { error: (...a) => logs.push(a.join(' ')) } });
  assert.equal(store.usingFallback(), false);

  const claimed = await store.claim('s', 'k', 'f');
  assert.equal(claimed.claimed, true);
  assert.equal(store.usingFallback(), true);
  assert.equal(logs.length, 1, 'the missing RPC is logged once');
  assert.match(logs[0], /request_idempotency RPC missing/);

  // Once in fallback, calls go straight to the memory store without more calls.
  const before = db.calls.length;
  await store.claim('s', 'k2', 'f');
  await store.complete('s', 'k', 200, { ok: true });
  await store.release('s', 'k');
  assert.equal(db.calls.length, before);
});

test('supabase store speaks the three RPCs and classifies errors', async () => {
  const db = rpcDb({
    request_idempotency_claim: (name, args) => {
      if (args.p_key === 'empty') return { data: null, error: null };
      if (args.p_key === 'bad') return { data: null, error: { code: '57000', message: 'boom' } };
      return { data: { claimed: true, record: { n: 1 } }, error: null };
    },
    request_idempotency_complete: (name, args) => {
      if (args.p_key === 'null') return { data: null, error: null };
      if (args.p_key === 'bad') return { data: null, error: { code: '57000', message: 'boom' } };
      return { data: { done: true }, error: null };
    },
    request_idempotency_release: (name, args) => {
      if (args.p_key === 'bad') return { data: null, error: { code: '57000', message: 'boom' } };
      return { data: null, error: null };
    }
  });
  const store = createSupabaseIdempotencyStore({ db, log: { error() {} } });

  assert.deepEqual(await store.claim('s', 'ok', 'fp'), { claimed: true, record: { n: 1 } });
  assert.equal(db.calls.at(-1).args.p_ttl_seconds, 86_400);
  assert.deepEqual(await store.claim('s', 'empty', 'fp', 60), { claimed: false, record: null });
  assert.equal(db.calls.at(-1).args.p_ttl_seconds, 60);
  await assert.rejects(() => store.claim('s', 'bad', 'fp'), (error) => error.message === 'boom');

  assert.deepEqual(await store.complete('s', 'ok', 201, undefined, 0), { done: true });
  const completeArgs = db.calls.at(-1).args;
  assert.equal(completeArgs.p_body, null);
  assert.equal(completeArgs.p_ttl_seconds, 86_400);
  assert.equal(await store.complete('s', 'null', 200, { a: 1 }), null);
  assert.equal(db.calls.at(-1).args.p_body.a, 1);
  await assert.rejects(() => store.complete('s', 'bad', 200, {}, 10), (error) => error.message === 'boom');

  assert.equal(await store.release('s', 'ok'), undefined);
  await assert.rejects(() => store.release('s', 'bad'), (error) => error.message === 'boom');
  assert.equal(store.usingFallback(), false, 'non-missing errors never trigger the fallback');
});

function fakeRes() {
  const listeners = {};
  const res = {
    statusCode: 200,
    headers: {},
    writableEnded: false,
    jsonCalls: [],
    endCalls: [],
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    on(event, fn) { (listeners[event] = listeners[event] || []).push(fn); return this; },
    emit(event) { for (const fn of listeners[event] || []) fn(); },
    json(body) { this.writableEnded = true; this.jsonCalls.push({ status: this.statusCode, body }); return this; },
    end(chunk, encoding, callback) {
      this.writableEnded = true;
      this.endCalls.push({ chunk, encoding, callback });
      return this;
    }
  };
  return res;
}

function fakeReq(headers = {}, body, url = '/x') {
  return { method: 'POST', url, headers, body };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('middleware handles a plain request without req.get and a missing scope', async () => {
  const claims = [];
  const store = {
    async claim(scope, key, fp) { claims.push({ scope, key, fp }); return { claimed: true } },
    async complete() {},
    async release() {}
  };
  const guard = idempotency({ store });
  const req = fakeReq({ 'idempotency-key': 'plain-key-1' }, { a: 1 });
  const res = fakeRes();
  let nextCalled = false;
  await guard(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(claims[0].key, 'plain-key-1');
  assert.equal(claims[0].scope, 'default');
  assert.equal(req.idempotencyScope, 'default');
});

test('middleware: a missing key without required passes through; required refuses 400', async () => {
  const store = { async claim() { return { claimed: true } } };
  const pass = fakeRes();
  let passed = false;
  await idempotency({ store })(fakeReq({}, {}), pass, () => { passed = true; });
  assert.equal(passed, true);

  const refused = fakeRes();
  await idempotency({ store, required: true })(fakeReq({}, {}), refused, () => {});
  assert.equal(refused.jsonCalls[0].status, 400);
  assert.equal(refused.jsonCalls[0].body.error, 'IDEMPOTENCY_KEY_REQUIRED');
});

test('middleware: claim failures answer 503, complete failures release the key', async () => {
  const claimFails = {
    async claim() { throw new Error('store down'); }
  };
  const res1 = fakeRes();
  const req1 = fakeReq({ 'idempotency-key': 'claim-fail-key' }, {});
  await idempotency({ store: claimFails })(req1, res1, () => {});
  assert.equal(res1.jsonCalls[0].status, 503);
  assert.equal(req1.idempotencyError.message, 'store down');

  const released = [];
  const completeFails = {
    async claim() { return { claimed: true } },
    async complete() { throw new Error('complete down'); },
    async release(scope, key) { released.push([scope, key]); throw new Error('release down'); }
  };
  const res2 = fakeRes();
  await idempotency({ store: completeFails })(fakeReq({ 'idempotency-key': 'complete-fail' }, {}), res2, () => {});
  res2.json({ ok: true });
  await tick();
  assert.deepEqual(released, [['default', 'complete-fail']]);
  assert.deepEqual(res2.jsonCalls[0].body, { ok: true });
});

test('middleware: non-2xx replies release the key and ignore a throwing release', async () => {
  const released = [];
  const store = {
    async claim() { return { claimed: true } },
    async complete() {},
    release(scope, key) { released.push(key); throw new Error('sync release failure'); }
  };
  const res = fakeRes();
  await idempotency({ store })(fakeReq({ 'idempotency-key': 'fail-key-1' }, {}), res, () => {});
  res.status(422);
  res.json({ ok: false, error: 'NOPE' });
  await tick();
  assert.deepEqual(released, ['fail-key-1']);
  assert.deepEqual(res.jsonCalls[0], { status: 422, body: { ok: false, error: 'NOPE' } });
});

test('middleware: res.end handles callback in chunk or encoding position and releases non-JSON 2xx', async () => {
  const released = [];
  const store = {
    async claim() { return { claimed: true } },
    async complete() {},
    async release(scope, key) { released.push(key); }
  };

  // res.end(callback) — chunk position is a function.
  const resA = fakeRes();
  await idempotency({ store })(fakeReq({ 'idempotency-key': 'end-key-aaaa' }, {}), resA, () => {});
  const cbA = () => 'called-a';
  resA.end(cbA);
  await tick();
  assert.equal(resA.endCalls[0].callback, cbA);
  assert.equal(resA.endCalls[0].chunk, undefined);
  assert.deepEqual(released, ['end-key-aaaa']);

  // res.end(text, callback) — encoding position is a function.
  const resB = fakeRes();
  await idempotency({ store })(fakeReq({ 'idempotency-key': 'end-key-bbbb' }, {}), resB, () => {});
  const cbB = () => 'called-b';
  resB.end('not json', cbB);
  await tick();
  assert.equal(resB.endCalls[0].callback, cbB);
  assert.equal(released.at(-1), 'end-key-bbbb');

  // res.end() with no chunk.
  const resC = fakeRes();
  await idempotency({ store })(fakeReq({ 'idempotency-key': 'end-key-cccc' }, {}), resC, () => {});
  resC.end();
  await tick();
  assert.equal(released.at(-1), 'end-key-cccc');

  // res.end with an object whose toString throws.
  const resD = fakeRes();
  await idempotency({ store })(fakeReq({ 'idempotency-key': 'end-key-dddd' }, {}), resD, () => {});
  resD.end({ toString() { throw new Error('no string'); } });
  await tick();
  assert.equal(released.at(-1), 'end-key-dddd');

  // res.end with whitespace only.
  const resE = fakeRes();
  await idempotency({ store })(fakeReq({ 'idempotency-key': 'end-key-eeee' }, {}), resE, () => {});
  resE.end('   ');
  await tick();
  assert.equal(released.at(-1), 'end-key-eeee');
});

test('middleware: a JSON body via res.end is recorded; a second finish is ignored', async () => {
  const completed = [];
  const store = {
    async claim() { return { claimed: true } },
    async complete(scope, key, status, body) { completed.push({ scope, key, status, body }); },
    async release() {}
  };
  const res = fakeRes();
  await idempotency({ store, scope: () => 'my-scope' })(fakeReq({ 'idempotency-key': 'json-end-key' }, {}), res, () => {});
  res.status(201);
  res.end(JSON.stringify({ ok: true, id: 5 }));
  await tick();
  assert.deepEqual(completed, [{ scope: 'my-scope', key: 'json-end-key', status: 201, body: { ok: true, id: 5 } }]);

  // Calling res.json afterwards triggers finish again, which must not double-complete.
  res.status(200);
  res.json({ again: true });
  await tick();
  assert.equal(completed.length, 1);
});

test('middleware: a closed connection before the reply releases the key', async () => {
  const released = [];
  const store = {
    async claim() { return { claimed: true } },
    async complete() {},
    async release(scope, key) { released.push(key); }
  };
  const res = fakeRes();
  await idempotency({ store })(fakeReq({ 'idempotency-key': 'close-key-1' }, {}), res, () => {});
  res.emit('close');
  await tick();
  assert.deepEqual(released, ['close-key-1']);
});
