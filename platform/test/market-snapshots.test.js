/* 외부 자료·환율·공개 피드 상태 — Supabase `market_snapshots`가
 * `GET /api/operator/market-snapshots`를 거쳐 `/cc` 04 채널·마케팅의
 * '외부 자료·환율·피드 상태' 블록에 닿는 범위를 고정한다.
 *
 * 핵심 약속은 다섯이다:
 *   1) 최근 7일을 snapshot_date desc로, 800ms 타임아웃으로 읽는다.
 *   2) `raw`(원본 요약 JSON)는 SELECT하지 않고, DB가 돌려줘도 응답에 싣지 않는다.
 *   3) env 없음·테이블 없음(마이그레이션 전)·타임아웃·잘못된 응답은 전부
 *      빈 목록과 이유 코드로 떨어진다(fail-safe, 던지지 않는다).
 *   4) 라우트는 ADMIN·MANAGER만 읽고(GUEST 403, 무인증 401), GET만 허용한다(그 외 405).
 *   5) 서비스 키는 요청 헤더에만 있고 응답에 실리지 않는다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';

import {
  MARKET_SNAPSHOTS_TABLE, MARKET_SNAPSHOTS_SELECT, MARKET_SNAPSHOTS_LIMIT,
  DEFAULT_MARKET_SNAPSHOTS_TIMEOUT_MS,
  createMarketSnapshotsReader, normalizeMarketRows, loadMarketSnapshotsView, emptyMarketSnapshotsView
} from '../lib/market-snapshots.mjs';
import { createOperatorRouter } from '../lib/operator/operator-router.mjs';
import { createOperatorApp } from '../lib/operator/serverless.mjs';
import { createFakeSupabase } from '../../test/helpers/fake-supabase.mjs';

const ENV = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'test-service-key' };
const NOW = Date.parse('2026-12-27T00:30:00.000Z');

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status: status,
    json: async () => {
      if (body instanceof Error) throw body;
      return body;
    }
  };
}

function readerWith(handler, env = ENV, extra = {}) {
  const calls = [];
  const reader = createMarketSnapshotsReader(Object.assign({
    env: env,
    fetchImpl: async (url, init) => {
      calls.push({ url: url, init: init });
      return handler(url, init);
    }
  }, extra));
  return { reader, calls };
}

const ROW_TODAY = {
  snapshot_date: '2026-12-27',
  collected_at: '2026-12-27T00:05:12+00:00',
  fx_cny_krw: 199.560966,
  fx_source: 'open.er-api.com',
  x_unique_posts: 33,
  x_queries: { '호텔 타월': 8, '호텔 타올': 9, '호텔타월': 9, '호텔 수건': 7 },
  feed_checked_at: '2026-12-26T23:32:06+00:00',
  feed_synced_at: '2026-12-25T09:25:13+00:00',
  feed_items_count: 3,
  feed_sold_out_count: 3,
  updated_at: '2026-12-27T00:10:00+00:00',
  // DB에는 있지만 SELECT·응답에 실리면 안 되는 열이다.
  raw: { secret_marker: 'raw-should-not-surface', x_summary: { posts: ['원문'] } }
};
const ROW_YESTERDAY = {
  snapshot_date: '2026-12-26',
  collected_at: '2026-12-26T00:05:10+00:00',
  fx_cny_krw: 199.84,
  fx_source: 'api.frankfurter.app',
  x_unique_posts: 40,
  x_queries: { '호텔 타월': 10 },
  feed_checked_at: null,
  feed_synced_at: null,
  feed_items_count: null,
  feed_sold_out_count: null,
  updated_at: null
};

/* ---- 상수 ------------------------------------------------------------------ */

test('market-snapshots constants: minimal select (no raw), 7 days, 800ms', () => {
  assert.equal(MARKET_SNAPSHOTS_TABLE, 'market_snapshots');
  assert.equal(MARKET_SNAPSHOTS_LIMIT, 7);
  assert.equal(DEFAULT_MARKET_SNAPSHOTS_TIMEOUT_MS, 800);
  const cols = MARKET_SNAPSHOTS_SELECT.split(',');
  for (const col of [
    'snapshot_date', 'collected_at', 'fx_cny_krw', 'fx_source', 'x_unique_posts', 'x_queries',
    'feed_checked_at', 'feed_synced_at', 'feed_items_count', 'feed_sold_out_count', 'updated_at'
  ]) {
    assert.ok(cols.includes(col), 'select includes ' + col);
  }
  assert.equal(cols.includes('raw'), false, 'raw is never selected');
});

/* ---- reader ---------------------------------------------------------------- */

test('market-snapshots reader: endpoint reads the newest 7 days with the service key and no filter', async () => {
  const { reader, calls } = readerWith(() => response(200, [ROW_TODAY, ROW_YESTERDAY]));
  assert.equal(reader.configured, true);
  const url = new URL(reader.endpoint);
  assert.equal(url.origin + url.pathname, 'https://example.supabase.co/rest/v1/' + MARKET_SNAPSHOTS_TABLE);
  assert.equal(url.searchParams.get('order'), 'snapshot_date.desc');
  assert.equal(url.searchParams.get('limit'), '7');
  assert.equal(url.searchParams.get('select'), MARKET_SNAPSHOTS_SELECT);
  // 어떤 eq. 필터도 붙이지 않는다(따옴표 문제 없음).
  assert.equal([...url.searchParams.keys()].some((key) => key !== 'select' && key !== 'order' && key !== 'limit'), false);

  const result = await reader.read();
  assert.equal(result.ok, true);
  assert.equal(result.rows.length, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.apikey, 'test-service-key');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-service-key');
  assert.equal(calls[0].init.redirect, 'error');
  assert.ok(calls[0].init.signal, 'timeout signal is attached');
});

test('market-snapshots reader: alternate env names are accepted and bad env is unconfigured', async () => {
  const alt = readerWith(() => response(200, []), {
    NEXT_PUBLIC_SUPABASE_URL: 'https://alt.supabase.co', SUPABASE_SERVICE_KEY: 'alt-key'
  });
  assert.equal(alt.reader.configured, true);
  assert.match(alt.reader.endpoint, /^https:\/\/alt\.supabase\.co\/rest\/v1\/market_snapshots\?/);
  const result = await alt.reader.read();
  assert.equal(result.ok, true);

  for (const env of [
    {},
    { SUPABASE_URL: 'https://example.supabase.co' },
    { SUPABASE_SECRET_KEY: 'k' },
    { SUPABASE_URL: 'http://example.supabase.co', SUPABASE_SECRET_KEY: 'k' },
    { SUPABASE_URL: 'not a url', SUPABASE_SECRET_KEY: 'k' }
  ]) {
    const { reader, calls } = readerWith(() => response(200, []), env);
    assert.equal(reader.configured, false, JSON.stringify(env));
    assert.equal(reader.endpoint, null);
    const answer = await reader.read();
    assert.equal(answer.ok, false);
    assert.equal(answer.code, 'MARKET_SNAPSHOTS_NOT_CONFIGURED');
    assert.equal(calls.length, 0, 'unconfigured reader must not touch the network');
  }
});

test('market-snapshots reader: timeout, network error, missing table and bad responses all return codes', async () => {
  const timeout = readerWith(() => { const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; });
  const aborted = readerWith(() => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; });
  const offline = readerWith(() => { throw new Error('boom'); });

  for (const { reader } of [timeout, aborted]) {
    const answer = await reader.read();
    assert.equal(answer.ok, false);
    assert.equal(answer.code, 'MARKET_SNAPSHOTS_TIMEOUT');
    assert.deepEqual(answer.rows, []);
  }
  const down = await offline.reader.read();
  assert.equal(down.code, 'MARKET_SNAPSHOTS_UNAVAILABLE');
  assert.deepEqual(down.rows, []);

  const notFound = await readerWith(() => response(404, { code: 'PGRST205', message: "Could not find the table 'public.market_snapshots' in the schema cache" })).reader.read();
  assert.equal(notFound.code, 'MARKET_SNAPSHOTS_TABLE_MISSING');
  assert.equal(notFound.status, 404);

  const cacheMissing = await readerWith(() => response(400, { code: 'PGRST205', message: 'schema cache miss' })).reader.read();
  assert.equal(cacheMissing.code, 'MARKET_SNAPSHOTS_TABLE_MISSING');

  const schemaText = await readerWith(() => response(400, { message: 'relation is not in the schema cache' })).reader.read();
  assert.equal(schemaText.code, 'MARKET_SNAPSHOTS_TABLE_MISSING');

  const serverError = await readerWith(() => response(500, { message: 'oops' })).reader.read();
  assert.equal(serverError.code, 'MARKET_SNAPSHOTS_UNAVAILABLE');
  assert.equal(serverError.status, 500);

  const badJsonBody = await readerWith(() => response(500, new Error('not json'))).reader.read();
  assert.equal(badJsonBody.code, 'MARKET_SNAPSHOTS_UNAVAILABLE');

  const missingResponse = await readerWith(() => null).reader.read();
  assert.equal(missingResponse.code, 'MARKET_SNAPSHOTS_UNAVAILABLE');

  const brokenJson = await readerWith(() => response(200, new Error('broken'))).reader.read();
  assert.equal(brokenJson.code, 'MARKET_SNAPSHOTS_INVALID');

  const notArray = await readerWith(() => response(200, { rows: [] })).reader.read();
  assert.equal(notArray.code, 'MARKET_SNAPSHOTS_INVALID');
});

test('market-snapshots reader: a custom timeoutMs is honoured and AbortSignal absence still works', async () => {
  const original = AbortSignal.timeout;
  try {
    AbortSignal.timeout = undefined;
    const { reader, calls } = readerWith(() => response(200, []), ENV, { timeoutMs: 50 });
    const answer = await reader.read();
    assert.equal(answer.ok, true);
    assert.equal(calls[0].init.signal, undefined);
  } finally {
    AbortSignal.timeout = original;
  }
  const zeroTimeout = readerWith(() => response(200, []), ENV, { timeoutMs: 0 });
  assert.ok(zeroTimeout.reader.endpoint);
  assert.equal((await zeroTimeout.reader.read()).ok, true);
});

/* ---- normalizeMarketRows --------------------------------------------------- */

test('normalizeMarketRows maps the newest rows into nested fx/x/feed views', () => {
  const rows = normalizeMarketRows([ROW_TODAY, ROW_YESTERDAY]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    date: '2026-12-27',
    collected_at: '2026-12-27T00:05:12.000Z',
    fx: { cny_krw: 199.560966, source: 'open.er-api.com' },
    x: {
      unique_posts: 33,
      queries: { '호텔 타월': 8, '호텔 타올': 9, '호텔타월': 9, '호텔 수건': 7 }
    },
    feed: {
      checked_at: '2026-12-26T23:32:06.000Z',
      synced_at: '2026-12-25T09:25:13.000Z',
      items_count: 3,
      sold_out_count: 3
    },
    updated_at: '2026-12-27T00:10:00.000Z'
  });
  assert.deepEqual(rows[1], {
    date: '2026-12-26',
    collected_at: '2026-12-26T00:05:10.000Z',
    fx: { cny_krw: 199.84, source: 'api.frankfurter.app' },
    x: { unique_posts: 40, queries: { '호텔 타월': 10 } },
    feed: { checked_at: null, synced_at: null, items_count: null, sold_out_count: null },
    updated_at: null
  });
  // raw는 절대 실리지 않는다.
  assert.equal(JSON.stringify(rows).includes('raw-should-not-surface'), false);
  assert.equal(JSON.stringify(rows).includes('원문'), false);
});

test('normalizeMarketRows skips malformed rows and never turns bad values into zeros', () => {
  const rows = normalizeMarketRows([
    null, 'row', [], {},
    { snapshot_date: '2026-12-27' },
    { snapshot_date: '2026-13-40', collected_at: '2026-12-27T00:00:00Z' },
    { snapshot_date: '2026-02-31', collected_at: '2026-12-27T00:00:00Z' },
    { snapshot_date: '2026-12-27T00:00:00Z', collected_at: '2026-12-27T00:00:00Z' },
    { snapshot_date: '2026-12-25', collected_at: 'not-a-date' },
    {
      snapshot_date: '2026-12-24', collected_at: '2026-12-24T00:00:00Z',
      fx_cny_krw: 0, fx_source: '   ', x_unique_posts: -1,
      x_queries: ['not', 'an', 'object'],
      feed_checked_at: 'garbage', feed_synced_at: 12345, feed_items_count: 'abc', feed_sold_out_count: 1.5
    },
    {
      snapshot_date: '2026-12-23', collected_at: '2026-12-23T00:00:00Z',
      fx_cny_krw: '199.5', fx_source: 'x'.repeat(120), x_unique_posts: '12',
      x_queries: { '호텔 타월': '8', '음수': -1, '소수': 1.5, '문자': 'many', '': 3, '  공백  ': 2, ['아주긴검색어'.repeat(20)]: 4 },
      feed_items_count: '3', feed_sold_out_count: 0
    }
  ]);
  assert.equal(rows.length, 2);
  // 잘못된 값은 null/빈 객체로 — 0으로 바꾸지 않는다.
  const bad = rows[0];
  assert.equal(bad.date, '2026-12-24');
  assert.equal(bad.fx.cny_krw, null);
  assert.equal(bad.fx.source, null);
  assert.equal(bad.x.unique_posts, null);
  assert.deepEqual(bad.x.queries, {});
  assert.equal(bad.feed.checked_at, null);
  assert.equal(bad.feed.synced_at, null);
  assert.equal(bad.feed.items_count, null);
  assert.equal(bad.feed.sold_out_count, null);
  assert.equal(bad.updated_at, null);

  // 숫자 문자열·실제 0은 살린다. 120자 출처는 80자로 자른다.
  const ok = rows[1];
  assert.equal(ok.date, '2026-12-23');
  assert.equal(ok.fx.cny_krw, 199.5);
  assert.equal(ok.fx.source.length, 80);
  assert.equal(ok.x.unique_posts, 12);
  assert.equal(Object.keys(ok.x.queries).length, 3);
  assert.equal(ok.x.queries['호텔 타월'], 8);
  assert.equal(ok.x.queries['공백'], 2);
  assert.equal(ok.x.queries['아주긴검색어'.repeat(20).slice(0, 60)], 4, 'long query names are cut to 60 chars');
  assert.equal(ok.feed.items_count, 3);
  assert.equal(ok.feed.sold_out_count, 0, 'a real zero is kept');
});

test('normalizeMarketRows caps x_queries at 20 keys, rejects absurd numbers, and stops at 7 rows', () => {
  const queries = {};
  for (let i = 0; i < 25; i += 1) queries['q' + String(i).padStart(2, '0')] = i;
  const many = normalizeMarketRows([{
    snapshot_date: '2026-12-27', collected_at: '2026-12-27T00:00:00Z',
    fx_cny_krw: 100000, x_unique_posts: 1000001,
    x_queries: queries, feed_items_count: 100001, feed_sold_out_count: -3
  }])[0];
  assert.equal(Object.keys(many.x.queries).length, 20);
  assert.deepEqual(Object.keys(many.x.queries), Array.from({ length: 20 }, (_, i) => 'q' + String(i).padStart(2, '0')));
  assert.equal(many.fx.cny_krw, null, 'absurd rate rejected');
  assert.equal(many.x.unique_posts, null, 'absurd count rejected');
  assert.equal(many.feed.items_count, null);
  assert.equal(many.feed.sold_out_count, null);

  const nine = Array.from({ length: 9 }, (_, i) => ({
    snapshot_date: '2026-12-' + String(20 + i).padStart(2, '0'),
    collected_at: '2026-12-20T00:00:00Z'
  }));
  const capped = normalizeMarketRows(nine);
  assert.equal(capped.length, 7);
  assert.equal(capped[0].date, '2026-12-20');
  assert.equal(capped[6].date, '2026-12-26');

  assert.deepEqual(normalizeMarketRows(null), []);
  assert.deepEqual(normalizeMarketRows({ rows: [] }), []);
});

/* ---- loadMarketSnapshotsView / emptyMarketSnapshotsView -------------------- */

test('loadMarketSnapshotsView answers the newest rows with source, checked_at and count', async () => {
  const configured = await loadMarketSnapshotsView({
    env: ENV, now: () => NOW,
    fetchImpl: async () => response(200, [ROW_TODAY, ROW_YESTERDAY])
  });
  assert.equal(configured.ok, true);
  assert.equal(configured.source, 'market_snapshots');
  assert.equal(configured.reason, null);
  assert.equal(configured.checked_at, '2026-12-27T00:30:00.000Z');
  assert.equal(configured.count, 2);
  assert.equal(configured.items.length, 2);
  assert.equal(configured.items[0].date, '2026-12-27');
  assert.equal(JSON.stringify(configured).includes('test-service-key'), false, 'service key never reaches the payload');
  assert.equal(JSON.stringify(configured).includes('raw-should-not-surface'), false);

  const empty = await loadMarketSnapshotsView({
    env: ENV, now: () => NOW, fetchImpl: async () => response(200, [])
  });
  assert.equal(empty.ok, true);
  assert.equal(empty.source, 'market_snapshots');
  assert.equal(empty.reason, 'MARKET_SNAPSHOTS_EMPTY');
  assert.equal(empty.count, 0);
  assert.deepEqual(empty.items, []);

  // 행은 왔지만 전부 못 쓰는 모양이면 빈 목록 + EMPTY다.
  const unusableRows = await loadMarketSnapshotsView({
    env: ENV, now: () => NOW, fetchImpl: async () => response(200, [{ snapshot_date: 'nope' }])
  });
  assert.equal(unusableRows.reason, 'MARKET_SNAPSHOTS_EMPTY');

  // now를 주지 않으면 실제 시계를 쓴다.
  const defaultClock = await loadMarketSnapshotsView({ env: {}, fetchImpl: async () => response(200, []) });
  assert.match(defaultClock.checked_at, /^\d{4}-\d{2}-\d{2}T/);
});

test('loadMarketSnapshotsView: every failure becomes an empty list with a reason code, never a throw', async () => {
  const missingTable = await loadMarketSnapshotsView({
    env: ENV, now: () => NOW,
    fetchImpl: async () => response(404, { code: 'PGRST205', message: 'schema cache' })
  });
  assert.equal(missingTable.source, 'unavailable');
  assert.equal(missingTable.reason, 'MARKET_SNAPSHOTS_TABLE_MISSING');
  assert.deepEqual(missingTable.items, []);
  assert.equal(missingTable.count, 0);

  const timedOut = await loadMarketSnapshotsView({
    env: ENV, now: () => NOW,
    fetchImpl: async () => { const e = new Error('slow'); e.name = 'TimeoutError'; throw e; }
  });
  assert.equal(timedOut.reason, 'MARKET_SNAPSHOTS_TIMEOUT');

  const noEnv = await loadMarketSnapshotsView({ env: {}, now: () => NOW });
  assert.equal(noEnv.reason, 'MARKET_SNAPSHOTS_NOT_CONFIGURED');

  const throwingEnv = new Proxy({}, { get() { throw new Error('env blew up'); } });
  const brokenEnv = await loadMarketSnapshotsView({ env: throwingEnv, now: () => NOW });
  assert.equal(brokenEnv.source, 'unavailable');
  assert.equal(brokenEnv.reason, 'MARKET_SNAPSHOTS_UNAVAILABLE');

  const invalid = await loadMarketSnapshotsView({
    env: ENV, now: () => NOW, fetchImpl: async () => response(200, { nope: true })
  });
  assert.equal(invalid.reason, 'MARKET_SNAPSHOTS_INVALID');
});

test('emptyMarketSnapshotsView defaults to NOT_CONFIGURED and accepts a reason and clock', () => {
  const fallback = emptyMarketSnapshotsView();
  assert.equal(fallback.ok, true);
  assert.equal(fallback.source, 'unavailable');
  assert.equal(fallback.reason, 'MARKET_SNAPSHOTS_NOT_CONFIGURED');
  assert.deepEqual(fallback.items, []);
  assert.equal(fallback.count, 0);
  assert.match(fallback.checked_at, /^\d{4}-\d{2}-\d{2}T/);

  const given = emptyMarketSnapshotsView('MARKET_SNAPSHOTS_TABLE_MISSING', NOW);
  assert.equal(given.reason, 'MARKET_SNAPSHOTS_TABLE_MISSING');
  assert.equal(given.checked_at, '2026-12-27T00:30:00.000Z');
});

/* ---- 라우트: GET /api/operator/market-snapshots ----------------------------- */

const ORIGIN = 'https://admin.example';
const USERS = {
  'admin@korual.test': { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true },
  'manager@korual.test': { id: 'u-manager', email: 'manager@korual.test', display_name: '매니저', role: 'MANAGER', active: true },
  'guest@korual.test': { id: 'u-guest', email: 'guest@korual.test', display_name: '게스트', role: 'GUEST', active: true }
};
const PASSWORDS = { 'admin@korual.test': 'admin-pass', 'manager@korual.test': 'manager-pass', 'guest@korual.test': 'guest-pass' };
const allowHit = async () => ({ allowed: true, remaining: 10, retryAfterSeconds: 0, limit: 100, windowMs: 60000 });

async function startApp(options = {}) {
  const db = createFakeSupabase({ seed: {} });
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: ORIGIN };
  const nowMs = NOW;
  const logs = [];
  const log = { error: (...args) => logs.push(args.map(String).join(' ')), warn: (...args) => logs.push(args.map(String).join(' ')), info() {} };
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());
  app.use('/operator/api', createOperatorRouter({
    db: db,
    env: env,
    now: () => nowMs,
    limits: { ip: { windowMs: 60000, max: 10_000 }, operator: { windowMs: 60000, max: 1_000 } },
    limiters: { ip: { hit: allowHit }, operator: { hit: allowHit }, session: { hit: allowHit }, account: { hit: allowHit }, sync: { hit: allowHit } },
    authenticate: async ({ username, password }) => {
      const user = USERS[String(username).toLowerCase()];
      if (!user || PASSWORDS[user.email] !== password) return { ok: false, status: 401, code: 'INVALID_CREDENTIALS' };
      return { ok: true, profile: user };
    },
    getProfileById: async (id) => Object.values(USERS).find((user) => user.id === id) || null,
    loadMarketSnapshots: options.loadMarketSnapshots,
    log: log
  }));
  const server = await new Promise((resolve) => { const listener = app.listen(0, () => resolve(listener)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    logs,
    async request(path, { method = 'GET', cookie, headers: extraHeaders, body } = {}) {
      const headers = Object.assign({ 'x-korual-operator': '1', origin: ORIGIN }, extraHeaders || {});
      if (cookie) headers.cookie = cookie;
      const res = await fetch(base + path, { method: method, headers: headers, body: body });
      const text = await res.text();
      let parsed;
      try { parsed = JSON.parse(text); } catch (error) { parsed = text; }
      return { status: res.status, body: parsed, text: text, allow: res.headers.get('allow') };
    },
    async login(email) {
      const res = await fetch(base + '/operator/api/session', {
        method: 'POST',
        headers: { 'x-korual-operator': '1', origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ username: email, password: PASSWORDS[email] })
      });
      const jar = {};
      for (const header of res.headers.getSetCookie()) {
        const [pair] = header.split(';');
        const [name, value] = pair.split('=');
        jar[name] = value;
      }
      return {
        status: res.status,
        cookie: Object.entries(jar).map(([name, value]) => name + '=' + value).join('; '),
        csrf: jar['korual_csrf_dev'] || ''
      };
    },
    close() { return new Promise((resolve) => server.close(resolve)); }
  };
}

function samplePayload() {
  return {
    ok: true, source: 'market_snapshots', reason: null, checked_at: '2026-12-27T00:30:00.000Z', count: 1,
    items: [{
      date: '2026-12-27', collected_at: '2026-12-27T00:05:12.000Z',
      fx: { cny_krw: 199.560966, source: 'open.er-api.com' },
      x: { unique_posts: 33, queries: { '호텔 타월': 8 } },
      feed: { checked_at: '2026-12-26T23:32:06.000Z', synced_at: '2026-12-25T09:25:13.000Z', items_count: 3, sold_out_count: 3 },
      updated_at: '2026-12-27T00:10:00.000Z'
    }]
  };
}

test('GET /operator/api/market-snapshots: anonymous 401, GUEST 403, ADMIN·MANAGER 200 with the injected payload', async (t) => {
  const payload = samplePayload();
  const custom = await startApp({ loadMarketSnapshots: async () => payload });
  t.after(() => custom.close());

  const anonymous = await custom.request('/operator/api/market-snapshots');
  assert.equal(anonymous.status, 401);

  const guest = await custom.login('guest@korual.test');
  assert.equal(guest.status, 200);
  const denied = await custom.request('/operator/api/market-snapshots', { cookie: guest.cookie });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, 'ROLE_FORBIDDEN');
  assert.equal(denied.text.includes('199.560966'), false, 'GUEST gets no market rows');

  const admin = await custom.login('admin@korual.test');
  const live = await custom.request('/operator/api/market-snapshots', { cookie: admin.cookie });
  assert.equal(live.status, 200);
  assert.equal(live.body.ok, true);
  assert.equal(live.body.source, 'market_snapshots');
  assert.equal(live.body.count, 1);
  assert.equal(live.body.items[0].fx.cny_krw, 199.560966);
  assert.equal(live.body.items[0].x.unique_posts, 33);
  assert.equal(live.body.items[0].feed.sold_out_count, 3);

  const manager = await custom.login('manager@korual.test');
  const managerRead = await custom.request('/operator/api/market-snapshots', { cookie: manager.cookie });
  assert.equal(managerRead.status, 200);
  assert.equal(managerRead.body.items.length, 1);
});

test('GET /operator/api/market-snapshots: wired to loadMarketSnapshotsView and never leaks the service key or raw', async (t) => {
  const custom = await startApp({
    loadMarketSnapshots: () => loadMarketSnapshotsView({
      env: ENV, now: () => NOW,
      fetchImpl: async () => response(200, [ROW_TODAY])
    })
  });
  t.after(() => custom.close());
  const admin = await custom.login('admin@korual.test');
  const res = await custom.request('/operator/api/market-snapshots', { cookie: admin.cookie });
  assert.equal(res.status, 200);
  assert.equal(res.body.source, 'market_snapshots');
  assert.equal(res.body.count, 1);
  assert.equal(res.body.items[0].date, '2026-12-27');
  assert.equal(res.body.items[0].feed.checked_at, '2026-12-26T23:32:06.000Z');
  assert.equal(res.text.includes('test-service-key'), false);
  assert.equal(res.text.includes('raw-should-not-surface'), false);
});

test('GET /operator/api/market-snapshots: failing loader, failed payload and missing loader all answer an empty list (fail-safe)', async (t) => {
  const broken = await startApp({ loadMarketSnapshots: async () => { throw new Error('market loader blew up'); } });
  t.after(() => broken.close());
  const admin = await broken.login('admin@korual.test');
  const fallback = await broken.request('/operator/api/market-snapshots', { cookie: admin.cookie });
  assert.equal(fallback.status, 200);
  assert.equal(fallback.body.ok, true);
  assert.equal(fallback.body.source, 'unavailable');
  assert.equal(fallback.body.reason, 'MARKET_SNAPSHOTS_UNAVAILABLE');
  assert.deepEqual(fallback.body.items, []);
  assert.ok(broken.logs.some((line) => /market snapshots loader failed/.test(line)));

  const reasonOnly = await startApp({ loadMarketSnapshots: async () => ({ ok: false, reason: 'MARKET_SNAPSHOTS_TIMEOUT' }) });
  t.after(() => reasonOnly.close());
  const admin2 = await reasonOnly.login('admin@korual.test');
  const timed = await reasonOnly.request('/operator/api/market-snapshots', { cookie: admin2.cookie });
  assert.equal(timed.body.reason, 'MARKET_SNAPSHOTS_TIMEOUT');

  const bareFail = await startApp({ loadMarketSnapshots: async () => ({ ok: false }) });
  t.after(() => bareFail.close());
  const admin3 = await bareFail.login('admin@korual.test');
  const generic = await bareFail.request('/operator/api/market-snapshots', { cookie: admin3.cookie });
  assert.equal(generic.body.reason, 'MARKET_SNAPSHOTS_UNAVAILABLE');

  const nullLoader = await startApp({ loadMarketSnapshots: async () => null });
  t.after(() => nullLoader.close());
  const admin4 = await nullLoader.login('admin@korual.test');
  const nulled = await nullLoader.request('/operator/api/market-snapshots', { cookie: admin4.cookie });
  assert.equal(nulled.body.reason, 'MARKET_SNAPSHOTS_UNAVAILABLE');

  // 로더 자체가 없으면(테스트 기본값 등) 역시 빈 목록.
  const bare = await startApp();
  t.after(() => bare.close());
  const admin5 = await bare.login('admin@korual.test');
  const unset = await bare.request('/operator/api/market-snapshots', { cookie: admin5.cookie });
  assert.equal(unset.status, 200);
  assert.equal(unset.body.ok, true);
  assert.equal(unset.body.source, 'unavailable');
  assert.equal(unset.body.reason, 'MARKET_SNAPSHOTS_NOT_CONFIGURED');
  assert.deepEqual(unset.body.items, []);
});

test('market-snapshots route is GET-only: POST, PUT, PATCH and DELETE answer 405 METHOD_NOT_ALLOWED', async (t) => {
  let loaderCalls = 0;
  const custom = await startApp({ loadMarketSnapshots: async () => { loaderCalls += 1; return samplePayload(); } });
  t.after(() => custom.close());
  const admin = await custom.login('admin@korual.test');

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = await custom.request('/operator/api/market-snapshots', {
      method: method,
      cookie: admin.cookie,
      headers: { 'content-type': 'application/json', 'x-korual-csrf': admin.csrf },
      body: method === 'DELETE' ? undefined : '{}'
    });
    assert.equal(res.status, 405, method + ' must be 405');
    assert.equal(res.body.ok, false);
    assert.equal(res.body.error, 'METHOD_NOT_ALLOWED');
    assert.deepEqual(res.body.allow, ['GET']);
    assert.equal(res.allow, 'GET');
  }
  assert.equal(loaderCalls, 0, 'writes never reach the loader');

  // 비인증 쓰기는 인증 파이프라인이 먼저 막는다(401) — 405보다 앞이다.
  const anonymous = await custom.request('/operator/api/market-snapshots', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  });
  assert.equal(anonymous.status, 401);

  // GET은 그대로 동작한다.
  const read = await custom.request('/operator/api/market-snapshots', { cookie: admin.cookie });
  assert.equal(read.status, 200);
  assert.equal(loaderCalls, 1);
});

test('serverless adapter wires /api/operator/market-snapshots to loadMarketSnapshotsView with the deployment env', async (t) => {
  const profile = { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true };
  const service = {
    configured: true,
    missing: [],
    db: createFakeSupabase({ seed: {} }),
    authenticate: async () => ({ ok: true, profile }),
    getProfileById: async (id) => (id === profile.id ? profile : null)
  };
  // Supabase 환경변수가 없는 배포: 로더가 loadMarketSnapshotsView로 이어져 빈 목록과 이유 코드를 낸다(네트워크 없음).
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: ORIGIN };
  const { app } = createOperatorApp({ service: service, env: env });
  const server = await new Promise((resolve) => { const listener = app.listen(0, () => resolve(listener)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(base + '/operator/api/session', {
    method: 'POST',
    headers: { 'x-korual-operator': '1', origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin@korual.test', password: 'admin-pass' })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().map((header) => header.split(';')[0]).join('; ');
  const res = await fetch(base + '/api/operator/market-snapshots', {
    headers: { 'x-korual-operator': '1', origin: ORIGIN, cookie: cookie }
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.source, 'unavailable');
  assert.equal(body.reason, 'MARKET_SNAPSHOTS_NOT_CONFIGURED');
  assert.deepEqual(body.items, []);

  // serverless 앱에서도 GET 외 메서드는 405다.
  const write = await fetch(base + '/api/operator/market-snapshots', {
    method: 'POST',
    headers: { 'x-korual-operator': '1', origin: ORIGIN, cookie: cookie, 'content-type': 'application/json' },
    body: '{}'
  });
  // CSRF 헤더가 없으면 파이프라인이 먼저 403으로 막는다 — 405는 CSRF를 통과한 쓰기에만.
  assert.equal(write.status, 403);
  assert.equal((await write.json()).error, 'CSRF_INVALID');
});
