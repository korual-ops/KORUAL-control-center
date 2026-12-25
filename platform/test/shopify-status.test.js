/* Shopify 연동 현황 — 워크스페이스 state 파일·Shopify Admin API가
 * `work/sync_shopify_status.py`로 Supabase `shopify_status` 한 행에 닿고
 * `/api/operator/shopify-status`가 그 행을 읽는 범위를 고정한다.
 *
 * 핵심 약속은 셋이다:
 *   1) 단일 행(id = 1)을 800ms 타임아웃으로 읽는다.
 *   2) env 없음·테이블 없음(마이그레이션 전)·타임아웃·잘못된 응답은 전부
 *      숫자 없음(null)과 이유 코드로 떨어진다(fail-safe, 던지지 않는다).
 *   3) 서비스 키는 요청 헤더에만 있고 응답에 실리지 않는다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SHOPIFY_STATUS_TABLE, SHOPIFY_STATUS_ROW_ID, DEFAULT_SHOPIFY_STATUS_TIMEOUT_MS,
  createShopifyStatusReader, normalizeShopifyStatusRow, loadShopifyStatusView, emptyShopifyStatusView
} from '../lib/shopify-status.mjs';

const ENV = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'test-service-key' };
const NOW = Date.parse('2026-12-25T12:55:00.000Z');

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
  const reader = createShopifyStatusReader(Object.assign({
    env: env,
    fetchImpl: async (url, init) => {
      calls.push({ url: url, init: init });
      return handler(url, init);
    }
  }, extra));
  return { reader, calls };
}

const ROW = {
  id: 1,
  shop: 'fedwyb-x1.myshopify.com',
  products_total: 5,
  products_published: 1,
  queue_pending: 0,
  last_order_poll_at: '2026-12-25T12:35:29+00:00',
  margin_guard_at: '2026-12-25T12:31:22+00:00',
  margin_guard_ok: true,
  margin_guard_apply: false,
  margin_guard_changes: 0,
  margin_guard_skipped: 5,
  margin_guard_min_margin: 0.3,
  synced_at: '2026-12-25T12:55:00+00:00'
};

test('shopify-status reader: endpoint reads the singleton row with the service key and an 800ms timeout', async () => {
  const { reader, calls } = readerWith(() => response(200, [ROW]));
  assert.equal(reader.configured, true);
  const url = new URL(reader.endpoint);
  assert.equal(url.origin + url.pathname, 'https://example.supabase.co/rest/v1/' + SHOPIFY_STATUS_TABLE);
  assert.equal(url.searchParams.get('id'), 'eq.' + SHOPIFY_STATUS_ROW_ID);
  assert.equal(url.searchParams.get('limit'), '1');
  assert.match(url.searchParams.get('select'), /products_total/);
  assert.match(url.searchParams.get('select'), /margin_guard_at/);
  assert.equal(SHOPIFY_STATUS_ROW_ID, 1);
  assert.equal(DEFAULT_SHOPIFY_STATUS_TIMEOUT_MS, 800);

  const result = await reader.read();
  assert.equal(result.ok, true);
  assert.equal(result.rows.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.apikey, 'test-service-key');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-service-key');
  assert.equal(calls[0].init.redirect, 'error');
});

test('shopify-status reader: SUPABASE_SERVICE_KEY and NEXT_PUBLIC_SUPABASE_URL are accepted too', () => {
  const fromAlternates = createShopifyStatusReader({
    env: { NEXT_PUBLIC_SUPABASE_URL: 'https://alt.supabase.co/', SUPABASE_SERVICE_KEY: 'svc-key' }
  });
  assert.equal(fromAlternates.configured, true);
  assert.match(fromAlternates.endpoint, /^https:\/\/alt\.supabase\.co\/rest\/v1\/shopify_status\?/);

  for (const env of [
    {},
    { SUPABASE_URL: 'https://example.supabase.co' },
    { SUPABASE_SECRET_KEY: 'k' },
    { SUPABASE_URL: 'http://example.supabase.co', SUPABASE_SECRET_KEY: 'k' },
    { SUPABASE_URL: 'not a url', SUPABASE_SECRET_KEY: 'k' }
  ]) {
    const reader = createShopifyStatusReader({ env: env, fetchImpl: async () => { throw new Error('must not fetch'); } });
    assert.equal(reader.configured, false, JSON.stringify(env));
    assert.equal(reader.endpoint, null);
  }
});

test('shopify-status reader: no config answers NOT_CONFIGURED without touching the network', async () => {
  let called = 0;
  const reader = createShopifyStatusReader({
    env: {},
    fetchImpl: async () => { called += 1; return response(200, []); }
  });
  const result = await reader.read();
  assert.deepEqual(result, { ok: false, code: 'SHOPIFY_STATUS_NOT_CONFIGURED' });
  assert.equal(called, 0);
});

test('shopify-status reader: timeout, network error, missing table and bad responses all return codes', async () => {
  const timeoutError = new Error('timed out');
  timeoutError.name = 'TimeoutError';
  const aborted = new Error('aborted');
  aborted.name = 'AbortError';

  assert.deepEqual(await readerWith(() => { throw timeoutError; }).reader.read(),
    { ok: false, code: 'SHOPIFY_STATUS_TIMEOUT' });
  assert.deepEqual(await readerWith(() => { throw aborted; }).reader.read(),
    { ok: false, code: 'SHOPIFY_STATUS_TIMEOUT' });
  assert.deepEqual(await readerWith(() => { throw new Error('socket hang up'); }).reader.read(),
    { ok: false, code: 'SHOPIFY_STATUS_UNAVAILABLE' });

  const missing = await readerWith(() => response(404, {
    code: 'PGRST205', message: "Could not find the table 'public.shopify_status' in the schema cache"
  })).reader.read();
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'SHOPIFY_STATUS_TABLE_MISSING');
  assert.equal(missing.status, 404);

  assert.equal((await readerWith(() => response(404, new Error('no body'))).reader.read()).code, 'SHOPIFY_STATUS_TABLE_MISSING');
  assert.equal((await readerWith(() => response(500, { message: 'boom' })).reader.read()).code, 'SHOPIFY_STATUS_UNAVAILABLE');
  assert.equal((await readerWith(() => response(401, new Error('no body'))).reader.read()).code, 'SHOPIFY_STATUS_UNAVAILABLE');
  assert.equal((await readerWith(() => null).reader.read()).code, 'SHOPIFY_STATUS_UNAVAILABLE');

  assert.equal((await readerWith(() => response(200, new Error('not json'))).reader.read()).code, 'SHOPIFY_STATUS_INVALID');
  assert.equal((await readerWith(() => response(200, { ok: true })).reader.read()).code, 'SHOPIFY_STATUS_INVALID');
});

test('normalizeShopifyStatusRow turns a DB row into the screen shape and keeps a real zero', () => {
  const row = normalizeShopifyStatusRow(ROW);
  assert.deepEqual(row, {
    shop: 'fedwyb-x1.myshopify.com',
    products: { total: 5, published: 1 },
    orders: { queue_pending: 0, last_poll_at: '2026-12-25T12:35:29.000Z' },
    margin_guard: {
      at: '2026-12-25T12:31:22.000Z',
      ok: true,
      apply: false,
      changes: 0,
      skipped: 5,
      min_margin: 0.3
    },
    synced_at: '2026-12-25T12:55:00.000Z'
  });
});

test('normalizeShopifyStatusRow rejects bad values to null instead of inventing zeros', () => {
  const row = normalizeShopifyStatusRow({
    shop: '  fedwyb-x1.myshopify.com  ',
    products_total: -1,
    products_published: '1.5',
    queue_pending: '12',
    last_order_poll_at: 'not a date',
    margin_guard_at: '',
    margin_guard_ok: 'true',
    margin_guard_apply: 0,
    margin_guard_changes: 2,
    margin_guard_skipped: null,
    margin_guard_min_margin: '1.5',
    synced_at: 'bad'
  });
  assert.equal(row.products.total, null);
  assert.equal(row.products.published, null);
  assert.equal(row.orders.queue_pending, 12);
  assert.equal(row.orders.last_poll_at, null);
  assert.equal(row.margin_guard.at, null);
  assert.equal(row.margin_guard.ok, null);
  assert.equal(row.margin_guard.apply, null);
  assert.equal(row.margin_guard.changes, 2);
  assert.equal(row.margin_guard.skipped, null);
  assert.equal(row.margin_guard.min_margin, null);
  assert.equal(row.synced_at, null);

  // 아무 값도 없으면 행이 없는 것과 같다 — 0으로 채우지 않는다.
  assert.equal(normalizeShopifyStatusRow({ id: 1, shop: 'x' }), null);
  assert.equal(normalizeShopifyStatusRow({ shop: 'x', products_total: null, queue_pending: null }), null);
  for (const bad of [null, undefined, 'row', 5, []]) {
    assert.equal(normalizeShopifyStatusRow(bad), null, JSON.stringify(bad));
  }
  // 시각만 있어도 쓸 수 있는 스냅샷이다.
  const onlyTime = normalizeShopifyStatusRow({ id: 1, last_order_poll_at: '2026-12-25T12:35:29Z' });
  assert.equal(onlyTime.orders.last_poll_at, '2026-12-25T12:35:29.000Z');
  assert.equal(onlyTime.margin_guard, null);
  // 숫자 문자열 select 결과도 받는다.
  assert.equal(normalizeShopifyStatusRow({ products_total: '7' }).products.total, 7);
});

test('loadShopifyStatusView: a row answers source=shopify_status with checked_at and no service key', async () => {
  const payload = await loadShopifyStatusView(Object.assign({
    env: ENV, now: () => NOW, fetchImpl: async () => response(200, [ROW])
  }));
  assert.equal(payload.ok, true);
  assert.equal(payload.source, 'shopify_status');
  assert.equal(payload.reason, null);
  assert.equal(payload.checked_at, new Date(NOW).toISOString());
  assert.equal(payload.products.total, 5);
  assert.equal(payload.products.published, 1);
  assert.equal(payload.orders.queue_pending, 0);
  assert.equal(payload.orders.last_poll_at, '2026-12-25T12:35:29.000Z');
  assert.equal(payload.margin_guard.ok, true);
  assert.equal(payload.margin_guard.apply, false);
  assert.equal(payload.margin_guard.changes, 0);
  assert.equal(payload.margin_guard.skipped, 5);
  assert.equal(payload.margin_guard.min_margin, 0.3);
  assert.equal(JSON.stringify(payload).includes('test-service-key'), false);
});

test('loadShopifyStatusView: every failure becomes nulls and a reason code, never a throw', async () => {
  const timeoutError = new Error('timed out');
  timeoutError.name = 'TimeoutError';
  const cases = [
    [{ env: {}, fetchImpl: async () => { throw new Error('must not fetch'); } }, 'SHOPIFY_STATUS_NOT_CONFIGURED'],
    [{ env: ENV, fetchImpl: async () => response(200, []) }, 'SHOPIFY_STATUS_EMPTY'],
    [{ env: ENV, fetchImpl: async () => response(200, [{ id: 1, shop: 'x' }]) }, 'SHOPIFY_STATUS_EMPTY'],
    [{ env: ENV, fetchImpl: async () => { throw timeoutError; } }, 'SHOPIFY_STATUS_TIMEOUT'],
    [{ env: ENV, fetchImpl: async () => response(404, { code: 'PGRST205', message: 'schema cache' }) }, 'SHOPIFY_STATUS_TABLE_MISSING'],
    [{ env: ENV, fetchImpl: async () => response(500, { message: 'boom' }) }, 'SHOPIFY_STATUS_UNAVAILABLE']
  ];
  for (const [options, reason] of cases) {
    const payload = await loadShopifyStatusView(Object.assign({ now: () => NOW }, options));
    assert.equal(payload.ok, true, reason);
    assert.equal(payload.source, 'unavailable');
    assert.equal(payload.reason, reason);
    assert.equal(payload.checked_at, new Date(NOW).toISOString());
    assert.equal(payload.shop, null);
    assert.deepEqual(payload.products, { total: null, published: null });
    assert.deepEqual(payload.orders, { queue_pending: null, last_poll_at: null });
    assert.equal(payload.margin_guard, null);
    assert.equal(payload.synced_at, null);
  }
});

test('emptyShopifyStatusView defaults to NOT_CONFIGURED and accepts a reason and clock', () => {
  const fallback = emptyShopifyStatusView('', NOW);
  assert.equal(fallback.reason, 'SHOPIFY_STATUS_NOT_CONFIGURED');
  assert.equal(fallback.checked_at, new Date(NOW).toISOString());
  assert.equal(fallback.products.total, null);
  assert.equal(emptyShopifyStatusView('SHOPIFY_STATUS_TIMEOUT').reason, 'SHOPIFY_STATUS_TIMEOUT');
});
