/* /api/catalog/feed — 공개 상품 피드(읽기 전용 JSON).
 *
 * 고정하는 것:
 *   1) /api/catalog과 같은 가격·재고 오버레이에서 나온다(가격의 단일 소스).
 *   2) 아이템은 공개 필드만 싣는다 — 원가·수수료·공헌익·마진·sheet_status·내부 플래그 없음.
 *   3) availability는 in_stock / sold_out 둘 중 하나, 모르는 stock은 null(0 아님).
 *   4) DB 장애·타임아웃·미설정·빈 테이블은 정적 카탈로그로 200(fail-safe).
 *   5) 핸들러: GET·HEAD 200, POST 405, ?format=json 200, 모르는 format 400.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { publicCatalog, applyInventoryOverlay } from '../lib/catalog.mjs';
import { loadPublicCatalogWithRows } from '../lib/catalog-inventory.mjs';
import {
  FEED_VERSION, FEED_CURRENCY, FEED_SUPPORTED_FORMATS, FEED_STOCK_UNKNOWN, FEED_NOTES,
  feedAvailability, buildCatalogFeed, loadCatalogFeed
} from '../lib/catalog-feed.mjs';
import { createCatalogFeedHandler, requestedFeedFormat } from '../api/catalog/feed.js';

const ENV = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'test-service-key' };
const T1 = '2026-12-25T09:00:00.000Z';
const T2 = '2026-12-25T09:05:00.000Z';
const NOW = new Date('2026-12-27T00:00:00.000Z');
const CAFE24_URL = 'https://korual.cafe24.com/product/detail.html?product_no=13';
const FORBIDDEN = ['unit_cost', 'commission', 'contribution', 'margin', 'sheet_status', 'flags', 'test-service-key'];

function rowsFor(states) {
  return Object.entries(states).map(([sku, availability]) => ({
    sku: sku,
    sheet_status: availability === 'on_sale' ? '판매중' : (availability === 'preparing' ? '판매준비' : '품절'),
    availability: availability,
    updated_at: T1
  }));
}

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

function feedRes() {
  const headers = {};
  return {
    headers: headers,
    statusCode: null,
    body: null,
    setHeader(name, value) { headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test('feed: 정적 카탈로그를 표준 아이템 3개로 바꾸고 공개 필드만 싣는다', () => {
  const feed = buildCatalogFeed(publicCatalog(), { now: NOW });

  assert.equal(feed.ok, true);
  assert.equal(feed.feed_version, FEED_VERSION);
  assert.equal(feed.feed_version, '1');
  assert.equal(feed.catalog_version, '2026-12-25');
  assert.equal(feed.generated_at, '2026-12-27T00:00:00.000Z');
  assert.equal(feed.currency, 'KRW');
  assert.equal(feed.currency, FEED_CURRENCY);
  assert.deepEqual(feed.store, { name: 'KORUAL', url: CAFE24_URL });
  assert.deepEqual(feed.inventory, { source: 'static_catalog', synced_at: null });
  assert.deepEqual(feed.notes, FEED_NOTES.slice());
  assert.equal(FEED_SUPPORTED_FORMATS.includes('json'), true);

  assert.deepEqual(feed.items.map((item) => item.sku), ['P000000N', 'P000000N-2', 'P000000N-4']);
  assert.deepEqual(feed.items.map((item) => item.price), [42000, 75600, 142800]);
  assert.deepEqual(feed.items.map((item) => item.currency), ['KRW', 'KRW', 'KRW']);
  assert.deepEqual(feed.items.map((item) => item.availability), ['sold_out', 'sold_out', 'sold_out']);
  assert.deepEqual(feed.items.map((item) => item.catalog_availability), ['sold_out', 'sold_out', 'sold_out']);
  assert.deepEqual(feed.items.map((item) => item.stock), [null, null, null]);
  assert.deepEqual(feed.items.map((item) => item.url), [CAFE24_URL, CAFE24_URL, CAFE24_URL]);
  assert.deepEqual(feed.items.map((item) => item.updated_at), [null, null, null]);
  assert.deepEqual(feed.items[0], {
    sku: 'P000000N',
    title: 'KORUAL BATH TOWEL 1장(케이스 포함)',
    price: 42000,
    currency: 'KRW',
    availability: 'sold_out',
    catalog_availability: 'sold_out',
    stock: FEED_STOCK_UNKNOWN,
    url: CAFE24_URL,
    updated_at: null
  });
  // B2B 단가표(견적 전용)는 피드에 없다.
  const body = JSON.stringify(feed);
  assert.equal(body.includes('P000000N-B2B'), false);
  assert.equal(body.includes('85000'), false);
  for (const word of FORBIDDEN) {
    assert.equal(body.includes(word), false, 'must not leak: ' + word);
  }
});

test('feed: 오버레이의 on_sale은 in_stock, preparing·sold_out은 sold_out이며 SKU별 updated_at을 싣는다', () => {
  const rows = rowsFor({ P000000N: 'on_sale', 'P000000N-2': 'preparing', 'P000000N-4': 'sold_out' });
  rows[1].updated_at = T2;
  const catalog = applyInventoryOverlay(publicCatalog(), rows);
  const feed = buildCatalogFeed(catalog, { rows: rows, now: NOW });

  assert.equal(feedAvailability('on_sale'), 'in_stock');
  assert.equal(feedAvailability('preparing'), 'sold_out');
  assert.equal(feedAvailability('sold_out'), 'sold_out');
  assert.equal(feedAvailability(undefined), 'sold_out');

  assert.deepEqual(feed.items.map((item) => item.availability), ['in_stock', 'sold_out', 'sold_out']);
  assert.deepEqual(feed.items.map((item) => item.catalog_availability), ['on_sale', 'preparing', 'sold_out']);
  assert.deepEqual(feed.items.map((item) => item.updated_at), [T1, T2, T1]);
  assert.deepEqual(feed.inventory, { source: 'catalog_inventory', synced_at: T2 });
  // 가격은 재고와 무관하게 그대로다.
  assert.deepEqual(feed.items.map((item) => item.price), [42000, 75600, 142800]);
  const body = JSON.stringify(feed);
  for (const word of FORBIDDEN) {
    assert.equal(body.includes(word), false, 'must not leak: ' + word);
  }
});

test('feed: 행의 updated_at이 없거나 깨졌으면 synced_at, 중복 SKU는 가장 최신, 쓰레기 행은 버린다', async () => {
  const rows = [
    null,
    'x',
    [],
    {},
    { sku: '', availability: 'on_sale', updated_at: T1 },
    { sku: 42, availability: 'on_sale', updated_at: T1 },
    { sku: 'NOPE', availability: 'on_sale', updated_at: T1 },
    { sku: 'P000000N', availability: 'on_sale', updated_at: T1 },
    { sku: ' P000000N ', availability: 'on_sale', updated_at: T2 },
    { sku: 'P000000N-2', availability: 'preparing', updated_at: 'not-a-date' },
    { sku: 'P000000N-4', availability: 'sold_out', updated_at: '' }
  ];
  const feed = await loadCatalogFeed({ env: ENV, fetchImpl: async () => response(200, rows), now: NOW });

  assert.equal(feed.inventory.source, 'catalog_inventory');
  assert.equal(feed.inventory.synced_at, T2);
  assert.deepEqual(feed.items.map((item) => item.updated_at), [T2, T2, T2]);
  assert.equal(feed.items[0].availability, 'in_stock');
  assert.equal(feed.items[1].availability, 'sold_out');
  assert.equal(feed.items[1].catalog_availability, 'preparing');
  assert.equal(feed.generated_at, '2026-12-27T00:00:00.000Z');
});

test('loadPublicCatalogWithRows: loadPublicCatalog과 같은 카탈로그에 오버레이 행을 함께 돌려준다', async () => {
  const seen = [];
  const ok = await loadPublicCatalogWithRows({
    env: ENV,
    fetchImpl: async (url) => { seen.push(url); return response(200, rowsFor({ P000000N: 'on_sale' })); }
  });
  assert.equal(ok.payload.variants[0].availability, 'on_sale');
  assert.equal(ok.rows.length, 1);
  assert.equal(ok.rows[0].sku, 'P000000N');
  assert.equal(seen.length, 1);

  const failed = await loadPublicCatalogWithRows({ env: {}, fetchImpl: async () => { throw new Error('must not be called'); } });
  assert.equal(failed.payload.inventory.reason, 'OVERLAY_NOT_CONFIGURED');
  assert.deepEqual(failed.rows, []);
});

test('feed: buildCatalogFeed는 빈 값·잘못된 타입·이상한 variant에도 값을 지어내지 않는다', () => {
  const empty = buildCatalogFeed(null);
  assert.deepEqual(empty.items, []);
  assert.equal(empty.store.url, null);
  assert.equal(empty.catalog_version, null);
  assert.equal(empty.generated_at !== null, true);
  assert.deepEqual(empty.inventory, { source: 'static_catalog', synced_at: null });

  const odd = buildCatalogFeed({
    catalog_version: 9,
    variants: [
      null,
      'x',
      [],
      { sku: '   ' },
      { sku: 'P1', name: '', price: 1.5, availability: 'preparing' },
      { sku: 'P2', name: '  Two  ', price: 1000 }
    ],
    buy_channels: [{ url: 'http://insecure.example' }, { url: '   ' }, { url: 'https://shop.example/p?no=1' }],
    inventory: { source: 42, synced_at: 'nope', reason: '' }
  }, { now: 'not-a-date' });
  assert.deepEqual(odd.items, [
    {
      sku: 'P1', title: 'P1', price: null, currency: 'KRW', availability: 'sold_out',
      catalog_availability: 'preparing', stock: null, url: 'https://shop.example/p?no=1', updated_at: null
    },
    {
      sku: 'P2', title: 'Two', price: 1000, currency: 'KRW', availability: 'sold_out',
      catalog_availability: null, stock: null, url: 'https://shop.example/p?no=1', updated_at: null
    }
  ]);
  assert.equal(odd.catalog_version, null);
  assert.equal(odd.generated_at, null);
  assert.deepEqual(odd.inventory, { source: 'static_catalog', synced_at: null });

  const noChannel = buildCatalogFeed({ variants: [], buy_channels: 'nope' });
  assert.equal(noChannel.store.url, null);
  const badRows = buildCatalogFeed(publicCatalog(), { rows: 'nope' });
  assert.deepEqual(badRows.items.map((item) => item.updated_at), [null, null, null]);
});

test('feed: 미설정·네트워크 오류·타임아웃·HTTP 오류·깨진 JSON·빈 테이블·쓰레기 행은 정적 카탈로그로 떨어진다', async () => {
  const timeout = new Error('timed out'); timeout.name = 'TimeoutError';

  const cases = [
    { options: { env: {} }, reason: 'OVERLAY_NOT_CONFIGURED' },
    { options: { env: ENV, fetchImpl: async () => { throw new Error('ECONNREFUSED'); } }, reason: 'OVERLAY_UNAVAILABLE' },
    { options: { env: ENV, fetchImpl: async () => { throw timeout; } }, reason: 'OVERLAY_TIMEOUT' },
    { options: { env: ENV, fetchImpl: async () => response(500, {}) }, reason: 'OVERLAY_UNAVAILABLE' },
    { options: { env: ENV, fetchImpl: async () => response(200, new SyntaxError('bad json')) }, reason: 'OVERLAY_INVALID' },
    { options: { env: ENV, fetchImpl: async () => response(200, { rows: [] }) }, reason: 'OVERLAY_INVALID' },
    { options: { env: ENV, fetchImpl: async () => response(200, []) }, reason: 'OVERLAY_EMPTY' },
    { options: { env: ENV, fetchImpl: async () => response(200, [{ sku: 'NOPE', availability: 'on_sale' }]) }, reason: 'OVERLAY_NO_USABLE_ROWS' }
  ];

  for (const item of cases) {
    const feed = await loadCatalogFeed(Object.assign({ now: NOW }, item.options));
    assert.equal(feed.ok, true, item.reason);
    assert.deepEqual(feed.inventory, { source: 'static_catalog', synced_at: null, reason: item.reason });
    assert.equal(feed.items.length, 3, item.reason);
    assert.deepEqual(feed.items.map((entry) => entry.availability), ['sold_out', 'sold_out', 'sold_out']);
    assert.deepEqual(feed.items.map((entry) => entry.price), [42000, 75600, 142800]);
    assert.equal(JSON.stringify(feed).includes('test-service-key'), false);
    assert.equal(JSON.stringify(feed).includes('unit_cost'), false);
  }
});

test('format: ?format=json이 기본이고 req.query·req.url 둘 다 읽으며 모르는 형식은 그대로 돌려준다', () => {
  assert.equal(requestedFeedFormat(null), 'json');
  assert.equal(requestedFeedFormat(undefined), 'json');
  assert.equal(requestedFeedFormat({}), 'json');
  assert.equal(requestedFeedFormat({ method: 'GET' }), 'json');
  assert.equal(requestedFeedFormat({ url: '/api/catalog/feed' }), 'json');
  assert.equal(requestedFeedFormat({ url: '/api/catalog/feed?foo=1' }), 'json');
  assert.equal(requestedFeedFormat({ url: '/api/catalog/feed?format=' }), 'json');
  assert.equal(requestedFeedFormat({ url: '/api/catalog/feed?format=json' }), 'json');
  assert.equal(requestedFeedFormat({ url: '/api/catalog/feed?format=XML' }), 'xml');
  assert.equal(requestedFeedFormat({ query: {} }), 'json');
  assert.equal(requestedFeedFormat({ query: { format: ' json ' } }), 'json');
  assert.equal(requestedFeedFormat({ query: { format: '' } }), 'json');
  assert.equal(requestedFeedFormat({ query: { format: null } }), 'json');
  assert.equal(requestedFeedFormat({ query: { format: 'xml' }, url: '/api/catalog/feed?format=json' }), 'xml');
  assert.equal(requestedFeedFormat({ query: { format: ['json', 'xml'] } }), 'json');
  assert.equal(requestedFeedFormat({ query: null, url: '/api/catalog/feed?format=json' }), 'json');
  assert.equal(requestedFeedFormat({ query: 'nope', url: '/api/catalog/feed?format=json' }), 'json');
  assert.equal(requestedFeedFormat({ url: 42 }), 'json');
});

test('handler: GET·HEAD 200과 Cache-Control, POST 405, format=json 200, 모르는 format 400', async () => {
  const calls = [];
  const handler = createCatalogFeedHandler({
    env: ENV,
    now: NOW,
    fetchImpl: async (url) => { calls.push(url); return response(200, rowsFor({ P000000N: 'on_sale' })); }
  });

  const get = feedRes();
  await handler({ method: 'GET' }, get);
  assert.equal(get.statusCode, 200);
  assert.equal(get.body.ok, true);
  assert.equal(get.body.items[0].sku, 'P000000N');
  assert.equal(get.body.items[0].availability, 'in_stock');
  assert.equal(get.body.inventory.source, 'catalog_inventory');
  assert.equal(get.headers['Cache-Control'], 'public, max-age=60, s-maxage=300');
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\/rest\/v1\/catalog_inventory\?/);

  const head = feedRes();
  await handler({ method: 'HEAD' }, head);
  assert.equal(head.statusCode, 200);
  assert.equal(head.body.items.length, 3);

  for (const req of [
    { method: 'GET', url: '/api/catalog/feed?format=json' },
    { method: 'GET', query: { format: 'json' } },
    { method: 'GET', query: { format: ['json'] } }
  ]) {
    const okRes = feedRes();
    await handler(req, okRes);
    assert.equal(okRes.statusCode, 200, JSON.stringify(req));
    assert.equal(okRes.body.ok, true);
  }

  const post = feedRes();
  await handler({ method: 'POST' }, post);
  assert.equal(post.statusCode, 405);
  assert.deepEqual(post.body, { ok: false, error: 'METHOD_NOT_ALLOWED' });

  const bad = feedRes();
  await handler({ method: 'GET', query: { format: 'xml' } }, bad);
  assert.equal(bad.statusCode, 400);
  assert.deepEqual(bad.body, { ok: false, error: 'UNSUPPORTED_FORMAT', format: 'xml', supported: ['json'] });
  assert.equal(bad.headers['Cache-Control'], 'no-store');

  const longBad = feedRes();
  await handler({ method: 'GET', url: '/api/catalog/feed?format=' + 'x'.repeat(40) }, longBad);
  assert.equal(longBad.statusCode, 400);
  assert.equal(longBad.body.format.length, 20);

  // DB가 없어도 핸들러는 200과 정적 카탈로그를 돌려준다.
  const fallback = createCatalogFeedHandler({ env: {}, now: NOW });
  const fallbackRes = feedRes();
  await fallback({ method: 'GET' }, fallbackRes);
  assert.equal(fallbackRes.statusCode, 200);
  assert.equal(fallbackRes.body.inventory.reason, 'OVERLAY_NOT_CONFIGURED');
  assert.deepEqual(fallbackRes.body.items.map((item) => item.availability), ['sold_out', 'sold_out', 'sold_out']);
});

test('routing: Vercel 함수는 platform/api/catalog/feed.js, vercel.json rewrite·Express 라우트와 충돌하지 않는다', async () => {
  const vercel = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const rewrites = Array.isArray(vercel.rewrites) ? vercel.rewrites : [];
  const catchAllAt = rewrites.findIndex((rule) => rule && rule.source === '/(.*)');
  assert.ok(catchAllAt > 0, 'catch-all rewrite is last');
  for (const rule of rewrites.slice(0, catchAllAt)) {
    assert.equal(rule.source === '/api/catalog/feed', false, 'must not soften the feed route: ' + rule.source);
    assert.equal(/catalog/.test(String(rule.source)), false, 'no catalog rewrite: ' + rule.source);
  }
  assert.equal(rewrites[catchAllAt].destination, '/index.html');
  assert.deepEqual(vercel.regions, ['icn1']);

  const server = await readFile(new URL('../../server.js', import.meta.url), 'utf8');
  assert.match(server, /import \{ createCatalogFeedHandler \} from '\.\/platform\/api\/catalog\/feed\.js'/);
  assert.match(server, /app\.all\('\/api\/catalog\/feed'/);
  // `/api/catalog`과 같은 경로 접두사를 쓰지만 Express는 정확 경로 두 개를 따로 맞춘다.
  assert.match(server, /app\.get\('\/api\/catalog',/);
});
