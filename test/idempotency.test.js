import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
// Resolve dependencies from the caller's package root so the harness runs both in
// the root test job (express in root node_modules) and in the platform-only CI job.
const requireFromCwd = createRequire(path.join(process.cwd(), 'package.json'));
const express = requireFromCwd('express');
const cookieParser = requireFromCwd('cookie-parser');
import {
  IDEMPOTENCY_KEY_PATTERN,
  normalizeKey,
  readKey,
  canonicalJson,
  fingerprintRequest,
  replayDecision
} from '../platform/lib/idempotency.mjs';
import {
  createMemoryIdempotencyStore,
  createSupabaseIdempotencyStore
} from '../platform/lib/idempotency-store.mjs';
import { idempotency } from '../platform/lib/idempotency-middleware.mjs';
import { createOperatorRouter } from '../platform/lib/operator/operator-router.mjs';
import { createFakeSupabase } from './helpers/fake-supabase.mjs';

// ---------------------------------------------------------------- rules

test('a key is 8-80 of [A-Za-z0-9_-]', () => {
  assert.equal(IDEMPOTENCY_KEY_PATTERN.test('abcd1234'), true);
  assert.equal(normalizeKey('abcd1234').ok, true);
  assert.equal(normalizeKey('  abcd1234  ').value, 'abcd1234', 'trimmed');
  assert.equal(normalizeKey('short').code, 'IDEMPOTENCY_INVALID');
  assert.equal(normalizeKey('has space 123').code, 'IDEMPOTENCY_INVALID');
  assert.equal(normalizeKey('a'.repeat(81)).code, 'IDEMPOTENCY_INVALID');
  assert.equal(normalizeKey(undefined).code, 'IDEMPOTENCY_KEY_REQUIRED');
  assert.equal(normalizeKey('').code, 'IDEMPOTENCY_KEY_REQUIRED');
});

test('the header wins over the body, and known body fields are accepted', () => {
  assert.equal(readKey('header1234', { idempotency_key: 'body12345' }).value, 'header1234');
  assert.equal(readKey(undefined, { idempotency_key: 'body12345' }).value, 'body12345');
  assert.equal(readKey(undefined, { operation_key: 'operation1' }).value, 'operation1');
  assert.equal(readKey('bad key!', { idempotency_key: 'body12345' }).code, 'IDEMPOTENCY_INVALID');
  assert.equal(readKey(undefined, {}).code, 'IDEMPOTENCY_KEY_REQUIRED');
});

test('the fingerprint ignores key order and sees different payloads', async () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }), canonicalJson({ a: [2, { c: 3, d: 4 }], b: 1 }));
  const one = await fingerprintRequest({ method: 'post', path: '/x', body: { b: 1, a: 2 } });
  const two = await fingerprintRequest({ method: 'POST', path: '/x', body: { a: 2, b: 1 } });
  const three = await fingerprintRequest({ method: 'POST', path: '/x', body: { a: 2, b: 9 } });
  assert.equal(one, two);
  assert.notEqual(one, three);
  assert.match(one, /^[0-9a-f]{64}$/);
});

test('replayDecision covers proceed, replay, conflict and in flight', () => {
  const now = Date.now();
  const live = { fingerprint: 'f1', state: 'completed', status_code: 201, response_body: { ok: true }, expires_at: new Date(now + 60_000).toISOString() };
  assert.deepEqual(replayDecision(null, 'f1', now), { action: 'proceed' });
  assert.deepEqual(replayDecision(live, 'f1', now), { action: 'replay', status: 201, body: { ok: true } });
  assert.deepEqual(replayDecision(live, 'f2', now), { action: 'conflict', code: 'IDEMPOTENCY_KEY_REUSED' });
  assert.deepEqual(replayDecision({ ...live, state: 'in_progress' }, 'f1', now), { action: 'in_progress', code: 'IDEMPOTENCY_IN_PROGRESS' });
  assert.deepEqual(replayDecision({ ...live, expires_at: new Date(now - 1000).toISOString() }, 'f1', now), { action: 'proceed' }, 'expired can be reused');
  assert.deepEqual(replayDecision({ ...live, state: 'failed' }, 'f1', now), { action: 'proceed' });
});

// ---------------------------------------------------------------- stores

test('the memory store claims once, completes once and releases only unfinished keys', async () => {
  const store = createMemoryIdempotencyStore();
  const first = await store.claim('s', 'abcd1234', 'fp1', 3600);
  assert.equal(first.claimed, true);
  const second = await store.claim('s', 'abcd1234', 'fp1', 3600);
  assert.equal(second.claimed, false);
  assert.equal(second.record.state, 'in_progress');
  await store.complete('s', 'abcd1234', 201, { ok: true }, 3600);
  const third = await store.claim('s', 'abcd1234', 'fp1', 3600);
  assert.equal(third.record.state, 'completed');
  assert.equal(third.record.status_code, 201);
  await store.release('s', 'abcd1234');
  assert.equal((await store.claim('s', 'abcd1234', 'fp1', 3600)).record.state, 'completed', 'completed keys are not freed by release');
  const other = await store.claim('s2', 'abcd1234', 'fp1', 3600);
  assert.equal(other.claimed, true, 'scopes are independent');
});

function fakeRpcDb() {
  const store = createMemoryIdempotencyStore();
  const calls = [];
  return {
    calls,
    store,
    async rpc(name, params) {
      calls.push({ name, params });
      if (name === 'request_idempotency_claim') {
        const result = await store.claim(params.p_scope, params.p_key, params.p_fingerprint, params.p_ttl_seconds);
        return { data: { claimed: result.claimed, record: result.record }, error: null };
      }
      if (name === 'request_idempotency_complete') {
        const record = await store.complete(params.p_scope, params.p_key, params.p_status, params.p_body, params.p_ttl_seconds);
        return { data: record, error: null };
      }
      if (name === 'request_idempotency_release') {
        await store.release(params.p_scope, params.p_key);
        return { data: true, error: null };
      }
      return { data: null, error: { message: 'unknown rpc' } };
    }
  };
}

test('the Supabase store speaks to the three request_idempotency functions', async () => {
  const db = fakeRpcDb();
  const store = createSupabaseIdempotencyStore({ db, log: { error() {} } });
  const claimed = await store.claim('service-request', 'abcd1234', 'fp1', 3600);
  assert.equal(claimed.claimed, true);
  assert.equal(db.calls[0].name, 'request_idempotency_claim');
  assert.deepEqual(db.calls[0].params, { p_scope: 'service-request', p_key: 'abcd1234', p_fingerprint: 'fp1', p_ttl_seconds: 3600 });
  await store.complete('service-request', 'abcd1234', 201, { ok: true }, 3600);
  assert.equal(db.calls[1].name, 'request_idempotency_complete');
  assert.equal(store.usingFallback(), false);
});

test('a missing request_idempotency function falls back instead of failing the endpoint', async () => {
  const errors = [];
  let calls = 0;
  const db = {
    async rpc() {
      calls += 1;
      return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.request_idempotency_claim' } };
    }
  };
  const store = createSupabaseIdempotencyStore({ db, log: { error: (m) => errors.push(m) } });
  const first = await store.claim('service-request', 'abcd1234', 'fp1', 3600);
  assert.equal(first.claimed, true, 'the in-process store still answers');
  assert.equal(store.usingFallback(), true);
  assert.equal(errors.length, 1, 'the fallback is announced once');
  await store.claim('service-request', 'abcd1234', 'fp1', 3600);
  assert.equal(calls, 1, 'the failing RPC is not retried on every request');
});

// ---------------------------------------------------------------- middleware

async function startApp(options = {}) {
  const store = options.store || createMemoryIdempotencyStore();
  const calls = [];
  const gate = { release: null };
  const app = express();
  app.use(express.json());
  app.post('/quote',
    idempotency({ scope: 'service-request', store, required: options.required === true }),
    async (req, res) => {
      calls.push(req.body);
      if (options.wait) await new Promise((resolve) => { gate.release = resolve; });
      if (options.fail) return res.status(500).json({ ok: false, error: 'BOOM' });
      const payload = { ok: true, request: { id: 'r-' + calls.length } };
      if (options.reply === 'send') return res.status(201).send(payload);
      if (options.reply === 'end') {
        res.status(201).set('Content-Type', 'application/json');
        return res.end(JSON.stringify(payload));
      }
      if (options.reply === 'text') return res.status(200).type('text/plain').send('ok');
      return res.status(201).json(payload);
    });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, () => resolve(listener));
  });
  return {
    store,
    calls,
    gate,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
    post(body, headers) {
      return fetch(this.base + '/quote', {
        method: 'POST',
        headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
        body: JSON.stringify(body)
      });
    }
  };
}

test('a retried request replays the first answer and runs the handler once', async () => {
  const app = await startApp();
  try {
    const body = { services: ['입주청소'], region: '인천 중구' };
    const first = await app.post(body, { 'idempotency-key': 'retry1234' });
    assert.equal(first.status, 201);
    const firstBody = await first.json();
    assert.equal(first.headers.get('idempotency-control'), null, 'the first answer is not a replay');

    const second = await app.post(body, { 'idempotency-key': 'retry1234' });
    assert.equal(second.status, 201);
    assert.equal(second.headers.get('idempotency-control'), 'replay');
    assert.deepEqual(await second.json(), firstBody);
    assert.equal(app.calls.length, 1, 'the handler ran once');
  } finally {
    await app.close();
  }
});

test('the same key with a different body is refused, not replayed', async () => {
  const app = await startApp();
  try {
    await app.post({ services: ['입주청소'] }, { 'idempotency-key': 'retry1234' });
    const changed = await app.post({ services: ['이사'] }, { 'idempotency-key': 'retry1234' });
    assert.equal(changed.status, 422);
    assert.equal((await changed.json()).error, 'IDEMPOTENCY_KEY_REUSED');
    assert.equal(app.calls.length, 1);
  } finally {
    await app.close();
  }
});

test('a request still in flight answers 409 with Retry-After', async () => {
  const app = await startApp({ wait: true });
  try {
    const first = app.post({ services: ['입주청소'] }, { 'idempotency-key': 'inflight1' });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const second = await app.post({ services: ['입주청소'] }, { 'idempotency-key': 'inflight1' });
    assert.equal(second.status, 409);
    assert.equal(second.headers.get('retry-after'), '1');
    assert.equal((await second.json()).error, 'IDEMPOTENCY_IN_PROGRESS');
    app.gate.release();
    const settled = await first;
    assert.equal(settled.status, 201);
  } finally {
    await app.close();
  }
});

test('a reply sent with res.send is stored and replayed, not left in progress', async () => {
  const app = await startApp({ reply: 'send' });
  try {
    const body = { services: ['입주청소'] };
    const first = await app.post(body, { 'idempotency-key': 'send1234' });
    assert.equal(first.status, 201);
    const firstBody = await first.json();
    assert.equal(app.store.size(), 1);
    const second = await app.post(body, { 'idempotency-key': 'send1234' });
    assert.equal(second.status, 201);
    assert.equal(second.headers.get('idempotency-control'), 'replay');
    assert.deepEqual(await second.json(), firstBody);
    assert.equal(app.calls.length, 1, 'the handler ran once');
  } finally {
    await app.close();
  }
});

test('a JSON reply sent with res.end is stored and replayed, not left in progress', async () => {
  const app = await startApp({ reply: 'end' });
  try {
    const body = { services: ['입주청소'] };
    const first = await app.post(body, { 'idempotency-key': 'end12345' });
    assert.equal(first.status, 201);
    const firstBody = await first.json();
    const second = await app.post(body, { 'idempotency-key': 'end12345' });
    assert.equal(second.status, 201);
    assert.equal(second.headers.get('idempotency-control'), 'replay');
    assert.deepEqual(await second.json(), firstBody);
    assert.equal(app.calls.length, 1, 'the handler ran once');
  } finally {
    await app.close();
  }
});

test('a 2xx reply that is not JSON releases the key instead of pinning it in progress', async () => {
  const app = await startApp({ reply: 'text' });
  try {
    const body = { services: ['입주청소'] };
    const first = await app.post(body, { 'idempotency-key': 'text1234' });
    assert.equal(first.status, 200);
    assert.equal(await first.text(), 'ok');
    assert.equal(app.store.size(), 0, 'the key is not left at in_progress');
    const second = await app.post(body, { 'idempotency-key': 'text1234' });
    assert.equal(second.status, 200, 'the retry is not answered 409 for the whole TTL');
    assert.equal(app.calls.length, 2, 'a body that cannot be replayed is run again rather than pinned');
  } finally {
    await app.close();
  }
});

test('a failed first attempt frees the key for a retry', async () => {
  const app = await startApp({ fail: true });
  try {
    const first = await app.post({ services: ['입주청소'] }, { 'idempotency-key': 'failure1' });
    assert.equal(first.status, 500);
    const second = await app.post({ services: ['입주청소'] }, { 'idempotency-key': 'failure1' });
    assert.equal(second.status, 500, 'the handler is reached again instead of replaying the error');
    assert.equal(app.calls.length, 2);
    assert.equal(app.store.size(), 0);
  } finally {
    await app.close();
  }
});

test('without a key the endpoint behaves as before; with required it refuses', async () => {
  const app = await startApp();
  try {
    const response = await app.post({ services: ['입주청소'] });
    assert.equal(response.status, 201);
  } finally {
    await app.close();
  }
  const strict = await startApp({ required: true });
  try {
    const refused = await strict.post({ services: ['입주청소'] });
    assert.equal(refused.status, 400);
    assert.equal((await refused.json()).error, 'IDEMPOTENCY_KEY_REQUIRED');
    assert.equal(strict.calls.length, 0);
  } finally {
    await strict.close();
  }
});

test('an unusable store fails closed with 503', async () => {
  const broken = {
    async claim() { throw new Error('store down'); },
    async complete() {},
    async release() {}
  };
  const app = await startApp({ store: broken });
  try {
    const response = await app.post({ services: ['입주청소'] }, { 'idempotency-key': 'broken123' });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, 'IDEMPOTENCY_UNAVAILABLE');
    assert.equal(app.calls.length, 0, 'the mutation never ran');
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------- operator router

test('a repeated operator createRecord with the same key reaches Apps Script once', async () => {
  const profile = { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true };
  const db = createFakeSupabase({ seed: { profiles: [profile] } });
  const calls = [];
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: 'https://admin.example' };
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/operator/api', createOperatorRouter({
    db,
    env,
    gateway: async (action, payload) => {
      calls.push({ action, payload });
      return { status: 200, body: { ok: true, id: 'row-1' }, latencyMs: 3 };
    },
    authenticate: async ({ password }) => (password === 'admin-pass' ? { ok: true, profile } : { ok: false, status: 401, code: 'INVALID_CREDENTIALS' }),
    getProfileById: async (id) => (id === profile.id ? profile : null),
    log: { error() {} }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const origin = { 'x-korual-operator': '1', origin: 'https://admin.example' };
    const login = await fetch(base + '/operator/api/session', {
      method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json' }, origin),
      body: JSON.stringify({ username: 'admin@korual.test', password: 'admin-pass' })
    });
    assert.equal(login.status, 200);
    const loginBody = await login.json();
    const cookie = login.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');

    const create = () => fetch(base + '/operator/api/automation/createRecord', {
      method: 'POST',
      headers: Object.assign({
        'content-type': 'application/json',
        cookie,
        'x-korual-csrf': loginBody.csrf_token,
        'idempotency-key': 'create1234'
      }, origin),
      body: JSON.stringify({ payload: { entity: 'products', record: { SKU: 'P-1', 상품명: '호텔타월' } } })
    });

    const first = await create();
    assert.equal(first.status, 200);
    const second = await create();
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('idempotency-control'), 'replay');
    assert.equal(calls.length, 1, 'only one upstream write');
    assert.equal(db.rows('operator_audit_log').length, 1, 'and one audit row, not two');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
