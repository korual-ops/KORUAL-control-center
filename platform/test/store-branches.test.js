/* 견적 저장소·텔레그램 수신 큐의 설정·오류 분기를 고정한다.
 *
 * 두 저장소는 PostgREST 한 번의 POST로 끝나지만, 설정이 빠졌을 때·주소가
 * 잘못됐을 때·응답이 실패나 중복일 때 돌려주는 코드가 서로 달라야 한다
 * (503 재시도 판단이 이 코드에 걸려 있다). 네트워크는 fetchImpl로 갈아 끼운다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseQuoteStore } from '../lib/quote-store.mjs';
import { createTelegramInboxStore, INBOX_TABLE } from '../lib/telegram-inbox.mjs';

const ENV = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'service-key' };

function withGlobal(name, value, fn) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  try {
    return fn();
  } finally {
    if (saved) Object.defineProperty(globalThis, name, saved);
    else delete globalThis[name];
  }
}


const SUPABASE_ENV_KEYS = ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_KEY', 'NEXT_PUBLIC_SUPABASE_URL'];

/** Run with the Supabase env vars removed — root CI sets them for other tests. */
async function withoutSupabaseEnv(fn) {
  const saved = {};
  for (const key of SUPABASE_ENV_KEYS) { saved[key] = process.env[key]; delete process.env[key]; }
  try {
    return await fn();
  } finally {
    for (const key of SUPABASE_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
}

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

test('quote store: no env / no args is simply not configured and refuses inserts', async () => {
  await withoutSupabaseEnv(async () => {
    const none = createSupabaseQuoteStore();
    assert.equal(none.configured, false);
    assert.equal(none.endpoint, null);
    assert.deepEqual(await none.insert({ request_code: 'BQ-1' }), { ok: false, code: 'QUOTE_STORE_NOT_CONFIGURED' });
  });

  const empty = createSupabaseQuoteStore({ env: {}, timeoutMs: 0, fetchImpl: async () => { throw new Error('must not be called'); } });
  assert.equal(empty.configured, false);
  assert.equal(empty.endpoint, null);
});

test('quote store: reads process.env when env is omitted and falls back to global fetch', async () => {
  const savedEnv = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SECRET_KEY };
  const seen = [];
  const fakeFetch = async (url, init) => {
    seen.push({ url, init });
    return { ok: true, status: 201 };
  };
  process.env.SUPABASE_URL = ENV.SUPABASE_URL;
  process.env.SUPABASE_SECRET_KEY = ENV.SUPABASE_SECRET_KEY;
  try {
    const store = await withGlobalAsync('fetch', fakeFetch, async () => {
      const s = createSupabaseQuoteStore({ timeoutMs: Number.NaN });
      assert.equal(s.configured, true);
      assert.deepEqual(await s.insert({ request_code: 'BQ-GLOBAL' }), { ok: true });
      return s;
    });
    assert.equal(store.endpoint, 'https://example.supabase.co/rest/v1/b2b_quote_requests');
  } finally {
    if (savedEnv.url === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = savedEnv.url;
    if (savedEnv.key === undefined) delete process.env.SUPABASE_SECRET_KEY; else process.env.SUPABASE_SECRET_KEY = savedEnv.key;
  }
  assert.equal(seen.length, 1);
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers.apikey, 'service-key');
  assert.ok(seen[0].init.signal instanceof AbortSignal);
});

test('quote store: fallback env names, http and malformed URLs', () => {
  const fallback = createSupabaseQuoteStore({ env: { NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_KEY: 'k' } });
  assert.equal(fallback.configured, true);

  const noKey = createSupabaseQuoteStore({ env: { SUPABASE_URL: 'https://example.supabase.co' } });
  assert.equal(noKey.configured, false);

  const http = createSupabaseQuoteStore({ env: { SUPABASE_URL: 'http://example.supabase.co', SUPABASE_SECRET_KEY: 'k' } });
  assert.equal(http.configured, false);
  assert.equal(http.endpoint, null);

  const malformed = createSupabaseQuoteStore({ env: { SUPABASE_URL: 'not a url', SUPABASE_SECRET_KEY: 'k' } });
  assert.equal(malformed.configured, false);
  assert.equal(malformed.endpoint, null);

  const noUrl = createSupabaseQuoteStore({ env: { SUPABASE_SECRET_KEY: 'k' } });
  assert.equal(noUrl.configured, false);
});

test('quote store: conflict, unavailability and non-ok statuses map to distinct codes', async () => {
  const call = async (response) => {
    const store = createSupabaseQuoteStore({ env: ENV, fetchImpl: async () => response });
    return store.insert({ request_code: 'BQ-2' });
  };
  assert.deepEqual(await call({ ok: false, status: 409 }), { ok: false, code: 'QUOTE_CODE_CONFLICT' });
  assert.deepEqual(await call({ ok: false, status: 500 }), { ok: false, code: 'QUOTE_STORE_UNAVAILABLE' });
  assert.deepEqual(await call({ ok: true, status: 201 }), { ok: true });
});

test('quote store: thrown AbortError is a timeout, anything else is unavailable', async () => {
  const run = async (error) => {
    const store = createSupabaseQuoteStore({
      env: ENV,
      timeoutMs: 10,
      fetchImpl: async () => { throw error; }
    });
    return store.insert({ request_code: 'BQ-3' });
  };
  const abort = new Error('aborted');
  abort.name = 'AbortError';
  assert.deepEqual(await run(abort), { ok: false, code: 'QUOTE_STORE_TIMEOUT' });
  assert.deepEqual(await run(new TypeError('fetch failed')), { ok: false, code: 'QUOTE_STORE_UNAVAILABLE' });
  assert.deepEqual(await run(Object.create(null)), { ok: false, code: 'QUOTE_STORE_UNAVAILABLE' });
});

test('quote store: works without AbortSignal.timeout at all', async () => {
  let signalSeen = 'unset';
  await withGlobalAsync('AbortSignal', {}, async () => {
    const store = createSupabaseQuoteStore({
      env: ENV,
      fetchImpl: async (_url, init) => { signalSeen = init.signal; return { ok: true, status: 201 }; }
    });
    assert.deepEqual(await store.insert({ request_code: 'BQ-4' }), { ok: true });
  });
  assert.equal(signalSeen, undefined);
});

test('telegram inbox: no args / no env is not configured; invalid URLs do not configure it', async () => {
  assert.equal(INBOX_TABLE, 'tg_inbox');
  await withoutSupabaseEnv(async () => {
    const none = createTelegramInboxStore();
    assert.equal(none.configured, false);
    assert.equal(none.endpoint, null);
    assert.deepEqual(await none.insert({ update_id: 1 }), { ok: false, code: 'INBOX_NOT_CONFIGURED' });
  });

  const empty = createTelegramInboxStore({ env: {}, timeoutMs: -1, fetchImpl: async () => { throw new Error('must not be called'); } });
  assert.equal(empty.configured, false);

  const malformed = createTelegramInboxStore({ env: { SUPABASE_URL: 'still not a url', SUPABASE_SECRET_KEY: 'k' } });
  assert.equal(malformed.configured, false);

  const http = createTelegramInboxStore({ env: { SUPABASE_URL: 'http://example.supabase.co', SUPABASE_SECRET_KEY: 'k' } });
  assert.equal(http.configured, false);

  const noKey = createTelegramInboxStore({ env: { SUPABASE_URL: 'https://example.supabase.co' } });
  assert.equal(noKey.configured, false);

  const noUrl = createTelegramInboxStore({ env: { SUPABASE_SERVICE_KEY: 'k' } });
  assert.equal(noUrl.configured, false);
});

test('telegram inbox: service key fallback, process.env default and global fetch', async () => {
  const fallback = createTelegramInboxStore({ env: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_KEY: 'service-key' } });
  assert.equal(fallback.configured, true);
  assert.equal(fallback.endpoint, 'https://example.supabase.co/rest/v1/tg_inbox');

  const saved = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SECRET_KEY };
  process.env.SUPABASE_URL = ENV.SUPABASE_URL;
  process.env.SUPABASE_SECRET_KEY = ENV.SUPABASE_SECRET_KEY;
  try {
    const res = await withGlobalAsync('fetch', async () => ({ ok: true, status: 201, json: async () => [{ update_id: 9 }] }), async () => {
      const store = createTelegramInboxStore({ timeoutMs: 0 });
      assert.equal(store.configured, true);
      return store.insert({ update_id: 9 });
    });
    assert.deepEqual(res, { ok: true, inserted: true });
  } finally {
    if (saved.url === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = saved.url;
    if (saved.key === undefined) delete process.env.SUPABASE_SECRET_KEY; else process.env.SUPABASE_SECRET_KEY = saved.key;
  }
});

test('telegram inbox: inserted follows the representation rows PostgREST returns', async () => {
  const run = async (response) => {
    const store = createTelegramInboxStore({ env: ENV, fetchImpl: async () => response });
    return store.insert({ update_id: 10 });
  };
  assert.deepEqual(await run({ ok: true, status: 201, json: async () => [{ update_id: 10 }] }), { ok: true, inserted: true });
  assert.deepEqual(await run({ ok: true, status: 201, json: async () => [] }), { ok: true, inserted: false });
  assert.deepEqual(await run({ ok: true, status: 201, json: async () => ({ update_id: 10 }) }), { ok: true, inserted: false });
  assert.deepEqual(await run({ ok: true, status: 201, json: async () => { throw new SyntaxError('bad json'); } }), { ok: true, inserted: false });
  assert.deepEqual(await run({ ok: false, status: 500, json: async () => ({}) }), { ok: false, code: 'INBOX_UNAVAILABLE', status: 500 });
});

test('telegram inbox: AbortError is INBOX_TIMEOUT and a signal-less runtime still posts', async () => {
  const abort = new Error('aborted');
  abort.name = 'AbortError';
  const timedOut = createTelegramInboxStore({
    env: ENV,
    fetchImpl: async () => { throw abort; }
  });
  assert.deepEqual(await timedOut.insert({ update_id: 11 }), { ok: false, code: 'INBOX_TIMEOUT' });

  const opaque = createTelegramInboxStore({
    env: ENV,
    fetchImpl: async () => { throw Object.create(null); }
  });
  assert.deepEqual(await opaque.insert({ update_id: 12 }), { ok: false, code: 'INBOX_UNAVAILABLE' });

  let signalSeen = 'unset';
  await withGlobalAsync('AbortSignal', {}, async () => {
    const store = createTelegramInboxStore({
      env: ENV,
      fetchImpl: async (_url, init) => { signalSeen = init.signal; return { ok: true, status: 201, json: async () => [{ update_id: 13 }] }; }
    });
    assert.deepEqual(await store.insert({ update_id: 13 }), { ok: true, inserted: true });
  });
  assert.equal(signalSeen, undefined);
});

test('telegram inbox: timeoutMs must be a positive finite number to take effect', async () => {
  let signal;
  const store = createTelegramInboxStore({
    env: ENV,
    timeoutMs: Number.POSITIVE_INFINITY,
    fetchImpl: async (_url, init) => { signal = init.signal; return { ok: true, status: 201, json: async () => [] }; }
  });
  assert.deepEqual(await store.insert({ update_id: 14 }), { ok: true, inserted: false });
  assert.ok(signal instanceof AbortSignal);
});

test('withGlobal helper restores missing globals', () => {
  // Keeps the helper honest: removing a global puts it back.
  const had = 'zzzTestOnlyGlobal' in globalThis;
  assert.equal(had, false);
  withGlobal('zzzTestOnlyGlobal', 1, () => assert.equal(globalThis.zzzTestOnlyGlobal, 1));
  assert.equal('zzzTestOnlyGlobal' in globalThis, false);
});
