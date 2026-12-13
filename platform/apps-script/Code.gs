const KORUAL = (() => {
  const properties = PropertiesService.getScriptProperties();
  return {
    spreadsheetId: properties.getProperty('KORUAL_SPREADSHEET_ID'),
    secret: properties.getProperty('KORUAL_GAS_SECRET'),
  };
})();

function json_(data, status) {
  return ContentService.createTextOutput(JSON.stringify({ status: status || 200, ...data }))
    .setMimeType(ContentService.MimeType.JSON);
}

function book_() {
  if (!KORUAL.spreadsheetId) throw new Error('spreadsheet_not_configured');
  return SpreadsheetApp.openById(KORUAL.spreadsheetId);
}

function doGet() {
  return json_({ ok: true, service: 'KORUAL Automation API', timestamp: new Date().toISOString() });
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!KORUAL.secret || body.secret !== KORUAL.secret) return json_({ ok: false, error: 'unauthorized' }, 401);
    const actions = {
      ping: () => ({ ok: true, message: 'KORUAL API online' }),
      summary: summary_, syncProducts: () => syncSheet_('Products'), syncOrders: reconcileCafe24_,
      syncShipping: shipping_, dailyReport: dailyReport_, listRecords: () => listRecords_(body.payload),
      createRecord: () => createRecord_(body.payload), updateRecord: () => updateRecord_(body.payload),
      deleteRecord: () => deleteRecord_(body.payload),
    };
    if (!actions[body.action]) return json_({ ok: false, error: 'unsupported_action' }, 400);
    return json_(actions[body.action]());
  } catch (error) { return json_({ ok: false, error: String(error.message || error) }, 500); }
}

function summary_() {
  const count = name => { const sheet = book_().getSheetByName(name); return sheet ? Math.max(0, sheet.getLastRow() - 1) : 0; };
  return { ok: true, products: count('Products'), orders: count('Orders'), suppliers: count('Suppliers'), checkedAt: new Date().toISOString() };
}

function syncSheet_(name) { return { ok: true, action: 'sync' + name, rows: summary_()[name.toLowerCase()] || 0, checkedAt: new Date().toISOString() }; }
function shipping_() { return { ok: true, action: 'syncShipping', checkedAt: new Date().toISOString() }; }
function dailyReport_() { return { ...summary_(), action: 'dailyReport' }; }


// Read-only comparison. Never book checkout totals as SKU revenue.
// Script Properties: CAFE24_ACCESS_TOKEN (read orders, shop 1, korual).
function reconcileCafe24_() {
  const token = PropertiesService.getScriptProperties().getProperty('CAFE24_ACCESS_TOKEN');
  if (!token) throw new Error('cafe24_not_configured');
  const now = Date.now();
  const date = ms => Utilities.formatDate(new Date(ms), 'Asia/Seoul', 'yyyy-MM-dd');
  const start = date(now - 6 * 86400000);
  const end = date(now);
  const url = 'https://korual.cafe24api.com/api/v2/admin/orders?shop_no=1&start_date=' +
    start + '&end_date=' + end + '&fields=order_id&limit=100&offset=';
  const remote = new Set();
  let repeated = 0;
  for (let offset = 0; ; offset += 100) {
    if (offset >= 1000) throw new Error('cafe24_page_limit');
    let response;
    try {
      response = UrlFetchApp.fetch(url + offset, {
        headers: { Authorization: 'Bearer ' + token, 'X-Cafe24-Api-Version': '2026-06-01' },
        muteHttpExceptions: true, followRedirects: false
      });
    } catch (_) { throw new Error('cafe24_unreachable'); }
    const code = response.getResponseCode();
    if (code !== 200) throw new Error('cafe24_http_' + code);
    let page;
    try { page = JSON.parse(response.getContentText()).orders; }
    catch (_) { throw new Error('cafe24_invalid_response'); }
    if (!Array.isArray(page) || page.length > 100) throw new Error('cafe24_invalid_response');
    const before = remote.size;
    for (const row of page) {
      if (!row || typeof row.order_id !== 'string' || !/^\d{8}-\d+$/.test(row.order_id))
        throw new Error('cafe24_invalid_order_id');
      if (remote.has(row.order_id)) repeated++;
      remote.add(row.order_id);
    }
    if (page.length < 100) break;
    if (remote.size === before) throw new Error('cafe24_repeated_page');
  }
  const sheet = book_().getSheetByName('Orders');
  if (!sheet) throw new Error('orders_sheet_missing');
  const column = name => {
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
    const index = headers.indexOf(name);
    if (index < 0 || headers.lastIndexOf(name) !== index) throw new Error('orders_schema_mismatch');
    return index + 1;
  };
  const count = Math.max(0, sheet.getLastRow() - 1);
  const read = name => {
    const col = column(name);
    return count ? sheet.getRange(2, col, count, 1).getDisplayValues().map(x => x[0].trim()) : [];
  };
  const ids = read('주문ID'), channels = read('채널'), deleted = read('삭제여부'), notes = read('메모');
  const matched = new Set();
  let extraRows = 0;
  ids.forEach((id, i) => {
    const external = notes[i].match(/(?:^| · )채널주문 (\d{8}-\d+)$/);
    if (external) id = external[1];
    if (!remote.has(id) || !/^(자사몰|cafe24|카페24)$/i.test(channels[i]) ||
        /^(y|true|1)$/i.test(deleted[i])) return;
    if (matched.has(id)) extraRows++;
    matched.add(id);
  });
  // Only return aggregates. Multiple lines per order may be legitimate.
  return { ok: true, action: 'syncOrders', mode: 'compare_only', start, end,
    remoteOrders: remote.size, matchedOrders: matched.size,
    missingOrders: remote.size - matched.size, repeatedRemoteIds: repeated,
    additionalSheetLines: extraRows, imported: 0, checkedAt: new Date().toISOString() };
}
