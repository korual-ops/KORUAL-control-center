/* 운영자 활동 로그 — Supabase `operator_audit_log`가 `/api/operator/audit-log`를
 * 거쳐 `/cc` 06 시스템·보안의 '활동 로그'에 닿는 범위를 고정한다.
 *
 * 핵심 약속은 넷이다:
 *   1) 최근 20건만, 최신순(occurred_at desc, id desc)으로 읽는다.
 *   2) actor_user_id·session_hash·ip·user_agent·request_id·payload_hash는
 *      SELECT하지 않고, DB가 돌려줘도 응답에 싣지 않는다.
 *   3) env 없음·테이블 없음·타임아웃·잘못된 응답은 전부 빈 목록과 이유 코드로
 *      떨어진다(fail-safe, 던지지 않는다).
 *   4) 라우트는 ADMIN·MANAGER만 읽고(GUEST 403, 무인증 401), 서비스 키는 응답에 없다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';

import {
  AUDIT_LOG_TABLE, AUDIT_LOG_SELECT, AUDIT_LOG_LIMIT, DEFAULT_AUDIT_LOG_TIMEOUT_MS,
  AUDIT_LOG_OUTCOMES, createAuditLogReader, normalizeAuditRows, loadAuditLogView, emptyAuditLogView
} from '../lib/audit-log.mjs';
import { createOperatorRouter } from '../lib/operator/operator-router.mjs';
import { createOperatorApp } from '../lib/operator/serverless.mjs';
import { createFakeSupabase } from '../../test/helpers/fake-supabase.mjs';

const ENV = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'test-service-key' };
const NOW = Date.parse('2026-12-26T06:30:00.000Z');
const SENSITIVE_COLUMNS = ['actor_user_id', 'session_hash', 'ip', 'user_agent', 'request_id', 'payload_hash'];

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
  const reader = createAuditLogReader(Object.assign({
    env: env,
    fetchImpl: async (url, init) => {
      calls.push({ url: url, init: init });
      return handler(url, init);
    }
  }, extra));
  return { reader, calls };
}

const ROW_ALLOWED = {
  id: 101, occurred_at: '2026-12-26T15:10:00+09:00', actor_role: 'admin', action: 'updateB2BQuote',
  entity: 'b2b_quote_requests', record_id: 'BQ-20261211-AAAAAA', outcome: 'allowed', status_code: 200,
  changed_keys: ['status', 'memo'], latency_ms: 42, upstream_status: 200,
  // 아래는 DB에 있지만 절대 응답에 실리면 안 되는 열이다.
  actor_user_id: 'u-admin-secret', session_hash: 'session-hash-secret', ip: '203.0.113.77',
  user_agent: 'SecretAgent/1.0', request_id: 'req-secret-123', payload_hash: 'payload-hash-secret'
};
const ROW_DENIED = {
  id: 100, occurred_at: '2026-12-26T15:05:00+09:00', actor_role: 'GUEST', action: 'deleteRecord',
  entity: 'orders', record_id: null, outcome: 'denied', status_code: 403, changed_keys: [],
  latency_ms: null, upstream_status: null
};

test('audit-log constants: minimal select list, 20 rows, 800ms, four outcomes', () => {
  assert.equal(AUDIT_LOG_TABLE, 'operator_audit_log');
  assert.equal(AUDIT_LOG_LIMIT, 20);
  assert.equal(DEFAULT_AUDIT_LOG_TIMEOUT_MS, 800);
  assert.deepEqual([...AUDIT_LOG_OUTCOMES], ['allowed', 'denied', 'invalid', 'upstream_error']);
  assert.equal(
    AUDIT_LOG_SELECT,
    'id,occurred_at,actor_role,action,entity,record_id,outcome,status_code,changed_keys,latency_ms,upstream_status'
  );
  for (const column of SENSITIVE_COLUMNS) {
    assert.equal(AUDIT_LOG_SELECT.split(',').includes(column), false, 'never select ' + column);
  }
});

test('audit-log reader: endpoint reads the newest 20 rows with only the allowlisted columns and the service key', async () => {
  const { reader, calls } = readerWith(() => response(200, [ROW_ALLOWED]));
  assert.equal(reader.configured, true);
  const url = new URL(reader.endpoint);
  assert.equal(url.origin + url.pathname, 'https://example.supabase.co/rest/v1/' + AUDIT_LOG_TABLE);
  assert.equal(url.searchParams.get('select'), AUDIT_LOG_SELECT);
  assert.equal(url.searchParams.get('order'), 'occurred_at.desc,id.desc');
  assert.equal(url.searchParams.get('limit'), '20');
  for (const column of SENSITIVE_COLUMNS) {
    assert.equal(new URLSearchParams(url.search).toString().includes(column), false, 'endpoint must not name ' + column);
  }

  const result = await reader.read();
  assert.equal(result.ok, true);
  assert.equal(result.rows.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.apikey, 'test-service-key');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-service-key');
  assert.equal(calls[0].init.headers.Accept, 'application/json');
  assert.equal(calls[0].init.redirect, 'error');
  assert.ok(calls[0].init.signal !== undefined, 'an AbortSignal timeout is attached');
});

test('audit-log reader: alternate env names are accepted and bad env is unconfigured', () => {
  const fromAlternates = createAuditLogReader({
    env: { NEXT_PUBLIC_SUPABASE_URL: 'https://alt.supabase.co/', SUPABASE_SERVICE_KEY: 'svc-key' }
  });
  assert.equal(fromAlternates.configured, true);
  assert.match(fromAlternates.endpoint, /^https:\/\/alt\.supabase\.co\/rest\/v1\/operator_audit_log\?/);

  for (const env of [
    {},
    { SUPABASE_URL: 'https://example.supabase.co' },
    { SUPABASE_SECRET_KEY: 'k' },
    { SUPABASE_URL: 'http://example.supabase.co', SUPABASE_SECRET_KEY: 'k' },
    { SUPABASE_URL: 'not a url', SUPABASE_SECRET_KEY: 'k' }
  ]) {
    const reader = createAuditLogReader({ env: env, fetchImpl: async () => { throw new Error('must not fetch'); } });
    assert.equal(reader.configured, false, JSON.stringify(env));
    assert.equal(reader.endpoint, null);
  }

  // timeoutMs를 주지 않거나 잘못 주면 기본 800ms를 쓴다(음수·문자).
  const odd = createAuditLogReader({ env: ENV, timeoutMs: -5 });
  assert.equal(odd.configured, true);
});

test('audit-log reader: no config answers NOT_CONFIGURED without touching the network', async () => {
  let called = 0;
  const reader = createAuditLogReader({
    env: {},
    fetchImpl: async () => { called += 1; return response(200, []); }
  });
  const result = await reader.read();
  assert.deepEqual(result, { ok: false, code: 'AUDIT_LOG_NOT_CONFIGURED', rows: [] });
  assert.equal(called, 0);
});

test('audit-log reader: timeout, network error, missing table and bad responses all return codes', async () => {
  const timeoutError = new Error('timed out');
  timeoutError.name = 'TimeoutError';
  const aborted = new Error('aborted');
  aborted.name = 'AbortError';

  assert.deepEqual((await readerWith(() => { throw timeoutError; }).reader.read()),
    { ok: false, code: 'AUDIT_LOG_TIMEOUT', rows: [] });
  assert.deepEqual((await readerWith(() => { throw aborted; }).reader.read()),
    { ok: false, code: 'AUDIT_LOG_TIMEOUT', rows: [] });
  assert.deepEqual((await readerWith(() => { throw new Error('socket hang up'); }).reader.read()),
    { ok: false, code: 'AUDIT_LOG_UNAVAILABLE', rows: [] });

  const missing = await readerWith(() => response(404, {
    code: 'PGRST205', message: "Could not find the table 'public.operator_audit_log' in the schema cache"
  })).reader.read();
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'AUDIT_LOG_TABLE_MISSING');
  assert.equal(missing.status, 404);
  assert.deepEqual(missing.rows, []);

  assert.equal((await readerWith(() => response(404, new Error('no body'))).reader.read()).code, 'AUDIT_LOG_TABLE_MISSING');
  assert.equal((await readerWith(() => response(500, { message: 'boom' })).reader.read()).code, 'AUDIT_LOG_UNAVAILABLE');
  assert.equal((await readerWith(() => response(401, new Error('no body'))).reader.read()).code, 'AUDIT_LOG_UNAVAILABLE');
  assert.equal((await readerWith(() => null).reader.read()).code, 'AUDIT_LOG_UNAVAILABLE');
  assert.equal((await readerWith(() => response(200, new Error('not json'))).reader.read()).code, 'AUDIT_LOG_INVALID');
  assert.equal((await readerWith(() => response(200, { ok: true })).reader.read()).code, 'AUDIT_LOG_INVALID');
});

test('normalizeAuditRows keeps only allowlisted columns and well-formed rows, and caps at 20', () => {
  const junk = [
    null, undefined, 'text', [], {},
    { occurred_at: 'not-a-date', action: 'listRecords', outcome: 'allowed' },
    { occurred_at: '2026-12-26T15:00:00Z', action: '', outcome: 'allowed' },
    { occurred_at: '2026-12-26T15:00:00Z', action: 'listRecords', outcome: 'weird' },
    { occurred_at: '2026-12-26T15:00:00Z', action: 'listRecords' }
  ];
  const out = normalizeAuditRows(junk.concat([ROW_ALLOWED, ROW_DENIED]));
  assert.equal(out.length, 2, 'junk and unknown outcomes are dropped');

  assert.deepEqual(out[0], {
    id: 101,
    occurred_at: '2026-12-26T06:10:00.000Z',
    actor_role: 'ADMIN',
    action: 'updateB2BQuote',
    entity: 'b2b_quote_requests',
    record_id: 'BQ-20261211-AAAAAA',
    outcome: 'allowed',
    status_code: 200,
    changed_keys: ['status', 'memo'],
    latency_ms: 42,
    upstream_status: 200
  });
  // 민감 열은 키 자체가 없다 — DB가 돌려줘도 새 객체에 복사되지 않는다.
  const serialized = JSON.stringify(out);
  for (const secret of ['u-admin-secret', 'session-hash-secret', '203.0.113.77', 'SecretAgent', 'req-secret-123', 'payload-hash-secret']) {
    assert.equal(serialized.includes(secret), false, 'leaked ' + secret);
  }
  for (const key of SENSITIVE_COLUMNS) {
    assert.equal(Object.prototype.hasOwnProperty.call(out[0], key), false, 'unexpected key ' + key);
  }

  assert.deepEqual(out[1], {
    id: 100,
    occurred_at: '2026-12-26T06:05:00.000Z',
    actor_role: 'GUEST',
    action: 'deleteRecord',
    entity: 'orders',
    record_id: null,
    outcome: 'denied',
    status_code: 403,
    changed_keys: [],
    latency_ms: null,
    upstream_status: null
  });

  assert.deepEqual(normalizeAuditRows(null), []);
  assert.deepEqual(normalizeAuditRows({}), []);

  // 숫자 문자열·잘못된 숫자·과길이 텍스트·changed_keys 모양.
  const shaped = normalizeAuditRows([{
    occurred_at: '2026-12-26T15:00:00Z', actor_role: '  manager ', action: '  ' + 'a'.repeat(120),
    entity: 'e'.repeat(60), record_id: 'r'.repeat(200), outcome: ' UPSTREAM_ERROR ',
    status_code: '502', latency_ms: -1, upstream_status: '9999999', id: 'x',
    changed_keys: [' ok ', '', null, { nested: true }, 'k'.repeat(80), 0]
  }])[0];
  assert.equal(shaped.actor_role, 'MANAGER');
  assert.equal(shaped.action.length, 80);
  assert.equal(shaped.entity.length, 40);
  assert.equal(shaped.record_id.length, 120);
  assert.equal(shaped.outcome, 'upstream_error');
  assert.equal(shaped.status_code, 502);
  assert.equal(shaped.latency_ms, null);
  assert.equal(shaped.upstream_status, null, 'out of range integer is null');
  assert.equal(shaped.id, null);
  assert.deepEqual(shaped.changed_keys, ['ok', 'k'.repeat(40), '0']);

  // changed_keys가 배열이 아니면 빈 배열, 배열은 40개에서 자른다.
  const notArray = normalizeAuditRows([{
    occurred_at: '2026-12-26T15:00:00Z', action: 'listRecords', outcome: 'invalid', changed_keys: '{a,b}'
  }])[0];
  assert.deepEqual(notArray.changed_keys, []);
  assert.equal(notArray.actor_role, null);
  assert.equal(notArray.entity, null);
  assert.equal(notArray.record_id, null);

  const manyKeys = normalizeAuditRows([{
    occurred_at: '2026-12-26T15:00:00Z', action: 'x', outcome: 'allowed',
    changed_keys: Array.from({ length: 50 }, (_, i) => 'k' + i)
  }])[0];
  assert.equal(manyKeys.changed_keys.length, 40);

  // 20건에서 자른다.
  const many = Array.from({ length: 25 }, (_, i) => ({
    id: i + 1, occurred_at: new Date(Date.UTC(2026, 11, 26, 6, 0, i)).toISOString(),
    action: 'listRecords', outcome: 'allowed'
  }));
  const capped = normalizeAuditRows(many);
  assert.equal(capped.length, 20);
  assert.equal(capped[0].id, 1);
});

test('loadAuditLogView returns the newest rows with checked_at and drops every sensitive column', async () => {
  const live = await loadAuditLogView({
    env: ENV, now: () => NOW, fetchImpl: async () => response(200, [ROW_ALLOWED, ROW_DENIED])
  });
  assert.equal(live.ok, true);
  assert.equal(live.source, 'operator_audit_log');
  assert.equal(live.reason, null);
  assert.equal(live.checked_at, '2026-12-26T06:30:00.000Z');
  assert.equal(live.count, 2);
  assert.equal(live.items[0].action, 'updateB2BQuote');
  const json = JSON.stringify(live);
  assert.equal(json.includes('test-service-key'), false, 'the service key never rides in the response');
  for (const column of SENSITIVE_COLUMNS) {
    assert.equal(json.includes(column), false, 'response must not name ' + column);
  }
  for (const secret of ['u-admin-secret', 'session-hash-secret', '203.0.113.77', 'SecretAgent', 'req-secret-123', 'payload-hash-secret']) {
    assert.equal(json.includes(secret), false, 'response must not carry ' + secret);
  }

  const empty = await loadAuditLogView({
    env: ENV, now: () => NOW, fetchImpl: async () => response(200, [])
  });
  assert.equal(empty.ok, true);
  assert.equal(empty.source, 'operator_audit_log');
  assert.equal(empty.reason, 'AUDIT_LOG_EMPTY');
  assert.equal(empty.count, 0);
  assert.deepEqual(empty.items, []);

  const missingTable = await loadAuditLogView({
    env: ENV, now: () => NOW, fetchImpl: async () => response(404, { code: 'PGRST205', message: 'schema cache' })
  });
  assert.deepEqual(missingTable, {
    ok: true, source: 'unavailable', reason: 'AUDIT_LOG_TABLE_MISSING',
    checked_at: '2026-12-26T06:30:00.000Z', count: 0, items: []
  });

  const timedOut = await loadAuditLogView({
    env: ENV, now: () => NOW, fetchImpl: async () => { const e = new Error('late'); e.name = 'TimeoutError'; throw e; }
  });
  assert.equal(timedOut.reason, 'AUDIT_LOG_TIMEOUT');
  assert.deepEqual(timedOut.items, []);

  const noEnv = await loadAuditLogView({ env: {}, now: () => NOW });
  assert.equal(noEnv.ok, true);
  assert.equal(noEnv.source, 'unavailable');
  assert.equal(noEnv.reason, 'AUDIT_LOG_NOT_CONFIGURED');
  assert.deepEqual(noEnv.items, []);

  // 설정을 읽다가 던져도 응답은 빈 목록이다.
  const throwingEnv = {};
  Object.defineProperty(throwingEnv, 'SUPABASE_URL', { get() { throw new Error('env exploded'); } });
  const brokenEnv = await loadAuditLogView({ env: throwingEnv, now: () => NOW });
  assert.equal(brokenEnv.ok, true);
  assert.equal(brokenEnv.reason, 'AUDIT_LOG_UNAVAILABLE');
  assert.deepEqual(brokenEnv.items, []);

  // now를 주지 않아도 checked_at은 ISO 문자열이다.
  const defaultClock = await loadAuditLogView({ env: {}, fetchImpl: async () => response(200, []) });
  assert.match(defaultClock.checked_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('emptyAuditLogView builds the router fallback with the given clock or now', () => {
  assert.deepEqual(emptyAuditLogView('AUDIT_LOG_NOT_CONFIGURED', NOW), {
    ok: true, source: 'unavailable', reason: 'AUDIT_LOG_NOT_CONFIGURED',
    checked_at: '2026-12-26T06:30:00.000Z', count: 0, items: []
  });
  assert.equal(emptyAuditLogView(null).reason, 'AUDIT_LOG_NOT_CONFIGURED');
  assert.equal(emptyAuditLogView('X', 'not-a-number').reason, 'X');
  assert.match(emptyAuditLogView('X').checked_at, /^\d{4}-\d{2}-\d{2}T/);
});

/* ---- 라우트: GET /api/operator/audit-log --------------------------------- */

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
  const nowMs = 1_797_003_000_000;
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
    loadAuditLog: options.loadAuditLog,
    log: log
  }));
  const server = await new Promise((resolve) => { const listener = app.listen(0, () => resolve(listener)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    logs,
    async request(path, { method = 'GET', cookie } = {}) {
      const headers = { 'x-korual-operator': '1', origin: ORIGIN };
      if (cookie) headers.cookie = cookie;
      const res = await fetch(base + path, { method: method, headers: headers });
      const text = await res.text();
      let parsed;
      try { parsed = JSON.parse(text); } catch (error) { parsed = text; }
      return { status: res.status, body: parsed, text: text };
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
      return { status: res.status, cookie: Object.entries(jar).map(([name, value]) => name + '=' + value).join('; ') };
    },
    close() { return new Promise((resolve) => server.close(resolve)); }
  };
}

test('GET /operator/api/audit-log: anonymous 401, GUEST 403, ADMIN·MANAGER 200 with recent items only', async (t) => {
  const payload = {
    ok: true, source: 'operator_audit_log', reason: null, checked_at: '2026-12-26T06:30:00.000Z', count: 1,
    items: [{
      id: 101, occurred_at: '2026-12-26T06:10:00.000Z', actor_role: 'ADMIN', action: 'updateB2BQuote',
      entity: 'b2b_quote_requests', record_id: 'BQ-20261211-AAAAAA', outcome: 'allowed', status_code: 200,
      changed_keys: ['status', 'memo'], latency_ms: 42, upstream_status: 200
    }]
  };
  const custom = await startApp({ loadAuditLog: async () => payload });
  t.after(() => custom.close());

  const anonymous = await custom.request('/operator/api/audit-log');
  assert.equal(anonymous.status, 401, 'no session is refused before the role check');

  const guest = await custom.login('guest@korual.test');
  assert.equal(guest.status, 200);
  const denied = await custom.request('/operator/api/audit-log', { cookie: guest.cookie });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, 'ROLE_FORBIDDEN');
  assert.equal(denied.text.includes('updateB2BQuote'), false, 'GUEST gets no audit rows');

  const admin = await custom.login('admin@korual.test');
  const live = await custom.request('/operator/api/audit-log', { cookie: admin.cookie });
  assert.equal(live.status, 200);
  assert.equal(live.body.source, 'operator_audit_log');
  assert.equal(live.body.count, 1);
  assert.equal(live.body.items[0].action, 'updateB2BQuote');

  const manager = await custom.login('manager@korual.test');
  const managerRead = await custom.request('/operator/api/audit-log', { cookie: manager.cookie });
  assert.equal(managerRead.status, 200, 'MANAGER may read the activity log');
  assert.equal(managerRead.body.items.length, 1);
});

test('GET /operator/api/audit-log: wired to loadAuditLogView, sensitive columns never reach the response', async (t) => {
  const custom = await startApp({
    loadAuditLog: () => loadAuditLogView({
      env: ENV, now: () => NOW, fetchImpl: async () => response(200, [ROW_ALLOWED, ROW_DENIED])
    })
  });
  t.after(() => custom.close());
  const admin = await custom.login('admin@korual.test');
  const res = await custom.request('/operator/api/audit-log', { cookie: admin.cookie });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.source, 'operator_audit_log');
  assert.equal(res.body.count, 2);
  assert.equal(res.body.checked_at, '2026-12-26T06:30:00.000Z');
  assert.equal(res.body.items[1].outcome, 'denied');
  assert.equal(res.body.items[1].outcome === 'allowed', false);
  for (const column of SENSITIVE_COLUMNS) {
    assert.equal(res.text.includes(column), false, 'response must not expose ' + column);
  }
  for (const secret of ['test-service-key', 'u-admin-secret', 'session-hash-secret', '203.0.113.77', 'SecretAgent', 'req-secret-123', 'payload-hash-secret']) {
    assert.equal(res.text.includes(secret), false, 'response leaked ' + secret);
  }
});

test('GET /operator/api/audit-log: failing loader, failed payload and missing loader all answer an empty list (fail-safe)', async (t) => {
  // 로더가 던져도 500이 아니라 빈 목록과 이유 코드다.
  const broken = await startApp({ loadAuditLog: async () => { throw new Error('audit loader blew up'); } });
  t.after(() => broken.close());
  const admin = await broken.login('admin@korual.test');
  const fallback = await broken.request('/operator/api/audit-log', { cookie: admin.cookie });
  assert.equal(fallback.status, 200);
  assert.equal(fallback.body.ok, true);
  assert.equal(fallback.body.source, 'unavailable');
  assert.equal(fallback.body.reason, 'AUDIT_LOG_UNAVAILABLE');
  assert.deepEqual(fallback.body.items, []);
  assert.equal(fallback.body.count, 0);
  assert.ok(broken.logs.some((line) => /audit log loader failed/.test(line)));

  // 로더가 ok !== true를 돌려주면 그 이유 코드를 그대로 쓴다.
  const reasonOnly = await startApp({ loadAuditLog: async () => ({ ok: false, reason: 'AUDIT_LOG_TIMEOUT' }) });
  t.after(() => reasonOnly.close());
  const admin2 = await reasonOnly.login('admin@korual.test');
  const timed = await reasonOnly.request('/operator/api/audit-log', { cookie: admin2.cookie });
  assert.equal(timed.status, 200);
  assert.equal(timed.body.reason, 'AUDIT_LOG_TIMEOUT');
  assert.deepEqual(timed.body.items, []);

  // ok:false에 reason이 없으면 일반 실패 코드로 답한다.
  const bareFail = await startApp({ loadAuditLog: async () => ({ ok: false }) });
  t.after(() => bareFail.close());
  const admin3 = await bareFail.login('admin@korual.test');
  const generic = await bareFail.request('/operator/api/audit-log', { cookie: admin3.cookie });
  assert.equal(generic.status, 200);
  assert.equal(generic.body.reason, 'AUDIT_LOG_UNAVAILABLE');

  // 로더가 null을 돌려줘도 빈 목록이다.
  const nullLoader = await startApp({ loadAuditLog: async () => null });
  t.after(() => nullLoader.close());
  const admin4 = await nullLoader.login('admin@korual.test');
  const nulled = await nullLoader.request('/operator/api/audit-log', { cookie: admin4.cookie });
  assert.equal(nulled.status, 200);
  assert.equal(nulled.body.reason, 'AUDIT_LOG_UNAVAILABLE');

  // 로더 자체가 없으면(테스트 기본값 등) 역시 빈 목록.
  const bare = await startApp();
  t.after(() => bare.close());
  const admin5 = await bare.login('admin@korual.test');
  const unset = await bare.request('/operator/api/audit-log', { cookie: admin5.cookie });
  assert.equal(unset.status, 200);
  assert.equal(unset.body.ok, true);
  assert.equal(unset.body.source, 'unavailable');
  assert.equal(unset.body.reason, 'AUDIT_LOG_NOT_CONFIGURED');
  assert.deepEqual(unset.body.items, []);
});

test('serverless adapter wires /api/operator/audit-log to loadAuditLogView with the deployment env', async (t) => {
  const profile = { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true };
  const service = {
    configured: true,
    missing: [],
    db: createFakeSupabase({ seed: {} }),
    authenticate: async () => ({ ok: true, profile }),
    getProfileById: async (id) => (id === profile.id ? profile : null)
  };
  // Supabase 환경변수가 없는 배포: 로더가 loadAuditLogView로 이어져 빈 목록과 이유 코드를 낸다(네트워크 없음).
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
  const res = await fetch(base + '/api/operator/audit-log', {
    headers: { 'x-korual-operator': '1', origin: ORIGIN, cookie: cookie }
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.source, 'unavailable');
  assert.equal(body.reason, 'AUDIT_LOG_NOT_CONFIGURED');
  assert.deepEqual(body.items, []);
});
