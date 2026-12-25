/* 카탈로그 재고 오버레이 — 시트 Inventory가 Supabase `catalog_inventory`를 거쳐
 * /api/catalog에만 닿는 범위를 고정한다.
 *
 * 2026-12-25 기준: Inventory 세 SKU 재고 0·품절. 재고가 들어오면 단품은 on_sale,
 * 세트는 preparing이 된다(4장의 PACKAGING_VOLUME_EXCEEDED는 그대로).
 * 핵심 약속은 셋이다:
 *   1) 오버레이는 availability·구매 상태·재고 메모만 바꾼다 — 가격·B2B·채널 불변.
 *   2) DB·테이블·타임아웃·잘못된 행은 전부 정적 카탈로그로 떨어진다(fail-safe).
 *   3) 서비스 키와 sheet_status는 공개 응답에 새지 않는다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  publicCatalog, operatorCatalog, applyInventoryOverlay, inventoryOverlayMap,
  overlaySyncedAt, stockNote
} from '../lib/catalog.mjs';
import {
  createInventoryOverlayReader, loadPublicCatalog, loadOperatorCatalog,
  DEFAULT_INVENTORY_TIMEOUT_MS
} from '../lib/catalog-inventory.mjs';
import { createCatalogHandler } from '../api/catalog.js';

const ENV = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'test-service-key' };
const T1 = '2026-12-25T09:00:00.000Z';
const T2 = '2026-12-25T09:05:00.000Z';

function rowsFor(states) {
  // states: { sku: availability }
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

function readerWith(handler, env = ENV, extra = {}) {
  const calls = [];
  const reader = createInventoryOverlayReader(Object.assign({
    env: env,
    fetchImpl: async (url, init) => {
      calls.push({ url: url, init: init });
      return handler(url, init);
    }
  }, extra));
  return { reader, calls };
}

test('overlay: 재고가 들어오면 단품은 buy_now, 세트는 option_pending, 품절은 sold_out', () => {
  const base = publicCatalog();
  const rows = rowsFor({ P000000N: 'on_sale', 'P000000N-2': 'preparing', 'P000000N-4': 'sold_out' });
  rows[0].updated_at = T1;
  rows[1].updated_at = T2;
  const merged = applyInventoryOverlay(base, rows);

  const bySku = Object.fromEntries(merged.variants.map((variant) => [variant.sku, variant]));
  assert.equal(bySku.P000000N.availability, 'on_sale');
  assert.equal(bySku.P000000N.buy_path, 'channel');
  assert.deepEqual(bySku.P000000N.buy, { state: 'buy_now', channel_id: 'cafe24' });
  assert.equal(bySku['P000000N-2'].availability, 'preparing');
  assert.equal(bySku['P000000N-2'].buy_path, 'not_yet_on_sale');
  assert.equal(bySku['P000000N-2'].buy.state, 'option_pending');
  assert.equal(bySku['P000000N-2'].buy.channel_id, 'cafe24');
  assert.equal(bySku['P000000N-4'].availability, 'sold_out');
  assert.equal(bySku['P000000N-4'].buy_path, 'sold_out');
  assert.equal(bySku['P000000N-4'].buy.state, 'sold_out');

  // 가격·절감액·B2B·채널은 그대로다 — 재고는 가격 결정이 아니다.
  assert.deepEqual(merged.variants.map((variant) => variant.price), [42000, 75600, 142800]);
  assert.deepEqual(merged.b2b, base.b2b);
  assert.deepEqual(merged.buy_channels, base.buy_channels);
  assert.equal(merged.catalog_version, '2026-12-25');
  assert.deepEqual(merged.inventory, { source: 'catalog_inventory', synced_at: T2 });

  // 재고 메모가 상태를 말한다. 공개 응답에는 sheet_status가 없어야 한다.
  const notes = merged.notes.join(' ');
  assert.match(notes, /1장 단품 판매 중/);
  assert.match(notes, /2장 세트 판매 준비 중/);
  assert.match(notes, /4장 세트 품절/);
  assert.match(notes, /4장 세트는 현재 박스 규격으로 포장할 수 없습니다/);
  assert.equal(JSON.stringify(merged).includes('"sheet_status"'), false);

  // 정적 카탈로그(동결 객체)는 바뀌지 않는다.
  assert.equal(base.variants[0].availability, 'sold_out');
  assert.equal(base.variants[1].availability, 'sold_out');
});

test('overlay: 모두 품절이면 정적 카탈로그와 같은 상태·문구다', () => {
  const base = publicCatalog();
  const rows = rowsFor({ P000000N: 'sold_out', 'P000000N-2': 'sold_out', 'P000000N-4': 'sold_out' });
  const merged = applyInventoryOverlay(base, rows);
  for (const variant of merged.variants) {
    assert.equal(variant.availability, 'sold_out', variant.sku);
    assert.equal(variant.buy_path, 'sold_out', variant.sku);
    assert.equal(variant.buy.state, 'sold_out', variant.sku);
    assert.equal(variant.buy.channel_id, 'cafe24', variant.sku);
  }
  assert.deepEqual(merged.notes, base.notes);
  assert.deepEqual(merged.inventory, { source: 'catalog_inventory', synced_at: T1 });
});

test('overlay: 운영 카탈로그는 sheet_status와 NOT_ON_SALE 플래그를 다시 계산한다', () => {
  const base = operatorCatalog();
  const rows = rowsFor({ P000000N: 'on_sale', 'P000000N-2': 'preparing', 'P000000N-4': 'sold_out' });
  const merged = applyInventoryOverlay(base, rows);
  const bySku = Object.fromEntries(merged.variants.map((variant) => [variant.sku, variant]));
  assert.equal(bySku.P000000N.availability, 'on_sale');
  assert.equal(bySku.P000000N.sheet_status, '판매중');
  assert.equal(bySku['P000000N-2'].sheet_status, '판매준비');
  assert.equal(bySku['P000000N-4'].sheet_status, '품절');
  // 원가·공헌이익은 그대로다.
  assert.equal(bySku.P000000N.unit_cost, 8800);
  assert.equal(bySku.P000000N.contribution, 31814);
  // on_sale만 NOT_ON_SALE이 빠진다. 박스 규격 플래그는 재고와 무관하게 남는다.
  assert.equal(merged.flags.includes('P000000N:NOT_ON_SALE'), false);
  assert.ok(merged.flags.includes('P000000N-2:NOT_ON_SALE'));
  assert.ok(merged.flags.includes('P000000N-4:NOT_ON_SALE'));
  assert.ok(merged.flags.includes('P000000N-4:PACKAGING_VOLUME_EXCEEDED'));
  // B2B는 견적 전용 그대로 — 재고 오버레이가 건드리지 않는다.
  const b2b = bySku['P000000N-B2B10'];
  assert.equal(b2b.availability, 'quote_only');
  assert.equal(b2b.sheet_status, '견적중');
  assert.ok(merged.flags.includes('P000000N-B2B10:NOT_ON_SALE'));
  assert.ok(merged.flags.includes('P000000N-B2B30:COST_UNKNOWN'));
  // 정적 운영 카탈로그는 변하지 않는다.
  assert.equal(base.variants[0].availability, 'sold_out');
  assert.equal(base.flags.includes('P000000N:NOT_ON_SALE'), true);
});

test('overlay: 모르는 SKU·B2B·잘못된 값·빈 행은 버린다', () => {
  const junk = [
    null,
    undefined,
    'P000000N',
    [],
    {},
    { sku: 'NOPE', availability: 'on_sale' },
    { sku: 'P000000N-B2B10', availability: 'on_sale' },
    { sku: 'P000000N', availability: 'free' },
    { sku: 'P000000N-2', availability: null },
    { sku: 42, availability: 'on_sale' }
  ];
  assert.equal(inventoryOverlayMap(junk).size, 0);
  assert.equal(inventoryOverlayMap(null).size, 0);
  assert.equal(inventoryOverlayMap({}).size, 0);

  const base = publicCatalog();
  const noRows = applyInventoryOverlay(base, junk);
  assert.deepEqual(noRows.inventory, { source: 'static_catalog', synced_at: null });
  assert.equal(noRows.variants[0].availability, 'sold_out');
  assert.deepEqual(noRows.notes, base.notes);

  // 공백은 다듬고, sheet_status가 availability와 어긋나도 라벨은 검증된 availability에서 파생한다.
  const map = inventoryOverlayMap([{ sku: ' P000000N ', availability: ' on_sale ', sheet_status: '품절' }]);
  assert.deepEqual([...map.values()], [{ sku: 'P000000N', availability: 'on_sale', sheet_status: '판매중' }]);

  // 유효한 행 하나와 쓰레기가 섞이면 유효한 행만 적용한다.
  const mixed = applyInventoryOverlay(base, junk.concat([{ sku: 'P000000N', availability: 'on_sale', updated_at: 'not-a-date' }]));
  assert.equal(mixed.variants[0].availability, 'on_sale');
  assert.equal(mixed.variants[1].availability, 'sold_out');
  assert.deepEqual(mixed.inventory, { source: 'catalog_inventory', synced_at: null });
});

test('overlay: payload가 없거나 variants가 없으면 정적 카탈로그 기준으로 동작한다', () => {
  const rows = rowsFor({ P000000N: 'on_sale' });
  const fromNull = applyInventoryOverlay(null, rows);
  assert.equal(fromNull.variants[0].availability, 'on_sale');
  assert.equal(fromNull.product.id, 13);

  const odd = applyInventoryOverlay({ ok: true, variants: null, notes: null }, rows);
  assert.equal(odd.variants, null);
  assert.equal(odd.notes, null);
  assert.equal(odd.inventory.source, 'catalog_inventory');
});

test('overlaySyncedAt: 가장 최신 updated_at만 ISO로 돌려준다', () => {
  assert.equal(overlaySyncedAt(null), null);
  assert.equal(overlaySyncedAt([{}]), null);
  assert.equal(overlaySyncedAt([{ updated_at: 'nope' }, { updated_at: 17 }, null]), null);
  assert.equal(overlaySyncedAt([{ updated_at: T2 }, { updated_at: T1 }]), T2);
  assert.equal(overlaySyncedAt([{ updated_at: T1 }, { updated_at: T2 }]), T2);
});

test('stockNote: 사용 가능한 상태 조합의 문장을 만든다', () => {
  assert.equal(stockNote([]), '');
  assert.equal(stockNote(), publicCatalog().notes[2]);
  assert.equal(stockNote([{ quantity: 1, availability: 'quote_only' }]), '');
  const note = stockNote([
    { quantity: 1, availability: 'on_sale' },
    { quantity: 2, availability: 'preparing' },
    { quantity: 4, availability: 'sold_out' }
  ]);
  assert.match(note, /1장 단품 판매 중 · 2장 세트 판매 준비 중 · 4장 세트 품절/);
  assert.match(stockNote([{ quantity: 1, availability: 'weird' }]), /품절/);
});

test('reader: 환경이 없거나 https가 아니면 구성되지 않는다', async () => {
  for (const env of [{}, { SUPABASE_URL: 'https://x.supabase.co' }, { SUPABASE_SECRET_KEY: 'k' },
    { SUPABASE_URL: 'http://x.supabase.co', SUPABASE_SECRET_KEY: 'k' }, { SUPABASE_URL: 'not a url', SUPABASE_SECRET_KEY: 'k' }]) {
    const reader = createInventoryOverlayReader({ env: env, fetchImpl: async () => { throw new Error('must not be called'); } });
    assert.equal(reader.configured, false, JSON.stringify(env));
    assert.equal(reader.endpoint, null);
    assert.deepEqual(await reader.read(), { ok: false, code: 'OVERLAY_NOT_CONFIGURED', rows: [] });
  }
});

test('reader 기본값: 옵션 없이 부르면 process.env를 쓰고, 없으면 미구성이다', () => {
  const saved = {
    url: process.env.SUPABASE_URL,
    pub: process.env.NEXT_PUBLIC_SUPABASE_URL,
    secret: process.env.SUPABASE_SECRET_KEY,
    service: process.env.SUPABASE_SERVICE_KEY
  };
  try {
    delete process.env.SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.SUPABASE_SERVICE_KEY;
    assert.equal(createInventoryOverlayReader().configured, false);
    process.env.SUPABASE_URL = 'https://default.supabase.co';
    process.env.SUPABASE_SERVICE_KEY = 'env-key';
    const reader = createInventoryOverlayReader();
    assert.equal(reader.configured, true);
    assert.match(reader.endpoint, /^https:\/\/default\.supabase\.co\/rest\/v1\/catalog_inventory\?/);
  } finally {
    for (const [name, value] of [
      ['SUPABASE_URL', saved.url], ['NEXT_PUBLIC_SUPABASE_URL', saved.pub],
      ['SUPABASE_SECRET_KEY', saved.secret], ['SUPABASE_SERVICE_KEY', saved.service]
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('reader: fetchImpl을 주지 않으면 전역 fetch를 쓴다', async (t) => {
  const original = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: url, init: init });
    return response(200, rowsFor({ P000000N: 'on_sale' }));
  };
  t.after(() => { globalThis.fetch = original; });
  const payload = await loadPublicCatalog({ env: ENV });
  assert.equal(payload.inventory.source, 'catalog_inventory');
  assert.equal(payload.variants[0].availability, 'on_sale');
  assert.equal(seen.length, 1);
  assert.match(seen[0].url, /\/rest\/v1\/catalog_inventory\?/);
  assert.ok(seen[0].init.signal, 'AbortSignal.timeout is passed to fetch');
});

test('reader: 테이블을 select=... 로 읽고 서비스 키는 헤더에만 싣는다', async () => {
  const { reader, calls } = readerWith(async () => response(200, rowsFor({ P000000N: 'sold_out' })));
  assert.equal(reader.configured, true);
  assert.equal(reader.endpoint, 'https://example.supabase.co/rest/v1/catalog_inventory?select=sku,sheet_status,availability,updated_at&order=sku.asc&limit=50');
  const result = await reader.read();
  assert.equal(result.ok, true);
  assert.equal(result.rows.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.apikey, 'test-service-key');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-service-key');
  assert.equal(calls[0].init.redirect, 'error');

  // 공개 이름(NEXT_PUBLIC_/SUPABASE_SERVICE_KEY)도 읽는다(dotenv·구 환경).
  const alt = readerWith(async () => response(200, []), { NEXT_PUBLIC_SUPABASE_URL: 'https://alt.supabase.co', SUPABASE_SERVICE_KEY: 'alt-key' });
  assert.match(alt.reader.endpoint, /^https:\/\/alt\.supabase\.co\/rest\/v1\/catalog_inventory\?/);
});

test('reader: 타임아웃·네트워크 오류·HTTP 오류·깨진 JSON은 각자 코드로 돌아온다', async () => {
  const timeout = new Error('timed out'); timeout.name = 'TimeoutError';
  const t = readerWith(async () => { throw timeout; });
  assert.deepEqual(await t.reader.read(), { ok: false, code: 'OVERLAY_TIMEOUT', rows: [] });

  const aborted = new Error('aborted'); aborted.name = 'AbortError';
  const a = readerWith(async () => { throw aborted; });
  assert.deepEqual(await a.reader.read(), { ok: false, code: 'OVERLAY_TIMEOUT', rows: [] });

  const down = readerWith(async () => { throw new Error('ECONNREFUSED'); });
  assert.deepEqual(await down.reader.read(), { ok: false, code: 'OVERLAY_UNAVAILABLE', rows: [] });

  const notFound = readerWith(async () => response(404, { code: 'PGRST205' }));
  assert.deepEqual(await notFound.reader.read(), { ok: false, code: 'OVERLAY_UNAVAILABLE', status: 404, rows: [] });

  const nothing = readerWith(async () => null);
  assert.deepEqual(await nothing.reader.read(), { ok: false, code: 'OVERLAY_UNAVAILABLE', status: null, rows: [] });

  const badJson = readerWith(async () => response(200, new SyntaxError('bad json')));
  assert.deepEqual(await badJson.reader.read(), { ok: false, code: 'OVERLAY_INVALID', rows: [] });

  const notArray = readerWith(async () => response(200, { rows: [] }));
  assert.deepEqual(await notArray.reader.read(), { ok: false, code: 'OVERLAY_INVALID', rows: [] });

  assert.equal(DEFAULT_INVENTORY_TIMEOUT_MS, 800);
  // timeoutMs 0/음수는 기본값으로 되돌아간다(요청이 즉시 죽지 않게).
  const { reader } = readerWith(async () => response(200, []), ENV, { timeoutMs: 0 });
  assert.equal((await reader.read()).ok, true);
});

test('loadPublicCatalog: 오버레이 성공·빈 테이블·쓰레기 행·미구성·실패를 구분한다', async () => {
  const ok = await loadPublicCatalog({
    env: ENV,
    fetchImpl: async () => response(200, rowsFor({ P000000N: 'on_sale', 'P000000N-2': 'preparing', 'P000000N-4': 'sold_out' }))
  });
  assert.equal(ok.inventory.source, 'catalog_inventory');
  assert.equal(ok.variants[0].buy.state, 'buy_now');
  assert.equal(ok.variants[1].buy.state, 'option_pending');

  const empty = await loadPublicCatalog({ env: ENV, fetchImpl: async () => response(200, []) });
  assert.deepEqual(empty.inventory, { source: 'static_catalog', synced_at: null, reason: 'OVERLAY_EMPTY' });
  assert.equal(empty.variants[0].availability, 'sold_out');

  const unusable = await loadPublicCatalog({ env: ENV, fetchImpl: async () => response(200, [{ sku: 'X', availability: 'on_sale' }]) });
  assert.deepEqual(unusable.inventory, { source: 'static_catalog', synced_at: null, reason: 'OVERLAY_NO_USABLE_ROWS' });

  const unconfigured = await loadPublicCatalog({ env: {} });
  assert.deepEqual(unconfigured.inventory, { source: 'static_catalog', synced_at: null, reason: 'OVERLAY_NOT_CONFIGURED' });
  assert.deepEqual(unconfigured.variants, publicCatalog().variants);
  assert.deepEqual(unconfigured.b2b, publicCatalog().b2b);

  const failed = await loadPublicCatalog({ env: ENV, fetchImpl: async () => { throw new Error('down'); } });
  assert.deepEqual(failed.inventory, { source: 'static_catalog', synced_at: null, reason: 'OVERLAY_UNAVAILABLE' });
  assert.equal(JSON.stringify(failed).includes('test-service-key'), false, 'the service key must never reach the payload');
  assert.equal(JSON.stringify(failed).includes('unit_cost'), false);
});

test('loadOperatorCatalog: 같은 오버레이에 원가·플래그가 남는다', async () => {
  const operator = await loadOperatorCatalog({
    env: ENV,
    fetchImpl: async () => response(200, rowsFor({ P000000N: 'on_sale' }))
  });
  assert.equal(operator.inventory.source, 'catalog_inventory');
  const one = operator.variants.find((variant) => variant.sku === 'P000000N');
  assert.equal(one.availability, 'on_sale');
  assert.equal(one.sheet_status, '판매중');
  assert.equal(one.unit_cost, 8800);
  assert.equal(operator.flags.includes('P000000N:NOT_ON_SALE'), false);
  assert.ok(operator.flags.includes('P000000N-4:PACKAGING_VOLUME_EXCEEDED'));

  const failed = await loadOperatorCatalog({ env: ENV, fetchImpl: async () => response(500, {}) });
  assert.equal(failed.inventory.reason, 'OVERLAY_UNAVAILABLE');
  const four = failed.variants.find((variant) => variant.sku === 'P000000N-4');
  assert.equal(four.availability, 'sold_out');
  assert.equal(four.sheet_status, '품절');
});

test('/api/catalog 핸들러: GET·HEAD는 200, POST는 405, DB 실패는 정적 카탈로그', async () => {
  const calls = [];
  const handler = createCatalogHandler({ env: ENV, fetchImpl: async () => response(200, rowsFor({ P000000N: 'on_sale' })) });
  const headers = {};
  const res = {
    statusCode: null,
    body: null,
    setHeader(name, value) { headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  await handler({ method: 'GET' }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.variants[0].availability, 'on_sale');
  assert.equal(res.body.inventory.source, 'catalog_inventory');
  assert.equal(headers['Cache-Control'], 'public, max-age=60, s-maxage=300');

  const headRes = {
    statusCode: null, body: null, setHeader() {}, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }
  };
  await handler({ method: 'HEAD' }, headRes);
  assert.equal(headRes.statusCode, 200);
  assert.equal(headRes.body.variants[0].availability, 'on_sale');

  const postRes = {
    statusCode: null, body: null, setHeader() {}, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }
  };
  await handler({ method: 'POST' }, postRes);
  assert.equal(postRes.statusCode, 405);
  assert.deepEqual(postRes.body, { ok: false, error: 'METHOD_NOT_ALLOWED' });

  const fallbackHandler = createCatalogHandler({ env: {} });
  const fallbackRes = {
    statusCode: null, body: null, setHeader() {}, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }
  };
  await fallbackHandler({ method: 'GET' }, fallbackRes);
  assert.equal(fallbackRes.statusCode, 200);
  assert.equal(fallbackRes.body.variants[0].availability, 'sold_out');
  assert.equal(fallbackRes.body.inventory.reason, 'OVERLAY_NOT_CONFIGURED');
  assert.equal(calls.length, 0);
});

test('migration: catalog_inventory는 RLS를 켜고 anon/authenticated에서 회수한다', async () => {
  const sql = await readFile(new URL('../db/migrations/20261225_catalog_inventory_overlay_v1.sql', import.meta.url), 'utf8');
  assert.match(sql, /create table if not exists public\.catalog_inventory/);
  assert.match(sql, /sku\s+text primary key/);
  assert.match(sql, /availability in \('sold_out', 'on_sale', 'preparing'\)/);
  assert.match(sql, /alter table public\.catalog_inventory enable row level security/);
  assert.match(sql, /revoke all on public\.catalog_inventory from anon, authenticated/);
  // 가격·원가 열은 테이블에 없다 — 오버레이는 재고만 옮긴다.
  for (const column of ['price', 'unit_cost', 'commission', 'margin']) {
    assert.equal(new RegExp('\\b' + column + '\\b').test(sql.split('comment on')[0].split('create table')[1]), false, column);
  }
});
