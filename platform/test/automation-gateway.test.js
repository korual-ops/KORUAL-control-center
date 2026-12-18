import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ALLOWED_ACTIONS, UPSTREAM_TIMEOUT_MS, authorizedInternalRequest, createKorualHandler, normalizeAction, upstreamReplyStatus } from '../api/korual.js';
import healthHandler from '../api/health.js';

const TOKEN = 'i'.repeat(40);
const GAS_URL = 'https://script.google.com/macros/s/DEPLOYMENT/exec';

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

function withEnv(overrides, fn) {
  const saved = {};
  for (const key of Object.keys(overrides)) {
    saved[key] = process.env[key];
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of Object.keys(saved)) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    });
}

test('only explicit automation actions are accepted', () => {
  assert.equal(normalizeAction('syncOrders'), 'syncOrders');
  assert.equal(normalizeAction('  listRecords '), 'listRecords');
  assert.equal(normalizeAction('deleteAll'), null);
  assert.equal(normalizeAction(''), null);
  assert.equal(normalizeAction(undefined), null);
  assert.equal(ALLOWED_ACTIONS.has('ping'), true);
});

test('a bearer token of the right value and length is required', () => {
  assert.equal(authorizedInternalRequest({ headers: {} }, TOKEN), false);
  assert.equal(authorizedInternalRequest({ headers: { authorization: 'Bearer short' } }, TOKEN), false);
  assert.equal(authorizedInternalRequest({ headers: { authorization: 'Bearer ' + 'x'.repeat(40) } }, TOKEN), false);
  assert.equal(authorizedInternalRequest({ headers: { authorization: 'Basic ' + TOKEN } }, TOKEN), false);
  assert.equal(authorizedInternalRequest({ headers: { authorization: 'Bearer ' + TOKEN } }, TOKEN), true);
  assert.equal(authorizedInternalRequest({ headers: { authorization: 'Bearer ' + TOKEN } }, 'short'), false);
});

test('the public liveness probe reveals nothing operational', async () => {
  const { default: handler } = await import('../api/korual.js');
  const res = makeRes();
  await handler({ method: 'GET', query: { action: 'ping' }, headers: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, service: 'korual-automation-gateway' });
  assert.equal(res.headers['Cache-Control'], 'no-store');

  const otherRes = makeRes();
  await handler({ method: 'GET', query: { action: 'listRecords' }, headers: {} }, otherRes);
  assert.equal(otherRes.statusCode, 405);
});

test('operational calls are closed until the internal token is configured', async () => {
  await withEnv({ KORUAL_GAS_URL: GAS_URL, KORUAL_GAS_SECRET: 'gas', KORUAL_INTERNAL_API_TOKEN: undefined }, async () => {
    const { default: handler } = await import('../api/korual.js');
    const res = makeRes();
    await handler({ method: 'POST', body: { action: 'summary', payload: {} }, headers: {} }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error, 'INTERNAL_AUTH_NOT_CONFIGURED');
  });
});

test('an anonymous or wrongly signed call never reaches Apps Script', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => { calls.push(args); throw new Error('must not be called'); };
  try {
    await withEnv({ KORUAL_GAS_URL: GAS_URL, KORUAL_GAS_SECRET: 'gas', KORUAL_INTERNAL_API_TOKEN: TOKEN }, async () => {
      const { default: handler } = await import('../api/korual.js');
      const anonymous = makeRes();
      await handler({ method: 'POST', body: { action: 'listRecords', payload: { entity: 'products' } }, headers: {} }, anonymous);
      assert.equal(anonymous.statusCode, 401);
      assert.equal(anonymous.body.error, 'UNAUTHORIZED');

      const wrong = makeRes();
      await handler({ method: 'POST', body: { action: 'listRecords', payload: {} }, headers: { authorization: 'Bearer ' + 'x'.repeat(40) } }, wrong);
      assert.equal(wrong.statusCode, 401);
      assert.equal(calls.length, 0);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('an anonymous caller cannot tell a valid action from an unknown one (D16)', async () => {
  // Before the fix the action name was validated first, so an unauthenticated
  // {"action":"zzz"} answered 400 UNSUPPORTED_ACTION while a valid name answered
  // 401 — which let anyone enumerate the allowed actions from the difference.
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => { calls.push(args); throw new Error('must not be called'); };
  try {
    await withEnv({ KORUAL_GAS_URL: GAS_URL, KORUAL_GAS_SECRET: 'gas', KORUAL_INTERNAL_API_TOKEN: TOKEN }, async () => {
      const { default: handler } = await import('../api/korual.js');

      const known = makeRes();
      await handler({ method: 'POST', body: { action: 'listRecords', payload: {} }, headers: {} }, known);
      const unknown = makeRes();
      await handler({ method: 'POST', body: { action: 'zzz', payload: {} }, headers: {} }, unknown);
      const missing = makeRes();
      await handler({ method: 'POST', body: { payload: {} }, headers: {} }, missing);

      for (const res of [known, unknown, missing]) {
        assert.equal(res.statusCode, 401);
        assert.deepEqual(res.body, { ok: false, error: 'UNAUTHORIZED' });
      }
      assert.deepEqual(unknown.body, known.body, 'the reply must not differ by whether the action name exists');
      assert.equal(calls.length, 0, 'no anonymous request may reach Apps Script');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('an authorised call with an unknown or missing action is still refused with 400', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => { calls.push(args); throw new Error('must not be called'); };
  try {
    await withEnv({ KORUAL_GAS_URL: GAS_URL, KORUAL_GAS_SECRET: 'gas', KORUAL_INTERNAL_API_TOKEN: TOKEN }, async () => {
      const { default: handler } = await import('../api/korual.js');
      const unknown = makeRes();
      await handler({ method: 'POST', body: { action: 'zzz', payload: {} }, headers: { authorization: 'Bearer ' + TOKEN } }, unknown);
      assert.equal(unknown.statusCode, 400);
      assert.deepEqual(unknown.body, { ok: false, error: 'UNSUPPORTED_ACTION' });

      const missing = makeRes();
      await handler({ method: 'POST', body: { payload: {} }, headers: { authorization: 'Bearer ' + TOKEN } }, missing);
      assert.equal(missing.statusCode, 400);
      assert.deepEqual(missing.body, { ok: false, error: 'UNSUPPORTED_ACTION' });
      assert.equal(calls.length, 0);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('an authorised call forwards only the action, payload envelope and server secret', async () => {
  const seen = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    seen.push({ url: String(url), options });
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: [] }) };
  };
  try {
    await withEnv({ KORUAL_GAS_URL: GAS_URL, KORUAL_GAS_SECRET: 'gas-secret', KORUAL_INTERNAL_API_TOKEN: TOKEN }, async () => {
      const { default: handler } = await import('../api/korual.js');
      const res = makeRes();
      await handler({
        method: 'POST',
        body: { action: 'listRecords', payload: { entity: 'products' }, injected: true },
        headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' }
      }, res);
      assert.equal(res.statusCode, 200);
      assert.equal(seen.length, 1);
      assert.match(seen[0].url, /^https:\/\/script\.google\.com\//);
      assert.match(seen[0].url, /action=listRecords/);
      const forwarded = JSON.parse(seen[0].options.body);
      assert.deepEqual(Object.keys(forwarded).sort(), ['action', 'payload', 'secret']);
      assert.equal(forwarded.secret, 'gas-secret');
      assert.equal(forwarded.injected, undefined);
      assert.equal(seen[0].options.redirect, 'follow');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('oversized payloads and a non-Google upstream are refused', async () => {
  await withEnv({ KORUAL_GAS_URL: GAS_URL, KORUAL_GAS_SECRET: 'gas', KORUAL_INTERNAL_API_TOKEN: TOKEN }, async () => {
    const { default: handler } = await import('../api/korual.js');
    const large = makeRes();
    await handler({
      method: 'POST',
      body: { action: 'createRecord', payload: { entity: 'products', record: { SKU: 'x'.repeat(40 * 1024) } } },
      headers: { authorization: 'Bearer ' + TOKEN }
    }, large);
    assert.equal(large.statusCode, 413);
  });

  await withEnv({ KORUAL_GAS_URL: 'https://evil.example/exec', KORUAL_GAS_SECRET: 'gas', KORUAL_INTERNAL_API_TOKEN: TOKEN }, async () => {
    const { default: handler } = await import('../api/korual.js');
    const res = makeRes();
    await handler({ method: 'POST', body: { action: 'summary', payload: {} }, headers: { authorization: 'Bearer ' + TOKEN } }, res);
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.error, 'KORUAL_UPSTREAM_INVALID');
  });
});

test('the upstream timeout covers a cold Apps Script start and fits inside the function limit', async () => {
  // A cold `listRecords` took 14s on 2026-12-15; the old 15s ceiling aborted it
  // and the gateway answered 502 on the first call of a cold deployment.
  assert.equal(UPSTREAM_TIMEOUT_MS, 28_000);
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const limit = config.functions?.['api/korual.js']?.maxDuration;
  assert.equal(typeof limit, 'number', 'platform/vercel.json must bound the gateway function explicitly');
  assert.ok(limit * 1000 > UPSTREAM_TIMEOUT_MS, 'the function must outlive its own upstream timeout');
  // Vercel Hobby caps a function at 300s with fluid compute.
  assert.ok(limit <= 300, 'a duration above the plan limit would fail the build');
});

test('the gateway timeout also covers a stalled response body', { timeout: 3000 }, async () => {
  await withEnv({ KORUAL_GAS_URL: GAS_URL, KORUAL_GAS_SECRET: 'gas', KORUAL_INTERNAL_API_TOKEN: TOKEN }, async () => {
    let sawSignal = false;
    const fetchImpl = (url, options) => {
      sawSignal = Boolean(options && options.signal);
      return Promise.resolve({
        ok: true,
        status: 200,
        text: () => new Promise((resolve, reject) => {
          const keepAlive = setTimeout(() => reject(new Error('the abort signal never fired')), 2000);
          options.signal.addEventListener('abort', () => {
            clearTimeout(keepAlive);
            const error = new Error('The operation was aborted');
            error.name = 'AbortError';
            reject(error);
          });
        })
      });
    };
    const handler = createKorualHandler({ upstreamTimeoutMs: 40, fetchImpl });
    const res = makeRes();
    const started = Date.now();
    await handler({
      method: 'POST',
      body: { action: 'summary', payload: {} },
      headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' }
    }, res);
    assert.equal(sawSignal, true);
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.error, 'UPSTREAM_REQUEST_FAILED');
    assert.ok(Date.now() - started < 1000, 'the 40ms ceiling must abort the body read, not the stub keepAlive');
  });
});

test('automation gateway rejects malformed JSON, non-object bodies, and unsupported media types cleanly', async () => {
  await withEnv({ KORUAL_GAS_URL: GAS_URL, KORUAL_GAS_SECRET: 'gas', KORUAL_INTERNAL_API_TOKEN: TOKEN }, async () => {
    const { default: handler } = await import('../api/korual.js');

    const badJson = makeRes();
    await handler({
      method: 'POST',
      headers: { authorization: 'Bearer ' + TOKEN },
      get body() { throw new SyntaxError('Unexpected token'); }
    }, badJson);
    assert.equal(badJson.statusCode, 400);
    assert.equal(badJson.body.error, 'INVALID_JSON');

    const arrayBody = makeRes();
    await handler({
      method: 'POST',
      headers: { authorization: 'Bearer ' + TOKEN },
      body: ['ping']
    }, arrayBody);
    assert.equal(arrayBody.statusCode, 400);
    assert.equal(arrayBody.body.error, 'INVALID_BODY');

    const wrongType = makeRes();
    await handler({
      method: 'POST',
      headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'text/plain' },
      body: { action: 'ping' }
    }, wrongType);
    assert.equal(wrongType.statusCode, 415);
    assert.equal(wrongType.body.error, 'UNSUPPORTED_MEDIA_TYPE');
  });
});

test('upstream throttle and client errors keep their status instead of becoming 502', async () => {
  assert.equal(upstreamReplyStatus({ ok: true, status: 200 }, { ok: true }), 200);
  assert.equal(upstreamReplyStatus({ ok: false, status: 429 }, { error: 'RATE' }), 429);
  assert.equal(upstreamReplyStatus({ ok: false, status: 400 }, { error: 'BAD' }), 400);
  assert.equal(upstreamReplyStatus({ ok: true, status: 200 }, { ok: false, status: 409, error: 'duplicate_id' }), 409);
  assert.equal(upstreamReplyStatus({ ok: true, status: 200 }, { ok: false, status: 404, error: 'record_not_found' }), 404);
  assert.equal(upstreamReplyStatus({ ok: true, status: 200 }, { ok: false, status: 401, error: 'unauthorized' }), 401);
  assert.equal(upstreamReplyStatus({ ok: false, status: 500 }, { error: 'BOOM' }), 502);
  assert.equal(upstreamReplyStatus({ ok: false, status: 503 }, { error: 'DOWN' }), 502);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 429, text: async () => JSON.stringify({ ok: false, error: 'QUOTA' }) });
  try {
    await withEnv({ KORUAL_GAS_URL: GAS_URL, KORUAL_GAS_SECRET: 'gas', KORUAL_INTERNAL_API_TOKEN: TOKEN }, async () => {
      const { default: handler } = await import('../api/korual.js');
      const res = makeRes();
      await handler({
        method: 'POST',
        body: { action: 'ping', payload: {} },
        headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' }
      }, res);
      assert.equal(res.statusCode, 429);
      assert.deepEqual(res.body, { ok: false, error: 'QUOTA' });
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('health reports readiness without leaking the spreadsheet id', async () => {
  // This test is about the upstream verdict and the spreadsheet id, not about the
  // database. CI exports SUPABASE_URL (a placeholder host) for every job, so the
  // health handler's DB probe would answer 503 DB_UNREACHABLE here and hide the
  // thing being asserted. The DB verdict has its own tests (api-hardening.test.js).
  await withEnv({
    KORUAL_GAS_URL: GAS_URL,
    KORUAL_GAS_SECRET: 'gas',
    KORUAL_INTERNAL_API_TOKEN: TOKEN,
    KORUAL_SPREADSHEET_ID: '1-XYUbU6Os5q7P_9qFnTFmkva3o0KhrgPHd-AyA6-bts',
    KORUAL_HEALTH_DB: 'off'
  }, async () => {
    const res = makeRes();
    await healthHandler({}, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.upstream, 'ready');
    assert.equal(JSON.stringify(res.body).includes('1-XYUbU6'), false);
    assert.equal(JSON.stringify(res.body).includes('spreadsheet'), false);
  });

  await withEnv({ KORUAL_GAS_URL: GAS_URL, KORUAL_GAS_SECRET: 'gas', KORUAL_INTERNAL_API_TOKEN: undefined, KORUAL_HEALTH_DB: 'off' }, async () => {
    const res = makeRes();
    await healthHandler({}, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.ok, false);
  });
});
