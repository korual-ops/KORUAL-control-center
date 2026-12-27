/* /cc Shopify 스토어 연동 현황 — 04 채널·마케팅의 'Shopify 스토어' 블록 배선.
 *
 * 1) platform/public/cc/shopify-model.js의 순수 변환(없는 값은 null, 0은 0).
 * 2) menu-model.js의 channels 카테고리 항목과 dashboard.html 블록.
 * 3) app.js가 /shopify-status를 부르고 KPI·상태 목록·메모를 그리는지.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  SHOPIFY_UNAVAILABLE_MESSAGE, SHOPIFY_EMPTY_NOTE, shopifyReasonNote, shopifyStatusView
} from '../public/cc/shopify-model.js';
import { categoryById, categoryItemKeys } from '../public/cc/menu-model.js';

const CC = new URL('../public/cc/', import.meta.url);
const read = (name) => readFile(new URL(name, CC), 'utf8');

function bodyWith(extra = {}) {
  return Object.assign({
    ok: true,
    source: 'shopify_status',
    reason: null,
    checked_at: '2026-12-25T12:55:00.000Z',
    shop: 'fedwyb-x1.myshopify.com',
    products: { total: 5, published: 1 },
    orders: { queue_pending: 0, last_poll_at: '2026-12-25T12:35:29.000Z' },
    margin_guard: {
      at: '2026-12-25T12:31:22.000Z', ok: true, apply: false,
      changes: 0, skipped: 5, min_margin: 0.3
    },
    synced_at: '2026-12-25T12:55:00.000Z'
  }, extra);
}

test('shopifyStatusView maps the snapshot and keeps a real zero', () => {
  const view = shopifyStatusView(bodyWith());
  assert.equal(view.available, true);
  assert.equal(view.hasData, true);
  assert.equal(view.message, '');
  assert.equal(view.note, '');
  assert.equal(view.checkedAt, '2026-12-25T12:55:00.000Z');
  assert.equal(view.syncedAt, '2026-12-25T12:55:00.000Z');
  assert.equal(view.shop, 'fedwyb-x1.myshopify.com');
  assert.deepEqual(view.products, { total: 5, published: 1 });
  assert.deepEqual(view.orders, { pending: 0, lastPollAt: '2026-12-25T12:35:29.000Z' });
  assert.deepEqual(view.marginGuard, {
    at: '2026-12-25T12:31:22.000Z', ok: true, apply: false,
    changes: 0, skipped: 5, minMargin: 0.3
  });

  // 0은 실제 값이다 — null과 구분한다.
  const zero = shopifyStatusView(bodyWith({
    products: { total: 0, published: 0 }, orders: { queue_pending: 0, last_poll_at: null },
    margin_guard: null, synced_at: null
  }));
  assert.equal(zero.hasData, true);
  assert.equal(zero.products.total, 0);
  assert.equal(zero.products.published, 0);
  assert.equal(zero.orders.pending, 0);
  assert.equal(zero.orders.lastPollAt, '');
  assert.equal(zero.marginGuard, null);
});

test('shopifyStatusView: missing values stay null and are never turned into zeros', () => {
  const view = shopifyStatusView({
    ok: true, source: 'unavailable', reason: 'SHOPIFY_STATUS_TABLE_MISSING',
    checked_at: '2026-12-25T12:55:00.000Z', shop: null,
    products: { total: null, published: null },
    orders: { queue_pending: null, last_poll_at: null },
    margin_guard: null, synced_at: null
  });
  assert.equal(view.available, true);
  assert.equal(view.hasData, false);
  assert.equal(view.products.total, null);
  assert.equal(view.products.published, null);
  assert.equal(view.orders.pending, null);
  assert.equal(view.orders.lastPollAt, '');
  assert.equal(view.marginGuard, null);
  assert.equal(view.syncedAt, '');
  assert.match(view.note, /shopify_status 테이블이 아직 없습니다/);
  assert.match(view.note, /마이그레이션 SQL 적용/);

  // 본문이 비어 있어도(필드 누락) null로 둔다.
  const sparse = shopifyStatusView({ ok: true, checked_at: '2026-12-25T12:55:00.000Z' });
  assert.equal(sparse.hasData, false);
  assert.equal(sparse.products.total, null);
  assert.equal(sparse.orders.pending, null);
  assert.equal(sparse.note, SHOPIFY_EMPTY_NOTE);

  // 잘못된 타입도 null.
  const bad = shopifyStatusView(bodyWith({
    products: { total: -3, published: '1.5' },
    orders: { queue_pending: 'nope', last_poll_at: 5 },
    margin_guard: { at: 0, ok: 'true', apply: 1, changes: -1, skipped: '2', min_margin: 2 }
  }));
  assert.equal(bad.products.total, null);
  assert.equal(bad.products.published, null);
  assert.equal(bad.orders.pending, null);
  assert.equal(bad.orders.lastPollAt, '5');
  assert.equal(bad.marginGuard.ok, null);
  assert.equal(bad.marginGuard.apply, null);
  assert.equal(bad.marginGuard.changes, null);
  assert.equal(bad.marginGuard.skipped, null);
  assert.equal(bad.marginGuard.minMargin, null);
});

test('shopifyStatusView: API failure is distinguished from an empty snapshot', () => {
  for (const body of [undefined, null, {}, { ok: false, error: 'HTTP_500' }, { ok: 'yes' }]) {
    const view = shopifyStatusView(body);
    assert.equal(view.available, false, JSON.stringify(body));
    assert.equal(view.hasData, false);
    assert.equal(view.message, SHOPIFY_UNAVAILABLE_MESSAGE);
    assert.equal(view.products.total, null);
    assert.equal(view.orders.pending, null);
    assert.equal(view.marginGuard, null);
  }
  assert.equal(shopifyStatusView({ ok: false, error: 'HTTP_500' }).note, '');
  assert.match(shopifyStatusView({ ok: false, reason: 'SHOPIFY_STATUS_TIMEOUT' }).note, /응답이 늦어/);
});

test('shopifyReasonNote explains every reason code and stays quiet on unknown ones', () => {
  assert.match(shopifyReasonNote('SHOPIFY_STATUS_TABLE_MISSING'), /테이블이 아직 없습니다/);
  assert.match(shopifyReasonNote('SHOPIFY_STATUS_NOT_CONFIGURED'), /환경변수/);
  assert.match(shopifyReasonNote('SHOPIFY_STATUS_TIMEOUT'), /응답이 늦어/);
  assert.match(shopifyReasonNote('SHOPIFY_STATUS_UNAVAILABLE'), /연결하지 못해/);
  assert.match(shopifyReasonNote('SHOPIFY_STATUS_INVALID'), /해석하지 못했습니다/);
  assert.equal(shopifyReasonNote('SHOPIFY_STATUS_EMPTY'), SHOPIFY_EMPTY_NOTE);
  assert.equal(shopifyReasonNote('ROLE_FORBIDDEN'), '');
  assert.equal(shopifyReasonNote(null), '');
  assert.equal(shopifyReasonNote(undefined), '');
});

test('the channels menu lists shopify-store as partial after closure and the dashboard block carries the KPIs', async () => {
  const channels = categoryById('channels');
  const item = channels.items.find((entry) => entry.key === 'shopify-store');
  assert.ok(item, 'shopify-store item exists');
  assert.equal(item.state, 'partial');
  assert.match(item.source, /\/api\/operator\/shopify-status/);
  assert.match(item.source, /Shopify Admin API/);
  assert.match(item.source, /5분 동기화/);
  assert.match(item.source, /2026-12-26 라이브 확인/);
  assert.match(item.source, /2026-12-27 00:01 KST 체험 취소·폐쇄/);
  assert.equal(/마이그레이션·동기화 전/.test(item.source), false, 'stale pre-migration note removed');
  assert.match(channels.summary, /Shopify 스토어/);
  assert.ok(categoryItemKeys('channels').includes('shopify-store'));

  const dashboard = await read('dashboard.html');
  assert.match(dashboard, /<p class="cat-desc">[^<]*Shopify 스토어 연동 현황<\/p>/);
  const at = dashboard.indexOf('data-item="shopify-store"');
  assert.notEqual(at, -1);
  const block = dashboard.slice(at, dashboard.indexOf('</section>', at));
  for (const id of [
    'kpiShopifyProducts', 'kpiShopifyPublished', 'kpiShopifyPending',
    'shopifyMarginState', 'shopifyPollState', 'shopifySyncState', 'shopifyNote', 'shopifyClosureNote'
  ]) {
    assert.ok(block.includes('id="' + id + '"'), 'missing id in block: ' + id);
  }
  assert.match(block, /2026-12-27 00:01 KST Shopify 스토어\(fedwyb-x1, KORUAL\) 체험 취소·폐쇄 완료/);
  assert.match(block, /5분 동기화는 2026-12-27 00:54 KST 일시정지/);
  assert.match(block, /<dt>상품 수<\/dt>/);
  assert.match(block, /<dt>공개 상품<\/dt>/);
  assert.match(block, /<dt>위탁 대기 주문<\/dt>/);
  assert.match(block, /마진 가드 마지막 실행/);
  assert.match(block, /마지막 주문 폴링/);
  assert.match(block, /상태 스냅샷 동기화/);
  // 블록은 채널(04) 패널 안에 있다.
  const channelsStart = dashboard.indexOf('data-category-panel="channels"');
  const docsStart = dashboard.indexOf('data-category-panel="docs"');
  assert.ok(channelsStart < at && at < docsStart, 'shopify block sits in 04 채널·마케팅');
});

test('app.js loads /shopify-status and renders the model', async () => {
  const app = await read('app.js');
  assert.match(app, /import \{ shopifyStatusView \} from '\.\/shopify-model\.js'/);
  assert.match(app, /request\("\/shopify-status"\)/);
  assert.match(app, /renderShopifyStatus\(/);
  assert.match(app, /loadShopifyStatus\(/);
  assert.match(app, /Promise\.all\(\[loadSummary\(\), loadPilotBoard\(\), loadShopifyStatus\(\), loadAuditLog\(\), loadCafe24Catalog\(\), loadMarketSnapshots\(\), loadRestockWaitlist\(\)\]\)/);
  assert.match(app, /setKpi\("#kpiShopifyProducts"/);
  assert.match(app, /setKpi\("#kpiShopifyPublished"/);
  assert.match(app, /setKpi\("#kpiShopifyPending"/);
  assert.match(app, /shopifyMarginState/);
  assert.match(app, /shopifyPollState/);
  assert.match(app, /shopifySyncState/);
  assert.match(app, /Shopify 현황을 불러오지 못했습니다/);
});

test('shopify-model.js stays pure (no DOM, network or storage)', async () => {
  const model = await read('shopify-model.js');
  for (const banned of ['document.', 'window.', 'fetch(', 'localStorage', 'sessionStorage']) {
    assert.equal(model.includes(banned), false, 'shopify-model.js must stay pure: ' + banned);
  }
  // cc hub must not ship an email address or phone number.
  assert.equal(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(model), false);
  assert.equal(/01[016789]-?\d{3,4}-?\d{4}/.test(model), false);
});
