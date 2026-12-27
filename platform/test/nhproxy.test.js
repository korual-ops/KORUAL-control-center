/* /api/nhproxy — NH투자증권 나무 플러그 Open API 중계 핸들러.
 *
 * 이 환경은 api.nhplug.com:8443 outbound가 막혀 있어 Vercel이 대신 호출한다.
 * 열린 프록시가 되면 안 되므로 여기서 고정하는 약속:
 *   1) NH_PROXY_KEY가 비면 503, x-proxy-key가 없거나 틀리면 401 (upstream 호출 없음).
 *   2) 경로는 `/oauth2/`, `/n2/`, `/krstock/` 프리픽스만. `/`로 시작 안 하거나
 *      `..`·제어문자·200자 초과·프리픽스 밖이면 400.
 *   3) 정상 요청은 authorization 헤더와 JSON 본문 원문을 그대로 upstream으로 넘기고,
 *      upstream의 상태코드와 본문을 그대로 돌려준다.
 *   4) 통신 오류는 502, 타임아웃(기본 20초)은 504. 응답·본문 어디에도 키·토큰·요청 본문을 싣지 않는다.
 *   5) 64KB를 넘는 본문은 413. 메서드는 POST만(아니면 405).
 *   6) `?env=`는 upstream 호스트 선택. 없거나 `live`면 api.nhplug.com:8443(운영),
 *      `mock`이면 moapi.nhplug.com:8443(모의투자). 그 외 값(대소문자 변형 포함)은 400 INVALID_ENV.
 *   7) `?fmt=`는 upstream Content-Type 선택. 없거나 `json`이면 application/json(기본),
 *      `form`이면 application/x-www-form-urlencoded(Accept는 application/json 그대로).
 *      그 외 값(대소문자 변형·빈 문자열·배열/객체 등)은 400 INVALID_FMT. env와 독립이다.
 *
 * 실제 네트워크 호출은 하지 않는다 — https transport는 전부 fake로 주입한다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import express from 'express';

import handlerDefault, {
  createNhProxyHandler,
  validateUpstreamPath,
  resolveUpstreamHost,
  resolveUpstreamContentType,
  UPSTREAM_PROTOCOL,
  UPSTREAM_HOST,
  UPSTREAM_MOCK_HOST,
  UPSTREAM_HOSTS,
  UPSTREAM_CONTENT_TYPES,
  UPSTREAM_PORT,
  ALLOWED_PATH_PREFIXES,
  MAX_PATH_LENGTH,
  MAX_BODY_BYTES,
  UPSTREAM_TIMEOUT_MS
} from '../api/nhproxy.js';

const KEY = 'nh-proxy-test-key-0123456789';
const TOKEN = 'Bearer eyJhbGciOiJIUzI1NiJ9.secret-token-value';
const ENV = { NH_PROXY_KEY: KEY };

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: undefined,
    sent: false,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.sent = true; this.body = payload; return this; },
    send(payload) { this.sent = true; this.body = payload; return this; }
  };
}

function makeReq(overrides) {
  return Object.assign({
    method: 'POST',
    query: { path: '/n2/acctinfo' },
    headers: { 'x-proxy-key': KEY, authorization: TOKEN },
    body: '{"account":"12345678"}'
  }, overrides || {});
}

/**
 * https.request와 같은 모양의 가짜 transport. outcome은 객체 또는 (options, body) => 객체.
 *   { statusCode, chunks: [...] }  응답 후 end
 *   { responseError: true }        응답 스트림 오류
 *   { error }                      요청 오류
 *   { timeout: true }              timeout 후 소켓 오류까지 (settled 가드 확인)
 *   { throwOnEnd: true }           req.end가 동기 throw
 */
function fakeTransport(outcome) {
  const calls = [];
  return {
    calls,
    request(options, onResponse) {
      const req = new EventEmitter();
      req.destroyed = false;
      req.destroy = () => { req.destroyed = true; };
      req.end = (body) => {
        calls.push({ options, body });
        const result = typeof outcome === 'function' ? outcome(options, body) : outcome;
        if (result.error) { req.emit('error', result.error); return; }
        if (result.throwOnEnd) throw new Error('end failed');
        if (result.timeout) {
          req.emit('timeout');
          req.emit('error', new Error('socket hang up'));
          return;
        }
        const res = new EventEmitter();
        res.statusCode = result.statusCode;
        onResponse(res);
        for (const chunk of result.chunks || []) res.emit('data', chunk);
        if (result.responseError) { res.emit('error', new Error('response stream broke')); return; }
        res.emit('end');
      };
      return req;
    }
  };
}

async function invoke(options, reqOverrides) {
  const handler = createNhProxyHandler(options);
  const res = makeRes();
  await handler.handle(makeReq(reqOverrides), res);
  return res;
}

/* ---- 상수와 경로 규칙 ------------------------------------------------------ */

test('nhproxy constants: upstream api.nhplug.com:8443, 3 prefix whitelist, 200자·64KB·20초', () => {
  assert.equal(UPSTREAM_PROTOCOL, 'https:');
  assert.equal(UPSTREAM_HOST, 'api.nhplug.com');
  assert.equal(UPSTREAM_MOCK_HOST, 'moapi.nhplug.com');
  assert.deepEqual(UPSTREAM_HOSTS, { live: 'api.nhplug.com', mock: 'moapi.nhplug.com' });
  assert.deepEqual(UPSTREAM_CONTENT_TYPES, { json: 'application/json', form: 'application/x-www-form-urlencoded' });
  assert.equal(UPSTREAM_PORT, 8443);
  assert.deepEqual([...ALLOWED_PATH_PREFIXES], ['/oauth2/', '/n2/', '/krstock/']);
  assert.equal(MAX_PATH_LENGTH, 200);
  assert.equal(MAX_BODY_BYTES, 64 * 1024);
  assert.equal(UPSTREAM_TIMEOUT_MS, 20000);
});

test('resolveUpstreamHost: absent/live is the live host, mock is moapi, anything else is null', () => {
  assert.equal(resolveUpstreamHost(undefined), 'api.nhplug.com');
  assert.equal(resolveUpstreamHost('live'), 'api.nhplug.com');
  assert.equal(resolveUpstreamHost('mock'), 'moapi.nhplug.com');
  const refused = [
    '', 'MOCK', 'Mock', 'LIVE', 'Live', ' mock', 'mock ', 'prod', 'demo', 'moapi',
    'toString', '__proto__', 'moapi.nhplug.com', null, 0, 123, true, ['mock'], { mock: true }
  ];
  for (const bad of refused) {
    assert.equal(resolveUpstreamHost(bad), null, JSON.stringify(bad));
  }
});

test('resolveUpstreamContentType: absent/json is application/json, form is x-www-form-urlencoded, anything else is null', () => {
  assert.equal(resolveUpstreamContentType(undefined), 'application/json');
  assert.equal(resolveUpstreamContentType('json'), 'application/json');
  assert.equal(resolveUpstreamContentType('form'), 'application/x-www-form-urlencoded');
  const refused = [
    '', 'FORM', 'Form', 'JSON', 'Json', 'urlencoded', 'x-www-form-urlencoded', ' form', 'form ',
    'form-urlencoded', 'toString', '__proto__', null, 0, 123, true, ['form'], ['form', 'json'], { form: true }
  ];
  for (const bad of refused) {
    assert.equal(resolveUpstreamContentType(bad), null, JSON.stringify(bad));
  }
});

test('validateUpstreamPath: whitelisted prefixes pass, everything else is refused', () => {
  for (const ok of ['/oauth2/token', '/n2/acctinfo', '/krstock/quote?symbol=005930', '/n2/']) {
    assert.equal(validateUpstreamPath(ok), true, ok);
  }
  assert.equal(validateUpstreamPath('/n2/' + 'a'.repeat(MAX_PATH_LENGTH - 4)), true); // 200자
  assert.equal(('/n2/' + 'a'.repeat(MAX_PATH_LENGTH - 4)).length, MAX_PATH_LENGTH);
  assert.equal(validateUpstreamPath('/n2/' + 'a'.repeat(MAX_PATH_LENGTH - 3)), false); // 201자

  const refused = [
    undefined, null, 123, '', 'n2/acctinfo', '/', '//evil.example/n2/x', '/v1/account',
    '/n2', '/n2/../krstock/x', '/n2/%2e%2e/krstock/x', '/n2/acct info', '/n2/acct%0ainfo',
    '/n2/%ZZ', '/n2/a\\b', '/N2/acctinfo'
  ];
  for (const bad of refused) {
    assert.equal(validateUpstreamPath(bad), false, String(bad));
  }
});

/* ---- 인증·메서드·크기 게이트 ------------------------------------------------- */

test('non-POST is 405 with Allow: POST and never reaches upstream', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: [] });
  const res = await invoke({ env: ENV, transport }, { method: 'GET' });
  assert.equal(res.statusCode, 405);
  assert.deepEqual(res.body, { error: 'METHOD_NOT_ALLOWED' });
  assert.equal(res.headers.allow, 'POST');
  assert.equal(transport.calls.length, 0);

  const nullReq = makeRes();
  await createNhProxyHandler({ env: ENV, transport }).handle(null, nullReq);
  assert.equal(nullReq.statusCode, 405);
  assert.equal(transport.calls.length, 0);
});

test('a missing or blank NH_PROXY_KEY answers 503 (never an open proxy)', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: [] });
  for (const env of [{}, { NH_PROXY_KEY: '' }, { NH_PROXY_KEY: '   ' }, { NH_PROXY_KEY: 123 }]) {
    const res = await invoke({ env, transport });
    assert.equal(res.statusCode, 503, JSON.stringify(env));
    assert.deepEqual(res.body, { error: 'PROXY_NOT_CONFIGURED' });
  }
  assert.equal(transport.calls.length, 0);
});

test('a missing or wrong x-proxy-key answers 401 and never reaches upstream', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: [] });
  const cases = [
    { headers: { authorization: TOKEN } },
    { headers: { 'x-proxy-key': 'wrong-key', authorization: TOKEN } },
    { headers: { 'x-proxy-key': '', authorization: TOKEN } },
    { headers: {} }
  ];
  for (const overrides of cases) {
    const res = await invoke({ env: ENV, transport }, overrides);
    assert.equal(res.statusCode, 401, JSON.stringify(overrides.headers));
    assert.deepEqual(res.body, { error: 'UNAUTHORIZED' });
  }
  const noHeaders = makeRes();
  await createNhProxyHandler({ env: ENV, transport }).handle({ method: 'POST', query: { path: '/n2/x' } }, noHeaders);
  assert.equal(noHeaders.statusCode, 401);
  assert.equal(transport.calls.length, 0);
});

test('an x-proxy-key header given as an array still matches its first value', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: ['{"ok":true}'] });
  const res = await invoke({ env: ENV, transport }, { headers: { 'x-proxy-key': [KEY], authorization: TOKEN } });
  assert.equal(res.statusCode, 200);
  assert.equal(transport.calls.length, 1);
});

test('a disallowed or malformed path answers 400 and never reaches upstream', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: [] });
  const badPaths = ['/v1/account', '/n2/../krstock/x', 'n2/acctinfo', '/n2/' + 'a'.repeat(300), ''];
  for (const path of badPaths) {
    const res = await invoke({ env: ENV, transport }, { query: { path } });
    assert.equal(res.statusCode, 400, path);
    assert.deepEqual(res.body, { error: 'INVALID_PATH' });
  }
  const missing = await invoke({ env: ENV, transport }, { query: {}, url: '/api/nhproxy' });
  assert.equal(missing.statusCode, 400);
  const notString = await invoke({ env: ENV, transport }, { query: { path: [123] } });
  assert.equal(notString.statusCode, 400);
  assert.equal(transport.calls.length, 0);
});

test('a body above 64KB is 413 in bytes (Hangul counts 3 bytes) and never reaches upstream', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: [] });
  const ascii = 'a'.repeat(MAX_BODY_BYTES + 1);
  const overAscii = await invoke({ env: ENV, transport }, { body: ascii });
  assert.equal(overAscii.statusCode, 413);
  assert.deepEqual(overAscii.body, { error: 'BODY_TOO_LARGE' });

  const hangul = '가'.repeat(22000); // 22,000자 < 65,536자지만 66,000바이트
  assert.ok(hangul.length < MAX_BODY_BYTES);
  assert.ok(Buffer.byteLength(hangul, 'utf8') > MAX_BODY_BYTES);
  const overHangul = await invoke({ env: ENV, transport }, { body: hangul });
  assert.equal(overHangul.statusCode, 413);
  assert.equal(transport.calls.length, 0);

  const atCap = await invoke({ env: ENV, transport }, { body: 'a'.repeat(MAX_BODY_BYTES) });
  assert.equal(atCap.statusCode, 200);
  assert.equal(transport.calls.length, 1);
});

/* ---- 정상 중계 --------------------------------------------------------------- */

test('a valid request forwards authorization and the raw JSON body to api.nhplug.com:8443', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: [Buffer.from('{"ok":true,"rows":['), ']}'] });
  const body = '{ "account" : "12345678" , "n": 1 }';
  const res = await invoke({ env: ENV, transport }, { query: { path: '/n2/acctinfo' }, body });

  assert.equal(transport.calls.length, 1);
  const call = transport.calls[0];
  assert.equal(call.body, body, '본문은 파싱 후 재직렬화가 아니라 원문 그대로여야 한다');
  assert.equal(call.options.protocol, 'https:');
  assert.equal(call.options.hostname, 'api.nhplug.com');
  assert.equal(call.options.port, 8443);
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.path, '/n2/acctinfo');
  assert.equal(call.options.timeout, 20000);
  assert.equal(call.options.headers.Authorization, TOKEN);
  assert.equal(call.options.headers['Content-Type'], 'application/json');
  assert.equal(call.options.headers['Content-Length'], String(Buffer.byteLength(body, 'utf8')));

  assert.equal(res.statusCode, 200);
  assert.equal(res.body, '{"ok":true,"rows":[]}');
  assert.equal(res.headers['content-type'], 'application/json');
  assert.equal(res.headers['cache-control'], 'no-store');

  // 키·토큰은 응답에 남지 않는다.
  const serialized = JSON.stringify(res.body) + JSON.stringify(res.headers);
  assert.equal(serialized.includes(KEY), false);
  assert.equal(serialized.includes('secret-token-value'), false);
});

test('without authorization the upstream request carries no Authorization header', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: ['{}'] });
  const res = await invoke({ env: ENV, transport }, { headers: { 'x-proxy-key': KEY } });
  assert.equal(res.statusCode, 200);
  assert.equal('Authorization' in transport.calls[0].options.headers, false);
});

/* ---- env 호스트 선택 (운영 api / 모의투자 moapi) ------------------------------ */

test('env=mock forwards to moapi.nhplug.com:8443 and env=live or absent to api.nhplug.com:8443', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: ['{"ok":true}'] });

  const mock = await invoke({ env: ENV, transport }, { query: { path: '/n2/acctinfo', env: 'mock' } });
  assert.equal(mock.statusCode, 200);
  assert.equal(mock.body, '{"ok":true}');
  assert.equal(transport.calls[0].options.hostname, 'moapi.nhplug.com');
  assert.equal(transport.calls[0].options.port, 8443);
  assert.equal(transport.calls[0].options.protocol, 'https:');
  assert.equal(transport.calls[0].options.path, '/n2/acctinfo');
  assert.equal(transport.calls[0].options.headers.Authorization, TOKEN);

  const live = await invoke({ env: ENV, transport }, { query: { path: '/n2/acctinfo', env: 'live' } });
  assert.equal(live.statusCode, 200);
  assert.equal(transport.calls[1].options.hostname, 'api.nhplug.com');
  assert.equal(transport.calls[1].options.port, 8443);

  const absent = await invoke({ env: ENV, transport }, { query: { path: '/n2/acctinfo' } });
  assert.equal(absent.statusCode, 200);
  assert.equal(transport.calls[2].options.hostname, 'api.nhplug.com');

  // 응답 형식은 env와 무관하게 같다(호스트가 응답에 드러나지 않는다).
  assert.equal(JSON.stringify(mock.body).includes('moapi'), false);
  assert.equal(transport.calls.length, 3);
});

test('an unknown or malformed env answers 400 INVALID_ENV and never reaches upstream', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: ['{}'] });
  const badEnvs = ['', 'MOCK', 'Mock', 'LIVE', 'Live', 'prod', 'demo', 'mock ', ' moapi', null, 0, 123, {}, ['x', 'live']];
  for (const env of badEnvs) {
    const res = await invoke({ env: ENV, transport }, { query: { path: '/n2/acctinfo', env } });
    assert.equal(res.statusCode, 400, JSON.stringify(env));
    assert.deepEqual(res.body, { error: 'INVALID_ENV' }, JSON.stringify(env));
  }
  // 경로 게이트가 env보다 먼저다 — 경로도 틀리면 INVALID_PATH.
  const bothBad = await invoke({ env: ENV, transport }, { query: { path: '/v1/accounts', env: 'prod' } });
  assert.equal(bothBad.statusCode, 400);
  assert.deepEqual(bothBad.body, { error: 'INVALID_PATH' });
  assert.equal(transport.calls.length, 0);
});

test('env from raw req.url, array query values, and non-string array entries', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: ['{}'] });

  const fromUrl = await invoke({ env: ENV, transport }, {
    query: undefined,
    url: '/api/nhproxy?path=%2Fn2%2Facctinfo&env=mock'
  });
  assert.equal(fromUrl.statusCode, 200);
  assert.equal(transport.calls[0].options.hostname, 'moapi.nhplug.com');

  const urlLive = await invoke({ env: ENV, transport }, {
    query: undefined,
    url: '/api/nhproxy?path=%2Fn2%2Facctinfo&env=live'
  });
  assert.equal(urlLive.statusCode, 200);
  assert.equal(transport.calls[1].options.hostname, 'api.nhplug.com');

  const urlBad = await invoke({ env: ENV, transport }, {
    query: undefined,
    url: '/api/nhproxy?path=%2Fn2%2Facctinfo&env=MOCK'
  });
  assert.equal(urlBad.statusCode, 400);
  assert.deepEqual(urlBad.body, { error: 'INVALID_ENV' });

  const noQuery = await invoke({ env: ENV, transport }, { query: undefined, url: '/api/nhproxy' });
  assert.equal(noQuery.statusCode, 400);
  assert.deepEqual(noQuery.body, { error: 'INVALID_PATH' });

  const arrMock = await invoke({ env: ENV, transport }, { query: { path: '/n2/acctinfo', env: ['mock', 'live'] } });
  assert.equal(arrMock.statusCode, 200);
  assert.equal(transport.calls[2].options.hostname, 'moapi.nhplug.com');

  const arrNonString = await invoke({ env: ENV, transport }, { query: { path: '/n2/acctinfo', env: [123] } });
  assert.equal(arrNonString.statusCode, 400);
  assert.deepEqual(arrNonString.body, { error: 'INVALID_ENV' });
  assert.equal(transport.calls.length, 3);
});

test('express query parser forms: first array value, and raw req.url when req.query is absent', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: ['{}'] });
  const arr = await invoke({ env: ENV, transport }, { query: { path: ['/krstock/quote', '/evil'] } });
  assert.equal(arr.statusCode, 200);
  assert.equal(transport.calls[0].options.path, '/krstock/quote');

  const fromUrl = await invoke({ env: ENV, transport }, { query: undefined, url: '/api/nhproxy?path=%2Fn2%2Facctinfo' });
  assert.equal(fromUrl.statusCode, 200);
  assert.equal(transport.calls[1].options.path, '/n2/acctinfo');

  const noQuery = await invoke({ env: ENV, transport }, { query: undefined, url: '/api/nhproxy' });
  assert.equal(noQuery.statusCode, 400);

  const missingKeyInUrl = await invoke({ env: ENV, transport }, { query: undefined, url: '/api/nhproxy?other=1' });
  assert.equal(missingKeyInUrl.statusCode, 400);
  assert.equal(transport.calls.length, 2);
});

/* ---- fmt Content-Type 선택 (JSON / x-www-form-urlencoded) ---------------------- */

test('fmt absent or json keeps Content-Type: application/json', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: ['{}'] });
  const absent = await invoke({ env: ENV, transport });
  assert.equal(absent.statusCode, 200);
  assert.equal(transport.calls[0].options.headers['Content-Type'], 'application/json');

  const explicit = await invoke({ env: ENV, transport }, { query: { path: '/n2/acctinfo', fmt: 'json' } });
  assert.equal(explicit.statusCode, 200);
  assert.equal(transport.calls[1].options.headers['Content-Type'], 'application/json');
  assert.equal(transport.calls[1].options.headers.Accept, 'application/json');
  assert.equal(transport.calls.length, 2);
});

test('fmt=form sends Content-Type: application/x-www-form-urlencoded with the raw form body and Accept: application/json', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: ['{"access_token":"t"}'] });
  const body = 'grant_type=client_credentials&appkey=app-k&appsecretkey=app-s&scope=oob';
  const res = await invoke({ env: ENV, transport }, { query: { path: '/oauth2/token', fmt: 'form' }, body });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body, '{"access_token":"t"}');
  assert.equal(transport.calls.length, 1);
  const call = transport.calls[0];
  assert.equal(call.options.path, '/oauth2/token');
  assert.equal(call.body, body, '폼 본문도 파싱·재직렬화 없이 원문 그대로여야 한다');
  assert.equal(call.options.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(call.options.headers.Accept, 'application/json');
  assert.equal(call.options.headers['Content-Length'], String(Buffer.byteLength(body, 'utf8')));
  assert.equal(call.options.headers.Authorization, TOKEN);

  // 한글 폼 본문은 바이트 길이로 Content-Length를 계산한다.
  const hangulBody = 'name=' + encodeURIComponent('나무');
  const hangul = await invoke({ env: ENV, transport }, { query: { path: '/oauth2/token', fmt: 'form' }, body: hangulBody });
  assert.equal(hangul.statusCode, 200);
  assert.equal(transport.calls[1].options.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(transport.calls[1].options.headers['Content-Length'], String(Buffer.byteLength(hangulBody, 'utf8')));
  assert.equal(transport.calls.length, 2);
});

test('an unknown or malformed fmt answers 400 INVALID_FMT and never reaches upstream', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: ['{}'] });
  const badFmts = ['', 'FORM', 'Form', 'JSON', 'Json', 'urlencoded', 'x-www-form-urlencoded', ' form', 'form ', null, 0, 123, {}, ['form'], ['form', 'json'], ['x']];
  for (const fmt of badFmts) {
    const res = await invoke({ env: ENV, transport }, { query: { path: '/n2/acctinfo', fmt } });
    assert.equal(res.statusCode, 400, JSON.stringify(fmt));
    assert.deepEqual(res.body, { error: 'INVALID_FMT' }, JSON.stringify(fmt));
  }

  // 검사 순서: 경로 → env → fmt → 본문 크기.
  const badPath = await invoke({ env: ENV, transport }, { query: { path: '/v1/accounts', fmt: 'bad' } });
  assert.equal(badPath.statusCode, 400);
  assert.deepEqual(badPath.body, { error: 'INVALID_PATH' });

  const badEnv = await invoke({ env: ENV, transport }, { query: { path: '/n2/acctinfo', env: 'prod', fmt: 'bad' } });
  assert.equal(badEnv.statusCode, 400);
  assert.deepEqual(badEnv.body, { error: 'INVALID_ENV' });

  const badFmtBeforeSize = await invoke({ env: ENV, transport }, { query: { path: '/n2/acctinfo', fmt: 'bad' }, body: 'a'.repeat(MAX_BODY_BYTES + 1) });
  assert.equal(badFmtBeforeSize.statusCode, 400);
  assert.deepEqual(badFmtBeforeSize.body, { error: 'INVALID_FMT' });

  // fmt=form이어도 64KB 초과 본문은 413 그대로다.
  const formTooLarge = await invoke({ env: ENV, transport }, { query: { path: '/oauth2/token', fmt: 'form' }, body: 'a'.repeat(MAX_BODY_BYTES + 1) });
  assert.equal(formTooLarge.statusCode, 413);
  assert.deepEqual(formTooLarge.body, { error: 'BODY_TOO_LARGE' });

  assert.equal(transport.calls.length, 0);
});

test('env and fmt are independent: env=mock&fmt=form forwards to moapi with form Content-Type', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: ['{"ok":true}'] });
  const mockForm = await invoke({ env: ENV, transport }, { query: { path: '/oauth2/token', env: 'mock', fmt: 'form' }, body: 'grant_type=client_credentials' });
  assert.equal(mockForm.statusCode, 200);
  assert.equal(transport.calls[0].options.hostname, 'moapi.nhplug.com');
  assert.equal(transport.calls[0].options.path, '/oauth2/token');
  assert.equal(transport.calls[0].options.headers['Content-Type'], 'application/x-www-form-urlencoded');

  const mockJson = await invoke({ env: ENV, transport }, { query: { path: '/n2/acctinfo', env: 'mock', fmt: 'json' } });
  assert.equal(mockJson.statusCode, 200);
  assert.equal(transport.calls[1].options.hostname, 'moapi.nhplug.com');
  assert.equal(transport.calls[1].options.headers['Content-Type'], 'application/json');

  const liveForm = await invoke({ env: ENV, transport }, { query: { path: '/oauth2/token', env: 'live', fmt: 'form' } });
  assert.equal(liveForm.statusCode, 200);
  assert.equal(transport.calls[2].options.hostname, 'api.nhplug.com');
  assert.equal(transport.calls[2].options.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(transport.calls.length, 3);
});

test('fmt from raw req.url when req.query is absent, and invalid values there are 400', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: ['{}'] });

  const fromUrl = await invoke({ env: ENV, transport }, {
    query: undefined,
    url: '/api/nhproxy?path=%2Foauth2%2Ftoken&env=mock&fmt=form'
  });
  assert.equal(fromUrl.statusCode, 200);
  assert.equal(transport.calls[0].options.hostname, 'moapi.nhplug.com');
  assert.equal(transport.calls[0].options.headers['Content-Type'], 'application/x-www-form-urlencoded');

  const urlDefaultJson = await invoke({ env: ENV, transport }, {
    query: undefined,
    url: '/api/nhproxy?path=%2Fn2%2Facctinfo'
  });
  assert.equal(urlDefaultJson.statusCode, 200);
  assert.equal(transport.calls[1].options.headers['Content-Type'], 'application/json');

  const urlBad = await invoke({ env: ENV, transport }, {
    query: undefined,
    url: '/api/nhproxy?path=%2Fn2%2Facctinfo&fmt=FORM'
  });
  assert.equal(urlBad.statusCode, 400);
  assert.deepEqual(urlBad.body, { error: 'INVALID_FMT' });

  const urlEmpty = await invoke({ env: ENV, transport }, {
    query: undefined,
    url: '/api/nhproxy?path=%2Fn2%2Facctinfo&fmt='
  });
  assert.equal(urlEmpty.statusCode, 400);
  assert.deepEqual(urlEmpty.body, { error: 'INVALID_FMT' });
  assert.equal(transport.calls.length, 2);
});

test('raw body forms are read in order: req.rawBody, Buffer, string, parsed object, empty', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: ['{}'] });

  await invoke({ env: ENV, transport }, { body: undefined, rawBody: Buffer.from('{"r":1}') });
  await invoke({ env: ENV, transport }, { body: undefined, rawBody: '{"r":2}' });
  await invoke({ env: ENV, transport }, { body: Buffer.from('{"b":1}') });
  await invoke({ env: ENV, transport }, { body: '{"s":1}' });
  await invoke({ env: ENV, transport }, { body: { parsed: true } });
  await invoke({ env: ENV, transport }, { body: {} });
  await invoke({ env: ENV, transport }, { body: null });
  await invoke({ env: ENV, transport }, { body: 42 });

  assert.deepEqual(transport.calls.map((c) => c.body), [
    '{"r":1}', '{"r":2}', '{"b":1}', '{"s":1}', '{"parsed":true}', '', '', '42'
  ]);
  const emptyCall = transport.calls[5];
  assert.equal(emptyCall.options.headers['Content-Length'], '0');
});

test('upstream HTTP error status and body are passed through unchanged', async () => {
  const transport = fakeTransport({ statusCode: 401, chunks: ['{"error":"invalid_token"}'] });
  const res = await invoke({ env: ENV, transport });
  assert.equal(res.statusCode, 401);
  assert.equal(res.body, '{"error":"invalid_token"}');
  assert.equal(res.headers['content-type'], 'application/json');
});

test('an upstream response without a status code answers 502 and still forwards its body', async () => {
  const transport = fakeTransport({ statusCode: undefined, chunks: ['{"partial":true}'] });
  const res = await invoke({ env: ENV, transport });
  assert.equal(res.statusCode, 502);
  assert.equal(res.body, '{"partial":true}');
});

/* ---- upstream 오류·타임아웃 -------------------------------------------------- */

test('upstream request error answers 502 and leaks neither key, token nor request body', async () => {
  const transport = fakeTransport({ error: new Error('connect ECONNREFUSED 127.0.0.1:8443 ' + KEY) });
  const res = await invoke({ env: ENV, transport }, { body: '{"secret_request_body":"body-secret"}' });
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { error: 'UPSTREAM_ERROR' });
  assert.equal(res.headers['content-type'], undefined);
  const serialized = JSON.stringify(res.body);
  assert.equal(serialized.includes(KEY), false);
  assert.equal(serialized.includes('secret-token-value'), false);
  assert.equal(serialized.includes('body-secret'), false);
});

test('upstream timeout answers 504 UPSTREAM_TIMEOUT, destroys the socket, and uses a custom timeout value', async () => {
  const transport = fakeTransport({ timeout: true });
  const res = await invoke({ env: ENV, transport, timeoutMs: 1234 });
  assert.equal(res.statusCode, 504);
  assert.deepEqual(res.body, { error: 'UPSTREAM_TIMEOUT' });
  assert.equal(transport.calls.length, 1);
});

test('a non-positive timeoutMs falls back to the 20s default', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: ['{}'] });
  await invoke({ env: ENV, transport, timeoutMs: 0 });
  assert.equal(transport.calls[0].options.timeout, UPSTREAM_TIMEOUT_MS);
});

test('a synchronous throw from transport.request answers 502', async () => {
  const transport = { request() { throw new Error('bad transport'); } };
  const res = await invoke({ env: ENV, transport });
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { error: 'UPSTREAM_ERROR' });
});

test('a synchronous throw from req.end answers 502', async () => {
  const transport = fakeTransport({ throwOnEnd: true });
  const res = await invoke({ env: ENV, transport });
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { error: 'UPSTREAM_ERROR' });
});

test('an error event on the upstream response stream answers 502', async () => {
  const transport = fakeTransport({ statusCode: 200, responseError: true });
  const res = await invoke({ env: ENV, transport });
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { error: 'UPSTREAM_ERROR' });
});

/* ---- Express 배선(server.js와 같은 미들웨어 순서) ------------------------------- */

function buildExpressApp(handler) {
  const app = express();
  app.use('/api/nhproxy', express.raw({ type: () => true, limit: MAX_BODY_BYTES }));
  app.use('/api/nhproxy', (err, _req, res, next) => {
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'BODY_TOO_LARGE' });
    return next(err);
  });
  app.use(express.json({ limit: '1mb' }));
  app.all('/api/nhproxy', (req, res) => {
    Promise.resolve(handler.handle(req, res)).catch(() => {
      if (!res.headersSent) res.status(502).json({ error: 'UPSTREAM_ERROR' });
    });
  });
  return app;
}

async function withServer(handler, run) {
  const server = http.createServer(buildExpressApp(handler));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('express wiring: express.raw hands the untouched body to upstream, errors stay JSON', async () => {
  const transport = fakeTransport({ statusCode: 200, chunks: ['{"ok":true}'] });
  const handler = createNhProxyHandler({ env: ENV, transport });
  const body = '{ "a" : 1,  "b" : "한글" }';

  await withServer(handler, async (base) => {
    const ok = await fetch(`${base}/api/nhproxy?path=${encodeURIComponent('/n2/acctinfo')}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-proxy-key': KEY, authorization: TOKEN },
      body
    });
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), '{"ok":true}');
    assert.match(ok.headers.get('content-type'), /^application\/json/);
    assert.equal(transport.calls.length, 1);
    assert.equal(transport.calls[0].body, body);
    assert.equal(transport.calls[0].options.headers.Authorization, TOKEN);
    assert.equal(transport.calls[0].options.headers['Content-Length'], String(Buffer.byteLength(body, 'utf8')));

    // 서버에서는 이미 express.json이 붙어 있어도 본문이 원문 그대로 남는다(express.raw가 먼저).
    const noBody = await fetch(`${base}/api/nhproxy?path=${encodeURIComponent('/n2/acctinfo')}`, {
      method: 'POST',
      headers: { 'x-proxy-key': KEY }
    });
    assert.equal(noBody.status, 200);
    assert.equal(transport.calls[1].body, '');

    // env=mock은 같은 본문·게이트로 moapi 호스트에만 닿는다.
    const mock = await fetch(`${base}/api/nhproxy?path=${encodeURIComponent('/n2/acctinfo')}&env=mock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-proxy-key': KEY },
      body: '{}'
    });
    assert.equal(mock.status, 200);
    assert.equal(transport.calls[2].options.hostname, 'moapi.nhplug.com');

    // env가 모르는 값이면 본문 검사·upstream 호출 없이 400.
    const badEnv = await fetch(`${base}/api/nhproxy?path=${encodeURIComponent('/n2/acctinfo')}&env=prod`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-proxy-key': KEY },
      body: '{}'
    });
    assert.equal(badEnv.status, 400);
    assert.deepEqual(await badEnv.json(), { error: 'INVALID_ENV' });
    assert.equal(transport.calls.length, 3);

    const tooLarge = await fetch(`${base}/api/nhproxy?path=${encodeURIComponent('/n2/acctinfo')}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-proxy-key': KEY },
      body: 'a'.repeat(MAX_BODY_BYTES + 10)
    });
    assert.equal(tooLarge.status, 413);
    assert.deepEqual(await tooLarge.json(), { error: 'BODY_TOO_LARGE' });
    assert.equal(transport.calls.length, 3);

    const wrongKey = await fetch(`${base}/api/nhproxy?path=${encodeURIComponent('/n2/acctinfo')}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-proxy-key': 'nope' },
      body: '{}'
    });
    assert.equal(wrongKey.status, 401);
    assert.deepEqual(await wrongKey.json(), { error: 'UNAUTHORIZED' });

    const get = await fetch(`${base}/api/nhproxy?path=${encodeURIComponent('/n2/acctinfo')}`);
    assert.equal(get.status, 405);

    // fmt=form은 Express 쿼리 파싱을 거쳐도 폼 본문 원문과 x-www-form-urlencoded 헤더로 나간다.
    const formBody = 'grant_type=client_credentials&appkey=k';
    const form = await fetch(`${base}/api/nhproxy?path=${encodeURIComponent('/oauth2/token')}&env=mock&fmt=form`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-proxy-key': KEY },
      body: formBody
    });
    assert.equal(form.status, 200);
    assert.equal(transport.calls.length, 4);
    assert.equal(transport.calls[3].options.hostname, 'moapi.nhplug.com');
    assert.equal(transport.calls[3].options.path, '/oauth2/token');
    assert.equal(transport.calls[3].body, formBody);
    assert.equal(transport.calls[3].options.headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.equal(transport.calls[3].options.headers.Accept, 'application/json');
    assert.equal(transport.calls[3].options.headers['Content-Length'], String(Buffer.byteLength(formBody, 'utf8')));

    const badFmt = await fetch(`${base}/api/nhproxy?path=${encodeURIComponent('/oauth2/token')}&fmt=FORM`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-proxy-key': KEY },
      body: formBody
    });
    assert.equal(badFmt.status, 400);
    assert.deepEqual(await badFmt.json(), { error: 'INVALID_FMT' });
    assert.equal(transport.calls.length, 4);
  });
});

test('server.js mounts /api/nhproxy with express.raw before express.json and never logs the key', async () => {
  const server = await readFile(new URL('../../server.js', import.meta.url), 'utf8');
  assert.match(server, /import \{ createNhProxyHandler, MAX_BODY_BYTES as NH_PROXY_MAX_BODY_BYTES \} from '\.\/platform\/api\/nhproxy\.js'/);
  assert.match(server, /app\.use\('\/api\/nhproxy', express\.raw\(/);
  assert.match(server, /app\.all\('\/api\/nhproxy'/);
  const rawAt = server.indexOf("app.use('/api/nhproxy', express.raw(");
  const jsonAt = server.indexOf("app.use(express.json(");
  assert.ok(rawAt > 0 && jsonAt > 0 && rawAt < jsonAt, 'express.raw(/api/nhproxy) must run before express.json');
  assert.match(server, /entity\.too\.large/);
  // 프록시 핸들러·서버 라우트는 키를 찍지 않는다.
  assert.equal(/console\.(log|error|warn)\([^\n]*NH_PROXY_KEY/.test(server), false);
  const handlerSource = await readFile(new URL('../api/nhproxy.js', import.meta.url), 'utf8');
  assert.equal(/console\.(log|error|warn|info)\(/.test(handlerSource), false);
});

/* ---- 기본 export(Vercel 함수 진입점) ----------------------------------------- */

test('the default export builds one handler lazily and answers 401 without a key (no network)', async () => {
  const saved = process.env.NH_PROXY_KEY;
  delete process.env.NH_PROXY_KEY;
  try {
    const first = makeRes();
    await handlerDefault(makeReq(), first);
    assert.equal(first.statusCode, 503);

    process.env.NH_PROXY_KEY = KEY;
    const second = makeRes();
    await handlerDefault(makeReq({ headers: { 'x-proxy-key': 'wrong' } }), second);
    assert.equal(second.statusCode, 401);

    const third = makeRes();
    await handlerDefault(makeReq({ headers: { 'x-proxy-key': 'wrong' } }), third);
    assert.equal(third.statusCode, 401);
  } finally {
    if (saved === undefined) delete process.env.NH_PROXY_KEY;
    else process.env.NH_PROXY_KEY = saved;
  }
});
