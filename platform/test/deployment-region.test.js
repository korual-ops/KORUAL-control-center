/**
 * Vercel Functions region contract.
 *
 * The functions talk to Supabase in Seoul (ap-northeast-2). Without a region
 * setting they ran in Vercel's default iad1 (Washington, D.C.) and a one-row
 * SELECT took ~1.1s round trip. These tests keep the pin in vercel.json and
 * keep /api/health and /api/version reporting where they actually run.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createHealthHandler } from '../api/health.js';
import versionHandler from '../api/version.js';

const VERCEL_JSON = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));

const GAS_ENV = {
  KORUAL_GAS_URL: 'https://script.google.com/macros/s/x/exec',
  KORUAL_GAS_SECRET: 'gas-secret',
  KORUAL_INTERNAL_API_TOKEN: 'x'.repeat(32),
};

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
  try { return fn(); } finally {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test('platform/vercel.json pins Vercel Functions to Seoul (icn1)', () => {
  assert.deepEqual(VERCEL_JSON.regions, ['icn1'], 'Hobby plan allows a single region; iad1 is the default and must not come back');
});

test('health reports the region Vercel runs the function in', async () => {
  const handler = createHealthHandler({
    env: { ...GAS_ENV, VERCEL_REGION: 'icn1' },
    dbProbe: () => ({ ok: true, configured: true, ms: 42 }),
  });
  const res = makeRes();
  await handler.handle({}, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.region, 'icn1');
  assert.equal(res.body.db.ms, 42);
  assert.equal(res.headers['Cache-Control'], 'no-store');
});

test('health reports region null outside Vercel or when VERCEL_REGION is blank', async () => {
  for (const env of [{ ...GAS_ENV }, { ...GAS_ENV, VERCEL_REGION: '   ' }]) {
    const handler = createHealthHandler({
      env,
      dbProbe: () => ({ ok: true, configured: true, ms: 1 }),
    });
    const res = makeRes();
    await handler.handle({}, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.region, null);
  }
});

test('version endpoint reports the region Vercel runs the function in', () => {
  withEnv({
    VERCEL_GIT_COMMIT_SHA: '4ddcad2e80b6a746dfc5a042e75fcbc907a89401',
    VERCEL_GIT_COMMIT_REF: 'main',
    VERCEL_ENV: 'production',
    VERCEL_REGION: 'icn1'
  }, () => {
    const res = makeRes();
    versionHandler({}, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.region, 'icn1');
    assert.equal(res.body.commit, '4ddcad2');
  });
});

test('version endpoint reports region null outside Vercel or when VERCEL_REGION is blank', () => {
  for (const region of [undefined, '   ']) {
    withEnv({
      VERCEL_GIT_COMMIT_SHA: undefined,
      VERCEL_GIT_COMMIT_REF: undefined,
      VERCEL_ENV: undefined,
      VERCEL_REGION: region
    }, () => {
      const res = makeRes();
      versionHandler({}, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.region, null);
    });
  }
});
