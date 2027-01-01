/* /cc Cafe24 자사몰 현황 — 04 채널·마케팅의 'Cafe24 자사몰' 블록 배선.
 *
 * 1) platform/public/cc/cafe24-model.js의 순수 변환(가격·상태 라벨, https 링크만,
 *    inventory 출처/시각·폴백 이유, 빈 상태·오류 안내, 알 수 없는 상태값 차단).
 * 2) menu-model.js의 cafe24-store(partial)·korual-cloud(29건) 상태.
 * 3) dashboard.html 블록과 app.js의 공개 /api/catalog 호출·fail-safe 렌더.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  CAFE24_UNAVAILABLE_MESSAGE,
  CAFE24_EMPTY_MESSAGE,
  CAFE24_UNKNOWN_AVAILABILITY,
  CAFE24_PRICE_UNKNOWN,
  CAFE24_UNKNOWN_SOURCE,
  CAFE24_EMPTY_VARIANTS_NOTE,
  CAFE24_NO_LINK_NOTE,
  CAFE24_BAD_LINK_NOTE,
  CAFE24_INVENTORY_MISSING_NOTE,
  CAFE24_STATIC_NOTE,
  CAFE24_BAD_SOURCE_NOTE,
  CAFE24_AVAILABILITY_LABELS,
  CAFE24_INVENTORY_SOURCE_LABELS,
  cafe24InventoryNote,
  cafe24HttpsUrl,
  cafe24StoreView
} from '../public/cc/cafe24-model.js';
import { categoryById, categoryItemKeys, menuSummary } from '../public/cc/menu-model.js';

const CC = new URL('../public/cc/', import.meta.url);
const read = (name) => readFile(new URL(name, CC), 'utf8');

const STORE_URL = 'https://korual.cafe24.com/product/detail.html?product_no=13';

function bodyWith(extra = {}) {
  return Object.assign({
    ok: true,
    catalog_version: '2026-12-25',
    price_source: { sheet: 'KORUAL_Operations/Products', verified_at: '2026-12-11' },
    product: {
      id: 13,
      code: 'P000000N',
      name: 'KORUAL BATH TOWEL',
      korean_name: '코루알 호텔 타월',
      category: '리빙/타월',
      spec: '코마 40수 무지 180g, 백색, 텍스트 KORUAL 자수',
      packaging: '상상패키지 5호 박스 + 마블 스티커'
    },
    buy_channels: [{
      id: 'cafe24',
      name: '코루알 공식 스토어',
      url: STORE_URL,
      product_no: 13,
      verified_at: '2026-12-12'
    }],
    variants: [
      {
        sku: 'P000000N', name: 'KORUAL BATH TOWEL 1장(케이스 포함)', quantity: 1,
        price: 42000, unit_price: 42000, availability: 'sold_out',
        buy_path: 'sold_out', buy: { state: 'sold_out', channel_id: 'cafe24' }, savings: null
      },
      {
        sku: 'P000000N-2', name: 'KORUAL BATH TOWEL 2장 세트', quantity: 2,
        price: 75600, unit_price: 37800, availability: 'on_sale',
        buy_path: 'channel', buy: { state: 'buy_now', channel_id: 'cafe24' }, savings: null
      },
      {
        sku: 'P000000N-4', name: 'KORUAL BATH TOWEL 4장 세트', quantity: 4,
        price: 142800, unit_price: 35700, availability: 'sold_out',
        buy_path: 'sold_out', buy: { state: 'sold_out', channel_id: 'cafe24' }, savings: null
      }
    ],
    notes: ['B2B 단가는 VAT 별도·배송 포함이며 결제 후 3영업일 출고입니다.'],
    inventory: { source: 'catalog_inventory', synced_at: '2026-12-25T09:25:13.000Z' }
  }, extra);
}

test('cafe24StoreView maps the public catalog: product, https link, version, inventory, mixed variants', () => {
  const view = cafe24StoreView(bodyWith());
  assert.equal(view.available, true);
  assert.equal(view.hasData, true);
  assert.equal(view.message, '');
  assert.equal(view.note, '');
  assert.equal(view.catalogVersion, '2026-12-25');
  assert.equal(view.productName, '코루알 호텔 타월');
  assert.equal(view.productCode, 'P000000N');
  assert.equal(view.productId, 13);
  assert.equal(view.storeName, '코루알 공식 스토어');
  assert.equal(view.storeUrl, STORE_URL);
  assert.equal(view.storeLinkNote, '');
  assert.equal(view.inventorySource, 'catalog_inventory');
  assert.equal(view.inventorySourceLabel, 'catalog_inventory (30분 동기화)');
  assert.equal(view.syncedAt, '2026-12-25T09:25:13.000Z');
  assert.equal(view.inventoryNote, '');
  assert.equal(view.variantsNote, '');
  assert.equal(view.variants.length, 3);
  assert.deepEqual(view.variants[0], {
    sku: 'P000000N', name: 'KORUAL BATH TOWEL 1장(케이스 포함)', quantity: 1,
    price: 42000, priceLabel: '42,000원',
    availability: 'sold_out', availabilityLabel: '품절', tone: 'warn'
  });
  assert.deepEqual(view.variants[1], {
    sku: 'P000000N-2', name: 'KORUAL BATH TOWEL 2장 세트', quantity: 2,
    price: 75600, priceLabel: '75,600원',
    availability: 'on_sale', availabilityLabel: '판매중', tone: 'ok'
  });
  assert.deepEqual(view.counts, { total: 3, onSale: 1, soldOut: 2, preparing: 0, other: 0 });
  assert.deepEqual(CAFE24_AVAILABILITY_LABELS, {
    on_sale: '판매중', in_stock: '판매중', preparing: '판매준비', sold_out: '품절'
  });
  assert.equal(CAFE24_INVENTORY_SOURCE_LABELS.static_catalog, '정적 카탈로그(재고 오버레이 없음)');
});

test('cafe24StoreView: honest Korean availability labels and unknown values never echoed', () => {
  const view = cafe24StoreView(bodyWith({
    variants: [
      { sku: 'A', name: '단품', quantity: 1, price: 0, availability: 'IN_STOCK' },
      { sku: 'B', name: '세트', quantity: 2, price: 42000, availability: 'in_stock' },
      { sku: 'C', name: '준비', quantity: 4, price: 84000, availability: 'preparing' },
      { sku: 'D', name: '품절', quantity: 1, price: 42000, availability: 'sold_out' },
      { sku: 'E', name: '알수없음', quantity: 1, price: 42000, availability: 'weird_status_xyz' },
      null, 'row', [], {},
      { sku: '', name: 'SKU 없음', availability: 'on_sale' },
      { sku: 'F', quantity: 0, price: '42000', availability: null },
      { sku: 'G', quantity: -1, price: -5, availability: 123 }
    ]
  }));
  assert.equal(view.variants.length, 7);
  assert.deepEqual(view.variants.map((v) => v.availabilityLabel), [
    '판매중', '판매중', '판매준비', '품절', CAFE24_UNKNOWN_AVAILABILITY, CAFE24_UNKNOWN_AVAILABILITY, CAFE24_UNKNOWN_AVAILABILITY
  ]);
  // 아는 키만 availability로 남기고, 모르는 값은 원문을 버린다.
  assert.equal(view.variants[0].availability, 'in_stock');
  assert.equal(view.variants[0].tone, 'ok');
  assert.equal(view.variants[0].priceLabel, '0원');
  assert.equal(view.variants[2].tone, 'info');
  assert.equal(view.variants[4].availability, '');
  assert.equal(view.variants[4].tone, 'muted');
  assert.equal(JSON.stringify(view).includes('weird_status_xyz'), false, 'unknown availability text must not surface');
  assert.equal(view.variants[5].price, null);
  assert.equal(view.variants[5].priceLabel, CAFE24_PRICE_UNKNOWN);
  assert.equal(view.variants[5].quantity, null);
  assert.equal(view.variants[6].price, null);
  assert.equal(view.variants[6].quantity, null);
  assert.equal(view.variants[6].availabilityLabel, CAFE24_UNKNOWN_AVAILABILITY);
  assert.deepEqual(view.counts, { total: 7, onSale: 2, soldOut: 1, preparing: 1, other: 3 });
});

test('cafe24StoreView: empty variants and an empty catalog are both honest empty states', () => {
  const noVariants = cafe24StoreView(bodyWith({ variants: [] }));
  assert.equal(noVariants.available, true);
  assert.equal(noVariants.hasData, true);
  assert.equal(noVariants.variantsNote, CAFE24_EMPTY_VARIANTS_NOTE);
  assert.equal(noVariants.variants.length, 0);
  assert.deepEqual(noVariants.counts, { total: 0, onSale: 0, soldOut: 0, preparing: 0, other: 0 });
  assert.equal(noVariants.productName, '코루알 호텔 타월');

  const empty = cafe24StoreView({ ok: true });
  assert.equal(empty.available, true);
  assert.equal(empty.hasData, false);
  assert.equal(empty.message, CAFE24_EMPTY_MESSAGE);
  assert.equal(empty.note, '');
  assert.equal(empty.productName, '');
  assert.equal(empty.productId, null);
  assert.equal(empty.storeUrl, '');
  assert.equal(empty.storeLinkNote, CAFE24_NO_LINK_NOTE);
  assert.equal(empty.inventorySource, '');
  assert.equal(empty.inventorySourceLabel, CAFE24_UNKNOWN_SOURCE);
  assert.equal(empty.inventoryNote, CAFE24_INVENTORY_MISSING_NOTE);
  assert.deepEqual(empty.variants, []);
});

test('sparse catalog fields still count as data, and bad field types stay null/empty', () => {
  const byCode = cafe24StoreView({ ok: true, product: { code: 'P000000N', id: '13', korean_name: null, name: null } });
  assert.equal(byCode.hasData, true);
  assert.equal(byCode.productName, '');
  assert.equal(byCode.productCode, 'P000000N');
  assert.equal(byCode.productId, null);

  const byId = cafe24StoreView({ ok: true, product: { id: 13, korean_name: '' } });
  assert.equal(byId.hasData, true);
  assert.equal(byId.productId, 13);

  const byVariant = cafe24StoreView({ ok: true, product: [], variants: [{ sku: 'X1', availability: 'sold_out' }] });
  assert.equal(byVariant.hasData, true);
  assert.equal(byVariant.productName, '');
  assert.equal(byVariant.variants.length, 1);
  assert.equal(byVariant.variants[0].name, '');
  assert.equal(byVariant.variants[0].priceLabel, CAFE24_PRICE_UNKNOWN);

  const byVersion = cafe24StoreView({ ok: true, product: null, variants: 'nope', catalog_version: '2026-12-25' });
  assert.equal(byVersion.hasData, true);
  assert.equal(byVersion.catalogVersion, '2026-12-25');
  assert.equal(byVersion.variants.length, 0);

  const byUrl = cafe24StoreView({
    ok: true,
    buy_channels: [{ id: 'CAFE24', name: '', url: STORE_URL }]
  });
  assert.equal(byUrl.hasData, true);
  assert.equal(byUrl.storeUrl, STORE_URL);
  assert.equal(byUrl.storeName, 'Cafe24 자사몰');

  const englishName = cafe24StoreView({ ok: true, product: { name: 'KORUAL BATH TOWEL' } });
  assert.equal(englishName.productName, 'KORUAL BATH TOWEL');

  const long = '가'.repeat(200);
  const truncated = cafe24StoreView(bodyWith({
    catalog_version: 'v'.repeat(80),
    product: { korean_name: long },
    buy_channels: [{ id: 'cafe24', name: 'N'.repeat(120), url: STORE_URL }],
    variants: [{ sku: 'S'.repeat(80), name: long, quantity: 1, price: 42000, availability: 'on_sale' }]
  }));
  assert.equal(truncated.catalogVersion.length, 40);
  assert.equal(truncated.productName.length, 120);
  assert.equal(truncated.storeName.length, 80);
  assert.equal(truncated.variants[0].sku.length, 40);
  assert.equal(truncated.variants[0].name.length, 120);
});

test('cafe24HttpsUrl allows only https URLs and the view drops bad channels', () => {
  assert.equal(cafe24HttpsUrl(STORE_URL), STORE_URL);
  assert.equal(cafe24HttpsUrl('HTTPS://korual.cafe24.com/x'), 'https://korual.cafe24.com/x');
  assert.equal(cafe24HttpsUrl('  ' + STORE_URL + '  '), STORE_URL);
  for (const bad of [
    '', null, undefined, 123,
    'http://korual.cafe24.com/product/detail.html?product_no=13',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'ftp://korual.cafe24.com/x',
    '//evil.example/x',
    '/product/detail.html?product_no=13',
    'korual.cafe24.com/product',
    'https://korual.cafe24.com/a b',
    'https://korual.cafe24.com/a\tb',
    'https://korual.cafe24.com/a\u0000b',
    'https://',
    'https://user:pass@korual.cafe24.com/x',
    'https://:pass@korual.cafe24.com/x'
  ]) {
    assert.equal(cafe24HttpsUrl(bad), '', 'must reject: ' + JSON.stringify(bad));
  }

  const js = cafe24StoreView(bodyWith({
    buy_channels: [{ id: 'cafe24', name: '코루알 공식 스토어', url: 'javascript:alert(1)' }]
  }));
  assert.equal(js.storeUrl, '');
  assert.equal(js.storeLinkNote, CAFE24_BAD_LINK_NOTE);
  assert.equal(JSON.stringify(js).includes('javascript:'), false);

  const http = cafe24StoreView(bodyWith({
    buy_channels: [{ id: 'cafe24', url: 'http://korual.cafe24.com/product/detail.html?product_no=13' }]
  }));
  assert.equal(http.storeUrl, '');
  assert.equal(http.storeLinkNote, CAFE24_BAD_LINK_NOTE);

  // 채널 목록이 없거나 모양이 틀리면 링크 없이 안내만 남긴다.
  for (const channels of [undefined, [], [null, 'x', []], 'cafe24']) {
    const noLink = cafe24StoreView(bodyWith({ buy_channels: channels }));
    assert.equal(noLink.storeUrl, '', JSON.stringify(channels));
    assert.equal(noLink.storeLinkNote, CAFE24_NO_LINK_NOTE);
    assert.equal(noLink.storeName, '');
  }

  // cafe24 id가 없으면 첫 번째 유효 채널을 쓴다.
  const fallback = cafe24StoreView(bodyWith({
    buy_channels: [{ id: 'other', name: '다른 채널', url: 'https://shop.example/p/1' }]
  }));
  assert.equal(fallback.storeUrl, 'https://shop.example/p/1');
  assert.equal(fallback.storeName, '다른 채널');
});

test('cafe24StoreView: inventory source, sync time and static fallback reasons', () => {
  const missing = cafe24StoreView(bodyWith({ inventory: undefined }));
  assert.equal(missing.inventorySource, '');
  assert.equal(missing.inventorySourceLabel, CAFE24_UNKNOWN_SOURCE);
  assert.equal(missing.syncedAt, '');
  assert.equal(missing.inventoryNote, CAFE24_INVENTORY_MISSING_NOTE);

  const arrayInventory = cafe24StoreView(bodyWith({ inventory: [] }));
  assert.equal(arrayInventory.inventorySource, '');
  assert.equal(arrayInventory.inventoryNote, CAFE24_INVENTORY_MISSING_NOTE);

  const emptyInventory = cafe24StoreView(bodyWith({ inventory: {} }));
  assert.equal(emptyInventory.inventorySource, '');
  assert.equal(emptyInventory.inventoryNote, CAFE24_BAD_SOURCE_NOTE);
  assert.equal(emptyInventory.syncedAt, '');

  const unknownSource = cafe24StoreView(bodyWith({ inventory: { source: 'manual', synced_at: '2026-12-25T09:25:13Z' } }));
  assert.equal(unknownSource.inventorySource, '');
  assert.equal(unknownSource.inventorySourceLabel, CAFE24_UNKNOWN_SOURCE);
  assert.equal(unknownSource.inventoryNote, CAFE24_BAD_SOURCE_NOTE);
  assert.equal(unknownSource.syncedAt, '2026-12-25T09:25:13.000Z');

  const staticFallback = cafe24StoreView(bodyWith({
    inventory: { source: 'STATIC_CATALOG', reason: 'OVERLAY_TIMEOUT', synced_at: 'not-a-date' }
  }));
  assert.equal(staticFallback.inventorySource, 'static_catalog');
  assert.equal(staticFallback.inventorySourceLabel, '정적 카탈로그(재고 오버레이 없음)');
  assert.match(staticFallback.inventoryNote, /Supabase 응답이 늦어/);
  assert.equal(staticFallback.syncedAt, '');

  const staticBare = cafe24StoreView(bodyWith({ inventory: { source: 'static_catalog', synced_at: null } }));
  assert.equal(staticBare.inventoryNote, CAFE24_STATIC_NOTE);
  assert.equal(staticBare.syncedAt, '');

  // 알려진 6개 폴백 이유 코드 + 모르는 코드.
  assert.match(cafe24InventoryNote('OVERLAY_NOT_CONFIGURED'), /환경변수/);
  assert.match(cafe24InventoryNote('OVERLAY_TIMEOUT'), /응답이 늦어/);
  assert.match(cafe24InventoryNote('OVERLAY_UNAVAILABLE'), /연결하지 못해/);
  assert.match(cafe24InventoryNote('OVERLAY_INVALID'), /해석하지 못해/);
  assert.match(cafe24InventoryNote('OVERLAY_EMPTY'), /재고 행이 없어/);
  assert.match(cafe24InventoryNote('OVERLAY_NO_USABLE_ROWS'), /반영할 수 있는 재고가 없어/);
  assert.equal(cafe24InventoryNote('SOMETHING_ELSE'), '');
  assert.equal(cafe24InventoryNote(null), '');
  assert.equal(cafe24InventoryNote(undefined), '');
});

test('cafe24StoreView: API failure and null input are distinguished from an empty catalog', () => {
  for (const body of [undefined, null, {}, [], 'nope', { ok: false, error: 'HTTP_500' }, { ok: 'yes' }]) {
    const view = cafe24StoreView(body);
    assert.equal(view.available, false, JSON.stringify(body));
    assert.equal(view.hasData, false);
    assert.equal(view.message, CAFE24_UNAVAILABLE_MESSAGE);
    assert.equal(view.note, '');
    assert.equal(view.catalogVersion, '');
    assert.equal(view.productName, '');
    assert.equal(view.storeUrl, '');
    assert.equal(view.storeLinkNote, '');
    assert.equal(view.inventorySourceLabel, '');
    assert.equal(view.inventoryNote, '');
    assert.deepEqual(view.variants, []);
    assert.deepEqual(view.counts, { total: 0, onSale: 0, soldOut: 0, preparing: 0, other: 0 });
  }
  // 오류 응답에 이유 코드가 있으면 메모로 남긴다.
  assert.match(cafe24StoreView({ ok: false, reason: 'OVERLAY_TIMEOUT' }).note, /응답이 늦어/);
  assert.match(cafe24StoreView({ ok: false, reason: 'OVERLAY_NOT_CONFIGURED' }).note, /환경변수/);
});

test('menu-model: cafe24-store becomes partial and korual-cloud count is corrected to 29', () => {
  const channels = categoryById('channels');
  const cafe24 = channels.items.find((entry) => entry.key === 'cafe24-store');
  assert.ok(cafe24, 'cafe24-store item exists');
  assert.equal(cafe24.label, 'Cafe24 자사몰');
  assert.equal(cafe24.state, 'partial');
  assert.equal(
    cafe24.source,
    '공개 /api/catalog(Supabase catalog_inventory 30분 동기화) — 상품 13 옵션별 가격·품절 현황(주문·결제 API는 메일 파싱 우회 중)'
  );
  assert.ok(categoryItemKeys('channels').includes('cafe24-store'));

  const docs = categoryById('docs');
  const cloud = docs.items.find((entry) => entry.key === 'korual-cloud');
  assert.equal(cloud.state, 'partial');
  assert.match(cloud.source, /비민감 사업 문서 29건\(2027-01-01 기준\)/);
  assert.equal(/19건|2026-12-23 기준|22건|2026-12-26 기준/.test(cloud.source), false);

  // PR #104(audit-log)는 live로 머지된 뒤 그대로 유지하고, 이번 PR은 다른 항목만 바꾼다.
  const audit = categoryById('system').items.find((entry) => entry.key === 'audit-log');
  assert.equal(audit.state, 'live');
  assert.match(audit.source, /operator_audit_log/);

  assert.deepEqual(menuSummary(), { total: 32, live: 14, partial: 10, planned: 8 });
});

test('dashboard carries the Cafe24 block inside 04 채널·마케팅 with unique ids and no planned pill', async () => {
  const dashboard = await read('dashboard.html');
  const channelsStart = dashboard.indexOf('data-category-panel="channels"');
  const at = dashboard.indexOf('data-item="cafe24-store"');
  const docsStart = dashboard.indexOf('data-category-panel="docs"');
  assert.ok(channelsStart !== -1 && at > channelsStart && at < docsStart, 'cafe24 block sits in 04 채널·마케팅');
  const block = dashboard.slice(at, dashboard.indexOf('</section>', at));

  assert.match(block, /<h2>Cafe24 자사몰<\/h2>/);
  for (const id of [
    'kpiCafe24OnSale', 'kpiCafe24SoldOut', 'kpiCafe24Variants',
    'cafe24Product', 'cafe24CatalogVersion', 'cafe24SyncSource', 'cafe24SyncTime',
    'cafe24Variants', 'cafe24Note', 'cafe24StoreLink', 'cafe24ReminderNote'
  ]) {
    assert.ok(block.includes('id="' + id + '"'), 'missing id in block: ' + id);
  }
  assert.match(block, /<dt>판매중<\/dt>/);
  assert.match(block, /<dt>품절<\/dt>/);
  assert.match(block, /<dt>판매 옵션<\/dt>/);
  assert.match(block, /<th>옵션<\/th><th>SKU<\/th><th>가격<\/th><th>상태<\/th>/);
  assert.match(block, /id="cafe24StoreLink" target="_blank" rel="noopener" hidden/);
  assert.equal(/준비 중/.test(block), false);
  assert.equal(/실시간 연동은 아직 없습니다/.test(block), false);
  // 리마인드 Me 종료 메모는 남긴다(날짜가 지나면 서버 없이도 알 수 있게).
  assert.match(block, /리마인드 Me/);
  assert.match(block, /2027-01-20/);
  assert.equal(/D-30/.test(block), false, 'stale D-day count removed');

  // 카드 외 다른 블록의 KORUAL_CLOUD 건수도 같은 실측으로 맞춘다.
  const cloudAt = dashboard.indexOf('data-item="korual-cloud"');
  const cloudBlock = dashboard.slice(cloudAt, dashboard.indexOf('</section>', cloudAt));
  assert.match(cloudBlock, /비민감 사업 문서 29건/);
  assert.match(cloudBlock, /29건은 2027-01-01 기준/);
  assert.equal(/19건|2026-12-23 기준|22건|2026-12-26 기준/.test(cloudBlock), false);

  const ids = [...dashboard.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'element ids are unique');
});

test('app.js loads GET /api/catalog fail-safe and renders the Cafe24 block without HTML injection', async () => {
  const app = await read('app.js');
  assert.match(app, /import \{ cafe24StoreView \} from '\.\/cafe24-model\.js'/);
  assert.match(app, /fetch\("\/api\/catalog", \{ cache: "no-store" \}\)/);
  assert.match(app, /function renderCafe24Store\(body\)/);
  assert.match(app, /function loadCafe24Catalog\(\)/);
  assert.match(app, /cafe24StoreView\(body\)/);
  for (const sel of [
    '#kpiCafe24OnSale', '#kpiCafe24SoldOut', '#kpiCafe24Variants',
    '#cafe24Product', '#cafe24CatalogVersion', '#cafe24SyncSource', '#cafe24SyncTime',
    '#cafe24Variants', '#cafe24StoreLink', '#cafe24Note'
  ]) {
    assert.ok(app.includes('"' + sel + '"'), 'app.js binds ' + sel);
  }
  assert.match(app, /link\.href = view\.storeUrl/);
  assert.match(app, /link\.removeAttribute\("href"\)/);
  assert.match(app, /Cafe24 자사몰 현황을 불러오지 못했습니다/);
  assert.match(app, /다른 패널은 정상입니다/);

  // refresh는 요약·파일럿·Shopify와 함께 공개 카탈로그를 부르지만,
  // 연결 배지 조건에는 카탈로그를 넣지 않는다(fail-safe).
  const refresh = app.slice(app.indexOf('function refresh()'), app.indexOf('/* 헤더 커밋 배지'));
  assert.match(refresh, /Promise\.all\(\[loadSummary\(\), loadPilotBoard\(\), loadShopifyStatus\(\), loadAuditLog\(\), loadCafe24Catalog\(\), loadMarketSnapshots\(\), loadRestockWaitlist\(\)\]\)/);
  assert.match(refresh, /var cafe24 = all\[4\]/);
  assert.match(refresh, /if \(result\.ok && summary\.ok && pilot\.ok && shopify\.ok && audit\.ok && market\.ok && restock\.ok\) \{/);
  assert.match(refresh, /if \(!cafe24\.ok\)/);

  // 렌더 함수는 HTML 문자열을 넣지 않는다(textContent·createElement만).
  const renderFn = app.slice(app.indexOf('function renderCafe24Store(body)'), app.indexOf('function loadCafe24Catalog()'));
  const innerHtmlAssigns = [...renderFn.matchAll(/innerHTML\s*=\s*([^;]+);/g)].map((m) => m[1].trim());
  assert.deepEqual(innerHtmlAssigns, ['""'], 'only innerHTML = "" clearing is allowed');
  assert.equal(/innerHTML\s*\+=/.test(renderFn), false);
  assert.equal(renderFn.includes('insertAdjacentHTML'), false);
  assert.equal(renderFn.includes('document.write'), false);
  assert.match(renderFn, /el\("span", "pill tone-" \+ v\.tone, v\.availabilityLabel\)/);
});

test('cafe24-model.js stays pure and ships no personal data', async () => {
  const model = await read('cafe24-model.js');
  for (const banned of ['document.', 'window.', 'fetch(', 'localStorage', 'sessionStorage', 'innerHTML']) {
    assert.equal(model.includes(banned), false, 'cafe24-model.js must stay pure: ' + banned);
  }
  assert.equal(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(model), false);
  assert.equal(/01[016789]-?\d{3,4}-?\d{4}/.test(model), false);
});
