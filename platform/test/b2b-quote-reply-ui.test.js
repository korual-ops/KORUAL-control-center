/* 운영자 콘솔의 B2B 견적 회신 화면 — DOM 스텁으로 mount() 실제 실행.
 *
 * operator-ui.js의 mount()를 작은 DOM·fetch 스텁 위에서 돌려, 표가 실제로
 * 그려지는 것과 저장 버튼이 보내는 요청을 확인한다:
 *  - 0건이면 "요청이 없습니다." 행이 남는다(진단 D14)
 *  - ADMIN에게만 상태 select·메모 input·저장 버튼이 생기고, MANAGER에게는 없다
 *  - 저장 클릭은 PATCH /operator/api/b2b-quotes/<code> + x-korual-csrf 로 status/memo만 보낸다
 *  - 409·503 응답은 성공으로 보이지 않고, 버튼을 되돌리고 오류를 보여준다
 *  - 복사 버튼은 클립보드 실패를 숨기지 않는다
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../operator-ui.js', import.meta.url), 'utf8');
const ids = [...new Set([...source.matchAll(/getElementById\('([^']+)'\)/g)].map((match) => match[1]))];

const REQUESTED_QUOTE = {
  request_code: 'BQ-20261211-AAAAAA',
  status: 'REQUESTED',
  company: '호텔오라 인천',
  contact_name: '김지배',
  phone: '010-1234-5678',
  region: '인천 중구',
  quantity: 30,
  sku: 'P000000N-B2B30',
  unit_amount: 8300,
  total_amount: 249000,
  vat: 'excluded',
  shipping: 'included',
  lead_time_business_days: 3,
  desired_date: '2026-12-20',
  memo: null,
  valid_until: '2026-12-18',
  created_at: '2026-12-11T10:00:00Z'
};

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 5));
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

class StubNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attrs = {};
    this.className = '';
    this._text = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.selected = false;
    this.colSpan = 1;
    this.style = {};
    this.dataset = {};
    this.listeners = {};
    this.elements = [];
    this.parent = null;
  }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map((child) => child.textContent).join(''); }
  set innerHTML(value) { this._text = ''; this.children = []; }
  get innerHTML() { return ''; }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  removeChild(child) { const at = this.children.indexOf(child); if (at !== -1) this.children.splice(at, 1); return child; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, event) { (this.listeners[type] || []).slice().forEach((fn) => fn(event || { preventDefault() {} })); }
  descendants() {
    const out = [];
    this.children.forEach((child) => { out.push(child); out.push(...child.descendants()); });
    return out;
  }
  querySelector(selector) {
    const matches = this.querySelectorAll(selector);
    return matches.length ? matches[0] : null;
  }
  querySelectorAll(selector) {
    const parts = selector.split(',').map((part) => part.trim()).filter(Boolean);
    return this.descendants().filter((node) => parts.some((part) => matchesSelector(node, part)));
  }
}

function matchesSelector(node, selector) {
  const attr = selector.match(/^([a-z]+)?\[([a-z0-9-]+)\]$/i);
  if (attr) {
    if (attr[1] && node.tagName !== attr[1].toUpperCase()) return false;
    return Object.prototype.hasOwnProperty.call(node.attrs, attr[2]);
  }
  return node.tagName === selector.toUpperCase();
}

function makeDocument(cookie) {
  const map = new Map();
  ids.forEach((id) => map.set(id, new StubNode('div')));
  const root = new StubNode('div');
  const body = new StubNode('body');
  return {
    map,
    cookie: cookie || '',
    readyState: 'loading',
    body,
    documentElement: root,
    createElement: (tag) => new StubNode(tag),
    getElementById: (id) => map.get(id) || null,
    querySelector: (selector) => (selector === '[data-korual-operator]' ? root : null),
    addEventListener() {},
    removeEventListener() {}
  };
}

function response(status, body) {
  const text = JSON.stringify(body);
  return Promise.resolve({ status, headers: { get: () => null }, text: () => Promise.resolve(text) });
}

async function openConsole(options) {
  const config = options || {};
  const quotes = (config.quotes || [REQUESTED_QUOTE]).map((quote) => Object.assign({}, quote));
  const calls = [];
  const state = { patchStatus: config.patchStatus || 200, patchBody: config.patchBody, clipboard: { mode: 'ok', text: '' } };
  const doc = makeDocument('korual_csrf_dev=csrf-token-from-cookie');
  const capabilities = config.capabilities || {
    ok: true, role: 'ADMIN',
    actions: ['summary', 'listRecords', 'createRecord', 'updateRecord', 'deleteRecord', 'syncProducts', 'syncShipping', 'dailyReport'],
    entities: { products: ['read', 'write', 'delete'], orders: ['read', 'write', 'delete'], suppliers: ['read', 'write', 'delete'] }
  };
  const user = { id: 'u-admin', username: config.username || 'korual', display_name: '대표', role: capabilities.role, capabilities: capabilities.actions };

  const fetchStub = function (path, init) {
    const method = (init && init.method) || 'GET';
    const headers = Object.assign({}, (init && init.headers) || {});
    const body = init && init.body !== undefined ? JSON.parse(init.body) : undefined;
    calls.push({ path, method, headers, body });
    if (path === '/operator/api/session' && method === 'GET') {
      return response(200, { ok: true, user: user, capabilities: capabilities });
    }
    if (path === '/operator/api/catalog') {
      return response(503, { ok: false, error: 'CATALOG_TEST_OFF' });
    }
    if (path.startsWith('/operator/api/b2b-quotes?') && method === 'GET') {
      if (config.quoteFailure) return response(503, { ok: false, error: 'B2B_QUOTES_UNAVAILABLE' });
      return response(200, { ok: true, count: quotes.length, limit: 50, status: 'ALL', quotes: quotes });
    }
    if (path.startsWith('/operator/api/b2b-quotes/') && method === 'PATCH') {
      const code = decodeURIComponent(path.split('/').pop());
      if (state.patchStatus !== 200) return response(state.patchStatus, state.patchBody || { ok: false, error: 'INVALID_STATUS_TRANSITION', from: 'REQUESTED', to: 'ORDERED', allowed: ['CONTACTED', 'QUOTED', 'CLOSED', 'CANCELLED'] });
      const index = quotes.findIndex((quote) => quote.request_code === code);
      if (index === -1) return response(404, { ok: false, error: 'QUOTE_NOT_FOUND' });
      const changedKeys = [];
      if (body.status && body.status !== quotes[index].status) { quotes[index] = Object.assign({}, quotes[index], { status: body.status }); changedKeys.push('status'); }
      const memo = body.memo ? body.memo : null;
      if (memo !== (quotes[index].memo || null)) { quotes[index] = Object.assign({}, quotes[index], { memo: memo }); changedKeys.push('memo'); }
      return response(200, { ok: true, changed: changedKeys.length > 0, changed_keys: changedKeys, quote: quotes[index] });
    }
    if (path === '/operator/api/records/orders') {
      return response(200, { ok: true, records: [] });
    }
    return response(404, { ok: false, error: 'NOT_FOUND' });
  };

  const navigator = {
    clipboard: {
      writeText(text) {
        if (state.clipboard.mode !== 'ok') return Promise.reject(new Error('clipboard denied'));
        state.clipboard.text = text;
        return Promise.resolve();
      }
    }
  };

  const context = vm.createContext({ document: doc, fetch: fetchStub, navigator, console });
  vm.runInContext(source, context, { filename: 'operator-ui.js' });
  const ui = context.KorualOperator;
  ui.mount(doc);
  await flush();
  return { doc, ui, calls, quotes, state };
}

function quoteRowsOf(doc) {
  return doc.getElementById('quoteRows').children;
}

function buttonsOf(node, attr) {
  return node.querySelectorAll('button[' + attr + ']');
}

test('D14: with no quote requests the table says so in a row spanning all 11 columns', async () => {
  const { doc } = await openConsole({ quotes: [] });
  const rows = quoteRowsOf(doc);
  assert.equal(rows.length, 1);
  const cellNode = rows[0].children[0];
  assert.equal(cellNode.tagName, 'TD');
  assert.equal(cellNode.textContent, '접수된 B2B 견적 요청이 없습니다.');
  assert.equal(cellNode.colSpan, 11, 'the empty row spans all 11 columns of the quote table');
  assert.equal(cellNode.className, 'empty');
  assert.match(doc.getElementById('quoteStatus').textContent, /최근 0건/);
});

test('D14: a failed quote load is not left as a blank header-only table either', async () => {
  const { doc } = await openConsole({ quoteFailure: true });
  const rows = quoteRowsOf(doc);
  assert.equal(rows.length, 1);
  const cellNode = rows[0].children[0];
  assert.equal(cellNode.colSpan, 11);
  assert.equal(cellNode.className, 'empty');
  assert.match(cellNode.textContent, /불러오지 못했습니다/);
  assert.equal(doc.getElementById('quoteStatus').attrs['data-state'], 'error');
});

test('ADMIN gets a status select, memo input, save and copy button per row', async () => {
  const { doc } = await openConsole({ quotes: [REQUESTED_QUOTE] });
  const rows = quoteRowsOf(doc);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.children.length, 11);

  const select = row.querySelector('select[data-quote-status]');
  assert.ok(select, 'status select is missing');
  assert.deepEqual(select.children.map((option) => option.value), ['REQUESTED', 'CONTACTED', 'QUOTED', 'CLOSED', 'CANCELLED']);
  assert.equal(select.value, 'REQUESTED');

  const memo = row.querySelector('input[data-quote-memo]');
  assert.ok(memo, 'memo input is missing');
  assert.equal(memo.value, '');
  assert.equal(memo.maxLength, 300);

  assert.equal(buttonsOf(row, 'data-quote-save').length, 1);
  assert.equal(buttonsOf(row, 'data-quote-copy').length, 1);
  assert.equal(buttonsOf(row, 'data-quote-copy')[0].textContent, '문구 복사');
});

test('clicking 저장 sends PATCH with only status/memo, CSRF from the cookie, and reports success', async () => {
  const { doc, calls } = await openConsole({ quotes: [REQUESTED_QUOTE] });
  const row = quoteRowsOf(doc)[0];
  const select = row.querySelector('select[data-quote-status]');
  const memo = row.querySelector('input[data-quote-memo]');
  select.value = 'QUOTED';
  memo.value = '  견적서 발송함  ';
  const before = calls.length;
  buttonsOf(row, 'data-quote-save')[0].fire('click');
  // While the request is in flight the page says so — no premature success.
  assert.match(doc.getElementById('quoteActionStatus').textContent, /저장 중/);
  await flush();

  const patch = calls.slice(before).find((call) => call.method === 'PATCH');
  assert.ok(patch, 'no PATCH request was sent');
  assert.equal(patch.path, '/operator/api/b2b-quotes/BQ-20261211-AAAAAA');
  assert.equal(patch.headers['x-korual-csrf'], 'csrf-token-from-cookie', 'after a session restore the token comes from the JS-readable cookie');
  assert.equal(patch.headers['x-korual-operator'], '1');
  assert.deepEqual(patch.body, { status: 'QUOTED', memo: '견적서 발송함' });
  assert.deepEqual(Object.keys(patch.body).sort(), ['memo', 'status'], 'no other column is ever sent');

  const status = doc.getElementById('quoteActionStatus');
  assert.equal(status.attrs['data-state'], 'ready');
  assert.match(status.textContent, /저장했습니다/);
  assert.match(status.textContent, /견적 발송/);
  // The list is reloaded from the server after a successful save.
  assert.ok(calls.slice(before).some((call) => call.method === 'GET' && call.path.startsWith('/operator/api/b2b-quotes?')), 'quote list was not refreshed');
});

test('a refused transition is shown as an error and the controls come back', async () => {
  const { doc } = await openConsole({
    quotes: [REQUESTED_QUOTE],
    patchStatus: 409,
    patchBody: { ok: false, error: 'INVALID_STATUS_TRANSITION', from: 'REQUESTED', to: 'ORDERED', allowed: ['CONTACTED', 'QUOTED', 'CLOSED', 'CANCELLED'] }
  });
  const row = quoteRowsOf(doc)[0];
  const select = row.querySelector('select[data-quote-status]');
  const memo = row.querySelector('input[data-quote-memo]');
  select.value = 'QUOTED';
  memo.value = '메모';
  const save = buttonsOf(row, 'data-quote-save')[0];
  save.fire('click');
  await flush();

  const status = doc.getElementById('quoteActionStatus');
  assert.equal(status.attrs['data-state'], 'error');
  assert.match(status.textContent, /바꿀 수 없습니다/);
  assert.equal(save.disabled, false);
  assert.equal(save.textContent, '저장');
  assert.equal(select.disabled, false);
  assert.equal(memo.disabled, false);
  assert.equal(memo.value, '메모', 'the typed memo stays in the field after a failure');
});

test('503 leaves the row unsaved-looking and says the result was not confirmed', async () => {
  const { doc } = await openConsole({ quotes: [REQUESTED_QUOTE], patchStatus: 503, patchBody: { ok: false, error: 'B2B_QUOTE_UPDATE_UNCONFIRMED' } });
  const row = quoteRowsOf(doc)[0];
  row.querySelector('select[data-quote-status]').value = 'CONTACTED';
  buttonsOf(row, 'data-quote-save')[0].fire('click');
  await flush();
  const status = doc.getElementById('quoteActionStatus');
  assert.equal(status.attrs['data-state'], 'error');
  assert.match(status.textContent, /확인하세요/);
  assert.equal(buttonsOf(row, 'data-quote-save')[0].disabled, false);
});

test('MANAGER sees the list but no status select, memo input or save button', async () => {
  const { doc } = await openConsole({
    quotes: [Object.assign({}, REQUESTED_QUOTE, { phone: '010-****-5678' })],
    username: 'manager',
    capabilities: { ok: true, role: 'MANAGER', actions: ['summary', 'listRecords', 'syncProducts', 'syncShipping', 'dailyReport', 'createRecord', 'updateRecord'], entities: { products: ['read', 'write'], suppliers: ['read', 'write'] } }
  });
  const row = quoteRowsOf(doc)[0];
  assert.equal(row.querySelector('select[data-quote-status]'), null);
  assert.equal(row.querySelector('input[data-quote-memo]'), null);
  assert.equal(buttonsOf(row, 'data-quote-save').length, 0);
  assert.equal(buttonsOf(row, 'data-quote-copy').length, 1, 'copying the reply text is not a write');
  const statusCell = row.children[7];
  assert.equal(statusCell.textContent, '접수 (REQUESTED)');
});

test('the copy button copies the reply text and reports clipboard failure instead of pretending', async () => {
  const { doc, state } = await openConsole({ quotes: [REQUESTED_QUOTE] });
  const row = quoteRowsOf(doc)[0];
  const copy = buttonsOf(row, 'data-quote-copy')[0];
  copy.fire('click');
  await flush();
  const status = doc.getElementById('quoteActionStatus');
  assert.equal(status.attrs['data-state'], 'ready');
  assert.match(status.textContent, /복사했습니다/);
  assert.match(state.clipboard.text, /BQ-20261211-AAAAAA/);
  assert.match(state.clipboard.text, /249,000원/);

  state.clipboard.mode = 'fail';
  doc.execCommand = undefined;
  copy.fire('click');
  await flush();
  assert.equal(status.attrs['data-state'], 'error');
  assert.match(status.textContent, /클립보드에 복사하지 못했습니다/);
});
