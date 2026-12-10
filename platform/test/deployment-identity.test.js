import assert from 'node:assert/strict';
import test from 'node:test';
import versionHandler from '../api/version.js';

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

test('version endpoint reports a short commit and deployment context', () => {
  withEnv({
    VERCEL_GIT_COMMIT_SHA: '4ddcad2e80b6a746dfc5a042e75fcbc907a89401',
    VERCEL_GIT_COMMIT_REF: 'main',
    VERCEL_ENV: 'production'
  }, () => {
    const res = makeRes();
    versionHandler({}, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.service, 'korual-platform');
    assert.equal(res.body.commit, '4ddcad2');
    assert.equal(res.body.ref, 'main');
    assert.equal(res.body.environment, 'production');
    assert.equal(res.headers['Cache-Control'], 'no-store');
  });
});

test('version endpoint degrades to "unknown" outside Vercel and leaks no environment', () => {
  withEnv({
    VERCEL_GIT_COMMIT_SHA: undefined,
    VERCEL_GIT_COMMIT_REF: undefined,
    VERCEL_ENV: undefined
  }, () => {
    const res = makeRes();
    versionHandler({}, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.commit, 'unknown');
    assert.equal(res.body.ref, null);
    assert.equal(res.body.environment, null);
    const serialized = JSON.stringify(res.body);
    for (const secretName of ['KORUAL_GAS_SECRET', 'KORUAL_INTERNAL_API_TOKEN', 'SUPABASE_SECRET_KEY', 'JWT_SECRET']) {
      assert.equal(serialized.includes(secretName), false);
    }
    assert.equal(serialized.includes('script.google.com'), false);
  });
});
