/* /cc B2B 견적서 원클릭 출력 — 모델·DOM 렌더·모달·인쇄 CSS·배선.
 *
 * 1) quote-print-model.js의 순수 변환(견적번호·발행일·유효기간·공급받는 곳·공급자·
 *    품목·수량·단가·금액·납기·메모·조건, 빈 값은 '미기재', XSS 입력은 글자로만).
 * 2) quote-sheet.js의 DOM 렌더(textContent만)·모달 열기/닫기·「인쇄 / PDF 저장」→ window.print().
 * 3) dashboard.html 모달·표 머리글·quote-print.css @media print(A4 세로, 버튼·메뉴 숨김),
 *    app.js의 행 버튼 배선, menu-model.js의 quotes 항목.
 * 4) 상수 대조: QUOTE_PRINT_TERMS·TIERS·PRODUCT ← platform/lib/catalog.mjs,
 *    QUOTE_ISSUER ← platform/storefront.js ISSUER (값이 갈라지면 먼저 실패한다).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import {
  QUOTE_PRINT_TERMS,
  QUOTE_PRINT_TIERS,
  QUOTE_PRINT_PRODUCT,
  QUOTE_ISSUER,
  QUOTE_STATUS_LABELS,
  QUOTE_MISSING,
  QUOTE_ACCOUNT_NOTE,
  QUOTE_NOTE,
  kstDateText,
  addDaysToDate,
  daysBetweenDates,
  wonText,
  buildQuoteSheet
} from '../public/cc/quote-print-model.js';
import {
  renderQuoteSheet,
  openQuoteSheet,
  closeQuoteSheet,
  bindQuoteSheet
} from '../public/cc/quote-sheet.js';
import { B2B_TERMS, B2B_TIERS, PRODUCT } from '../lib/catalog.mjs';
import { categoryById, menuSummary } from '../public/cc/menu-model.js';

const CC = new URL('../public/cc/', import.meta.url);
const read = (name) => readFile(new URL(name, CC), 'utf8');

const context = vm.createContext({});
vm.runInContext(await readFile(new URL('../storefront.js', import.meta.url), 'utf8'), context, { filename: 'storefront.js' });
const store = context.KorualStorefront;

const [dashboard, appJs, quoteCss, quoteSheetJs, menuModelJs, quoteModelJs] = await Promise.all([
  read('dashboard.html'), read('app.js'), read('quote-print.css'), read('quote-sheet.js'), read('menu-model.js'), read('quote-print-model.js')
]);

const ROW = {
  request_code: 'BQ-20261227-ABC123',
  status: 'REQUESTED',
  company: '호텔오라 인천',
  contact_name: '김지배',
  phone: '010-1234-5678',
  region: '인천 중구 운서동',
  quantity: 30,
  sku: 'P000000N-B2B30',
  unit_amount: 8300,
  total_amount: 249000,
  vat: 'excluded',
  shipping: 'included',
  lead_time_business_days: 3,
  desired_date: '2027-01-05',
  memo: '오전 납품 희망',
  consent_version: '2026-12-20',
  consented_at: '2026-12-27T01:00:00.000Z',
  valid_until: '2027-01-03',
  purge_after: '2027-06-25',
  created_at: '2026-12-27T01:00:00.000Z'
};

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function byLabel(items) {
  return Object.fromEntries((items || []).map((item) => [item.label, item.value]));
}

/* ---- 상수 대조 -------------------------------------------------------------- */

test('quote print constants are the same values the catalogue and storefront already publish', () => {
  assert.deepEqual(plain(QUOTE_PRINT_TERMS), {
    vat: B2B_TERMS.vat,
    shipping: B2B_TERMS.shipping,
    lead_time_business_days: B2B_TERMS.lead_time_business_days,
    payment: B2B_TERMS.payment,
    quote_valid_days: B2B_TERMS.quote_valid_days
  });
  assert.equal(QUOTE_PRINT_TERMS.quote_valid_days, 7);
  assert.deepEqual(plain(QUOTE_PRINT_TIERS), B2B_TIERS.map((tier) => ({ quantity: tier.quantity, sku: tier.sku, name: tier.name })));
  assert.deepEqual(plain(QUOTE_PRINT_PRODUCT), { name: PRODUCT.name, spec: PRODUCT.spec });
  // 공급자 표기는 공개 상품 페이지가 인쇄하는 ISSUER와 같아야 한다 — 새로 지어낸 값이 아니다.
  assert.deepEqual(plain(QUOTE_ISSUER), plain(store.ISSUER));
  assert.equal(QUOTE_ISSUER.business_number, '769-46-00621');
  assert.equal(QUOTE_ISSUER.representative, '김양수');
  assert.deepEqual(Object.keys(QUOTE_STATUS_LABELS).sort(), ['CANCELLED', 'CLOSED', 'CONTACTED', 'ORDERED', 'QUOTED', 'REQUESTED']);
  assert.equal(QUOTE_MISSING, '미기재');
  assert.match(QUOTE_ACCOUNT_NOTE, /미기재/);
  assert.match(QUOTE_NOTE, /확정 주문이 아니/);
});

/* ---- 날짜·금액 도우미 ------------------------------------------------------- */

test('KST date helpers read the Korean calendar day and refuse bad input', () => {
  assert.equal(kstDateText('2026-12-11T16:30:00.000Z'), '2026-12-12');
  assert.equal(kstDateText('2026-12-11T14:59:59.000Z'), '2026-12-11');
  assert.equal(kstDateText('2026-12-27T01:00:00.000Z'), '2026-12-27');
  for (const bad of [null, undefined, '', 'not a date', 12345, 'x'.repeat(60), '2026-13-01T00:00:00Z']) {
    assert.equal(kstDateText(bad), '', 'bad date: ' + String(bad));
  }

  assert.equal(addDaysToDate('2026-12-27', 7), '2027-01-03');
  assert.equal(addDaysToDate('2026-12-28', 7), '2027-01-04');
  assert.equal(addDaysToDate('2026-02-25', 7), '2026-03-04');
  assert.equal(addDaysToDate('2026-12-27', 1.5), '');
  assert.equal(addDaysToDate('not-a-date', 7), '');
  assert.equal(addDaysToDate('2026-02-30', 7), '');

  assert.equal(daysBetweenDates('2026-12-27', '2027-01-03'), 7);
  assert.equal(daysBetweenDates('2026-12-27', '2026-12-27'), 0);
  assert.equal(daysBetweenDates('2026-12-27', ''), null);
  assert.equal(daysBetweenDates('bad', '2027-01-03'), null);
  assert.equal(daysBetweenDates('2026-12-27', '2027-02-30'), null);

  assert.equal(wonText(249000), '249,000원');
  assert.equal(wonText('8300'), '8,300원');
  for (const bad of [null, undefined, 0, -1, 1.5, 'abc', NaN, Infinity]) {
    assert.equal(wonText(bad), QUOTE_MISSING, 'bad amount: ' + String(bad));
  }
});

/* ---- buildQuoteSheet -------------------------------------------------------- */

test('buildQuoteSheet maps a stored quote row to the printed quotation with the stored snapshot', () => {
  const sheet = plain(buildQuoteSheet(ROW));
  assert.equal(sheet.title, '견적서');
  assert.equal(sheet.subtitle, 'QUOTATION · VAT 별도');
  assert.equal(sheet.code, 'BQ-20261227-ABC123');
  assert.equal(sheet.statusLabel, '접수');

  const meta = byLabel(sheet.meta);
  assert.deepEqual(sheet.meta.map((item) => item.label), ['견적번호', '발행일', '유효기간', '상태']);
  assert.equal(meta['견적번호'], 'BQ-20261227-ABC123');
  assert.equal(meta['발행일'], '2026-12-27');
  assert.equal(meta['유효기간'], '2027-01-03 (7일)');
  assert.equal(meta['상태'], '접수');

  const recipient = byLabel(sheet.recipient);
  assert.deepEqual(sheet.recipient.map((item) => item.label), ['공급받는 곳', '담당자', '연락처', '납품 지역']);
  assert.equal(recipient['공급받는 곳'], '호텔오라 인천');
  assert.equal(recipient['담당자'], '김지배');
  assert.equal(recipient['연락처'], '010-1234-5678');
  assert.equal(recipient['납품 지역'], '인천 중구 운서동');

  assert.deepEqual(sheet.issuer, plain(QUOTE_ISSUER));
  assert.equal(sheet.item.sku, 'P000000N-B2B30');
  assert.equal(sheet.item.name, 'KORUAL BATH TOWEL B2B 30장(흰색·무자수)');
  assert.equal(sheet.item.spec, PRODUCT.spec);
  assert.equal(sheet.item.quantityText, '30장');
  assert.equal(sheet.item.unitPriceText, '8,300원');
  assert.equal(sheet.item.amountText, '249,000원');

  const totals = byLabel(sheet.totals);
  assert.equal(totals['공급가액'], '249,000원');
  assert.equal(totals['부가세'], '별도 (VAT 별도)');
  assert.equal(totals['합계'], '249,000원 (VAT 별도)');
  assert.deepEqual(sheet.totals.map((row) => row.strong), [true, false, true]);

  const delivery = byLabel(sheet.delivery);
  assert.equal(delivery['희망 납기일'], '2027-01-05');
  assert.equal(delivery['메모'], '오전 납품 희망');

  assert.deepEqual(sheet.terms, [
    '부가세(VAT) 별도',
    '배송비 포함',
    '결제 후 3영업일 출고',
    '견적 유효 7일 (2027-01-03까지)',
    '입금 계좌: ' + QUOTE_ACCOUNT_NOTE
  ]);
  assert.equal(sheet.note, QUOTE_NOTE);
});

test('buildQuoteSheet refuses anything without a quote number', () => {
  for (const bad of [null, undefined, 'text', [], {}, { request_code: '' }, { request_code: '   ' }, { request_code: null, company: '호텔' }]) {
    assert.equal(buildQuoteSheet(bad), null, 'bad row: ' + JSON.stringify(bad));
  }
});

test('the validity date uses the stored valid_until, otherwise created_at + B2B_TERMS.quote_valid_days in KST', () => {
  // 저장된 valid_until이 있으면 그 값을 쓴다.
  const stored = plain(buildQuoteSheet(Object.assign({}, ROW, { valid_until: '2027-01-09' })));
  assert.equal(byLabel(stored.meta)['유효기간'], '2027-01-09 (13일)');

  // 없으면 created_at(KST) + 7일.
  const noStored = plain(buildQuoteSheet(Object.assign({}, ROW, { valid_until: null })));
  assert.equal(byLabel(noStored.meta)['발행일'], '2026-12-27');
  assert.equal(byLabel(noStored.meta)['유효기간'], '2027-01-03 (7일)');
  assert.ok(noStored.terms.includes('견적 유효 7일 (2027-01-03까지)'));

  // KST 자정 경계: UTC 15:30 = KST 다음 날 00:30.
  const boundary = plain(buildQuoteSheet(Object.assign({}, ROW, { created_at: '2026-12-27T15:30:00.000Z', valid_until: undefined })));
  assert.equal(byLabel(boundary.meta)['발행일'], '2026-12-28');
  assert.equal(byLabel(boundary.meta)['유효기간'], '2027-01-04 (7일)');

  // 형식이 깨진 valid_until은 버리고 계산한다.
  const malformed = plain(buildQuoteSheet(Object.assign({}, ROW, { valid_until: '2027-02-30' })));
  assert.equal(byLabel(malformed.meta)['유효기간'], '2027-01-03 (7일)');

  // created_at이 없으면 날짜를 지어내지 않는다.
  const noCreated = plain(buildQuoteSheet(Object.assign({}, ROW, { created_at: '', valid_until: '2027-01-03' })));
  assert.equal(byLabel(noCreated.meta)['발행일'], QUOTE_MISSING);
  assert.equal(byLabel(noCreated.meta)['유효기간'], '2027-01-03');
  assert.ok(noCreated.terms.includes('견적 유효기간 확인 중'));

  const noDates = plain(buildQuoteSheet(Object.assign({}, ROW, { created_at: null, valid_until: null })));
  assert.equal(byLabel(noDates.meta)['유효기간'], QUOTE_MISSING);
});

test('unit price and amount are filled only when they can be derived from the row', () => {
  // 저장된 단가가 없으면 금액 ÷ 수량.
  const derivedUnit = plain(buildQuoteSheet(Object.assign({}, ROW, { unit_amount: null })));
  assert.equal(derivedUnit.item.unitPriceText, '8,300원');
  // 249,000 / 30 = 8,300. 나누어떨어지지 않으면 반올림(지어낸 원 단위를 만들지 않는 같은 규칙).
  const rounded = plain(buildQuoteSheet(Object.assign({}, ROW, { unit_amount: null, quantity: 10, total_amount: 85001 })));
  assert.equal(rounded.item.unitPriceText, '8,500원');

  // 저장된 금액이 없으면 단가 × 수량.
  const derivedAmount = plain(buildQuoteSheet(Object.assign({}, ROW, { total_amount: undefined, unit_amount: 8100, quantity: 50 })));
  assert.equal(derivedAmount.item.amountText, '405,000원');
  assert.equal(byLabel(derivedAmount.totals)['합계'], '405,000원 (VAT 별도)');

  // 둘 다 없으면 미기재 — 0으로 채우지 않는다.
  const none = plain(buildQuoteSheet(Object.assign({}, ROW, { total_amount: null, unit_amount: null })));
  assert.equal(none.item.amountText, QUOTE_MISSING);
  assert.equal(none.item.unitPriceText, QUOTE_MISSING);
  assert.equal(byLabel(none.totals)['공급가액'], QUOTE_MISSING);
  assert.equal(byLabel(none.totals)['합계'], QUOTE_MISSING);

  // 문자열 숫자도 받는다(PostgREST가 bigint를 문자열로 줘도 같은 견적서).
  const strings = plain(buildQuoteSheet(Object.assign({}, ROW, { sku: 'P000000N-B2B50', quantity: '50', unit_amount: '8100', total_amount: '405000', lead_time_business_days: '5' })));
  assert.equal(strings.item.quantityText, '50장');
  assert.equal(strings.item.unitPriceText, '8,100원');
  assert.equal(strings.item.amountText, '405,000원');
  assert.equal(strings.item.name, 'KORUAL BATH TOWEL B2B 50장(흰색·무자수)');
  assert.ok(strings.terms.includes('결제 후 5영업일 출고'));
});

test('missing fields print as 미기재 and unknown values fall back to the published B2B terms', () => {
  const sparse = plain(buildQuoteSheet({ request_code: 'BQ-20261227-000001' }));
  assert.equal(sparse.statusLabel, QUOTE_MISSING);
  assert.equal(sparse.subtitle, 'QUOTATION · VAT 별도');
  assert.equal(byLabel(sparse.meta)['상태'], QUOTE_MISSING);
  for (const label of ['공급받는 곳', '담당자', '연락처', '납품 지역']) {
    assert.equal(byLabel(sparse.recipient)[label], QUOTE_MISSING, label);
  }
  assert.equal(sparse.item.sku, QUOTE_MISSING);
  assert.equal(sparse.item.name, PRODUCT.name);
  assert.equal(sparse.item.quantityText, QUOTE_MISSING);
  assert.equal(sparse.item.amountText, QUOTE_MISSING);
  assert.equal(byLabel(sparse.delivery)['희망 납기일'], QUOTE_MISSING);
  assert.equal(byLabel(sparse.delivery)['메모'], QUOTE_MISSING);
  // 기본 조건은 B2B_TERMS 그대로 — 다른 값을 지어내지 않는다.
  assert.deepEqual(sparse.terms, [
    '부가세(VAT) 별도',
    '배송비 포함',
    '결제 후 3영업일 출고',
    '견적 유효기간 확인 중',
    '입금 계좌: ' + QUOTE_ACCOUNT_NOTE
  ]);

  // 알 수 없는 SKU는 수량으로 단가표 품목을 찾고, 그것도 없으면 제품명.
  const byQuantity = plain(buildQuoteSheet(Object.assign({}, ROW, { sku: 'UNKNOWN-SKU', quantity: 100 })));
  assert.equal(byQuantity.item.sku, 'UNKNOWN-SKU');
  assert.equal(byQuantity.item.name, 'KORUAL BATH TOWEL B2B 100장(흰색·무자수)');
  const noMatch = plain(buildQuoteSheet(Object.assign({}, ROW, { sku: 'UNKNOWN-SKU', quantity: 25 })));
  assert.equal(noMatch.item.name, PRODUCT.name);

  // VAT 포함·배송비 별도로 저장된 행은 그 값을 그대로 적는다.
  const included = plain(buildQuoteSheet(Object.assign({}, ROW, { vat: 'included', shipping: 'excluded', status: 'quoted' })));
  assert.equal(included.subtitle, 'QUOTATION · VAT 포함');
  assert.equal(included.statusLabel, '견적 발송');
  assert.equal(byLabel(included.totals)['부가세'], '포함 (VAT 포함)');
  assert.equal(byLabel(included.totals)['합계'], '249,000원 (VAT 포함)');
  assert.ok(included.terms.includes('부가세(VAT) 포함'));
  assert.ok(included.terms.includes('배송비 별도'));

  // 모르는 상태 코드는 대문자 코드 그대로, 이상한 vat/shipping 값은 기본값.
  const odd = plain(buildQuoteSheet(Object.assign({}, ROW, { status: 'onhold', vat: 'maybe', shipping: 7 })));
  assert.equal(odd.statusLabel, 'ONHOLD');
  assert.equal(byLabel(odd.totals)['부가세'], '별도 (VAT 별도)');
  assert.ok(odd.terms.includes('배송비 포함'));

  // 날짜가 아니면 글자 그대로(잘라서라도) 보여 준다 — 조용히 사라지지 않게.
  const oddDate = plain(buildQuoteSheet(Object.assign({}, ROW, { desired_date: '다음 주' })));
  assert.equal(byLabel(oddDate.delivery)['희망 납기일'], '다음 주');
});

test('user input is kept as plain text: control characters are stripped and markup is not interpreted', () => {
  const xss = '<img src=x onerror=alert(1)>';
  const sheet = plain(buildQuoteSheet(Object.assign({}, ROW, {
    company: xss,
    contact_name: '김\n지배\u0007',
    phone: ' 010-1234-5678 ',
    region: '인천 \t 중구',
    memo: '<script>alert(1)</script> ' + '가'.repeat(400),
    desired_date: { evil: true }
  })));
  const recipient = byLabel(sheet.recipient);
  assert.equal(recipient['공급받는 곳'], xss, 'markup stays as text, ready for textContent');
  assert.equal(recipient['담당자'], '김 지배');
  assert.equal(recipient['연락처'], '010-1234-5678');
  assert.equal(recipient['납품 지역'], '인천 중구');
  assert.equal(byLabel(sheet.delivery)['메모'].length, 300);
  assert.equal(byLabel(sheet.delivery)['메모'].startsWith('<script>alert(1)</script>'), true);
  assert.equal(byLabel(sheet.delivery)['희망 납기일'], QUOTE_MISSING);

  // 길이 상한(회사 60자)이 적용된다.
  const long = plain(buildQuoteSheet(Object.assign({}, ROW, { company: '가'.repeat(80) })));
  assert.equal(byLabel(long.recipient)['공급받는 곳'].length, 60);

  // 이 모델은 DOM·네트워크·저장소·HTML을 건드리지 않는다.
  for (const banned of ['document.', 'window.', 'fetch(', 'localStorage', 'sessionStorage', 'innerHTML', 'insertAdjacentHTML']) {
    assert.equal(quoteModelJs.includes(banned), false, 'quote-print-model.js must stay pure: ' + banned);
  }
});

/* ---- quote-sheet.js: DOM 렌더·모달·인쇄 -------------------------------------- */

class StubNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attrs = {};
    this.className = '';
    this._text = '';
    this.hidden = false;
    this.listeners = {};
    this.focused = false;
  }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map((child) => child.textContent).join(''); }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, event) { (this.listeners[type] || []).slice().forEach((fn) => fn(event || {})); }
  focus() { this.focused = true; }
  descendants() {
    const out = [];
    this.children.forEach((child) => { out.push(child); out.push(...child.descendants()); });
    return out;
  }
}

function makeDoc(options) {
  const opt = options || {};
  const body = new StubNode('body');
  const classes = new Set();
  body.classList = {
    add: (name) => classes.add(name),
    remove: (name) => classes.delete(name),
    contains: (name) => classes.has(name)
  };
  const elements = {
    quoteSheetModal: new StubNode('div'),
    quoteSheet: new StubNode('article'),
    quoteSheetStatus: new StubNode('span'),
    quoteSheetPrint: new StubNode('button'),
    quoteSheetClose: new StubNode('button')
  };
  elements.quoteSheetModal.hidden = true;
  if (opt.omitModal) elements.quoteSheetModal = null;
  if (opt.omitSheet) elements.quoteSheet = null;
  const docListeners = {};
  const doc = {
    body,
    elements,
    classes,
    createElement: (tag) => new StubNode(tag),
    getElementById: (id) => (Object.prototype.hasOwnProperty.call(elements, id) ? elements[id] : null),
    addEventListener: (type, fn) => { (docListeners[type] = docListeners[type] || []).push(fn); },
    fire: (type, event) => { (docListeners[type] || []).slice().forEach((fn) => fn(event || {})); }
  };
  return doc;
}

test('renderQuoteSheet draws the whole quotation with textContent only', () => {
  const doc = makeDoc();
  const container = doc.elements.quoteSheet;
  const sheet = plain(buildQuoteSheet(ROW));
  const returned = renderQuoteSheet(doc, container, sheet);
  assert.equal(returned, container);

  const text = container.textContent;
  for (const expected of [
    'KORUAL', 'B2B BATH TOWEL QUOTATION', '견적서', 'QUOTATION · VAT 별도',
    '견적번호', 'BQ-20261227-ABC123', '발행일', '2026-12-27', '유효기간', '2027-01-03 (7일)',
    '공급자 — 코루알', '코루알 (KORUAL)', '김양수', '769-46-00621', '제2020-전남순천-3267호',
    '전남 순천시 해룡면 좌야로 101', '0507-1342-7713', 'korual@naver.com',
    '공급받는 곳', '호텔오라 인천', '김지배', '010-1234-5678', '인천 중구 운서동',
    '품목', '규격', 'SKU', '수량', '단가', '금액',
    'KORUAL BATH TOWEL B2B 30장(흰색·무자수)', 'P000000N-B2B30', '30장', '8,300원', '249,000원',
    '공급가액', '부가세', '별도 (VAT 별도)', '합계', '249,000원 (VAT 별도)',
    '납기 · 요청 사항', '희망 납기일', '2027-01-05', '메모', '오전 납품 희망',
    '입금 · 계약 조건', '부가세(VAT) 별도', '배송비 포함', '결제 후 3영업일 출고', '견적 유효 7일 (2027-01-03까지)', '입금 계좌: ' + QUOTE_ACCOUNT_NOTE,
    QUOTE_NOTE, 'KORUAL · 코루알', '견적번호 BQ-20261227-ABC123'
  ]) {
    assert.ok(text.includes(expected), 'rendered sheet is missing: ' + expected);
  }

  // 구조: 머리글·메타 4칸·당사자 2장·품목 표 6칸·합계 3줄·조건 목록.
  assert.equal(container.children[0].tagName, 'HEADER');
  assert.equal(container.descendants().filter((node) => node.className === 'qs-meta-row').length, 4);
  assert.equal(container.descendants().filter((node) => node.className.split(' ').includes('qs-card')).length, 3);
  assert.equal(container.descendants().filter((node) => node.className.includes('strong')).length, 2);
  const tableHeads = container.descendants().find((node) => node.className === 'qs-table').descendants().filter((node) => node.tagName === 'TH');
  assert.deepEqual(tableHeads.map((node) => node.textContent), ['품목', '규격', 'SKU', '수량', '단가', '금액']);
});

test('renderQuoteSheet keeps hostile input as text nodes', () => {
  const doc = makeDoc();
  const container = doc.elements.quoteSheet;
  const xss = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const sheet = plain(buildQuoteSheet(Object.assign({}, ROW, { company: xss, memo: xss })));
  renderQuoteSheet(doc, container, sheet);
  const text = container.textContent;
  assert.ok(text.includes(xss), 'the payload appears verbatim as text');
  const tags = container.descendants().map((node) => node.tagName);
  assert.equal(tags.includes('IMG'), false, 'no element was created from the payload');
  assert.equal(tags.includes('SCRIPT'), false);
  assert.equal(container.descendants().some((node) => Object.keys(node.attrs).length > 0), false, 'no attributes come from data');
});

test('renderQuoteSheet clears the sheet and tolerates sparse or missing input', () => {
  const doc = makeDoc();
  const container = doc.elements.quoteSheet;
  renderQuoteSheet(doc, container, plain(buildQuoteSheet(ROW)));
  assert.ok(container.textContent.includes('BQ-20261227-ABC123'));

  assert.equal(renderQuoteSheet(doc, container, null), null);
  assert.equal(container.children.length, 0);
  assert.equal(container.textContent, '');

  assert.equal(renderQuoteSheet(null, container, plain(buildQuoteSheet(ROW))), null);
  assert.equal(renderQuoteSheet(doc, null, plain(buildQuoteSheet(ROW))), null);

  // Sparse sheet: missing arrays/objects and null rows fall back to empty text instead of throwing.
  const sparse = renderQuoteSheet(doc, container, {
    code: 'BQ-1',
    meta: [null, { label: '견적번호', value: 'BQ-1' }],
    recipient: [null, { label: '담당자' }],
    issuer: null,
    item: null,
    totals: [null, { label: '합계', value: '미기재' }],
    delivery: null,
    terms: [null, '조건'],
    note: null
  });
  assert.equal(sparse, container);
  assert.ok(container.textContent.includes('BQ-1'));
  assert.ok(container.textContent.includes('조건'));
  // title/subtitle/name defaults
  const empty = renderQuoteSheet(doc, container, {});
  assert.equal(empty, container);
  assert.ok(container.textContent.includes('견적서'));
  assert.ok(container.textContent.includes('QUOTATION'));
});

test('openQuoteSheet shows the modal, fills the status line and focuses the print button', () => {
  const doc = makeDoc();
  const sheet = plain(buildQuoteSheet(ROW));
  assert.equal(openQuoteSheet(doc, {}, sheet), true);
  assert.equal(doc.elements.quoteSheetModal.hidden, false);
  assert.equal(doc.classes.has('quote-sheet-open'), true);
  assert.match(doc.elements.quoteSheetStatus.textContent, /BQ-20261227-ABC123/);
  assert.match(doc.elements.quoteSheetStatus.textContent, /PDF/);
  assert.equal(doc.elements.quoteSheetPrint.focused, true);
  assert.ok(doc.elements.quoteSheet.textContent.includes('호텔오라 인천'));

  // No code → blank status line (not "견적번호 undefined").
  const noCode = Object.assign({}, sheet, { code: '' });
  assert.equal(openQuoteSheet(doc, {}, noCode), true);
  assert.equal(doc.elements.quoteSheetStatus.textContent, '');

  // Missing doc/sheet/modal/sheet container → false, nothing thrown.
  assert.equal(openQuoteSheet(doc, {}, null), false);
  assert.equal(openQuoteSheet(null, {}, sheet), false);
  assert.equal(openQuoteSheet(makeDoc({ omitModal: true }), {}, sheet), false);
  assert.equal(openQuoteSheet(makeDoc({ omitSheet: true }), {}, sheet), false);
});

test('closeQuoteSheet hides the modal, drops the body class and clears the sheet contents', () => {
  const doc = makeDoc();
  openQuoteSheet(doc, {}, plain(buildQuoteSheet(ROW)));
  assert.equal(closeQuoteSheet(doc), true);
  assert.equal(doc.elements.quoteSheetModal.hidden, true);
  assert.equal(doc.classes.has('quote-sheet-open'), false);
  assert.equal(doc.elements.quoteSheet.textContent, '', 'the previous quote does not linger in the DOM');
  assert.equal(closeQuoteSheet(doc), true, 'closing again is harmless');

  // doc without body / lookup → still returns true.
  assert.equal(closeQuoteSheet({}), true);
  assert.equal(closeQuoteSheet(null), false);
});

test('bindQuoteSheet wires the print button to window.print() and the close paths', () => {
  const doc = makeDoc();
  const win = { prints: 0, print() { this.prints += 1; } };
  const handle = bindQuoteSheet(doc, win);
  assert.ok(handle);
  assert.equal(typeof handle.open, 'function');
  assert.equal(typeof handle.close, 'function');

  const sheet = plain(buildQuoteSheet(ROW));
  assert.equal(handle.open(sheet), true);
  assert.equal(doc.elements.quoteSheetModal.hidden, false);

  // 「인쇄 / PDF 저장」 → window.print() 한 번.
  doc.elements.quoteSheetPrint.fire('click');
  assert.equal(win.prints, 1);

  // 닫기 버튼.
  doc.elements.quoteSheetClose.fire('click');
  assert.equal(doc.elements.quoteSheetModal.hidden, true);
  assert.equal(doc.classes.has('quote-sheet-open'), false);

  // 바깥(모달 자신) 클릭은 닫고, 안쪽(다른 요소) 클릭은 닫지 않는다.
  handle.open(sheet);
  doc.elements.quoteSheetModal.fire('click', { target: new StubNode('article') });
  assert.equal(doc.elements.quoteSheetModal.hidden, false);
  doc.elements.quoteSheetModal.fire('click', { target: doc.elements.quoteSheetModal });
  assert.equal(doc.elements.quoteSheetModal.hidden, true);
  doc.elements.quoteSheetModal.fire('click', {});

  // Esc는 열려 있을 때만 닫는다.
  handle.open(sheet);
  doc.fire('keydown', { key: 'a' });
  assert.equal(doc.elements.quoteSheetModal.hidden, false);
  doc.fire('keydown', { key: 'Escape' });
  assert.equal(doc.elements.quoteSheetModal.hidden, true);
  doc.fire('keydown', null);
  doc.fire('keydown', { key: 'Esc' });
  assert.equal(doc.elements.quoteSheetModal.hidden, true);

  // handle.close()도 같은 닫기 경로.
  handle.open(sheet);
  assert.equal(handle.close(), true);
  assert.equal(doc.elements.quoteSheetModal.hidden, true);

  // window.print가 없는 환경에서도 버튼 클릭이 예외를 내지 않는다.
  const doc2 = makeDoc();
  const handle2 = bindQuoteSheet(doc2, {});
  handle2.open(sheet);
  doc2.elements.quoteSheetPrint.fire('click');
  assert.equal(typeof handle2.close, 'function');
  const doc3 = makeDoc();
  const handle3 = bindQuoteSheet(doc3, null);
  handle3.open(sheet);
  doc3.elements.quoteSheetPrint.fire('click');
  assert.equal(doc3.elements.quoteSheetModal.hidden, false);
});

test('bindQuoteSheet survives a page without the modal and a window without print', () => {
  assert.equal(bindQuoteSheet(makeDoc({ omitModal: true }), { print() {} }), null);
  assert.equal(bindQuoteSheet(null, { print() {} }), null);
  assert.equal(bindQuoteSheet({ getElementById: () => null }, {}), null);

  // A minimal doc whose elements have no addEventListener/focus must not throw either.
  const bare = {
    body: null,
    getElementById: (id) => (id === 'quoteSheetModal' ? { hidden: true } : null)
  };
  const handle = bindQuoteSheet(bare, null);
  assert.ok(handle);
  assert.equal(handle.close(), true);
});

/* ---- 배선: app.js · dashboard.html · quote-print.css · menu-model.js -------- */

test('app.js adds a 「견적서 출력」 button to every pending quote row and opens the sheet modal', () => {
  assert.match(appJs, /import \{ buildQuoteSheet \} from '\.\/quote-print-model\.js'/);
  assert.match(appJs, /import \{ bindQuoteSheet, openQuoteSheet \} from '\.\/quote-sheet\.js'/);
  assert.match(appJs, /bindQuoteSheet\(document, window\)/);
  assert.match(appJs, /buildQuoteSheet\(q\)/);
  assert.match(appJs, /openQuoteSheet\(document, window, sheet\)/);
  assert.match(appJs, /printButton\.textContent = "견적서 출력"/);
  assert.match(appJs, /printCell\.className = "quote-print-cell"/);
  assert.match(appJs, /emptyTd\.colSpan = canReplyQuotes \? 7 : 6;/);
  assert.match(appJs, /견적서를 열지 못했습니다/);

  // 버튼은 상태 칸 뒤·회신 칸 앞에 붙는다(표 머리글 순서와 같게).
  const render = appJs.slice(appJs.indexOf('function renderQuotes(quotes)'), appJs.indexOf('function submitQuoteReply'));
  const statusAt = render.indexOf('tr.appendChild(cellNode(STATUS[q.status]');
  const printAt = render.indexOf('tr.appendChild(printCell)');
  const replyAt = render.indexOf('if (canReplyQuotes) {');
  assert.ok(statusAt !== -1 && printAt > statusAt && replyAt > printAt, 'column order: 상태 → 견적서 → 회신');
  assert.equal(/printButton\.innerHTML|printCell\.innerHTML/.test(render), false, 'no HTML string for the print button');

  // quote-sheet.js는 textContent만 쓴다 — HTML 문자열 주입 경로가 없다(주석 제외).
  const quoteSheetCode = quoteSheetJs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const banned of ['innerHTML', 'insertAdjacentHTML', 'outerHTML', 'document.write', 'eval(']) {
    assert.equal(quoteSheetCode.includes(banned), false, 'quote-sheet.js must not use ' + banned);
  }
  assert.match(quoteSheetCode, /\.textContent = /);
  assert.match(quoteSheetCode, /win\.print\(\)/);
});

test('dashboard carries the print button column and the hidden quote-sheet modal', () => {
  assert.match(dashboard, /<link rel="stylesheet" href="\/cc\/quote-print\.css">/);
  assert.match(dashboard, /<thead><tr><th>접수일<\/th><th>호텔\/업체<\/th><th>수량<\/th><th>금액<\/th><th>상태<\/th><th id="quotePrintHead">견적서<\/th><th id="quoteReplyHead" hidden>회신<\/th><\/tr><\/thead>/);
  assert.match(dashboard, /id="quotePrintNote"/);
  assert.match(dashboard, /「견적서 출력」/);

  const ordersStart = dashboard.indexOf('data-category-panel="orders"');
  const financeStart = dashboard.indexOf('data-category-panel="finance"');
  const quotesAt = dashboard.indexOf('data-item="quotes"');
  assert.ok(ordersStart !== -1 && quotesAt > ordersStart && quotesAt < financeStart, 'quotes block stays in 02 주문·물류·재고');

  assert.match(dashboard, /<div class="quote-sheet-modal" id="quoteSheetModal" role="dialog" aria-modal="true" aria-labelledby="quoteSheetTitle" hidden>/);
  for (const id of ['quoteSheetModal', 'quoteSheetTitle', 'quoteSheetStatus', 'quoteSheetPrint', 'quoteSheetClose', 'quoteSheet']) {
    assert.ok(dashboard.includes('id="' + id + '"'), 'dashboard is missing #' + id);
  }
  assert.match(dashboard, /id="quoteSheetPrint">인쇄 \/ PDF 저장<\/button>/);
  assert.match(dashboard, /id="quoteSheetClose">닫기<\/button>/);
  assert.match(dashboard, /<article class="quote-sheet" id="quoteSheet" aria-label="KORUAL B2B 견적서"><\/article>/);
  // 모달은 footer 뒤·스크립트 앞에 한 번만.
  assert.ok(dashboard.indexOf('id="quoteSheetModal"') > dashboard.indexOf('</footer>'));
  assert.ok(dashboard.indexOf('id="quoteSheetModal"') < dashboard.indexOf('<script src="/cc/config.js">'));

  const ids = [...dashboard.matchAll(/id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'element ids are unique');
});

test('quote-print.css hides the app chrome and prints only the A4 quotation with no external assets', () => {
  assert.match(quoteCss, /@page \{ size: A4 portrait; margin: 14mm; \}/);
  assert.match(quoteCss, /@media print \{/);
  assert.match(quoteCss, /body\.quote-sheet-open > \* \{ display: none !important; \}/);
  assert.match(quoteCss, /body\.quote-sheet-open > #quoteSheetModal \{\s*display: block !important;/);
  assert.match(quoteCss, /#quoteSheetModal \.quote-sheet-toolbar \{ display: none !important; \}/);
  assert.match(quoteCss, /\.quote-sheet-modal\[hidden\] \{ display: none !important; \}/);
  assert.match(quoteCss, /\.quote-sheet \{[\s\S]*?background: #fff !important;/);
  assert.match(quoteCss, /\.qs-table th \{ background: #fff !important; \}/);
  assert.match(quoteCss, /break-inside: avoid/);
  assert.match(quoteCss, /\.quote-print-cell button/);
  assert.match(quoteCss, /@media \(max-width: 640px\)/);
  // 인쇄물에 버튼·네비게이션은 들어가지 않는다(모달 툴바와 그 안의 버튼을 인쇄에서 숨김).
  assert.match(quoteCss, /\.quote-sheet-toolbar \{ display: none !important; \}/);
  // 지적재산권: 외부 이미지·폰트·CSS를 불러오지 않는다. 순수 CSS 레이아웃만 쓴다.
  assert.equal(/url\(|@import|https?:\/\//i.test(quoteCss), false, 'quote-print.css must not load external assets');
});

test('menu-model: quotes stays live and names the one-click print path without changing the menu counts', () => {
  const orders = categoryById('orders');
  const entry = orders.items.find((item) => item.key === 'quotes');
  assert.ok(entry);
  assert.equal(entry.label, 'B2B 견적·정산');
  assert.equal(entry.state, 'live');
  assert.match(entry.source, /b2b_quote_requests/);
  assert.match(entry.source, /GET·PATCH \/api\/operator\/b2b-quotes/);
  assert.match(entry.source, /견적서 출력/);
  assert.match(entry.source, /quote-print-model\.js/);
  assert.match(entry.source, /quote-sheet\.js/);
  assert.equal(menuModelJs.includes('2026-12-27'), true);

  assert.deepEqual(plain(menuSummary()), { total: 32, live: 14, partial: 10, planned: 8 });
});
