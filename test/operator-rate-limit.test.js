import test from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter, OPERATOR_LIMITS } from '../platform/lib/operator/operator-rate-limit.mjs';

test('a limiter allows the configured number of hits per window', () => {
  const limiter = createLimiter({ windowMs: 1000, max: 3 });
  const start = 1_000_000;
  assert.equal(limiter.hit('ip:1', 1, start).allowed, true);
  assert.equal(limiter.hit('ip:1', 1, start + 100).allowed, true);
  const third = limiter.hit('ip:1', 1, start + 200);
  assert.equal(third.allowed, true);
  assert.equal(third.remaining, 0);
  const fourth = limiter.hit('ip:1', 1, start + 300);
  assert.equal(fourth.allowed, false);
  assert.equal(fourth.retryAfterSeconds, 1);
});

test('keys are isolated and the window resets', () => {
  const limiter = createLimiter({ windowMs: 1000, max: 1 });
  assert.equal(limiter.hit('a', 1, 0).allowed, true);
  assert.equal(limiter.hit('b', 1, 0).allowed, true);
  assert.equal(limiter.hit('a', 1, 10).allowed, false);
  assert.equal(limiter.hit('a', 1, 1001).allowed, true);
  assert.equal(limiter.size(), 2);
  limiter.reset();
  assert.equal(limiter.size(), 0);
});

test('operator limits match the documented thresholds', () => {
  assert.deepEqual(OPERATOR_LIMITS.session, { windowMs: 15 * 60 * 1000, max: 10 });
  assert.deepEqual(OPERATOR_LIMITS.account, { windowMs: 15 * 60 * 1000, max: 5 });
  assert.deepEqual(OPERATOR_LIMITS.operator, { windowMs: 60 * 1000, max: 60 });
  assert.deepEqual(OPERATOR_LIMITS.ip, { windowMs: 60 * 1000, max: 300 });
  assert.deepEqual(OPERATOR_LIMITS.sync, { windowMs: 60 * 1000, max: 6 });
});
