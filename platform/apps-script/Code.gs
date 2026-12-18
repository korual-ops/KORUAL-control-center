/* KORUAL Automation API — 운영시트 v2 요약·동기화 (게이트웨이 /api/korual의 업스트림)
 *
 * 비밀값과 스프레드시트 ID는 **스크립트 속성**에서 읽는다(KORUAL_GAS_SECRET,
 * KORUAL_SPREADSHEET_ID). 코드에 값을 적어 두지 않는다 — 소스를 볼 수 있는
 * 사람에게 시크릿이 그대로 넘어가기 때문이다. 속성이 비어 있으면 요청은
 * 401 unauthorized로 끝나고, 게이트웨이는 그 사실을 502로 감싸 돌려준다.
 *
 * 이 파일이 **유일한 doPost**다. Apps Script는 같은 이름의 함수가 여러 파일에
 * 있으면 파일 순서상 마지막 정의를 쓰기 때문에, 2026-12-15 이전에는 CRUD.gs와
 * ZZZ_API.gs에도 doPost가 있어 어느 것이 실행되는지 파일 순서에 달려 있었다.
 * 지금은 라우팅 표 하나(doPost)에 시트 쓰기 함수(CRUD.gs의 crud*)를 연결한다.
 *
 * summary는 대시보드 KPI(오늘 주문·매출·공헌이익, 이번 달 매출, 품절/부족 SKU,
 * 최근 주문, 최근 업로드)를 한 번에 돌려준다. 값이 없는 칸은 0이 아니라 빈
 * 배열/0으로 두고, 화면이 "—"로 판단한다.
 */

const API_VERSION = '2026-12-18-v11';
const PROPS = PropertiesService.getScriptProperties();
const CONFIG = {
  spreadsheetId: PROPS.getProperty('KORUAL_SPREADSHEET_ID'),
  secret: PROPS.getProperty('KORUAL_GAS_SECRET')
};

/* 시크릿 비교는 길이·문자 차이를 매칭 카운트에 모아 끝까지 돌린다. */
function sameSecret_(given, expected) {
  const left = String(given || '');
  const right = String(expected || '');
  let diff = left.length ^ right.length;
  const max = Math.max(left.length, right.length);
  for (let i = 0; i < max; i += 1) {
    diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function json_(data, status) {
  return ContentService.createTextOutput(JSON.stringify(Object.assign({ status: status || 200 }, data)))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return json_({ ok: true, service: 'KORUAL Automation API', version: API_VERSION, timestamp: new Date().toISOString() });
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (parseErr) {
    return json_({ ok: false, error: 'invalid_json' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json_({ ok: false, error: 'invalid_body' }, 400);
  }
  try {
    if (!CONFIG.secret || !sameSecret_(body.secret, CONFIG.secret)) return json_({ ok: false, error: 'unauthorized' }, 401);
    const action = typeof body.action === 'string' ? body.action : '';
    const actions = {
      ping: function () { return { ok: true, message: 'KORUAL API online', version: API_VERSION }; },
      summary: summary_,
      syncProducts: function () { return syncSheet_('Products'); },
      syncOrders: function () { return syncSheet_('Orders'); },
      syncShipping: shipping_,
      dailyReport: dailyReport_,
      listMacros: listMacros_,
      runMacro: function () { return runMacro_(body.payload || {}); },
      listRecords: function () { return crudList_(body.payload); },
      createRecord: function () { return crudCreate_(body.payload); },
      updateRecord: function () { return crudUpdate_(body.payload); },
      deleteRecord: function () { return crudDelete_(body.payload); }
    };
    /* Object.prototype의 toString·constructor 같은 키가 action으로 들어와
       함수가 실행되지 않도록 own-property만 허용한다. */
    if (!Object.prototype.hasOwnProperty.call(actions, action)) {
      return json_({ ok: false, error: 'unsupported_action' }, 400);
    }
    if (body.payload !== undefined && body.payload !== null && (typeof body.payload !== 'object' || Array.isArray(body.payload))) {
      return json_({ ok: false, error: 'invalid_payload' }, 400);
    }
    return json_(actions[action]());
  } catch (err) {
    const message = String((err && err.message) || err);
    const known = {
      unsupported_entity: 400,
      missing_id: 400,
      delete_column_missing: 400,
      unknown_macro: 400,
      invalid_note: 400,
      daily_sheet_missing: 500,
      daily_headers_missing: 500,
      duplicate_id: 409,
      record_not_found: 404,
      spreadsheet_not_configured: 500
    };
    return json_({ ok: false, error: message }, known[message] || 500);
  }
}

function book_() {
  if (!CONFIG.spreadsheetId) throw new Error('spreadsheet_not_configured');
  return SpreadsheetApp.openById(CONFIG.spreadsheetId);
}

function sheetCount_(name) {
  const sh = book_().getSheetByName(name);
  return sh ? Math.max(0, sh.getLastRow() - 1) : 0;
}

function summary_() {
  const today = kstDate_(new Date());
  const month = today.slice(0, 7);

  const orders = readTab_('Orders');
  let todayOrders = 0;
  let todaySales = 0;
  let todayMargin = 0;
  let monthSales = 0;
  const recent = [];
  orders.rows.forEach(function (row) {
    const id = String(pick_(orders.headers, row, '주문번호') || pick_(orders.headers, row, '주문ID') || '').trim();
    if (!id || /^TEST-/i.test(id)) return;
    const date = kstDate_(pick_(orders.headers, row, '주문일'));
    const amount = number_(pick_(orders.headers, row, '결제금액'));
    const margin = number_(pick_(orders.headers, row, '공헌이익'));
    recent.push({
      '주문일': date,
      '채널': String(pick_(orders.headers, row, '채널') || ''),
      '주문번호': id,
      'SKU': String(pick_(orders.headers, row, 'SKU') || ''),
      '수량': number_(pick_(orders.headers, row, '수량')),
      '결제금액': amount,
      '배송상태': String(pick_(orders.headers, row, '배송상태') || '')
    });
    if (date === today) {
      todayOrders += 1;
      todaySales += amount;
      todayMargin += margin;
    }
    if (date.slice(0, 7) === month) monthSales += amount;
  });

  const inventory = readTab_('Inventory');
  const soldOut = [];
  inventory.rows.forEach(function (row) {
    const status = String(pick_(inventory.headers, row, '상태') || '').trim();
    const sku = String(pick_(inventory.headers, row, 'SKU') || '').trim();
    if (!sku || (status !== '품절' && status !== '부족')) return;
    soldOut.push({
      'SKU': sku,
      '상품명': String(pick_(inventory.headers, row, '상품명') || ''),
      '재고': number_(pick_(inventory.headers, row, '재고')),
      '상태': status
    });
  });

  const uploads = [];
  const contentTab = readTab_('Content');
  if (contentTab.rows.length) {
    contentTab.rows.forEach(function (row) {
      const date = String(pick_(contentTab.headers, row, '날짜') || '').slice(0, 10);
      const name = String(pick_(contentTab.headers, row, '상품명') || '').trim();
      if (!date && !name) return;
      uploads.push({
        '날짜': date,
        '카테고리': String(pick_(contentTab.headers, row, '카테고리') || pick_(contentTab.headers, row, '채널') || ''),
        '상품명': name,
        '상태': String(pick_(contentTab.headers, row, '상태') || '')
      });
    });
  } else {
    const products = readTab_('Products');
    products.rows.forEach(function (row) {
      const sku = String(pick_(products.headers, row, 'SKU') || '').trim();
      if (!sku) return;
      uploads.push({
        '날짜': kstDate_(pick_(products.headers, row, '수정일')),
        '카테고리': String(pick_(products.headers, row, '카테고리') || pick_(products.headers, row, '채널') || ''),
        '상품명': String(pick_(products.headers, row, '상품명') || ''),
        '상태': String(pick_(products.headers, row, '상태') || '')
      });
    });
  }

  return {
    ok: true,
    today: { orders: todayOrders, sales: todaySales, margin: todayMargin },
    month: { sales: monthSales },
    soldOut: { count: soldOut.length, items: soldOut.slice(0, 5) },
    recentOrders: recent.slice(-10).reverse(),
    recentContent: uploads.reverse().slice(0, 5),
    counts: { orders: recent.length },
    checkedAt: new Date().toISOString()
  };
}

/* 한 탭의 머리글과 데이터 값을 그대로 읽는다(수식은 계산된 값). */
function readTab_(name) {
  const sheet = book_().getSheetByName(name);
  if (!sheet) return { headers: [], rows: [] };
  const width = Math.max(sheet.getLastColumn(), 1);
  return {
    headers: sheet.getRange(1, 1, 1, width).getDisplayValues()[0].map(String),
    rows: sheet.getLastRow() < 2 ? [] : sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getValues()
  };
}

function pick_(headers, row, name) {
  const index = headers.indexOf(name);
  return index < 0 ? '' : row[index];
}

/* 시트의 날짜 셀은 Date이거나 문자열이다. 표시 형식에 기대지 않고 KST 기준
 * yyyy-MM-dd로 맞춘다. */
function kstDate_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    const kst = new Date(value.getTime() + 9 * 3600 * 1000);
    const pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return kst.getUTCFullYear() + '-' + pad(kst.getUTCMonth() + 1) + '-' + pad(kst.getUTCDate());
  }
  const raw = String(value === undefined || value === null ? '' : value).trim();
  /* '2026. 12. 18', '2026/12/18', '2026-12-18T...' 같은 표기를 모두 yyyy-MM-dd로 맞춘다. */
  const m = raw.match(/^(\d{4})[.\/-]\s*(\d{1,2})[.\/-]\s*(\d{1,2})/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  return raw.slice(0, 10).replace(/[./]/g, '-');
}

function number_(value) {
  const n = Number(String(value === undefined || value === null ? '' : value).replace(/[^0-9.-]/g, ''));
  return isFinite(n) ? n : 0;
}

function syncSheet_(name) {
  const sh = book_().getSheetByName(name);
  if (!sh) throw new Error(name + ' sheet not found');
  const rows = Math.max(0, sh.getLastRow() - 1);
  log_('sync' + name, 'success', rows + ' rows checked');
  return { ok: true, action: 'sync' + name, rows: rows, checkedAt: new Date().toISOString() };
}

function shipping_() {
  const sh = book_().getSheetByName('Orders');
  if (!sh || sh.getLastRow() < 2) return { ok: true, delayed: 0, rows: 0 };
  const values = sh.getDataRange().getDisplayValues();
  const headers = values.shift().map(function (v) { return String(v).trim().toLowerCase(); });
  const idx = headers.findIndex(function (h) { return /status|상태|배송/.test(h); });
  const idIdx = headers.findIndex(function (h) { return /주문번호|주문id|order\s*id/i.test(h); });
  const rows = values.filter(function (r) {
    if (!r.some(function (cell) { return String(cell || '').trim(); })) return false;
    const id = idIdx < 0 ? '' : String(r[idIdx] || '').trim();
    return !/^TEST-/i.test(id);
  });
  const statusOf = function (r) { return idx < 0 ? '' : String(r[idx] || '').trim(); };
  const valid = rows.filter(function (r) { return !/취소|cancel/i.test(statusOf(r)); });
  const delayed = valid.filter(function (r) { return /지연|delay/i.test(statusOf(r)); }).length;
  log_('syncShipping', 'success', delayed + ' delayed orders');
  return { ok: true, delayed: delayed, rows: valid.length, checkedAt: new Date().toISOString() };
}

function dailyReport_() {
  const report = summary_();
  const dashboard = book_().getSheetByName('Dashboard');
  if (dashboard) dashboard.getRange('A1').setNote('Last automated report: ' + new Date().toISOString());
  log_('dailyReport', 'success', JSON.stringify({ today: report.today, month: report.month }));
  report.action = 'dailyReport';
  return report;
}

function log_(action, status, detail) {
  const ss = book_();
  let sh = ss.getSheetByName('Automation Log');
  if (!sh) {
    sh = ss.insertSheet('Automation Log');
    sh.appendRow(['Timestamp', 'Action', 'Status', 'Detail']);
    sh.setFrozenRows(1);
  }
  sh.appendRow([new Date(), action, status, detail]);
}
