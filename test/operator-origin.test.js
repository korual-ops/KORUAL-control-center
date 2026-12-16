/* 운영 BFF 의 출처 게이트 — 허용 목록은 오리진으로 비교한다.
 *
 * `ALLOWED_ORIGINS=https://admin.example` 일 때 예전 검사는 Referer 를 문자열
 * 앞부분으로 비교했다(`referer.indexOf(item) === 0`). 그래서
 * `https://admin.example.evil.test/x` 가 통과했다 — 남의 도메인 아래에 그 이름을
 * 서브도메인으로 붙이면 누구나 만들 수 있는 값이다. Origin 헤더도 같은 방식으로
 * 비교했으므로 목록에 `https://admin.example/` 처럼 끝 슬래시가 있으면 통과하지
 * 못하는 반대쪽 실수도 있었다.
 *
 * 지금은 Referer/Origin 을 URL 로 파싱해 오리진만 비교한다(끝 슬래시·경로·기본
 * 포트 무시). 브라우저 문맥이 아예 없는 호출(서버 간, curl)은 예전처럼 통과하고,
 * 그 경우에도 CSRF 검사는 그대로 적용된다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createFakeSupabase } from './helpers/fake-supabase.mjs';

const { createOperatorApp } = await import('../platform/lib/operator/serverless.mjs');

const ORIGIN = 'https://admin.example';
const PROFILE = { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true };

function fakeService() {
  return {
    configured: true,
    missing: [],
    db: createFakeSupabase(),
    authenticate: async () => ({ ok: false, status: 401, code: 'INVALID_CREDENTIALS' }),
    getProfileById: async () => PROFILE,
    getProfileByIdentifier: async () => PROFILE,
    auditLogin: async () => {}
  };
}

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

/** 세션 없이 부르므로, 출처 게이트를 통과한 요청은 401 UNAUTHENTICATED 로 끝난다. */
async function call(base, headers) {
  const response = await fetch(base + '/operator/api/capabilities', {
    headers: Object.assign({ 'x-korual-operator': '1' }, headers)
  });
  return { status: response.status, body: await response.json() };
}

async function withEnv(allowedOrigins, run) {
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: allowedOrigins };
  const { app } = createOperatorApp({ service: fakeService(), env });
  const server = await listen(app);
  try {
    await run(server.base);
  } finally {
    await server.close();
  }
}

test('a referer whose host only starts with an allowed origin is refused', async () => {
  await withEnv(ORIGIN, async (base) => {
    const lookalike = await call(base, { referer: 'https://admin.example.evil.test/console' });
    assert.equal(lookalike.status, 403);
    assert.equal(lookalike.body.error, 'ORIGIN_NOT_ALLOWED');

    const suffixed = await call(base, { referer: 'https://admin.example.evil.test' });
    assert.equal(suffixed.status, 403);
  });
});

test('an allowed referer reaches the session step, with or without a path', async () => {
  await withEnv(ORIGIN, async (base) => {
    for (const referer of ['https://admin.example', 'https://admin.example/console?x=1']) {
      const response = await call(base, { referer });
      assert.equal(response.status, 401, referer);
      assert.equal(response.body.error, 'UNAUTHENTICATED');
    }
  });
});

test('an origin header is compared as an origin too', async () => {
  await withEnv(ORIGIN, async (base) => {
    assert.equal((await call(base, { origin: ORIGIN })).status, 401);
    assert.equal((await call(base, { origin: 'https://admin.example.evil.test' })).status, 403);
    assert.equal((await call(base, { origin: 'null' })).status, 403, 'a sandboxed frame origin is not a website');
  });
});

test('a configured origin with a trailing slash or a path still matches', async () => {
  await withEnv('https://admin.example/, https://console.example/app', async (base) => {
    assert.equal((await call(base, { origin: ORIGIN })).status, 401);
    assert.equal((await call(base, { origin: 'https://console.example' })).status, 401);
    assert.equal((await call(base, { referer: 'https://console.example/app/capabilities' })).status, 401);
  });
});

test('a call with no origin context (server to server) is unchanged', async () => {
  await withEnv(ORIGIN, async (base) => {
    const response = await call(base, {});
    assert.equal(response.status, 401);
    assert.equal(response.body.error, 'UNAUTHENTICATED');
  });
});
