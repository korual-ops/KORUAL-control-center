/* KORUAL Automation API — 운영시트 v2 요약·동기화 (게이트웨이 /api/korual의 업스트림)
 *
 * 비밀값과 스프레드시트 ID는 **스크립트 속성**에서 읽는다(KORUAL_GAS_SECRET,
 * KORUAL_SPREADSHEET_ID). 코드에 값을 적어 두지 않는다 — 소스를 볼 수 있는
 * 사람에게 시크릿이 그대로 넘어가기 때문이다. 속성이 비어 있으면 요청은
 * 401 unauthorized로 끝나고, 게이트웨이는 그 사실을 502로 감싸 돌려준다.
 *
 * summary는 대시보드 KPI(오늘 주문·매출·공헌이익, 이번 달 매출, 품절/부족 SKU,
 * 최근 주문, 최근 업로드)를 한 번에 돌려준다. 값이 없는 칸은 0이 아니라 빈
 * 배열/0으로 두고, 화면이 "—"로 판단한다.
 */

const PROPS = PropertiesService.getScriptProperties();
const CONFIG = {
  spreadsheetId: PROPS.getProperty('KORUAL_SPREADSHEET_ID'),
  secret: PROPS.getProperty('KORUAL_GAS_SECRET')
};

function json_(data, status) {
  return ContentService.createTextOutput(JSON.stringify(Object.assign({ status: status || 200 }, data)))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return json_({ ok: true, service: 'KORUAL Automation API', timestamp: new Date().toISOString() });
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!CONFIG.secret || body.secret !== CONFIG.secret) return json_({ ok: false, error: 'unauthorized' }, 401);
    const actions = {
      ping: () => ({ ok: true, message: 'KORUAL API online' }),
      summary: summary_,
      syncProducts: () => syncSheet_('Products'),
      syncOrders: () => syncSheet_('Orders'),
      syncShipping: shipping_,
      dailyReport: dailyReport_,
      listRecords: () => listRecords_(body.payload),
      createRecord: () => createRecord_(body.payload),
      updateRecord: () => updateRecord_(body.payload),
      deleteRecord: () => deleteRecord_(body.payload)
    };
    if (!actions[body.action]) return json_({ ok: false, error: 'unsupported_action' }, 400);
    return json_(actions[body.action]());
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) }, 500);
  }
}

function book_() {
  if (!CONFIG.spreadsheetId) throw new Error('spreadsheet_not_configured');
  return SpreadsheetApp.openById(CONFIG.spreadsheetId);
}

/* 한 탭의 머리글과 데이터 값을 그대로 읽는다(수식은 계산된 값). */
function tab_(name) {
  const sheet = book_().getSheetByName(name);
  if (!sheet) return { sheet: null, headers: [], rows: [] };
  const width = Math.max(sheet.getLastColumn(), 1);
  const headers = sheet.getRange(1, 1, 1, width).getDisplayValues()[0].map(String);
  const rows = sheet.getLastRow() < 2 ? [] : sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getValues();
  return { sheet: sheet, headers: headers, rows: rows };
}

function cell_(headers, row, name) {
  const index = headers.indexOf(name);
  return index < 0 ? '' : row[index];
}

/* 시트의 날짜 셀은 Date이거나 문자열이다. 표시 형식에 기대지 않고 KST 기준
 * yyyy-MM-dd로 맞춘다. */
function isoDate_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    const kst = new Date(value.getTime() + 9 * 3600 * 1000);
    const pad = (n) => (n < 10 ? '0' : '') + n;
    return kst.getUTCFullYear() + '-' + pad(kst.getUTCMonth() + 1) + '-' + pad(kst.getUTCDate());
  }
  return String(value === undefined || value === null ? '' : value).slice(0, 10).replace(/[./]/g, '-');
}

function money_(value) {
  const number = Number(String(value === undefined || value === null ? '' : value).replace(/[^0-9.-]/g, ''));
  return isFinite(number) ? number : 0;
}

function todayKst_() {
  return isoDate_(new Date());
}

function summary_() {
  const today = todayKst_();
  const month = today.slice(0, 7);

  const orders = tab_('Orders');
  let todayOrders = 0;
  let todaySales = 0;
  let todayMargin = 0;
  let monthSales = 0;
  const recent = [];
  orders.rows.forEach(function (row) {
    const id = String(cell_(orders.headers, row, '주문번호') || cell_(orders.headers, row, '주문ID') || '').trim();
    if (!id) return;
    const date = isoDate_(cell_(orders.headers, row, '주문일'));
    const amount = money_(cell_(orders.headers, row, '결제금액'));
    const margin = money_(cell_(orders.headers, row, '공헌이익'));
    recent.push({
      '주문일': date,
      '채널': String(cell_(orders.headers, row, '채널') || ''),
      '주문번호': id,
      'SKU': String(cell_(orders.headers, row, 'SKU') || ''),
      '수량': money_(cell_(orders.headers, row, '수량')),
      '결제금액': amount,
      '배송상태': String(cell_(orders.headers, row, '배송상태') || '')
    });
    if (date === today) {
      todayOrders += 1;
      todaySales += amount;
      todayMargin += margin;
    }
    if (date.slice(0, 7) === month) monthSales += amount;
  });

  const inventory = tab_('Inventory');
  const soldOut = [];
  inventory.rows.forEach(function (row) {
    const status = String(cell_(inventory.headers, row, '상태') || '').trim();
    const sku = String(cell_(inventory.headers, row, 'SKU') || '').trim();
    if (!sku || (status !== '품절' && status !== '부족')) return;
    soldOut.push({
      'SKU': sku,
      '상품명': String(cell_(inventory.headers, row, '상품명') || ''),
      '재고': money_(cell_(inventory.headers, row, '재고')),
      '상태': status
    });
  });

  const products = tab_('Products');
  const uploads = [];
  products.rows.forEach(function (row) {
    const sku = String(cell_(products.headers, row, 'SKU') || '').trim();
    if (!sku) return;
    uploads.push({
      '날짜': isoDate_(cell_(products.headers, row, '수정일')),
      '카테고리': String(cell_(products.headers, row, '카테고리') || cell_(products.headers, row, '채널') || ''),
      '상품명': String(cell_(products.headers, row, '상품명') || ''),
      '상태': String(cell_(products.headers, row, '상태') || '')
    });
  });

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

function sheetCount_(name) {
  const tab = tab_(name);
  return tab.rows.filter(function (row) { return String(row[0] || '').trim(); }).length;
}

function syncSheet_(name) {
  const rows = sheetCount_(name);
  log_('sync' + name, 'success', rows + ' rows checked');
  return { ok: true, action: 'sync' + name, rows: rows, checkedAt: new Date().toISOString() };
}

function shipping_() {
  const orders = tab_('Orders');
  let delayed = 0;
  orders.rows.forEach(function (row) {
    if (/지연|delay/i.test(String(cell_(orders.headers, row, '배송상태') || ''))) delayed += 1;
  });
  log_('syncShipping', 'success', delayed + ' delayed orders');
  return { ok: true, delayed: delayed, rows: orders.rows.length, checkedAt: new Date().toISOString() };
}

function dailyReport_() {
  const report = summary_();
  log_('dailyReport', 'success', JSON.stringify({ today: report.today, month: report.month }));
  return Object.assign({}, report, { action: 'dailyReport' });
}

function log_(action, status, detail) {
  const book = book_();
  let sheet = book.getSheetByName('Automation Log');
  if (!sheet) {
    sheet = book.insertSheet('Automation Log');
    sheet.appendRow(['Timestamp', 'Action', 'Status', 'Detail']);
    sheet.setFrozenRows(1);
  }
  sheet.appendRow([new Date(), action, status, detail]);
}
