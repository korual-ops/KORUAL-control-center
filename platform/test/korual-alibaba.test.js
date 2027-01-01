import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  signAlibabaRequest,
  buildAlibabaAuthorizeUrl,
  exchangeAlibabaCode,
  refreshAlibabaToken,
  createAlibabaHandler
} from '../lib/korual-alibaba.mjs';
import { createQuoteHandler } from '../api/quote.js';

const ENV = {
  ALIBABA_APP_KEY: '12345678',
  ALIBABA_APP_SECRET: 'helloworld',
  ALIBABA_REDIRECT_URI: 'https://example.com/api/alibaba/callback'
};

function fakeRes() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    end() { return this; }
  };
}
function fakeReq({ method = 'GET', headers = {}, query = {} } = {}) {
  return { method, query, headers: Object.assign({ 'content-type': 'application/json' }, headers) };
}
function jsonResponse(status, data) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

test('alibaba: signature matches the official doc example (docId=61)', () => {
  const params = {
    app_key: '12345678',
    code: '3_500102_JxZ05Ux3cnnSSUm6dCxYg6Q26',
    sign_method: 'sha256',
    simplify: 'true',
    timestamp: '1517820392000'
  };
  const sign = signAlibabaRequest('/auth/token/create', params, 'helloworld');
  assert.equal(sign, '0B409A354C6FB222EE2C8095002ACDB2D30566151D1A2361AEE7D2627B9BCBEA');
});

test('alibaba: authorize URL carries client_id and redirect_uri', () => {
  const result = buildAlibabaAuthorizeUrl(ENV);
  assert.equal(result.ok, true);
  const url = new URL(result.url);
  assert.equal(url.origin + url.pathname, 'https://openapi-auth.alibaba.com/oauth/authorize');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('client_id'), '12345678');
  assert.equal(url.searchParams.get('redirect_uri'), ENV.ALIBABA_REDIRECT_URI);
  const missing = buildAlibabaAuthorizeUrl({});
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'ALIBABA_NOT_CONFIGURED');
});

test('alibaba: code exchange signs the request and handler never echoes tokens', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return jsonResponse(200, {
      code: '0',
      access_token: 'at_secret',
      refresh_token: 'rt_secret',
      expires_in: 3600,
      refresh_expires_in: 7200,
      buyer_id: '200042362',
      user_id: '200042362',
      user_nick: 'korual',
      account: 'korual@naver.com'
    });
  };
  const token = await exchangeAlibabaCode(ENV, 'code123', fetchImpl);
  assert.equal(token.ok, true);
  assert.equal(token.accessToken, 'at_secret');
  assert.equal(token.buyerId, '200042362');
  const called = new URL(calls[0]);
  assert.equal(called.origin + called.pathname, 'https://openapi-api.alibaba.com/rest/auth/token/create');
  assert.equal(called.searchParams.get('app_key'), '12345678');
  assert.equal(called.searchParams.get('sign_method'), 'sha256');
  assert.equal(called.searchParams.get('code'), 'code123');
  assert.match(called.searchParams.get('sign'), /^[0-9A-F]{64}$/);

  const handler = createAlibabaHandler({ env: ENV, fetchImpl });
  const res = fakeRes();
  await handler.handle(fakeReq({ query: { code: 'code123' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.account.user_nick, 'korual');
  assert.equal(res.body.access_token, undefined);
  assert.equal(res.body.refresh_token, undefined);
  assert.equal(JSON.stringify(res.body).includes('at_secret'), false);
});

test('alibaba: missing configuration answers 503 and refresh uses refresh_token param', async () => {
  const res = fakeRes();
  await createAlibabaHandler({ env: {}, fetchImpl: async () => jsonResponse(500, {}) })
    .handle(fakeReq({ query: { action: 'authorize' } }), res);
  assert.equal(res.statusCode, 503);

  let seen = '';
  const refreshed = await refreshAlibabaToken(ENV, 'rt_1', async (url) => {
    seen = url;
    return jsonResponse(200, { code: '0', access_token: 'at2', refresh_token: 'rt2', expires_in: 3600, refresh_expires_in: 7200 });
  });
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.accessToken, 'at2');
  assert.equal(new URL(seen).pathname, '/rest/auth/token/refresh');
  assert.equal(new URL(seen).searchParams.get('refresh_token'), 'rt_1');
});

test('alibaba: /api/alibaba/callback rewrites route through quote handler', async () => {
  const vercel = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const rewrites = vercel.rewrites.map((r) => r.source);
  assert.ok(rewrites.includes('/api/alibaba/callback'));
  const quote = createQuoteHandler({ env: ENV, fetchImpl: async () => jsonResponse(200, {}) });
  const res = fakeRes();
  await quote.handle(fakeReq({ method: 'GET', query: { mode: 'alibaba', action: 'status' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.service, 'korual-alibaba');
  assert.equal(res.body.configured, true);
});
