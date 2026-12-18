/* PostgREST reads must fail on their own clock, not the platform's.
 *
 * /api/quote read Supabase with no timeout at all: an unresponsive upstream kept
 * the function alive until the platform killed it, and the caller got the
 * platform's timeout page instead of the `{ ok:false, code, error }` shape the
 * endpoint promises. quote-store.mjs already capped its insert at 5s; these
 * tests pin the same behaviour for the quote reads and the telegram inbox write.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuoteHandler, UPSTREAM_TIMEOUT_MS } from '../api/quote.js';
import { createApiRateLimiter } from '../lib/api-rate-limit.mjs';
import { createTelegramInboxStore } from '../lib/telegram-inbox.mjs';

const SILENT = { warn() {}, error() {}, info() {} };
const ENV = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'test-key' };

/** A Supabase that never answers, but honours the abort signal it was given. */
function hangingFetch() {
  const seen = { calls: 0, signal: null };
  const impl = (url, init) => {
    seen.calls += 1;
    seen.signal = init?.signal || null;
    return new Promise((resolve, reject) => {
      if (!seen.signal) return; // no signal: the request would hang forever
      // Keeps the event loop alive until the abort fires: AbortSignal.timeout's
      // own timer is unref'd, so a test process with nothing else pending would
      // exit before the signal aborts.
      const keepAlive = setTimeout(() => {
        const error = new Error('stub: the abort signal never fired');
        error.name = 'TypeError';
        reject(error);
      }, 2000);
      seen.signal.addEventListener('abort', () => {
        clearTimeout(keepAlive);
        const error = new Error('The operation was aborted due to timeout');
        error.name = 'TimeoutError';
        reject(error);
      });
    });
  };
  impl.seen = seen;
  return impl;
}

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

test('a quote read that hangs answers 502 UPSTREAM_TIMEOUT instead of waiting for the platform', { timeout: 3000 }, async () => {
  const fetchImpl = hangingFetch();
  const handler = createQuoteHandler({
    env: ENV,
    fetchImpl,
    upstreamTimeoutMs: 40,
    limiter: createApiRateLimiter({ env: {}, surface: 'quote', log: SILENT }),
  });

  const res = makeRes();
  await handler.handle({
    method: 'POST',
    headers: {},
    query: {},
    body: { action: 'quotes', request: { service: '입주청소', region: '인천' } },
  }, res);

  assert.equal(res.statusCode, 502);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.code, 'UPSTREAM_TIMEOUT');
  assert.equal(res.body.error, 'UPSTREAM_TIMEOUT');
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.ok(fetchImpl.seen.signal, 'the upstream request must carry an abort signal');
  assert.equal(fetchImpl.seen.calls, 1, 'the first hung read ends the request; nothing is retried');
});

test('a quote read that cannot reach Supabase answers 502 UPSTREAM_UNAVAILABLE', async () => {
  const fetchImpl = async () => { throw new TypeError('fetch failed'); };
  const handler = createQuoteHandler({
    env: ENV,
    fetchImpl,
    limiter: createApiRateLimiter({ env: {}, surface: 'quote', log: SILENT }),
  });

  const res = makeRes();
  await handler.handle({
    method: 'POST',
    headers: {},
    query: {},
    body: { action: 'quotes', request: { service: '입주청소' } },
  }, res);

  assert.equal(res.statusCode, 502);
  assert.equal(res.body.code, 'UPSTREAM_UNAVAILABLE');
});

test('the default quote read budget is the same five seconds the insert store uses', () => {
  assert.equal(UPSTREAM_TIMEOUT_MS, 5000);
});

test('a telegram inbox write that hangs gives up with INBOX_TIMEOUT so the webhook can answer 503', { timeout: 3000 }, async () => {
  const fetchImpl = hangingFetch();
  const store = createTelegramInboxStore({ env: ENV, fetchImpl, timeoutMs: 40 });

  const result = await store.insert({ update_id: 1, chat_id: 1, kind: 'message', text: 'hi' });

  assert.equal(result.ok, false);
  assert.equal(result.code, 'INBOX_TIMEOUT');
  assert.ok(fetchImpl.seen.signal, 'the inbox write must carry an abort signal');
});

test('a telegram inbox write that fails to connect is still INBOX_UNAVAILABLE', async () => {
  const store = createTelegramInboxStore({
    env: ENV,
    fetchImpl: async () => { throw new TypeError('fetch failed'); },
    timeoutMs: 40,
  });
  const result = await store.insert({ update_id: 2, chat_id: 1, kind: 'message', text: 'hi' });
  assert.deepEqual(result, { ok: false, code: 'INBOX_UNAVAILABLE' });
});
