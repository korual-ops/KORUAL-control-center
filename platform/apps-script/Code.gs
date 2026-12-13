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
    if (!Object.prototype.hasOwnProperty.call(actions,body.action)) return json_({ ok: false, error: 'unsupported_action' }, 400);
    const execute = actions[body.action];
    if (['createRecord','updateRecord','deleteRecord'].includes(body.action)) {
      return json_(withLedgerLock_(() => {
        if (body.action === 'createRecord' && String(body.payload?.entity).toLowerCase() === 'orders') {
          const record = body.payload.record || {};
          const key = cafe24Key_(record['주문ID'], record['채널'], record['메모']);
          if (key && reservedIds_(book_().getSheetByName('Orders')).has(key)) {
            throw new Error('duplicate_id');
          }
        }
        return execute();
      }));
    }
    return json_(execute());
  } catch (error) { return json_({ ok: false, error: String(error.message || error) }, 500); }
}

function withLedgerLock_(work) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('cafe24_busy');
  try {
    const result = work();
    SpreadsheetApp.flush();
    return result;
  } finally { lock.releaseLock(); }
}

function cafe24Key_(id, channel, note) {
  if (!/^(자사몰|cafe24|카페24)$/i.test(String(channel || '').trim())) return '';
  const external = String(note || '').trim().match(/(?:^| · )채널주문 (\d{8}-\d+)$/);
  const raw = String(id || '').trim();
  return external ? external[1] : /^\d{8}-\d+$/.test(raw) ? raw : '';
}

// Deleted rows reserve their keys. Never interpret an arbitrary number in a memo as an order.
function reservedIds_(sheet) {
  if (!sheet) throw new Error('orders_sheet_missing');
  const headers = sheet.getRange(1,1,1,sheet.getLastColumn()).getDisplayValues()[0];
  const count = sheet.getLastRow()-1;
  const [ids, channels, notes] = ['주문ID','채널','메모'].map(name=>{
    const pos = headers.indexOf(name);
    if (pos < 0 || headers.lastIndexOf(name)!==pos) throw new Error('orders_schema_mismatch');
    return count ? sheet.getRange(2,pos+1,count,1).getDisplayValues() : [];
  });
  const keys = new Set();
  ids.forEach(([id],i)=>{
    if (id) keys.add(String(id).trim());
    const key=cafe24Key_(id,channels[i][0],notes[i][0]);
    if (key) keys.add(key);
  });
  return keys;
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
function fetchCafe24_(collect) {
  const token = PropertiesService.getScriptProperties().getProperty('CAFE24_ACCESS_TOKEN');
  if (!token) throw new Error('cafe24_not_configured');
  const now = Date.now();
  const date = ms => Utilities.formatDate(new Date(ms), 'Asia/Seoul', 'yyyy-MM-dd');
  const start = date(now - 6 * 86400000);
  const end = date(now);
  const url = 'https://korual.cafe24api.com/api/v2/admin/orders?shop_no=1&start_date=' +
    start + '&end_date=' + end + (collect ? '&embed=items&fields=order_id,order_date,currency,paid,canceled,payment_amount,actual_order_amount,items' : '&fields=order_id') + '&limit=100&offset=';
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
      if (collect) collect(row);
    }
    if (page.length < 100) break;
    if (remote.size === before) throw new Error('cafe24_repeated_page');
  }
  return { remote, repeated, start, end };
}

function reconcileCafe24_() {
  const { remote, repeated, start, end } = fetchCafe24_();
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
    id = cafe24Key_(id,channels[i],notes[i]);
    if (!remote.has(id) || /^(y|true|1)$/i.test(deleted[i])) return;
    if (matched.has(id)) extraRows++;
    matched.add(id);
  });
  // Only return aggregates. Multiple lines per order may be legitimate.
  return { ok: true, action: 'syncOrders', mode: 'compare_only', start, end,
    remoteOrders: remote.size, matchedOrders: matched.size,
    missingOrders: remote.size - matched.size, repeatedRemoteIds: repeated,
    additionalSheetLines: extraRows, imported: 0, checkedAt: new Date().toISOString() };
}


// Editor / time trigger only. Never route writes through syncOrders or doPost.
function previewCafe24Orders() { return processCafe24Orders_(false); }
function importCafe24Orders() { return processCafe24Orders_(true); }

function paidTowel_(order, variant) {
  const won = value => /^\d+(?:\.0+)?$/.test(String(value)) ? Number(value) : NaN;
  if (order.paid !== 'T' || order.canceled !== 'F' || order.currency !== 'KRW' ||
      !Array.isArray(order.items) || order.items.length !== 1) return null;
  const item = order.items[0];
  const states = {N10:'결제완료', N20:'출고준비', N30:'배송중', N40:'배송완료', N50:'배송완료'};
  if (!item || !Object.prototype.hasOwnProperty.call(states, item.order_status) ||
      String(item.product_no) !== '13' || item.variant_code !== variant ||
      String(item.quantity) !== '1') return null;
  const amount = order.actual_order_amount;
  if (!amount || won(amount.order_price_amount) !== 42000 ||
      won(amount.shipping_fee) !== 2500 || won(order.payment_amount) !== 44500 ||
      (amount.payment_amount != null && won(amount.payment_amount) !== 44500)) return null;
  if (typeof order.order_date !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(order.order_date) ||
      !Number.isFinite(Date.parse(order.order_date)) ||
      order.order_date.slice(0,10).replace(/-/g,'') !== order.order_id.slice(0,8)) return null;
  return [order.order_id, order.order_date.slice(0,10), '자사몰', 'P000000N',
    'KORUAL BATH TOWEL 1장(케이스 포함)', 1, 42000, states[item.order_status], '', '',
    '배송비 2500원 포함 실결제 44500원 · 채널주문 ' + order.order_id];
}

function processCafe24Orders_(write) {
  const props = PropertiesService.getScriptProperties();
  const variant = props.getProperty('CAFE24_SINGLE_VARIANT');
  if (!variant || !/^P000000N[A-Z0-9]+$/.test(variant)) throw new Error('single_variant_required');
  if (write && props.getProperty('CAFE24_IMPORT_ENABLED') !== 'true')
    throw new Error('cafe24_write_disabled');
  const candidates = [];
  const {remote, repeated, start, end} = fetchCafe24_(order => {
    const row = paidTowel_(order, variant);
    if (row) candidates.push(row);
  });
  if (repeated) throw new Error('cafe24_unstable_pages');
  return withLedgerLock_(() => {
    const sheet = book_().getSheetByName('Orders');
    const expected = ['주문ID','주문일','채널','SKU','상품명','수량','결제금액','배송상태','송장번호','고객연락처','메모','삭제여부','수정일','수정자'];
    if (!sheet || sheet.getLastColumn() !== expected.length ||
        sheet.getRange(1,1,1,expected.length).getDisplayValues()[0].some((v,i)=>v!==expected[i]))
      throw new Error('orders_schema_mismatch');
    const last = sheet.getLastRow();
    const taken = reservedIds_(sheet);
    const pending = candidates.filter(row => !taken.has(row[0]));
    if (write && pending.length) {
      const now = new Date();
      sheet.getRange(last+1,1,pending.length,expected.length)
        .setValues(pending.map(row=>row.concat(['',now,'cafe24-import'])));
    }
    const report = {start,end,mode:write?'import':'preview',remoteOrders:remote.size,
      excluded:remote.size-candidates.length, existing:candidates.length-pending.length,
      eligible:pending.length, imported:write?pending.length:0};
    console.log(JSON.stringify(report));
    return report;
  });
}
