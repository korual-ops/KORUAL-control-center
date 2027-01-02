/* /cc 재입고 알림 대기 + 상품 페이지 재입고 알림 신청 폼 배선.
 *
 * 1) platform/public/cc/restock-model.js의 순수 변환(대기/알림/취소 건수, SKU별 대기,
 *    최근 신청 마스킹 목록, 빈 상태·available:false 안내).
 * 2) menu-model.js의 restock-waitlist(partial) 항목과 orders 요약.
 * 3) dashboard.html 블록과 app.js의 /restock-waitlist 호출·fail-safe 렌더.
 * 4) platform/storefront.js의 품절 SKU 판정·신청 본문 검증·응답 해석과 product.html 폼.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import {
  RESTOCK_UNAVAILABLE_MESSAGE,
  RESTOCK_EMPTY_MESSAGE,
  RESTOCK_ROWS_LIMIT,
  RESTOCK_SKUS,
  RESTOCK_STATUS_LABELS,
  RESTOCK_CONTACT_LABELS,
  restockReasonNote,
  restockWaitlistView,
  restockRowActions,
  restockActionOutcome
} from '../public/cc/restock-model.js';
import { categoryById, categoryItemKeys } from '../public/cc/menu-model.js';
import { publicCatalog, VARIANTS } from '../lib/catalog.mjs';

const CC = new URL('../public/cc/', import.meta.url);
const read = (name) => readFile(new URL(name, CC), 'utf8');

const context = vm.createContext({});
vm.runInContext(await readFile(new URL('../storefront.js', import.meta.url), 'utf8'), context, { filename: 'storefront.js' });
const store = context.KorualStorefront;
const productHtml = await readFile(new URL('../product.html', import.meta.url), 'utf8');
const storefrontSource = await readFile(new URL('../storefront.js', import.meta.url), 'utf8');
const CATALOG = publicCatalog();

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function item(extra = {}) {
  return Object.assign({
    id: 12, sku: 'P000000N-2', name: 'KORUAL BATH TOWEL 2장 세트', contact: 'bu***@example.com',
    contact_type: 'email', status: 'waiting', consent_version: '2026-12-27',
    consent_at: '2026-12-27T04:50:00.000Z', created_at: '2026-12-27T04:55:00.000Z'
  }, extra);
}

function bodyWith(extra = {}) {
  return Object.assign({
    ok: true,
    available: true,
    source: 'restock_waitlist',
    reason: null,
    checked_at: '2026-12-27T05:00:00.000Z',
    truncated: false,
    count: { waiting: 1, notified: 1, cancelled: 0, total: 2 },
    skus: [
      { sku: 'P000000N', name: 'KORUAL BATH TOWEL 1장(케이스 포함)', waiting: 0 },
      { sku: 'P000000N-2', name: 'KORUAL BATH TOWEL 2장 세트', waiting: 1 },
      { sku: 'P000000N-4', name: 'KORUAL BATH TOWEL 4장 세트', waiting: 0 }
    ],
    items: [
      item(),
      item({ id: 11, sku: 'P000000N', contact: '010-****-5678', contact_type: 'phone', status: 'notified', created_at: '2026-12-26T10:00:00.000Z' })
    ]
  }, extra);
}

/* ---- restock-model.js ------------------------------------------------------ */

test('restock-model constants mirror the catalogue SKUs and labels', () => {
  assert.deepEqual(plain(RESTOCK_SKUS.map((row) => row.sku)), ['P000000N', 'P000000N-2', 'P000000N-4']);
  assert.deepEqual(RESTOCK_SKUS.map((row) => row.sku), VARIANTS.filter((v) => v.availability !== 'sold_out' ? false : true).map((v) => v.sku));
  // 라벨은 카탈로그 구성 이름의 뒷부분과 같다.
  for (const row of RESTOCK_SKUS) {
    const variant = VARIANTS.find((v) => v.sku === row.sku);
    assert.equal(variant.name, 'KORUAL BATH TOWEL ' + row.label);
  }
  assert.equal(RESTOCK_STATUS_LABELS.waiting, '대기');
  assert.equal(RESTOCK_STATUS_LABELS.notified, '알림 보냄');
  assert.equal(RESTOCK_STATUS_LABELS.cancelled, '취소');
  assert.equal(RESTOCK_CONTACT_LABELS.email, '이메일');
  assert.equal(RESTOCK_CONTACT_LABELS.phone, '휴대폰');
  assert.equal(RESTOCK_ROWS_LIMIT, 20);
});

test('restockReasonNote explains every reason code and stays silent for unknown ones', () => {
  assert.match(restockReasonNote('RESTOCK_WAITLIST_TABLE_MISSING'), /20261227_restock_waitlist_v1\.sql/);
  assert.match(restockReasonNote('RESTOCK_WAITLIST_NOT_CONFIGURED'), /Supabase 환경변수/);
  assert.match(restockReasonNote('RESTOCK_WAITLIST_TIMEOUT'), /응답이 늦어/);
  assert.match(restockReasonNote('RESTOCK_WAITLIST_UNAVAILABLE'), /연결하지 못해/);
  assert.match(restockReasonNote('RESTOCK_WAITLIST_INVALID'), /해석하지 못했습니다/);
  assert.match(restockReasonNote('RESTOCK_WAITLIST_EMPTY'), /아직 재입고 알림 신청이 없습니다/);
  assert.match(restockReasonNote('ROLE_FORBIDDEN'), /ADMIN·MANAGER 전용/);
  assert.equal(restockReasonNote('SOMETHING_ELSE'), '');
  assert.equal(restockReasonNote(null), '');
});

test('restockWaitlistView: unavailable, table-missing, empty and populated states', () => {
  for (const bad of [null, undefined, 'text', {}, { ok: false, reason: 'ROLE_FORBIDDEN' }, { ok: true }]) {
    const view = restockWaitlistView(bad);
    assert.equal(view.available, false);
    assert.equal(view.hasData, false);
    assert.equal(view.message, RESTOCK_UNAVAILABLE_MESSAGE);
    assert.deepEqual(view.items, []);
    assert.equal(view.kpis.waiting, null);
    assert.equal(view.kpis.total, null);
    assert.equal(view.skus.length, 3);
    assert.equal(view.skus.every((row) => row.waiting === null), true);
    assert.equal(view.skus[0].label, '1장(케이스 포함)');
  }
  const roleDenied = restockWaitlistView({ ok: false, reason: 'ROLE_FORBIDDEN' });
  assert.match(roleDenied.note, /ADMIN·MANAGER 전용/);

  // available:false — 테이블 미적용·DB 미연결. 0을 채우지 않고 이유를 적는다.
  const missing = restockWaitlistView({ ok: true, available: false, reason: 'RESTOCK_WAITLIST_TABLE_MISSING', checked_at: '2026-12-27T05:00:00.000Z', items: [] });
  assert.equal(missing.available, false);
  assert.equal(missing.checkedAt, '2026-12-27T05:00:00.000Z');
  assert.match(missing.note, /테이블이 아직 없습니다/);
  assert.equal(missing.kpis.waiting, null);
  assert.equal(missing.skus.every((row) => row.waiting === null), true);

  const noReason = restockWaitlistView({ ok: true, available: false, items: [] });
  assert.equal(noReason.note, RESTOCK_UNAVAILABLE_MESSAGE);
  assert.equal(noReason.checkedAt, '');

  // available:true, no signups yet.
  const empty = restockWaitlistView({
    ok: true, available: true, reason: 'RESTOCK_WAITLIST_EMPTY', checked_at: '2026-12-27T05:00:00.000Z',
    truncated: false, count: { waiting: 0, notified: 0, cancelled: 0, total: 0 },
    skus: RESTOCK_SKUS.map((row) => ({ sku: row.sku, waiting: 0 })),
    items: []
  });
  assert.equal(empty.available, true);
  assert.equal(empty.hasData, false);
  assert.equal(empty.message, RESTOCK_EMPTY_MESSAGE);
  assert.equal(empty.note, RESTOCK_EMPTY_MESSAGE);
  assert.equal(empty.kpis.waiting, 0);
  assert.equal(empty.kpis.total, 0);
  assert.deepEqual(empty.skus.map((row) => row.waiting), [0, 0, 0]);
  assert.deepEqual(empty.items, []);

  // Populated.
  const view = restockWaitlistView(bodyWith());
  assert.equal(view.available, true);
  assert.equal(view.hasData, true);
  assert.equal(view.message, '');
  assert.equal(view.note, '');
  assert.equal(view.checkedAt, '2026-12-27T05:00:00.000Z');
  assert.deepEqual(view.kpis, { waiting: 1, notified: 1, cancelled: 0, total: 2 });
  assert.deepEqual(view.skus, [
    { sku: 'P000000N', label: '1장(케이스 포함)', waiting: 0 },
    { sku: 'P000000N-2', label: '2장 세트', waiting: 1 },
    { sku: 'P000000N-4', label: '4장 세트', waiting: 0 }
  ]);
  assert.equal(view.items.length, 2);
  assert.deepEqual(view.items[0], {
    id: 12, sku: 'P000000N-2', label: '2장 세트', contact: 'bu***@example.com', contactLabel: '이메일',
    status: 'waiting', statusLabel: '대기', createdAt: '2026-12-27T04:55:00.000Z'
  });
  assert.equal(view.items[1].contactLabel, '휴대폰');
  assert.equal(view.items[1].statusLabel, '알림 보냄');
  assert.deepEqual(view.stats, { shown: 2 });

  const truncated = restockWaitlistView(bodyWith({ truncated: true }));
  assert.equal(truncated.truncated, true);
});

test('restockWaitlistView drops malformed rows, caps the list and derives counts when the server omits them', () => {
  const rows = [
    item(),
    null, 'text', [],
    item({ sku: 'P000000N-B2B10' }),
    item({ status: 'pending' }),
    item({ created_at: 'not a date' }),
    item({ created_at: '2026-12-27T04:55:00Z' }),
    item({ contact_type: 'fax' }),
    item({ id: 'x' }),
    item({ id: 13, contact_type: '' })
  ];
  const view = restockWaitlistView({ ok: true, available: true, items: rows });
  assert.equal(view.items.length, 5);
  assert.equal(view.items[0].createdAt, '2026-12-27T04:55:00.000Z');
  assert.equal(view.items[1].contactLabel, '이메일');
  assert.equal(view.items[1].id, 12);
  // An unknown contact type is kept as a row but gets no label.
  assert.equal(view.items[2].contactLabel, '');
  assert.equal(view.items[2].id, 12);
  assert.equal(view.items[3].id, null);
  assert.equal(view.items[4].contactLabel, '');
  assert.equal(view.items[4].id, 13);
  // count/skus missing → computed from items; server skus missing → waiting per SKU known, default 0.
  assert.deepEqual(view.kpis, { waiting: 5, notified: 0, cancelled: 0, total: 5 });
  assert.deepEqual(view.skus.map((row) => row.waiting), [0, 5, 0]);
  assert.equal(view.checkedAt, '');

  // Nothing usable and no counts → empty, but available.
  const unusableRows = restockWaitlistView({ ok: true, available: true, items: [null, { sku: 'nope' }] });
  assert.equal(unusableRows.available, true);
  assert.equal(unusableRows.hasData, false);
  assert.deepEqual(unusableRows.kpis, { waiting: null, notified: null, cancelled: null, total: null });
  assert.deepEqual(unusableRows.skus.map((row) => row.waiting), [null, null, null]);

  // Server count present but no rows (all older than the shown window) → still hasData.
  const countedOnly = restockWaitlistView({
    ok: true, available: true, count: { waiting: 5, notified: 1, cancelled: 2, total: 8 },
    skus: [{ sku: 'P000000N-4', waiting: 5 }], items: []
  });
  assert.equal(countedOnly.hasData, true);
  assert.equal(countedOnly.kpis.total, 8);
  assert.deepEqual(countedOnly.skus.map((row) => row.waiting), [0, 0, 5]);

  // Cap at 20 rows in the view.
  const many = Array.from({ length: 25 }, (_, index) => item({ id: index + 1 }));
  assert.equal(restockWaitlistView({ ok: true, available: true, items: many }).items.length, RESTOCK_ROWS_LIMIT);
});

test('restock-model.js stays pure and ships no personal data', async () => {
  const model = await read('restock-model.js');
  for (const banned of ['document.', 'window.', 'fetch(', 'localStorage', 'sessionStorage', 'innerHTML']) {
    assert.equal(model.includes(banned), false, 'restock-model.js must stay pure: ' + banned);
  }
  assert.equal(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(model), false);
  assert.equal(/01[016789]-?\d{3,4}-?\d{4}/.test(model), false);
});

test('restockRowActions opens the transitions the server allows for each row status; both delete immediately', () => {
  assert.deepEqual(plain(restockRowActions('waiting')), [
    { status: 'notified', label: '알림 보냄', destructive: true, confirm: '알림을 보낸 것으로 처리하고 연락처를 즉시 삭제할까요? 되돌릴 수 없습니다.' },
    { status: 'cancelled', label: '취소·삭제', destructive: true, confirm: '이 신청을 취소하고 연락처를 즉시 삭제할까요? 되돌릴 수 없습니다.' }
  ]);
  for (const status of ['notified', 'cancelled']) {
    assert.deepEqual(plain(restockRowActions(status)), [
      { status: 'cancelled', label: '취소·삭제', destructive: true, confirm: '이 신청을 취소하고 연락처를 즉시 삭제할까요? 되돌릴 수 없습니다.' }
    ]);
  }
  assert.deepEqual(plain(restockRowActions('WAITING')), plain(restockRowActions('waiting')));
  for (const bad of ['', 'pending', null, undefined, 'delete']) {
    assert.deepEqual(plain(restockRowActions(bad)), []);
  }
});

test('restockActionOutcome turns every PATCH answer into an honest operator message', () => {
  const deleted = restockActionOutcome(200, { ok: true, id: 12, status: 'cancelled', action: 'delete', changed: true, deleted: true });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.kind, 'cancelled');
  assert.match(deleted.message, /즉시 삭제/);

  // 알림 보냄 also deletes the row immediately (privacy notice: 알림 발송을 마치면 바로 삭제).
  const notified = restockActionOutcome(200, { ok: true, id: 12, status: 'notified', action: 'delete', changed: true, deleted: true, notified: true });
  assert.equal(notified.ok, true);
  assert.equal(notified.kind, 'notified');
  assert.match(notified.message, /알림 보냄으로 처리/);
  assert.match(notified.message, /즉시 삭제/);
  assert.equal(/180일/.test(notified.message), false, 'no retention promise for a deleted contact');

  // A 200 ok:true that carries neither notified nor cancelled still never fails the operator.
  const unchanged = restockActionOutcome(200, { ok: true, id: 12, changed: false });
  assert.equal(unchanged.ok, true);
  assert.equal(unchanged.kind, 'unchanged');
  assert.match(unchanged.message, /이미 처리된/);

  // 200 without ok:true is never a success.
  assert.equal(restockActionOutcome(200, { ok: false, error: 'X' }).ok, false);
  assert.equal(restockActionOutcome(200, 'text').ok, false);

  assert.equal(restockActionOutcome(401, {}).kind, 'auth');
  assert.match(restockActionOutcome(403, { error: 'ROLE_FORBIDDEN' }).message, /ADMIN·MANAGER 전용/);
  assert.match(restockActionOutcome(404, { error: 'RESTOCK_WAITLIST_NOT_FOUND' }).message, /이미 삭제되었거나/);
  assert.match(restockActionOutcome(409, { error: 'INVALID_STATUS_TRANSITION' }).message, /지금 상태에서는/);
  const unavailable = restockActionOutcome(503, { error: 'RESTOCK_WAITLIST_DELETE_FAILED' });
  assert.equal(unavailable.ok, false);
  assert.match(unavailable.message, /RESTOCK_WAITLIST_DELETE_FAILED/);
  assert.match(unavailable.message, /새로고침/);
  assert.match(restockActionOutcome(503, null).message, /HTTP_503/);
  assert.match(restockActionOutcome(400, { error: 'INVALID_STATUS' }).message, /INVALID_STATUS/);
  assert.match(restockActionOutcome(400, null).message, /HTTP_400/);
});

/* ---- menu-model + dashboard + app.js --------------------------------------- */

test('menu-model: orders lists restock-waitlist as partial with the exact source and summary phrase', () => {
  const orders = categoryById('orders');
  const entry = orders.items.find((item) => item.key === 'restock-waitlist');
  assert.ok(entry, 'restock-waitlist item exists');
  assert.equal(entry.label, '재입고 알림 대기');
  assert.equal(entry.state, 'partial');
  assert.match(entry.source, /Supabase restock_waitlist/);
  assert.match(entry.source, /POST \/api\/restock-waitlist/);
  assert.match(entry.source, /GET \/api\/operator\/restock-waitlist/);
  assert.match(entry.source, /연락처 마스킹/);
  assert.match(entry.source, /20261227_restock_waitlist_v1\.sql/);
  assert.match(entry.source, /KORUAL_RESTOCK_WAITLIST_ENABLED/);
  assert.match(entry.source, /운영 적용/);
  assert.match(entry.source, /PATCH \/api\/operator\/restock-waitlist\/:id/);
  assert.match(entry.source, /알림 보냄/);
  assert.match(entry.source, /취소·삭제/);
  assert.match(entry.source, /모두 행 즉시 삭제/);
  assert.match(entry.source, /감사 로그/);
  assert.match(entry.source, /신청·조회·상태 변경은 연결됨/);
  assert.match(entry.source, /알림 자동 발송\(이메일·문자\)과 180일 파기 실행\(purge_expired_restock_waitlist\)은 아직 연결 전/);
  assert.equal(/상태 변경\(waiting→notified\/cancelled\)/.test(entry.source), false, 'stale not-connected wording removed');
  assert.equal(/켜짐 후 표시/.test(entry.source), false, 'stale pre-launch wording removed');
  assert.equal(categoryItemKeys('orders').includes('restock-waitlist'), true);
  assert.match(orders.summary, /재입고 알림 대기/);
});

test('dashboard carries the restock-waitlist block inside 02 주문·물류·재고 with unique ids', async () => {
  const dashboard = await read('dashboard.html');
  const ordersStart = dashboard.indexOf('data-category-panel="orders"');
  const at = dashboard.indexOf('data-item="restock-waitlist"');
  const financeStart = dashboard.indexOf('data-category-panel="finance"');
  assert.ok(ordersStart !== -1 && at > ordersStart && at < financeStart, 'restock block sits in 02 주문·물류·재고');
  const block = dashboard.slice(at, dashboard.indexOf('</section>', at));

  assert.match(block, /<h2>재입고 알림 대기<\/h2>/);
  for (const id of [
    'kpiRestockWaiting', 'kpiRestockNotified', 'kpiRestockCancelled',
    'restockSkuRows', 'restockWaitlistRows', 'restockWaitlistNote', 'restockActionNote'
  ]) {
    assert.ok(block.includes('id="' + id + '"'), 'missing id in block: ' + id);
  }
  assert.match(block, /<dt>대기 인원<\/dt>/);
  assert.match(block, /<dt>알림 보냄<\/dt>/);
  assert.match(block, /<dt>취소<\/dt>/);
  assert.match(block, /처리방침: 알림 발송을 마치거나 신청을 취소하면 연락처를 즉시 삭제합니다/);
  assert.match(block, /알림 자동 발송\(이메일·문자\)과 180일 파기 실행\(purge_expired_restock_waitlist\)은 아직 연결 전/);
  assert.match(block, /<th>구성<\/th><th>SKU<\/th><th>대기<\/th>/);
  assert.match(block, /<th>신청 시각<\/th><th>구성<\/th><th>연락처\(마스킹\)<\/th><th>유형<\/th><th>상태<\/th><th>처리<\/th>/);
  assert.match(block, /id="restockActionNote" role="status" aria-live="polite"/);
  assert.equal(/준비 중/.test(block), false, 'the block is not a planned placeholder');
  assert.match(block, /재입고 알림 대기를 불러오는 중입니다/);
  assert.match(dashboard, /<p class="cat-desc">[^<]*재입고 알림 대기[^<]*<\/p>/);

  const ids = [...dashboard.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'element ids are unique');
});

test('app.js loads /restock-waitlist through the operator BFF fail-safe and renders the block', async () => {
  const app = await read('app.js');
  assert.match(app, /import \{ restockWaitlistView, restockRowActions, restockActionOutcome \} from '\.\/restock-model\.js'/);
  assert.ok(app.includes('restockWaitlistView(body)'));
  assert.match(app, /request\("\/restock-waitlist"\)/);
  assert.match(app, /function renderRestockWaitlist\(body\)/);
  assert.match(app, /function loadRestockWaitlist\(\)/);
  assert.match(app, /renderTable\("#restockSkuRows"/);
  assert.match(app, /renderRestockRows\(view\)/);
  assert.match(app, /setText\("#restockWaitlistNote"/);
  for (const sel of [
    '#kpiRestockWaiting', '#kpiRestockNotified', '#kpiRestockCancelled',
    '#restockSkuRows', '#restockWaitlistRows', '#restockWaitlistNote', '#restockActionNote'
  ]) {
    assert.ok(app.includes('"' + sel + '"'), 'app.js binds ' + sel);
  }
  assert.match(app, /재입고 알림 대기를 불러오지 못했습니다/);
  // GUEST(403)는 이 블록만 권한 안내로 바꾸고, 로그인 화면으로 보내지 않는다.
  assert.match(app, /if \(res\.status === 403\)/);
  assert.match(app, /ROLE_FORBIDDEN/);

  const refresh = app.slice(app.indexOf('function refresh()'), app.indexOf('/* 헤더 커밋 배지'));
  assert.match(refresh, /Promise\.all\(\[loadSummary\(\), loadPilotBoard\(\), loadShopifyStatus\(\), loadAuditLog\(\), loadCafe24Catalog\(\), loadMarketSnapshots\(\), loadRestockWaitlist\(\)\]\)/);
  assert.match(refresh, /var restock = all\[6\]/);
  assert.match(refresh, /audit\.auth \|\| market\.auth \|\| restock\.auth\) return backToLogin\(\);/);
  assert.match(refresh, /market\.ok && restock\.ok\) \{/);
  assert.match(refresh, /if \(!restock\.ok\)/);
  assert.match(refresh, /restock\.code \|\| "UNKNOWN"/);

  // 렌더 함수는 HTML 문자열을 넣지 않는다(textContent·createElement만).
  const renderFn = app.slice(app.indexOf('function renderRestockWaitlist(body)'), app.indexOf('function loadRestockWaitlist()'));
  assert.equal(renderFn.includes('innerHTML'), false);
  assert.equal(renderFn.includes('insertAdjacentHTML'), false);
  assert.equal(renderFn.includes('document.write'), false);
});

test('app.js wires the row 처리 buttons to PATCH /restock-waitlist/:id through the CSRF-aware request()', async () => {
  const app = await read('app.js');
  assert.match(app, /var RESTOCK_COLS = \["신청 시각", "구성", "연락처\(마스킹\)", "유형", "상태", "처리"\];/);
  assert.match(app, /var actions = it\.id == null \? \[\] : restockRowActions\(it\.status\);/);
  assert.match(app, /button\.setAttribute\("data-restock-action", action\.status\)/);
  assert.match(app, /button\.setAttribute\("data-restock-id", String\(it\.id\)\)/);
  assert.match(app, /request\("\/restock-waitlist\/" \+ encodeURIComponent\(String\(id\)\), \{ method: "PATCH", body: \{ status: action\.status \} \}\)/);
  assert.match(app, /restockActionOutcome\(res\.status, body\)/);
  // 알림 보냄·취소 둘 다 연락처를 바로 지우므로 확인 상자 뒤에만 보낸다.
  assert.match(app, /if \(action\.destructive && !window\.confirm\(/);
  assert.match(app, /action\.confirm/);

  // 빈 목록이면 "아직 없습니다" 행이 남고(빈 표가 아니다), 버튼 셀은 createElement만 쓴다.
  const rowsFn = app.slice(app.indexOf('function renderRestockRows(view)'), app.indexOf('function setRestockAction('));
  assert.match(rowsFn, /emptyCell\.colSpan = RESTOCK_COLS\.length;/);
  assert.equal(rowsFn.includes('innerHTML'), false);
  assert.equal(rowsFn.includes('insertAdjacentHTML'), false);
  assert.match(rowsFn, /document\.createElement\("button"\)/);
  assert.match(rowsFn, /button\.textContent = action\.label;/);
});

/* ---- 상품 페이지: 재입고 알림 신청 폼 -------------------------------------- */

test('storefront: sold-out variants become the waitlist choices and nothing else', () => {
  const soldOut = plain(store.soldOutVariants(CATALOG));
  assert.deepEqual(soldOut.map((item) => item.sku), ['P000000N', 'P000000N-2', 'P000000N-4']);
  assert.equal(soldOut[0].name, 'KORUAL BATH TOWEL 1장(케이스 포함)');

  // A catalogue where nothing is sold out has no waitlist choices.
  const onSale = plain(CATALOG);
  onSale.variants.forEach((variant) => { variant.availability = 'on_sale'; });
  assert.deepEqual(plain(store.soldOutVariants(onSale)), []);
  assert.deepEqual(plain(store.soldOutVariants(null)), []);
  assert.deepEqual(plain(store.soldOutVariants({ ok: true })), []);

  assert.equal(store.normalizeRestockContact('Buyer@Example.COM ').value, 'buyer@example.com');
  assert.equal(store.normalizeRestockContact('Buyer@Example.COM ').type, 'email');
  assert.equal(store.normalizeRestockContact('010-1234-5678').value, '01012345678');
  assert.equal(store.normalizeRestockContact('010-1234-5678').type, 'phone');
  assert.deepEqual(plain(store.normalizeRestockContact('')), { type: '', value: '' });
  assert.deepEqual(plain(store.normalizeRestockContact('not-an-email@')), { type: 'email', value: '' });
  assert.deepEqual(plain(store.normalizeRestockContact('02-123-4567')), { type: 'phone', value: '' });
});

test('storefront: restockPayload validates SKU, contact and consent before anything is sent', () => {
  const ok = store.restockPayload({ sku: 'P000000N-2', contact: 'Buyer@Example.COM', consent: true }, CATALOG);
  assert.equal(ok.ok, true);
  assert.deepEqual(plain(ok.body), {
    sku: 'P000000N-2', contact: 'buyer@example.com', contact_type: 'email', consent: true, consent_version: '2026-12-27'
  });
  const phone = store.restockPayload({ sku: 'P000000N', contact: '010-1234-5678', consent: true }, CATALOG);
  assert.equal(phone.body.contact, '01012345678');
  assert.equal(phone.body.contact_type, 'phone');

  assert.equal(store.restockPayload({ sku: 'P000000N', contact: 'a@b.co', consent: true }, null).error, 'NO_SOLD_OUT_SKU');
  assert.equal(store.restockPayload({ sku: 'P000000N-B2B10', contact: 'a@b.co', consent: true }, CATALOG).error, 'INVALID_SKU');
  assert.equal(store.restockPayload({ sku: '', contact: 'a@b.co', consent: true }, CATALOG).error, 'INVALID_SKU');
  assert.equal(store.restockPayload({ sku: 'P000000N', contact: '', consent: true }, CATALOG).error, 'INVALID_EMAIL');
  assert.equal(store.restockPayload({ sku: 'P000000N', contact: 'bad@', consent: true }, CATALOG).error, 'INVALID_EMAIL');
  assert.equal(store.restockPayload({ sku: 'P000000N', contact: '12345', consent: true }, CATALOG).error, 'INVALID_PHONE');
  assert.equal(store.restockPayload({ sku: 'P000000N', contact: 'a@b.co', consent: false }, CATALOG).error, 'CONSENT_REQUIRED');
  assert.equal(store.restockPayload({ sku: 'P000000N', contact: 'a@b.co' }, CATALOG).error, 'CONSENT_REQUIRED');
});

test('storefront: restockOutcome accepts only a stored signup and explains every refusal', () => {
  const accepted = store.restockOutcome(201, { ok: true, status: 'waiting', sku: 'P000000N', message: 'ignored' });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.kind, 'accepted');
  assert.match(accepted.message, /재고|재입고/);
  assert.equal(accepted.message.includes('ignored'), false, 'the server message is not echoed as HTML');

  const notStored = store.restockOutcome(201, { ok: false });
  assert.equal(notStored.ok, false);
  assert.equal(notStored.kind, 'rejected');

  assert.equal(store.restockOutcome(503, { error: 'FEATURE_DISABLED' }).kind, 'unavailable');
  assert.match(store.restockOutcome(503, { error: 'FEATURE_DISABLED' }).message, /아직 열려 있지/);
  assert.match(store.restockOutcome(503, { error: 'WAITLIST_STORE_NOT_CONFIGURED' }).message, /저장소/);
  assert.equal(store.restockOutcome(429, null).kind, 'rate_limited');
  assert.equal(store.restockOutcome(429, { error: 'RATE_LIMITED' }).code, 'RATE_LIMITED');
  assert.match(store.restockOutcome(422, { error: 'CONSENT_REQUIRED' }).message, /동의/);
  assert.match(store.restockOutcome(422, { error: 'INVALID_SKU' }).message, /구성/);
  assert.match(store.restockOutcome(422, { error: 'INVALID_EMAIL' }).message, /이메일/);
  assert.match(store.restockOutcome(422, { error: 'INVALID_PHONE' }).message, /휴대폰/);
  assert.match(store.restockOutcome(422, { error: 'INVALID_CONTACT' }).message, /하나만/);
  assert.match(store.restockOutcome(422, { error: 'INVALID_CONTACT_TYPE' }).message, /연락처 종류/);
  assert.match(store.restockOutcome(400, { error: 'UNKNOWN_CODE' }).message, /접수되지 않았습니다/);
  assert.match(store.restockOutcome(400, 'text').message, /접수되지 않았습니다/);
});

test('product.html carries the hidden restock form with privacy notice and consent checkbox', () => {
  assert.match(productHtml, /<section class="block" id="restockBlock"[^>]*hidden>/);
  assert.match(productHtml, /<h2 id="restockTitle">재입고 알림 신청<\/h2>/);
  for (const id of [
    'restockBlock', 'restockForm', 'restockSku', 'restockContact', 'restockConsent',
    'restockSubmit', 'restockStatus', 'restockConsentSentence', 'restockPrivacyNotice'
  ]) {
    assert.match(productHtml, new RegExp('id="' + id + '"'), 'product.html is missing #' + id);
  }
  assert.match(productHtml, /<select name="sku" id="restockSku" required>/);
  assert.match(productHtml, /<input name="contact" id="restockContact"/);
  assert.match(productHtml, /<input type="checkbox" name="consent" id="restockConsent" value="true"/);
  assert.match(productHtml, /<button type="submit" id="restockSubmit" disabled>재입고 알림 신청<\/button>/);
  assert.match(productHtml, /문구 버전 2026-12-27/);
  assert.match(productHtml, /보유 180일/);
  assert.match(productHtml, /수집 항목<\/th><td>연락처\(이메일 또는 휴대폰 번호\), 신청한 구성\(SKU\)/);
  assert.match(productHtml, /재입고 알림 안내/);
  assert.match(productHtml, /#restockStatus\[data-state="accepted"\]/);

  // script looks up the same ids (single-quoted getElementById) and posts to the platform endpoint.
  for (const id of ['restockBlock', 'restockForm', 'restockSku', 'restockContact', 'restockConsent', 'restockSubmit', 'restockStatus', 'restockConsentSentence', 'restockPrivacyNotice']) {
    assert.ok(storefrontSource.includes("getElementById('" + id + "')"), 'storefront.js looks up ' + id);
  }
  assert.match(storefrontSource, /RESTOCK_ENDPOINT = '\/api\/restock-waitlist'/);
  assert.match(storefrontSource, /fetch\(RESTOCK_ENDPOINT,/);
  assert.equal(/script\.google\.com|supabase\.co\/functions/.test(storefrontSource), false, 'no direct upstream call from the browser');
});
