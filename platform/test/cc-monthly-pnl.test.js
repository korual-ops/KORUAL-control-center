/* /cc 월별 손익 (monthly-pnl) — Apps Script 2026-12-27-v13 · /cc 03 매출·결산·경비.
 *
 * 1) platform/apps-script/Code.gs를 VM에서 실제로 실행해 summary_의 monthly 집계를 검증한다
 *    (cc-sheet-tabs.test.js와 같은 방식의 인메모리 시트).
 * 2) platform/public/cc/summary-model.js의 monthlyView 순수 변환을 검증한다.
 * 3) dashboard.html · app.js · menu-model.js 배선과 메뉴 집계를 고정한다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import {
  DEPLOY_NOTE,
  DASH,
  MONTHLY_EMPTY_MESSAGE,
  MONTHLY_LIMIT,
  monthlyView
} from '../public/cc/summary-model.js';
import { categoryById, menuSummary } from '../public/cc/menu-model.js';

const SECRET = 'test-secret';
const CC = new URL('../public/cc/', import.meta.url);
const read = (name) => readFile(new URL(name, CC), 'utf8');

function toCell(value) {
  return { v: value === undefined || value === null ? '' : value };
}

function createSheet(name, headers, rows) {
  const grid = [headers.map(toCell)];
  (rows || []).forEach(function (row) {
    grid.push(headers.map(function (_header, index) { return toCell(row[index]); }));
  });
  function slice(startRow, startCol, numRows, numCols) {
    const out = [];
    for (let r = 0; r < numRows; r += 1) {
      const line = [];
      for (let c = 0; c < numCols; c += 1) {
        const row = grid[startRow - 1 + r] || [];
        line.push(row[startCol - 1 + c] || { v: '' });
      }
      out.push(line);
    }
    return out;
  }
  return {
    name,
    getLastRow() {
      let last = 0;
      grid.forEach(function (row, index) {
        if (row.some(function (cell) { return cell && String(cell.v) !== ''; })) last = index + 1;
      });
      return last;
    },
    getLastColumn() { return headers.length; },
    getRange(startRow, startCol, numRows, numCols) {
      const rows = numRows === undefined ? 1 : numRows;
      const cols = numCols === undefined ? 1 : numCols;
      return {
        getDisplayValues() {
          return slice(startRow, startCol, rows, cols).map(function (line) {
            return line.map(function (cell) {
              return cell.v === null || cell.v === undefined ? '' : String(cell.v);
            });
          });
        },
        getValues() {
          return slice(startRow, startCol, rows, cols).map(function (line) {
            return line.map(function (cell) { return cell.v; });
          });
        }
      };
    }
  };
}

async function createRuntime(sheets) {
  const context = vm.createContext({
    console: { log() {}, error() {} },
    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty(key) {
            if (key === 'KORUAL_SPREADSHEET_ID') return 'sheet-id';
            if (key === 'KORUAL_GAS_SECRET') return SECRET;
            return null;
          }
        };
      }
    },
    SpreadsheetApp: {
      openById() {
        return {
          getSheetByName(name) {
            return sheetList.find(function (sheet) { return sheet.name === name; }) || null;
          }
        };
      }
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput(text) {
        return {
          text,
          setMimeType() { return this; },
          getContent() { return this.text; }
        };
      }
    },
    Utilities: { getUuid() { return 'test-uuid'; } }
  });
  /* 시트 셀의 Date는 호스트 영역 객체라 VM 안의 `instanceof Date`가 거짓이 된다.
   * 실제 Apps Script와 같게 보이도록 VM 영역의 Date로 바꿔 넘긴다. */
  const VmDate = vm.runInContext('Date', context);
  const sheetList = Object.keys(sheets || {}).map(function (name) {
    const sheet = sheets[name];
    if (!sheet || typeof sheet.getRange !== 'function') return sheet;
    const originalGetRange = sheet.getRange.bind(sheet);
    sheet.getRange = function () {
      const range = originalGetRange.apply(null, arguments);
      const originalGetValues = range.getValues.bind(range);
      range.getValues = function () {
        return originalGetValues().map(function (line) {
          return line.map(function (value) {
            return value instanceof Date ? new VmDate(value.getTime()) : value;
          });
        });
      };
      return range;
    };
    return sheet;
  });
  for (const file of ['Code.gs', 'CRUD.gs', 'Macros.gs']) {
    const source = await readFile(new URL('../apps-script/' + file, import.meta.url), 'utf8');
    vm.runInContext(source, context, { filename: file });
  }
  function call(action, payload) {
    const response = context.doPost({
      postData: { contents: JSON.stringify({ secret: SECRET, action, payload: payload || {} }) }
    });
    return JSON.parse(response.getContent());
  }
  return { context, call };
}

const ORDER_HEADERS = ['주문일', '채널', '주문번호', 'SKU', '수량', '결제금액', '공헌이익'];

function ordersSheet(rows) {
  return createSheet('Orders', ORDER_HEADERS, rows);
}

test('summary monthly aggregates orders/sales/margin per KST month, newest first, and keeps old fields', async () => {
  const kst = new Date(Date.now() + 9 * 3600 * 1000);
  const today = kst.toISOString().slice(0, 10);
  const thisMonth = today.slice(0, 7);
  /* 고정 날짜(2026-12 등)를 쓰면 달이 바뀌는 순간(2027-01) 이번 달과 지난 달이
   * 갈라져 실패한다. 이번 달 기준으로 앞 달들을 만들어 표기 혼합만 검증한다. */
  const year = Number(thisMonth.slice(0, 4));
  const month = Number(thisMonth.slice(5, 7));
  const monthBefore = (offset) => new Date(Date.UTC(year, month - 1 - offset, 15)).toISOString().slice(0, 7);
  const prevMonth = monthBefore(1);
  const prevPrevMonth = monthBefore(2);
  const dottedThisMonth = `${year}. ${String(month).padStart(2, '0')}. 05`;
  const slashedPrevPrev = `${prevPrevMonth.slice(0, 4)}/${prevPrevMonth.slice(5, 7)}/01`;
  const runtime = await createRuntime({
    Orders: ordersSheet([
      [today, 'Cafe24', '20261227-0001', 'P000000N', '1', '42000', '30000'],
      [dottedThisMonth, 'Grip', '20261205-0001', 'P000000N', '2', '84,000', '60,000'],
      [new Date(`${prevMonth}-18T00:00:00+09:00`), 'Cafe24', '20261118-0001', 'P000000N', '1', '42000', '30000'],
      [slashedPrevPrev, 'Cafe24', '20261001-0001', 'P000000N', '1', '42000', '30000'],
      [today, 'Cafe24', 'TEST-1', 'P000000N', '1', '99999', '99999']
    ]),
    Inventory: createSheet('Inventory', ['SKU', '상품명', '재고', '상태'], [
      ['P000000N', 'KORUAL BATH TOWEL 1장', '0', '품절']
    ])
  });

  const result = runtime.call('summary', {});
  assert.equal(result.ok, true, JSON.stringify(result));

  assert.deepEqual(result.monthly, [
    { month: thisMonth, orders: 2, sales: 126000, margin: 90000 },
    { month: prevMonth, orders: 1, sales: 42000, margin: 30000 },
    { month: prevPrevMonth, orders: 1, sales: 42000, margin: 30000 }
  ], '최신 월 먼저, TEST- 주문 제외, 날짜 표기 혼합·Date 셀은 KST 월로');

  // 하위 호환: 기존 필드는 그대로다.
  assert.equal(result.today.orders, 1);
  assert.equal(result.today.sales, 42000);
  assert.equal(result.today.margin, 30000);
  assert.equal(result.month.sales, 126000);
  assert.equal(result.soldOut.count, 1);
  assert.equal(result.recentOrders.length, 4, 'recentOrders는 TEST-만 빼고 그대로 4건');
  assert.equal(result.recentOrders.some(function (o) { return o['주문번호'] === '20261227-0001'; }), true);
  assert.equal(result.recentOrders.some(function (o) { return o['주문번호'] === 'TEST-1'; }), false);
  assert.equal(typeof result.checkedAt, 'string');
});

test('summary monthly is empty when Orders has no rows or no sheets are present', async () => {
  const emptyOrders = await createRuntime({ Orders: ordersSheet([]) });
  const emptyResult = emptyOrders.call('summary', {});
  assert.equal(emptyResult.ok, true);
  assert.deepEqual(emptyResult.monthly, []);
  assert.equal(emptyResult.month.sales, 0);
  assert.equal(emptyResult.today.orders, 0);

  const noSheets = await createRuntime({});
  const noSheetsResult = noSheets.call('summary', {});
  assert.equal(noSheetsResult.ok, true);
  assert.deepEqual(noSheetsResult.monthly, []);
});

test('summary monthly keeps only the latest 6 months and ignores malformed dates and numbers', async () => {
  const rows = [];
  // 2026-05 ~ 2026-12, 8개월 → 최신 6개월(2026-12 ~ 2026-07)만 남아야 한다.
  const months = ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
  months.forEach(function (month, index) {
    rows.push([month + '-10', 'Cafe24', 'ID-' + index, 'P000000N', '1', String(10000 + index * 1000), String(5000 + index * 500)]);
  });
  // 비정상 날짜·월(13월)·빈 날짜는 월별 집계에서 빠진다.
  rows.push(['', 'Cafe24', 'BAD-EMPTY-DATE', 'P000000N', '1', '10000', '1000']);
  rows.push(['not-a-date', 'Cafe24', 'BAD-TEXT-DATE', 'P000000N', '1', '10000', '1000']);
  rows.push(['2026-13-01', 'Cafe24', 'BAD-MONTH', 'P000000N', '1', '10000', '1000']);
  // 숫자 칸이 비어 있으면 0으로 합산된다(기존 number_ 동작).
  rows.push(['2026-12-20', 'Cafe24', 'BLANK-NUMBERS', 'P000000N', '', '', '']);

  const runtime = await createRuntime({ Orders: ordersSheet(rows) });
  const result = runtime.call('summary', {});
  assert.equal(result.ok, true);
  assert.equal(result.monthly.length, 6, '최근 6개월만');
  assert.deepEqual(result.monthly.map(function (m) { return m.month; }),
    ['2026-12', '2026-11', '2026-10', '2026-09', '2026-08', '2026-07']);
  assert.deepEqual(result.monthly[0], { month: '2026-12', orders: 2, sales: 17000, margin: 8500 },
    '12월: 정상 1건(17000/8500) + 빈 숫자 1건(0/0), 13월·빈 날짜·문자열 날짜는 제외');
  assert.deepEqual(result.monthly[5], { month: '2026-07', orders: 1, sales: 12000, margin: 6000 });
  assert.equal(result.monthly.some(function (m) { return m.month === '2026-05' || m.month === '2026-06'; }), false);
  assert.equal(result.monthly.some(function (m) { return m.month === '2026-13'; }), false);
  // 기존 recentOrders는 날짜 형식과 무관하게 TEST-만 빼고 최근 10건 상한 그대로 담는다(하위 호환).
  assert.equal(result.recentOrders.length, 10);
});

test('ping and doGet report the v13 API version', async () => {
  const runtime = await createRuntime({});
  assert.equal(runtime.call('ping', {}).version, '2026-12-27-v13');
  const get = JSON.parse(runtime.context.doGet().getContent());
  assert.equal(get.version, '2026-12-27-v13');
});

/* ── summary-model.js monthlyView 순수 변환 ─────────────────────────────── */

test('monthlyView: missing or non-array monthly becomes an unavailable deploy-note view', () => {
  for (const body of [undefined, null, {}, { ok: true }, { monthly: null }, { monthly: {} }, { monthly: 'nope' }]) {
    assert.deepEqual(monthlyView(body), { available: false, hasData: false, message: DEPLOY_NOTE, rows: [] });
  }
  assert.match(DEPLOY_NOTE, /Apps Script 새 버전 배포 후 표시됩니다/);
});

test('monthlyView: an empty array is an honest empty state, not a deploy error', () => {
  const view = monthlyView({ ok: true, monthly: [] });
  assert.equal(view.available, true);
  assert.equal(view.hasData, false);
  assert.equal(view.message, MONTHLY_EMPTY_MESSAGE);
  assert.match(view.message, /아직 월별 손익 데이터가 없습니다/);
  assert.deepEqual(view.rows, []);
});

test('monthlyView maps multiple months, computes margin rate and handles zero sales', () => {
  const view = monthlyView({
    monthly: [
      { month: '2026-10', orders: 1, sales: 42000, margin: 30000 },
      { month: '2026-12', orders: 3, sales: 126000, margin: 90000 },
      { month: '2026-11', orders: 0, sales: 0, margin: 0 },
      { month: '2026-09', orders: 2, sales: 20000, margin: -5000 }
    ]
  });
  assert.equal(view.available, true);
  assert.equal(view.hasData, true);
  assert.equal(view.message, '');
  assert.deepEqual(view.rows.map(function (r) { return r.month; }), ['2026-12', '2026-11', '2026-10', '2026-09'],
    '최신 월 먼저 정렬');
  assert.deepEqual(view.rows[0], { month: '2026-12', orders: 3, sales: 126000, margin: 90000, marginRate: 71.4 });
  assert.equal(view.rows[1].sales, 0);
  assert.equal(view.rows[1].marginRate, null, '매출 0이면 이익률은 —(null)');
  assert.equal(DASH, '—');
  assert.equal(view.rows[2].marginRate, 71.4);
  assert.equal(view.rows[3].marginRate, -25, '손실(음수 공헌이익)은 음수 이익률로 둔다');
});

test('monthlyView ignores malformed rows, duplicates, bad months and caps at 6 months', () => {
  const raw = [
    null, 'x', ['2026-12'], 42,
    { month: '2026-13', orders: 1, sales: 100, margin: 10 },
    { month: '2026-12-01', orders: 1, sales: 100, margin: 10 },
    { month: '2026-12 ' + 'x'.repeat(60), orders: 1, sales: 100, margin: 10 },
    { month: '26-12', orders: 1, sales: 100, margin: 10 },
    { month: '', orders: 1, sales: 100, margin: 10 },
    { month: '2026-12', orders: 2, sales: '42000', margin: '30000' },
    { month: '2026-12', orders: 99, sales: 999999, margin: 999999 },
    { month: '2026-11', orders: -3, sales: -100, margin: 'bad' },
    { month: '2026-10', orders: 1.6, sales: 1000.4, margin: 250.5 }
  ];
  for (const month of ['2026-09', '2026-08', '2026-07', '2026-06', '2026-05', '2026-04']) {
    raw.push({ month: month, orders: 1, sales: 1000, margin: 500 });
  }
  const view = monthlyView({ monthly: raw });
  assert.equal(view.available, true);
  assert.equal(view.rows.length, MONTHLY_LIMIT);
  assert.equal(MONTHLY_LIMIT, 6);
  assert.deepEqual(view.rows.map(function (r) { return r.month; }),
    ['2026-12', '2026-11', '2026-10', '2026-09', '2026-08', '2026-07']);
  assert.deepEqual(view.rows[0], { month: '2026-12', orders: 2, sales: 42000, margin: 30000, marginRate: 71.4 },
    '중복 달은 첫 행만, 숫자 문자열은 숫자로');
  assert.deepEqual(view.rows[1], { month: '2026-11', orders: 0, sales: 0, margin: 0, marginRate: null },
    '음수 주문·매출과 숫자가 아닌 공헌이익은 0');
  assert.deepEqual(view.rows[2], { month: '2026-10', orders: 2, sales: 1000, margin: 251, marginRate: 25.1 },
    '소수 주문·금액은 반올림');
  assert.equal(view.rows.some(function (r) { return r.month === '2026-04' || r.month === '2026-13'; }), false);

  const onlyBad = monthlyView({ monthly: [{ month: 'bad' }, null] });
  assert.equal(onlyBad.available, true);
  assert.equal(onlyBad.hasData, false);
  assert.equal(onlyBad.message, MONTHLY_EMPTY_MESSAGE);
});

/* ── 메뉴 모델 · 화면 · 배선 ─────────────────────────────────────────────── */

test('monthly-pnl is promoted to partial with an honest source and menu counts stay consistent', () => {
  const finance = categoryById('finance');
  const item = finance.items.find(function (entry) { return entry.key === 'monthly-pnl'; });
  assert.ok(item);
  assert.equal(item.label, '월별 손익');
  assert.equal(item.state, 'partial', 'live Apps Script v13 배포 전까지는 partial');
  assert.match(item.source, /summary\.monthly/);
  assert.match(item.source, /최근 6개월/);
  assert.match(item.source, /2026-12-27-v13/);
  assert.match(item.source, /현재 라이브는 v12/);
  // PR #110(재입고 알림 대기, partial) 추가 후 합계.
  assert.deepEqual(menuSummary(), { total: 32, live: 14, partial: 10, planned: 8 });
});

test('dashboard renders the monthly-pnl table inside 03 매출·결산·경비', async () => {
  const dashboard = await read('dashboard.html');
  const financeStart = dashboard.indexOf('data-category-panel="finance"');
  const channelsStart = dashboard.indexOf('data-category-panel="channels"');
  const at = dashboard.indexOf('data-item="monthly-pnl"');
  assert.ok(financeStart !== -1 && at > financeStart && at < channelsStart, 'monthly-pnl sits in 03 매출·결산·경비');
  const end = dashboard.indexOf('</section>', at);
  const block = dashboard.slice(at, end);
  assert.match(block, /<h2>월별 손익<\/h2>/);
  for (const header of ['월', '주문', '매출', '공헌이익', '이익률']) {
    assert.ok(block.includes('<th>' + header + '</th>'), 'table header: ' + header);
  }
  assert.ok(block.includes('id="monthlyPnlRows"'));
  assert.ok(block.includes('id="monthlyPnlNote"'));
  assert.equal(block.includes('준비 중'), false, 'monthly-pnl must not say 준비 중');
  assert.equal(/class="kpi"/.test(block), false, 'monthly-pnl must not draw a KPI number');
});

test('app.js wires monthlyView, renders it in renderSummary and resets it on failure', async () => {
  const app = await read('app.js');
  assert.match(app, /from '\.\/summary-model\.js'/);
  assert.ok(app.includes('monthlyView('), 'monthlyView is called');
  const render = app.slice(app.indexOf('function renderSummary(body)'), app.indexOf('function loadSummary()'));
  assert.ok(render.includes('renderMonthlyPnl(body)'), 'renderSummary calls renderMonthlyPnl(body)');
  const unavailable = app.slice(app.indexOf('function markSummaryUnavailable(note)'), app.indexOf('function renderSummary(body)'));
  assert.ok(unavailable.includes('resetExtraBlocks('), 'markSummaryUnavailable resets the new blocks');
  const reset = app.slice(app.indexOf('function resetExtraBlocks(note)'), app.indexOf('function renderDeadlines(body)'));
  assert.match(reset, /#monthlyPnlRows/);
  assert.match(reset, /#monthlyPnlNote/);
  assert.match(app, /아직 월별 손익 데이터가 없습니다 · /);
  assert.match(app, /r\.marginRate == null \? dash : r\.marginRate\.toFixed\(1\) \+ "%"/);
});
