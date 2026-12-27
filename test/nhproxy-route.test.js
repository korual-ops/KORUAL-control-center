/* server.js의 /api/nhproxy 라우트 — 실제 앱을 띄워 게이트만 확인한다.
 *
 * 여기서는 upstream으로 나가는 요청이 하나도 없어야 한다(모두 401/400/405/413에서
 * 끝난다). 실제 중계·오류 처리는 platform/test/nhproxy.test.js가 fake transport로 고정한다.
 * 64KB를 넘는 본문이 413 JSON으로 끊기는지가 server.js의 express.raw + 오류 핸들러 배선을 본다.
 * 모르는 env(대소문자 변형 포함)가 upstream 호출 없이 400 INVALID_ENV로 끝나는지도 본다.
 * 모르는 fmt(대소문자 변형·빈 문자열·중복 배열 포함)가 400 INVALID_FMT로 끝나는지도 본다.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

process.env.VERCEL = '1';
process.env.JWT_SECRET = 'test-only-secret';
process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SECRET_KEY ||= 'test-only-secret-key';
process.env.NH_PROXY_KEY = 'route-test-proxy-key';

const { default: app } = await import('../server.js');

function request(path, options = {}) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const address = server.address();
      fetch(`http://127.0.0.1:${address.port}${path}`, options)
        .then(async (res) => {
          const text = await res.text();
          let body = null;
          try { body = JSON.parse(text); } catch { body = text; }
          resolve({ status: res.status, headers: res.headers, body });
        })
        .catch(reject)
        .finally(() => server.close());
    });
    server.on('error', reject);
  });
}

const PROXY = '/api/nhproxy?path=' + encodeURIComponent('/n2/acctinfo');

test('/api/nhproxy: GET is 405 with Allow: POST', async () => {
  const result = await request(PROXY);
  assert.equal(result.status, 405);
  assert.deepEqual(result.body, { error: 'METHOD_NOT_ALLOWED' });
  assert.equal(result.headers.get('allow'), 'POST');
});

test('/api/nhproxy: missing or wrong x-proxy-key is 401', async () => {
  const missing = await request(PROXY, { method: 'POST', body: '{}' });
  assert.equal(missing.status, 401);
  assert.deepEqual(missing.body, { error: 'UNAUTHORIZED' });

  const wrong = await request(PROXY, {
    method: 'POST',
    headers: { 'x-proxy-key': 'wrong', 'content-type': 'application/json' },
    body: '{}'
  });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.body, { error: 'UNAUTHORIZED' });
});

test('/api/nhproxy: a path outside the whitelist is 400', async () => {
  const result = await request('/api/nhproxy?path=' + encodeURIComponent('/v1/accounts'), {
    method: 'POST',
    headers: { 'x-proxy-key': 'route-test-proxy-key', 'content-type': 'application/json' },
    body: '{}'
  });
  assert.equal(result.status, 400);
  assert.deepEqual(result.body, { error: 'INVALID_PATH' });
});

test('/api/nhproxy: an unknown env is 400 INVALID_ENV and never reaches upstream', async () => {
  for (const env of ['prod', 'MOCK', 'Live']) {
    const result = await request(PROXY + '&env=' + encodeURIComponent(env), {
      method: 'POST',
      headers: { 'x-proxy-key': 'route-test-proxy-key', 'content-type': 'application/json' },
      body: '{}'
    });
    assert.equal(result.status, 400, env);
    assert.deepEqual(result.body, { error: 'INVALID_ENV' }, env);
  }

  // 경로 게이트가 먼저다.
  const badPath = await request('/api/nhproxy?path=' + encodeURIComponent('/v1/accounts') + '&env=prod', {
    method: 'POST',
    headers: { 'x-proxy-key': 'route-test-proxy-key', 'content-type': 'application/json' },
    body: '{}'
  });
  assert.equal(badPath.status, 400);
  assert.deepEqual(badPath.body, { error: 'INVALID_PATH' });
});

test('/api/nhproxy: an unknown fmt is 400 INVALID_FMT and never reaches upstream', async () => {
  for (const fmt of ['FORM', 'Form', 'urlencoded', '']) {
    const result = await request(PROXY + '&fmt=' + encodeURIComponent(fmt), {
      method: 'POST',
      headers: { 'x-proxy-key': 'route-test-proxy-key', 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials'
    });
    assert.equal(result.status, 400, fmt);
    assert.deepEqual(result.body, { error: 'INVALID_FMT' }, fmt);
  }

  // 중복 fmt 배열도 400 INVALID_FMT.
  const repeated = await request(PROXY + '&fmt=form&fmt=form', {
    method: 'POST',
    headers: { 'x-proxy-key': 'route-test-proxy-key', 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials'
  });
  assert.equal(repeated.status, 400);
  assert.deepEqual(repeated.body, { error: 'INVALID_FMT' });

  // env 검사가 fmt보다 먼저다.
  const badEnv = await request(PROXY + '&env=prod&fmt=bad', {
    method: 'POST',
    headers: { 'x-proxy-key': 'route-test-proxy-key', 'content-type': 'application/json' },
    body: '{}'
  });
  assert.equal(badEnv.status, 400);
  assert.deepEqual(badEnv.body, { error: 'INVALID_ENV' });
});

test('/api/nhproxy: a body above 64KB is 413 JSON from the raw parser, never reaching upstream', async () => {
  const result = await request(PROXY, {
    method: 'POST',
    headers: { 'x-proxy-key': 'route-test-proxy-key', 'content-type': 'application/json' },
    body: 'a'.repeat(64 * 1024 + 10)
  });
  assert.equal(result.status, 413);
  assert.deepEqual(result.body, { error: 'BODY_TOO_LARGE' });
});
