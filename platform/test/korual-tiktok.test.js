import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  buildTikTokAuthorizeUrl,
  exchangeTikTokCode,
  fetchTikTokUser,
  publishTikTokVideo,
  createTikTokHandler
} from '../lib/korual-tiktok.mjs';
import { createQuoteHandler } from '../api/quote.js';

const ENV = { TIKTOK_CLIENT_KEY: 'ck_test', TIKTOK_CLIENT_SECRET: 'cs_test', TIKTOK_REDIRECT_URI: 'https://example.com/api/tiktok/callback' };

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
function fakeReq({ method = 'GET', body, headers = {}, query = {} } = {}) {
  return { method, body, query, headers: Object.assign({ 'content-type': 'application/json' }, headers) };
}
function jsonResponse(status, data) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

test('tiktok: authorize URL contains client key, redirect and scopes', () => {
  const result = buildTikTokAuthorizeUrl(ENV, { state: 'abc' });
  assert.equal(result.ok, true);
  const url = new URL(result.url);
  assert.equal(url.hostname, 'www.tiktok.com');
  assert.equal(url.searchParams.get('client_key'), 'ck_test');
  assert.equal(url.searchParams.get('redirect_uri'), ENV.TIKTOK_REDIRECT_URI);
  assert.match(url.searchParams.get('scope'), /video\.publish/);
  assert.equal(url.searchParams.get('state'), 'abc');
});

test('tiktok: authorization code exchange normalizes tokens and never returns them from handler', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    if (url.includes('/oauth/token')) return jsonResponse(200, { access_token: 'at', refresh_token: 'rt', expires_in: 3600, open_id: 'oid', scope: 'user.info.basic,video.publish' });
    return jsonResponse(200, { data: { user: { open_id: 'oid', username: 'korual.shop', display_name: 'KORUAL' } } });
  };
  const token = await exchangeTikTokCode(ENV, 'code123', fetchImpl);
  assert.equal(token.ok, true);
  assert.equal(token.accessToken, 'at');
  calls.length = 0;
  const handler = createTikTokHandler({ env: ENV, fetchImpl });
  const res = fakeRes();
  await handler.handle(fakeReq({ query: { code: 'code123' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.account.username, 'korual.shop');
  assert.equal(res.body.access_token, undefined);
  assert.equal(res.body.refresh_token, undefined);
  assert.equal(calls.length, 2);
});

test('tiktok: missing configuration answers 503', async () => {
  const built = buildTikTokAuthorizeUrl({});
  assert.equal(built.ok, false);
  assert.equal(built.error, 'TIKTOK_NOT_CONFIGURED');
  const res = fakeRes();
  await createTikTokHandler({ env: {}, fetchImpl: async () => jsonResponse(500, {}) }).handle(fakeReq({ query: { action: 'authorize' } }), res);
  assert.equal(res.statusCode, 503);
});

test('tiktok: publish validates https video URL and returns publish id', async () => {
  const bad = await publishTikTokVideo(ENV, 'at', { video_url: 'http://insecure' }, async () => jsonResponse(200, {}));
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'INVALID_VIDEO_URL');
  const ok = await publishTikTokVideo(ENV, 'at', { video_url: 'https://example.com/demo.mp4', title: 'KORUAL' }, async () => jsonResponse(200, { data: { publish_id: 'pid', upload_url: null } }));
  assert.equal(ok.ok, true);
  assert.equal(ok.publishId, 'pid');
});

test('tiktok: /api/tiktok/callback rewrites route through quote handler', async () => {
  const vercel = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const rewrites = vercel.rewrites.map((r) => r.source);
  assert.ok(rewrites.includes('/api/tiktok/callback'));
  assert.ok(rewrites.includes('/api/tiktok/publish'));
  const quote = createQuoteHandler({ env: ENV, fetchImpl: async () => jsonResponse(200, { data: { publish_id: 'pid' } }) });
  const res = fakeRes();
  await quote.handle(fakeReq({ method: 'GET', query: { mode: 'tiktok', action: 'status' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.service, 'korual-tiktok');
  assert.equal(res.body.configured, true);
});
