import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
// Resolve dependencies from the caller's package root so the harness runs both in
// the root test job (express in root node_modules) and in the platform-only CI job.
const requireFromCwd = createRequire(path.join(process.cwd(), 'package.json'));
const express = requireFromCwd('express');
const cookieParser = requireFromCwd('cookie-parser');
import { createSharedLimiter, createOperatorLimiters, OPERATOR_LIMITS } from '../platform/lib/operator/operator-rate-limit.mjs';
import { createOperatorRouter } from '../platform/lib/operator/operator-router.mjs';
import { createFakeSupabase } from './helpers/fake-supabase.mjs';

// Mirrors public.operator_rate_hit() (20261211_operator_rate_hit_v1.sql): one
// row per bucket, cost accumulation, reset after the window, retry_after.
function fakeRateDb() {
  const rows = new Map();
  const calls = [];
  return {
    calls,
    rows,
    async rpc(name, params) {
      calls.push({ name, params });
      if (name !== 'operator_rate_hit') return { data: null, error: { message: 'unknown rpc' } };
      const windowMs = params.p_window_seconds * 1000;
      const now = Date.now();
      const cost = Math.max(Number(params.p_cost) || 1, 1);
      let row = rows.get(params.p_key);
      if (!row || row.window_start <= now - windowMs) {
        row = { window_start: now, count: 0 };
        rows.set(params.p_key, row);
      }
      row.count += cost;
      const allowed = row.count <= params.p_limit;
      return {
        data: {
          allowed,
          remaining: Math.max(params.p_limit - row.count, 0),
          retry_after_seconds: allowed ? 0 : Math.max(Math.ceil((row.window_start + windowMs - now) / 1000), 1),
          limit: params.p_limit,
          window_ms: windowMs,
          count: row.count
        },
        error: null
      };
    }
  };
}

test('the shared limiter spends one budget across calls', async () => {
  const db = fakeRateDb();
  const limiter = createSharedLimiter({ db, windowMs: 60_000, max: 3 });
  const first = await limiter.hit('ip:1.2.3.4');
  const second = await limiter.hit('ip:1.2.3.4');
  const third = await limiter.hit('ip:1.2.3.4');
  const fourth = await limiter.hit('ip:1.2.3.4');
  assert.equal(first.allowed, true);
  assert.equal(second.remaining, 1);
  assert.equal(third.allowed, true);
  assert.equal(third.remaining, 0);
  assert.equal(fourth.allowed, false);
  assert.ok(fourth.retryAfterSeconds >= 1 && fourth.retryAfterSeconds <= 60);
  assert.deepEqual(db.calls[0].params, {
    p_key: 'ip:1.2.3.4',
    p_window_seconds: 60,
    p_limit: 3,
    p_cost: 1
  });
});

test('the shared limiter passes cost through and keeps keys apart', async () => {
  const db = fakeRateDb();
  const limiter = createSharedLimiter({ db, windowMs: 60_000, max: 6 });
  const heavy = await limiter.hit('session:a', 4);
  assert.equal(heavy.allowed, true);
  assert.equal(heavy.remaining, 2);
  const light = await limiter.hit('session:b');
  assert.equal(light.allowed, true);
  assert.equal(light.remaining, 5);
});

test('an unreachable counter degrades to a per-instance bucket instead of failing open', async () => {
  const errors = [];
  const db = { async rpc() { throw new Error('rpc offline'); } };
  const limiter = createSharedLimiter({ db, windowMs: 60_000, max: 2, log: { error: (m) => errors.push(m) } });
  const first = await limiter.hit('ip:degraded');
  const second = await limiter.hit('ip:degraded');
  const third = await limiter.hit('ip:degraded');
  assert.equal(first.allowed, true);
  assert.equal(first.degraded, true);
  assert.equal(second.allowed, true);
  assert.equal(third.allowed, false, 'the fallback still limits');
  assert.equal(limiter.degraded(), true);
  assert.equal(errors.length, 3);
});

test('a missing client also falls back rather than allowing everything', async () => {
  const limiter = createSharedLimiter({ db: null, windowMs: 60_000, max: 1 });
  assert.equal((await limiter.hit('k')).allowed, true);
  const second = await limiter.hit('k');
  assert.equal(second.allowed, false);
  assert.equal(second.degraded, true);
});

test('createOperatorLimiters selects the shared or the process-local kind', async () => {
  const db = fakeRateDb();
  const shared = createOperatorLimiters({ db, mode: 'postgres' });
  assert.equal(shared.mode, 'postgres');
  const hit = await shared.ip.hit('ip:x');
  assert.equal(hit.allowed, true);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].params.p_limit, OPERATOR_LIMITS.ip.max);

  const localDb = fakeRateDb();
  const local = createOperatorLimiters({ db: localDb, mode: 'memory' });
  assert.equal(local.mode, 'memory');
  local.ip.hit('ip:x');
  await local.ip.hit('ip:x');
  assert.equal(localDb.calls.length, 0, 'the process-local limiter never calls Postgres');
});

async function startRouter(limiters) {
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: 'https://admin.example' };
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/operator/api', createOperatorRouter({
    db: createFakeSupabase(),
    env,
    limiters,
    authenticate: async () => ({ ok: false, status: 401, code: 'INVALID_CREDENTIALS' }),
    getProfileById: async () => null,
    log: { error() {} }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, () => resolve(listener));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

test('the operator router awaits an async (shared) limiter and answers 429', async () => {
  const db = fakeRateDb();
  const limiters = createOperatorLimiters({ db, mode: 'postgres', limits: { ip: { windowMs: 60_000, max: 2 } } });
  const app = await startRouter(limiters);
  try {
    const call = () => fetch(app.base + '/operator/api/capabilities', {
      headers: { 'x-korual-operator': '1', origin: 'https://admin.example' }
    });
    assert.equal((await call()).status, 401, 'no session yet');
    assert.equal((await call()).status, 401);
    const limited = await call();
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '60');
    const body = await limited.json();
    assert.equal(body.error, 'RATE_LIMITED');
    assert.equal(db.calls.length, 3);
    assert.equal(db.calls[0].name, 'operator_rate_hit');
  } finally {
    await app.close();
  }
});
