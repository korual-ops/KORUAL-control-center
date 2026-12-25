/* 자동화 파일럿 보드 — `state/pilot_log.jsonl`이 Supabase `pilot_log`를 거쳐
 * `/api/operator/pilot-log`에 닿는 범위를 고정한다.
 *
 * 핵심 약속은 셋이다:
 *   1) 최근 20건만, 최신순(at desc, id desc)으로 읽는다.
 *   2) env 없음·테이블 없음(마이그레이션 전)·타임아웃·잘못된 응답은 전부
 *      빈 목록과 이유 코드로 떨어진다(fail-safe, 던지지 않는다).
 *   3) 서비스 키는 요청 헤더에만 있고 응답에 실리지 않는다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PILOT_LOG_TABLE, PILOT_LOG_LIMIT, DEFAULT_PILOT_TIMEOUT_MS,
  createPilotLogReader, normalizePilotRows, loadPilotLogView, emptyPilotLogView
} from '../lib/pilot-log.mjs';

const ENV = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'test-service-key' };
const NOW = Date.parse('2026-12-25T10:20:00.000Z');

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
  const reader = createPilotLogReader(Object.assign({
    env: env,
    fetchImpl: async (url, init) => {
      calls.push({ url: url, init: init });
      return handler(url, init);
    }
  }, extra));
  return { reader, calls };
}

test('pilot-log reader: endpoint reads the newest 20 rows in deterministic order with the service key', async () => {
  const { reader, calls } = readerWith(() => response(200, [{
    id: 5, at: '2026-12-25T10:19:16+00:00', script: 'sync_automations_sheet.py',
    dry_run: true, summary: 'dry-run 자동화 active 25 · inactive 14', ok: true, created_at: '2026-12-25T10:19:17+00:00'
  }]));
  assert.equal(reader.configured, true);
  const url = new URL(reader.endpoint);
  assert.equal(url.origin + url.pathname, 'https://example.supabase.co/rest/v1/' + PILOT_LOG_TABLE);
  assert.equal(url.searchParams.get('order'), 'at.desc,id.desc');
  assert.equal(url.searchParams.get('limit'), String(PILOT_LOG_LIMIT));
  assert.match(url.searchParams.get('select'), /at/);
  assert.match(url.searchParams.get('select'), /dry_run/);
  assert.equal(PILOT_LOG_LIMIT, 20);

  const result = await reader.read();
  assert.equal(result.ok, true);
  assert.equal(result.rows.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.apikey, 'test-service-key');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-service-key');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(DEFAULT_PILOT_TIMEOUT_MS, 800);
});

test('pilot-log reader: SUPABASE_SERVICE_KEY and NEXT_PUBLIC_SUPABASE_URL are accepted too', () => {
  const fromAlternates = createPilotLogReader({
    env: { NEXT_PUBLIC_SUPABASE_URL: 'https://alt.supabase.co/', SUPABASE_SERVICE_KEY: 'svc-key' }
  });
  assert.equal(fromAlternates.configured, true);
  assert.match(fromAlternates.endpoint, /^https:\/\/alt\.supabase\.co\/rest\/v1\/pilot_log\?/);

  // 환경이 없거나 https가 아니거나 URL이 깨져 있으면 설정 없음으로 본다.
  for (const env of [
    {},
    { SUPABASE_URL: 'https://example.supabase.co' },
    { SUPABASE_SECRET_KEY: 'k' },
    { SUPABASE_URL: 'http://example.supabase.co', SUPABASE_SECRET_KEY: 'k' },
    { SUPABASE_URL: 'not a url', SUPABASE_SECRET_KEY: 'k' }
  ]) {
    const reader = createPilotLogReader({ env: env, fetchImpl: async () => { throw new Error('must not fetch'); } });
    assert.equal(reader.configured, false, JSON.stringify(env));
    assert.equal(reader.endpoint, null);
  }
});

test('pilot-log reader: no config answers NOT_CONFIGURED without touching the network', async () => {
  let called = 0;
  const reader = createPilotLogReader({
    env: {},
    fetchImpl: async () => { called += 1; return response(200, []); }
  });
  const result = await reader.read();
  assert.deepEqual(result, { ok: false, code: 'PILOT_LOG_NOT_CONFIGURED', rows: [] });
  assert.equal(called, 0);
});

test('pilot-log reader: timeout, network error, missing table and bad responses all return codes', async () => {
  const timeoutError = new Error('timed out');
  timeoutError.name = 'TimeoutError';
  const aborted = new Error('aborted');
  aborted.name = 'AbortError';

  assert.deepEqual((await readerWith(() => { throw timeoutError; }).reader.read()),
    { ok: false, code: 'PILOT_LOG_TIMEOUT', rows: [] });
  assert.deepEqual((await readerWith(() => { throw aborted; }).reader.read()),
    { ok: false, code: 'PILOT_LOG_TIMEOUT', rows: [] });
  assert.deepEqual((await readerWith(() => { throw new Error('socket hang up'); }).reader.read()),
    { ok: false, code: 'PILOT_LOG_UNAVAILABLE', rows: [] });

  // 테이블이 아직 없을 때(마이그레이션 전) — PostgREST의 PGRST205.
  const missing = await readerWith(() => response(404, {
    code: 'PGRST205', message: "Could not find the table 'public.pilot_log' in the schema cache"
  })).reader.read();
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'PILOT_LOG_TABLE_MISSING');
  assert.deepEqual(missing.rows, []);

  // 본문을 읽을 수 없는 404도 테이블 없음으로 본다.
  assert.equal((await readerWith(() => response(404, new Error('no body'))).reader.read()).code, 'PILOT_LOG_TABLE_MISSING');

  // 500과 schema cache 메시지가 아닌 4xx는 일반 실패.
  assert.equal((await readerWith(() => response(500, { message: 'boom' })).reader.read()).code, 'PILOT_LOG_UNAVAILABLE');
  assert.equal((await readerWith(() => response(401, new Error('no body'))).reader.read()).code, 'PILOT_LOG_UNAVAILABLE');
  assert.equal((await readerWith(() => null).reader.read()).code, 'PILOT_LOG_UNAVAILABLE');

  // 200이지만 JSON이 아니거나 배열이 아니면 INVALID.
  assert.equal((await readerWith(() => response(200, new Error('not json'))).reader.read()).code, 'PILOT_LOG_INVALID');
  assert.equal((await readerWith(() => response(200, { ok: true })).reader.read()).code, 'PILOT_LOG_INVALID');
});

test('normalizePilotRows keeps only well-formed rows, normalizes time and caps at 20', () => {
  const rows = [
    null,
    undefined,
    'text',
    [],
    {},
    { at: 'not-a-date', script: 'x.py', dry_run: true, summary: 's', ok: true },
    { at: '2026-12-25T10:00:00Z', script: '', dry_run: true, summary: 's', ok: true },
    {
      at: '2026-12-25T19:19:16+09:00', script: '  sync_automations_sheet.py  ',
      dry_run: true, summary: '  dry-run 자동화 active 25 · inactive 14  ', ok: true
    },
    {
      at: '2026-12-25T18:25:46+09:00', script: 'vercel_promote.py',
      dry_run: 'true', summary: '실제 실행', ok: 1
    }
  ];
  const out = normalizePilotRows(rows);
  assert.equal(out.length, 2, 'junk and string/1 booleans are not turned into true');
  assert.deepEqual(out[0], {
    at: '2026-12-25T10:19:16.000Z',
    script: 'sync_automations_sheet.py',
    dry_run: true,
    summary: 'dry-run 자동화 active 25 · inactive 14',
    ok: true
  });
  assert.equal(out[1].dry_run, false);
  assert.equal(out[1].ok, false);
  assert.equal(out[1].summary, '실제 실행');

  assert.deepEqual(normalizePilotRows(null), []);
  assert.deepEqual(normalizePilotRows({}), []);

  const many = Array.from({ length: 25 }, (_, i) => ({
    at: new Date(Date.UTC(2026, 11, 25, 10, 0, i)).toISOString(),
    script: 's' + i + '.py', dry_run: true, summary: 'row ' + i, ok: i % 2 === 0
  }));
  const capped = normalizePilotRows(many);
  assert.equal(capped.length, 20);
  assert.equal(capped[0].script, 's0.py');

  // 긴 스크립트/요약은 잘라서 보관 한도를 넘기지 않는다.
  const long = normalizePilotRows([{
    at: '2026-12-25T10:00:00Z', script: 'x'.repeat(200), dry_run: false, summary: 'y'.repeat(400), ok: true
  }])[0];
  assert.equal(long.script.length, 120);
  assert.equal(long.summary.length, 300);
});

test('loadPilotLogView returns the newest rows with checked_at, and an empty list with a reason on any failure', async () => {
  const rows = [
    { at: '2026-12-25T10:19:16+00:00', script: 'sync_automations_sheet.py', dry_run: true, summary: 'dry-run 자동화 active 25 · inactive 14', ok: true },
    { at: '2026-12-25T09:25:46+00:00', script: 'vercel_promote.py', dry_run: false, summary: '1dbd68f promote→반영 확인 region=icn1', ok: true }
  ];
  const live = await loadPilotLogView({
    env: ENV, now: () => NOW, fetchImpl: async () => response(200, rows)
  });
  assert.equal(live.ok, true);
  assert.equal(live.source, 'pilot_log');
  assert.equal(live.reason, null);
  assert.equal(live.checked_at, '2026-12-25T10:20:00.000Z');
  assert.equal(live.count, 2);
  assert.equal(live.items[0].script, 'sync_automations_sheet.py');
  assert.equal(JSON.stringify(live).includes('test-service-key'), false, 'the service key never rides in the response');

  const empty = await loadPilotLogView({
    env: ENV, now: () => NOW, fetchImpl: async () => response(200, [])
  });
  assert.equal(empty.ok, true);
  assert.equal(empty.source, 'pilot_log');
  assert.equal(empty.reason, 'PILOT_LOG_EMPTY');
  assert.equal(empty.count, 0);
  assert.deepEqual(empty.items, []);

  const missingTable = await loadPilotLogView({
    env: ENV, now: () => NOW, fetchImpl: async () => response(404, { code: 'PGRST205', message: 'schema cache' })
  });
  assert.deepEqual(missingTable, {
    ok: true, source: 'unavailable', reason: 'PILOT_LOG_TABLE_MISSING',
    checked_at: '2026-12-25T10:20:00.000Z', count: 0, items: []
  });

  const noEnv = await loadPilotLogView({ env: {}, now: () => NOW });
  assert.equal(noEnv.ok, true);
  assert.equal(noEnv.source, 'unavailable');
  assert.equal(noEnv.reason, 'PILOT_LOG_NOT_CONFIGURED');
  assert.deepEqual(noEnv.items, []);

  // 설정을 읽다가 던져도 응답은 빈 목록이다.
  const throwingEnv = {};
  Object.defineProperty(throwingEnv, 'SUPABASE_URL', { get() { throw new Error('env exploded'); } });
  const brokenEnv = await loadPilotLogView({ env: throwingEnv, now: () => NOW });
  assert.equal(brokenEnv.ok, true);
  assert.equal(brokenEnv.reason, 'PILOT_LOG_UNAVAILABLE');
  assert.deepEqual(brokenEnv.items, []);

  // now를 주지 않아도 checked_at은 ISO 문자열이다.
  const defaultClock = await loadPilotLogView({ env: {}, fetchImpl: async () => response(200, []) });
  assert.match(defaultClock.checked_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('emptyPilotLogView builds the router fallback with the given clock or now', () => {
  assert.deepEqual(emptyPilotLogView('PILOT_LOG_NOT_CONFIGURED', NOW), {
    ok: true, source: 'unavailable', reason: 'PILOT_LOG_NOT_CONFIGURED',
    checked_at: '2026-12-25T10:20:00.000Z', count: 0, items: []
  });
  assert.equal(emptyPilotLogView(null).reason, 'PILOT_LOG_NOT_CONFIGURED');
  assert.equal(emptyPilotLogView('X', 'not-a-number').reason, 'X');
  assert.match(emptyPilotLogView('X').checked_at, /^\d{4}-\d{2}-\d{2}T/);
});
