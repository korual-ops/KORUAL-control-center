/* Regression test for the sheet write path (platform/apps-script/CRUD.gs).
 *
 * The Apps Script files are the only code that touches `KORUAL_Operations`, and
 * they run in Google's runtime, not in Node — so nothing here could catch a
 * sheet-shape mistake. This test loads the real .gs sources into a VM with a
 * small in-memory Sheets stand-in and calls `doPost` exactly as the operator BFF
 * does. That way the fix is tested where the bug is, not in a copy of it.
 *
 * The bug: the operator allowlist sends SKU/상품명/카테고리/공급처/원가/판매가/
 * 수수료율/상태 only. A new Products row was appended with `record[header] ?? ''`,
 * which wrote an empty string over `예상순이익` — the one column the tab
 * computes with `=F2-E2-(F2*G2)` — and over `수정일`. The row then showed no
 * profit while every other row did.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const SECRET = 'test-secret';

/* Products!A1:M1 as read from the operating sheet on 2026-12-11. E 원가,
 * F 판매가, G 수수료율, I 예상순이익 (formula). */
const PRODUCT_HEADERS = [
  'SKU', '상품명', '카테고리', '공급처', '원가', '판매가', '수수료율', '상태',
  '예상순이익', '생성일', '수정자', '수정일', '삭제여부'
];
const ORDERS_HEADERS = [
  '주문ID', '주문일', '채널', 'SKU', '상품명', '수량', '결제금액', '배송상태', '송장번호', '고객연락처', '메모'
];

const PRODUCT_FORMULA = '=F2-E2-(F2*G2)';

function isDate(value) {
  return Object.prototype.toString.call(value) === '[object Date]';
}

/* Google Sheets writes a string that starts with '=' as a formula, so the
 * stand-in must do the same or it would hide the very bug under test. */
function toCell(value) {
  if (typeof value === 'string' && value.charAt(0) === '=') return { v: 0, f: value };
  return { v: value, f: '' };
}

function createSheet(name, headers, rows) {
  const grid = [headers.map(function (header) { return { v: header, f: '' }; })];
  (rows || []).forEach(function (row) {
    grid.push(headers.map(function (header, index) {
      const cell = row[index];
      if (typeof cell === 'string' && cell.charAt(0) === '=') return { v: 0, f: cell };
      return { v: cell === undefined || cell === null ? '' : cell, f: '' };
    }));
  });

  function slice(startRow, startCol, numRows, numCols) {
    const out = [];
    for (let r = 0; r < numRows; r += 1) {
      const line = [];
      for (let c = 0; c < numCols; c += 1) {
        const row = grid[startRow - 1 + r] || [];
        line.push(row[startCol - 1 + c] || { v: '', f: '' });
      }
      out.push(line);
    }
    return out;
  }

  const sheet = {
    name: name,
    grid,
    getLastRow() {
      let last = 0;
      grid.forEach(function (row, index) {
        const filled = row.some(function (cell) { return cell && (cell.v !== '' || cell.f); });
        if (filled) last = index + 1;
      });
      return last;
    },
    getLastColumn() { return headers.length; },
    getDataRange() {
      const rowCount = Math.max(this.getLastRow(), 1);
      return this.getRange(1, 1, rowCount, headers.length);
    },
    getRange(startRow, startCol, numRows, numCols) {
      const rows = numRows === undefined ? 1 : numRows;
      const cols = numCols === undefined ? 1 : numCols;
      return {
        getDisplayValues() {
          return slice(startRow, startCol, rows, cols).map(function (line) {
            return line.map(function (cell) { return cell.v === null || cell.v === undefined ? '' : String(cell.v); });
          });
        },
        getValues() {
          return slice(startRow, startCol, rows, cols).map(function (line) {
            return line.map(function (cell) { return cell.v; });
          });
        },
        getFormulas() {
          return slice(startRow, startCol, rows, cols).map(function (line) {
            return line.map(function (cell) { return cell.f || ''; });
          });
        },
        setValues(values) {
          values.forEach(function (line, r) {
            line.forEach(function (value, c) {
              const row = grid[startRow - 1 + r];
              if (!row) return;
              row[startCol - 1 + c] = toCell(value);
            });
          });
        },
        setValue(value) {
          const row = grid[startRow - 1];
          if (row) row[startCol - 1] = toCell(value);
        }
      };
    },
    appendRow(values) {
      grid.push(values.map(toCell));
    }
  };
  return sheet;
}

async function createRuntime(options) {
  const config = options || {};
  const sheets = config.sheets || {};
  const sheetList = Object.keys(sheets).map(function (name) { return sheets[name]; });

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
            return sheetList.find(function (sheet) { return sheet.name === name; }) || (sheets[name] || null);
          }
        };
      }
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput(text) {
        return {
          text: text,
          setMimeType() { return this; },
          getContent() { return this.text; }
        };
      }
    },
    Utilities: { getUuid() { return 'audit-uuid'; } }
  });

  for (const file of ['Code.gs', 'CRUD.gs', 'Macros.gs']) {
    const source = await readFile(new URL('../apps-script/' + file, import.meta.url), 'utf8');
    vm.runInContext(source, context, { filename: file });
  }

  function call(action, payload) {
    const response = context.doPost({
      postData: { contents: JSON.stringify({ secret: SECRET, action: action, payload: payload }) }
    });
    return JSON.parse(response.getContent());
  }

  return { context, call, sheets };
}

function productSheet() {
  return createSheet('Products', PRODUCT_HEADERS, [[
    'P000000N', 'KORUAL BATH TOWEL 1장(케이스 포함)', '리빙/타월', '송월샵 + 상상패키지',
    8800, 42000, 0.033, '판매중', PRODUCT_FORMULA, '2026-12-11', 'KORUAL Platform', '2026-12-11', 'N'
  ]]);
}

test('a new product row keeps the 예상순이익 formula, shifted to its own row', async () => {
  const products = productSheet();
  const runtime = await createRuntime({ sheets: { Products: products } });

  const created = runtime.call('createRecord', {
    entity: 'products',
    record: { SKU: 'P000000N-2', '상품명': 'KORUAL BATH TOWEL 2장 세트', '카테고리': '리빙/타월', '공급처': '송월샵', '원가': '13900', '판매가': '75600', '수수료율': '0.033', '상태': '판매준비' }
  });
  assert.equal(created.ok, true);
  assert.equal(created.id, 'P000000N-2');

  const appended = products.grid[products.grid.length - 1];
  const values = appended.map(function (cell) { return cell.v; });
  assert.equal(values[0], 'P000000N-2');
  assert.equal(values[4], '13900');
  assert.equal(appended[8].f, '=F3-E3-(F3*G3)', 'the profit formula must move to row 3, not be erased');
  assert.equal(values[12], 'N', '삭제여부 is still stamped');
  assert.equal(values[10], 'KORUAL Platform');
  assert.ok(isDate(values[9]), '생성일 is a date');
  assert.ok(isDate(values[11]), '수정일 is a date, not a blank');
});

test('an explicit value still wins over the copied formula', async () => {
  const products = productSheet();
  const runtime = await createRuntime({ sheets: { Products: products } });

  const created = runtime.call('createRecord', {
    entity: 'products',
    record: { SKU: 'P000000N-4', '상품명': '4장 세트', '원가': '24100', '판매가': '142800', '수수료율': '0.033', '예상순이익': '99999' }
  });
  assert.equal(created.ok, true);
  const appended = products.grid[products.grid.length - 1];
  assert.equal(appended[8].v, '99999');
  assert.equal(appended[8].f, '');
});

test('absolute references and quoted text are not moved by the shift', async () => {
  const products = createSheet('Products', PRODUCT_HEADERS, [[
    'P1', '상품', '분류', '공급처', 100, 200, 0.1, '판매중',
    '=F2-E2-(F2*G2)+$H$2+SUM($A2:A2)+IF(F2>"A2","A2","")', '2026-12-11', 'x', '2026-12-11', 'N'
  ]]);
  const runtime = await createRuntime({ sheets: { Products: products } });
  runtime.call('createRecord', { entity: 'products', record: { SKU: 'P2', '상품명': '상품2', '원가': '1', '판매가': '2', '수수료율': '0' } });
  const value = products.grid[products.grid.length - 1][8].f;
  assert.equal(value, '=F3-E3-(F3*G3)+$H$2+SUM($A3:A3)+IF(F3>"A2","A2","")');
});

test('summary excludes TEST orders and reads recent content from Content tab', async () => {
  const kst = new Date(Date.now() + 9 * 3600 * 1000);
  const today = kst.toISOString().slice(0, 10);
  const orders = createSheet('Orders', ['주문일', '채널', '주문번호', 'SKU', '수량', '결제금액', '공헌이익'], [
    [today, 'Cafe24', '20261218-0001', 'P000000N', '1', 42000, 30000],
    [today, 'Cafe24', 'TEST-1', 'P000000N', '1', 99999, 99999],
    ['2026-11-30', 'Cafe24', '20261130-0001', 'P000000N', '1', 10000, 5000]
  ]);
  const inventory = createSheet('Inventory', ['SKU', '상품명', '재고', '상태'], [
    ['P000000N', 'KORUAL BATH TOWEL 1장', 0, '품절']
  ]);
  const content = createSheet('Content', ['날짜', '채널', '카테고리', '상품명', '상태'], [
    [today, 'Threads', '리빙/타월', 'KORUAL 타월 소개', '게시']
  ]);
  const runtime = await createRuntime({ sheets: { Orders: orders, Inventory: inventory, Content: content } });

  const result = runtime.call('summary', {});
  assert.equal(result.ok, true);
  assert.equal(result.today.orders, 1);
  assert.equal(result.today.sales, 42000);
  assert.equal(result.today.margin, 30000);
  assert.equal(result.recentOrders.length, 2, 'a TEST- order must not appear in recentOrders');
  assert.equal(result.recentOrders.some(function (o) { return String(o['주문번호']).indexOf('TEST-') === 0; }), false);
  assert.equal(result.soldOut.count, 1);
  assert.equal(result.recentContent[0]['상품명'], 'KORUAL 타월 소개');
});

test('ping and doGet expose the deployed API version', async () => {
  const runtime = await createRuntime({ sheets: {} });
  const ping = runtime.call('ping', {});
  assert.equal(ping.ok, true);
  assert.equal(ping.version, '2026-12-18-v11');
  const get = JSON.parse(runtime.context.doGet().getContent());
  assert.equal(get.ok, true);
  assert.equal(get.version, '2026-12-18-v11');
});

test('malformed JSON and non-object bodies are rejected as 400 before secret check', async () => {
  const runtime = await createRuntime({ sheets: {} });
  const bad = JSON.parse(runtime.context.doPost({ postData: { contents: '{bad' } }).getContent());
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 400);
  assert.equal(bad.error, 'invalid_json');
  const arr = JSON.parse(runtime.context.doPost({ postData: { contents: '[]' } }).getContent());
  assert.equal(arr.ok, false);
  assert.equal(arr.status, 400);
  assert.equal(arr.error, 'invalid_body');
});

test('shipping summary skips TEST and cancelled orders and counts only delayed valid rows', async () => {
  const orders = createSheet('Orders', ['주문일', '채널', '주문번호', 'SKU', '수량', '결제금액', '배송상태', '송장번호', '원가', '수수료', '공헌이익'], [
    ['2026-12-18', 'Cafe24', '20261218-0001', 'P000000N', '1', 42000, '배송 지연', '', '', '', ''],
    ['2026-12-18', 'Cafe24', 'TEST-1', 'P000000N', '1', 42000, '지연', '', '', '', ''],
    ['2026-12-18', 'Cafe24', '20261218-0002', 'P000000N', '1', 42000, '취소', '', '', '', ''],
    ['2026-12-18', 'Cafe24', '20261218-0003', 'P000000N', '1', 42000, '배송완료', '', '', '', '']
  ]);
  const log = createSheet('Automation Log', ['Timestamp', 'Action', 'Status', 'Detail'], []);
  const runtime = await createRuntime({ sheets: { Orders: orders, 'Automation Log': log } });
  const res = runtime.call('syncShipping', {});
  assert.equal(res.ok, true);
  assert.equal(res.delayed, 1);
  assert.equal(res.rows, 2);
});

test('listMacros returns the allowlisted macros and unknown macros are 400', async () => {
  const runtime = await createRuntime({ sheets: {} });
  const listed = runtime.call('listMacros', {});
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.macros.map((m) => m.name).sort(), ['appendNote', 'dailySnapshot', 'essentialCheck', 'formulaAudit', 'lowStockReport', 'overdueQuotes', 'pendingShipments', 'recentContent', 'todayBriefText', 'weeklyTrend', 'writeDailyLog']);
  assert.equal(listed.macros.every((m) => m.category), true);
  const bad = JSON.parse(runtime.context.doPost({
    postData: { contents: JSON.stringify({ secret: SECRET, action: 'runMacro', payload: { name: 'deleteEverything' } }) }
  }).getContent());
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 400);
  assert.equal(bad.error, 'unknown_macro');
});

test('dailySnapshot macro updates today\'s existing Daily row instead of appending a duplicate', async () => {
  /* The macro keys the Daily row on the KST date at run time, so the fixture
   * must use today's KST date rather than a fixed calendar day. */
  const kst = new Date(Date.now() + 9 * 3600 * 1000);
  const today = kst.toISOString().slice(0, 10);
  const daily = createSheet('Daily', ['날짜', '주문건수', '매출', '공헌이익', '품절SKU', '미회신견적', '콘텐츠게시', '결정대기', '전일 대비 매출'], [
    [today, '0', '0', '0', '9', '9', '9', '9', '']
  ]);
  const log = createSheet('Automation Log', ['Timestamp', 'Action', 'Status', 'Detail'], []);
  const runtime = await createRuntime({ sheets: { Daily: daily, 'Automation Log': log } });
  const res = runtime.call('runMacro', { name: 'dailySnapshot' });
  assert.equal(res.ok, true);
  assert.equal(res.macro, 'dailySnapshot');
  assert.equal(res.date, today);
  assert.equal(res.row, 2);
  assert.equal(daily.getLastRow(), 2);
  const row = daily.getRange(2, 1, 1, 8).getDisplayValues()[0];
  assert.equal(row[0], res.date);
  assert.equal(row[4], '0');
});

test('essential check macros report sold-out stock and #REF! formula errors', async () => {
  const inv = createSheet('Inventory', ['SKU', '상품명', '입고수량', '판매수량', '재고', '안전재고', '상태', '일평균판매', '리드타임(일)', '서비스계수(z)', '발주점', '발주제안'], [
    ['P1', '타월 1장', '0', '0', '0', '2', '품절', '0', '7', '1.65', '0', '50'],
    ['P2', '타월 4장', '5', '0', '1', '3', '판매중', '0', '7', '1.65', '2', '30']
  ]);
  const dash = createSheet('Dashboard', ['항목', '값'], [['수식', '#REF!']]);
  const log = createSheet('Automation Log', ['Timestamp', 'Action', 'Status', 'Detail'], []);
  const runtime = await createRuntime({ sheets: { Inventory: inv, Dashboard: dash, 'Automation Log': log } });
  const stock = runtime.call('runMacro', { name: 'lowStockReport' });
  assert.equal(stock.ok, true);
  assert.equal(stock.soldOut.length, 1);
  assert.equal(stock.soldOut[0].sku, 'P1');
  assert.equal(stock.lowStock.length, 1);
  assert.equal(stock.lowStock[0].sku, 'P2');
  const audit = runtime.call('runMacro', { name: 'formulaAudit' });
  assert.equal(audit.ok, true);
  assert.equal(audit.errorCount, 1);
  const all = runtime.call('runMacro', { name: 'essentialCheck' });
  assert.equal(all.ok, true);
  assert.equal(all.formulaErrors, 1);
  assert.equal(all.soldOut, 1);
});

test('pendingShipments and weeklyTrend macros summarize orders and daily rows', async () => {
  const orders = createSheet('Orders', ['주문일', '채널', '주문번호', 'SKU', '수량', '결제금액', '배송상태', '송장번호', '원가', '수수료', '공헌이익'], [
    ['2026-12-18', 'Cafe24', 'ORD-1', 'P1', '1', '42000', '결제완료', '', '0', '0', '0'],
    ['2026-12-18', 'Cafe24', 'ORD-2', 'P1', '1', '42000', '배송완료', '', '0', '0', '0']
  ]);
  const daily = createSheet('Daily', ['날짜', '주문건수', '매출', '공헌이익', '품절SKU', '미회신견적', '콘텐츠게시', '결정대기', '전일 대비 매출'], [
    ['2026-12-17', '2', '100000', '30000', '3', '0', '0', '11', ''],
    ['2026-12-18', '1', '42000', '12000', '3', '0', '0', '11', '']
  ]);
  const log = createSheet('Automation Log', ['Timestamp', 'Action', 'Status', 'Detail'], []);
  const runtime = await createRuntime({ sheets: { Orders: orders, Daily: daily, 'Automation Log': log } });
  const ship = runtime.call('runMacro', { name: 'pendingShipments' });
  assert.equal(ship.ok, true);
  assert.equal(ship.count, 1);
  assert.equal(ship.pending[0].orderId, 'ORD-1');
  const trend = runtime.call('runMacro', { name: 'weeklyTrend' });
  assert.equal(trend.ok, true);
  assert.equal(trend.days, 2);
  assert.equal(trend.orders, 3);
  assert.equal(trend.sales, 142000);
});

test('repeated SKU is refused with the duplicate_id message intact', async () => {
  const products = productSheet();
  const runtime = await createRuntime({ sheets: { Products: products } });
  const before = products.grid.length;
  const response = runtime.call('createRecord', { entity: 'products', record: { SKU: 'P000000N', '상품명': '중복' } });
  assert.equal(response.ok, false);
  assert.equal(response.status, 409);
  assert.equal(response.error, 'duplicate_id');
  assert.equal(products.grid.length, before);
});

test('updateRecord keeps the formula instead of freezing its last value', async () => {
  const products = productSheet();
  const runtime = await createRuntime({ sheets: { Products: products } });

  const updated = runtime.call('updateRecord', { entity: 'products', id: 'P000000N', record: { '판매가': '44000' } });
  assert.equal(updated.ok, true);
  const row = products.grid[1];
  assert.equal(row[5].v, '44000');
  assert.equal(row[8].f, PRODUCT_FORMULA, 'a formula cell must stay a formula');
  assert.ok(isDate(row[11].v), '수정일 is restamped');
});

test('an Orders row is written with every sheet column and nothing else', async () => {
  const orders = createSheet('Orders', ORDERS_HEADERS, []);
  const runtime = await createRuntime({ sheets: { Orders: orders } });
  const created = runtime.call('createRecord', {
    entity: 'orders',
    record: {
      '주문ID': 'ORD-20261212-ABC123', '주문일': '2026-12-12', '채널': '자사몰', 'SKU': 'P000000N',
      '상품명': 'KORUAL BATH TOWEL 1장(케이스 포함)', '수량': '1', '결제금액': '42000',
      '배송상태': '결제완료', '송장번호': '', '고객연락처': '', '메모': ''
    }
  });
  assert.equal(created.ok, true);
  assert.equal(orders.grid.length, 2);
  const values = orders.grid[1].map(function (cell) { return cell.v; });
  assert.deepEqual(values.slice(0, 8), ['ORD-20261212-ABC123', '2026-12-12', '자사몰', 'P000000N', 'KORUAL BATH TOWEL 1장(케이스 포함)', '1', '42000', '결제완료']);
});

test('action dispatch rejects prototype keys and non-object payloads', async () => {
  const runtime = await createRuntime({ sheets: {} });
  for (const action of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
    const res = runtime.call(action, {});
    assert.equal(res.ok, false);
    assert.equal(res.status, 400);
    assert.equal(res.error, 'unsupported_action');
  }
  const badPayload = JSON.parse(runtime.context.doPost({
    postData: { contents: JSON.stringify({ secret: SECRET, action: 'summary', payload: [] }) }
  }).getContent());
  assert.equal(badPayload.ok, false);
  assert.equal(badPayload.status, 400);
  assert.equal(badPayload.error, 'invalid_payload');
});

test('summary_ normalizes dotted date strings in KST', async () => {
  const now = new Date(Date.now() + 9 * 3600 * 1000);
  const day = now.getUTCFullYear() + '.' + (now.getUTCMonth() + 1) + '.' + now.getUTCDate();
  const orders = createSheet('Orders', ORDERS_HEADERS, [[
    'ORD-20261218-1', day, '자사몰', 'P000000N', 'KORUAL BATH TOWEL 1장', '1', '42000', '결제완료', '', '', ''
  ]]);
  const runtime = await createRuntime({ sheets: { Orders: orders } });
  const result = runtime.call('summary', {});
  assert.equal(result.ok, true);
  assert.equal(result.today.orders, 1);
  assert.equal(result.today.sales, 42000);
});
