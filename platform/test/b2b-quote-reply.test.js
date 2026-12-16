/* B2B 견적 회신 — 상태 전이표·입력 검증(quote-reply.mjs)과 콘솔 화면 도우미(operator-ui.js).
 *
 * The console was missing its reply workflow: quotes were listed but could not
 * be moved along or annotated. These tests pin the rules that make the reply
 * safe before any HTTP is involved: only status/memo are editable, only six
 * statuses exist, only the documented transitions are accepted, memo is ≤300
 * characters, and the browser's copy of the table cannot drift from the server's.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import {
  QUOTE_STATUSES, QUOTE_TRANSITIONS, QUOTE_EDITABLE_KEYS, QUOTE_MEMO_MAX,
  isQuoteCode, nextStatuses, canTransition, memoLength, parseQuoteUpdate, planQuoteUpdate
} from '../lib/operator/quote-reply.mjs';

const context = vm.createContext({});
vm.runInContext(await readFile(new URL('../operator-ui.js', import.meta.url), 'utf8'), context, { filename: 'operator-ui.js' });
const ui = context.KorualOperator;

const html = await readFile(new URL('../operator.html', import.meta.url), 'utf8');
const source = await readFile(new URL('../operator-ui.js', import.meta.url), 'utf8');
const dashboard = await readFile(new URL('../public/cc/dashboard.html', import.meta.url), 'utf8');
const ccApp = await readFile(new URL('../public/cc/app.js', import.meta.url), 'utf8');

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

const REQUESTED_ROW = {
  request_code: 'BQ-20261211-AAAAAA',
  status: 'REQUESTED',
  company: '호텔오라 인천',
  contact_name: '김지배',
  phone: '010-1234-5678',
  quantity: 30,
  total_amount: 249000,
  vat: 'excluded',
  shipping: 'included',
  valid_until: '2026-12-18',
  desired_date: '2026-12-20',
  memo: null,
  created_at: '2026-12-11T10:00:00Z'
};

test('the transition table allows the reply path and stops at CLOSED/CANCELLED', () => {
  assert.deepEqual(plain(QUOTE_STATUSES), ['REQUESTED', 'CONTACTED', 'QUOTED', 'ORDERED', 'CLOSED', 'CANCELLED']);
  assert.deepEqual(plain(QUOTE_TRANSITIONS.REQUESTED), ['CONTACTED', 'QUOTED', 'CLOSED', 'CANCELLED']);
  assert.deepEqual(plain(QUOTE_TRANSITIONS.CONTACTED), ['QUOTED', 'CLOSED', 'CANCELLED']);
  assert.deepEqual(plain(QUOTE_TRANSITIONS.QUOTED), ['ORDERED', 'CLOSED', 'CANCELLED']);
  assert.deepEqual(plain(QUOTE_TRANSITIONS.ORDERED), ['CLOSED', 'CANCELLED']);
  assert.deepEqual(plain(QUOTE_TRANSITIONS.CLOSED), []);
  assert.deepEqual(plain(QUOTE_TRANSITIONS.CANCELLED), []);

  assert.equal(canTransition('REQUESTED', 'CONTACTED'), true);
  assert.equal(canTransition('REQUESTED', 'QUOTED'), true);
  assert.equal(canTransition('REQUESTED', 'CLOSED'), true);
  assert.equal(canTransition('REQUESTED', 'CANCELLED'), true);
  assert.equal(canTransition('QUOTED', 'ORDERED'), true);
  // Backwards and skipped steps are refused.
  assert.equal(canTransition('REQUESTED', 'ORDERED'), false);
  assert.equal(canTransition('CONTACTED', 'REQUESTED'), false);
  assert.equal(canTransition('QUOTED', 'CONTACTED'), false);
  assert.equal(canTransition('ORDERED', 'QUOTED'), false);
  // Terminal states stay terminal.
  assert.equal(canTransition('CLOSED', 'REQUESTED'), false);
  assert.equal(canTransition('CLOSED', 'CANCELLED'), false);
  assert.equal(canTransition('CANCELLED', 'CLOSED'), false);
  // Repeating the current status is the idempotent case.
  assert.equal(canTransition('REQUESTED', 'REQUESTED'), true);
  assert.equal(canTransition('CLOSED', 'CLOSED'), true);
  assert.deepEqual(plain(nextStatuses('QUOTED')), ['ORDERED', 'CLOSED', 'CANCELLED']);
  assert.deepEqual(plain(nextStatuses('CLOSED')), []);
});

test('a request code must look like the ones the quote API issues', () => {
  assert.equal(isQuoteCode('BQ-20261211-AAAAAA'), true);
  assert.equal(isQuoteCode('BQ-20261211-0F9A1B'), true);
  for (const bad of ['BQ-TEST-1', 'BQ-20261211-aaaaaa', 'BQ-20261211-AAAAA', '../BQ-20261211-AAAAAA', '', null, 42]) {
    assert.equal(isQuoteCode(bad), false, String(bad));
  }
});

test('only status and memo may be sent — anything else is refused, not ignored', () => {
  const phone = parseQuoteUpdate({ status: 'CONTACTED', phone: '010-9999-9999' });
  assert.equal(phone.ok, false);
  assert.equal(phone.code, 'FIELD_NOT_ALLOWED');
  assert.deepEqual(plain(phone.fields), ['phone']);
  assert.deepEqual(plain(phone.allowed), ['status', 'memo']);

  for (const key of ['company', 'contact_name', 'quantity', 'total_amount', 'vat', 'consent_version', 'request_code']) {
    const attempt = parseQuoteUpdate({ memo: 'ok', [key]: 'x' });
    assert.equal(attempt.ok, false, key);
    assert.equal(attempt.code, 'FIELD_NOT_ALLOWED', key);
  }
  assert.deepEqual(plain(QUOTE_EDITABLE_KEYS), ['status', 'memo']);

  assert.equal(parseQuoteUpdate({}).code, 'EMPTY_UPDATE');
  assert.equal(parseQuoteUpdate(null).code, 'INVALID_UPDATE');
  assert.equal(parseQuoteUpdate([]).code, 'INVALID_UPDATE');
  assert.equal(parseQuoteUpdate('status=CLOSED').code, 'INVALID_UPDATE');
});

test('status must be one of the six; memo is trimmed and capped at 300 characters', () => {
  assert.equal(parseQuoteUpdate({ status: 'PAID' }).code, 'INVALID_STATUS');
  assert.deepEqual(plain(parseQuoteUpdate({ status: 'PAID' }).accepted), plain(QUOTE_STATUSES));
  assert.equal(parseQuoteUpdate({ status: '' }).code, 'INVALID_STATUS');
  assert.equal(parseQuoteUpdate({ status: 30 }).code, 'INVALID_STATUS');
  assert.equal(parseQuoteUpdate({ status: 'quoted' }).status, 'QUOTED', 'case is normalised');
  assert.equal(parseQuoteUpdate({ memo: 123 }).code, 'INVALID_MEMO');

  const trimmed = parseQuoteUpdate({ memo: '  호텔오라 담당자 통화됨  ' });
  assert.equal(trimmed.ok, true);
  assert.equal(trimmed.hasMemo, true);
  assert.equal(trimmed.memo, '호텔오라 담당자 통화됨');
  assert.equal(parseQuoteUpdate({ memo: '   ' }).memo, null, 'an empty memo clears the note');
  assert.equal(parseQuoteUpdate({ memo: null }).memo, null);

  const max = '가'.repeat(QUOTE_MEMO_MAX);
  assert.equal(parseQuoteUpdate({ memo: max }).ok, true);
  const over = parseQuoteUpdate({ memo: max + '나' });
  assert.equal(over.ok, false);
  assert.equal(over.code, 'MEMO_TOO_LONG');
  assert.equal(over.max, 300);
  assert.equal(over.length, 301);
  // Code points like Postgres char_length(), not UTF-16 units.
  assert.equal(memoLength('😀'.repeat(300)), 300);
  assert.equal(parseQuoteUpdate({ memo: '😀'.repeat(300) }).ok, true);
  assert.equal(parseQuoteUpdate({ memo: '😀'.repeat(301) }).code, 'MEMO_TOO_LONG');
});

test('planQuoteUpdate changes only what differs and refuses a disallowed transition', () => {
  const current = Object.assign({}, REQUESTED_ROW);
  const planned = planQuoteUpdate(current, parseQuoteUpdate({ status: 'QUOTED', memo: '견적서 발송함' }));
  assert.equal(planned.ok, true);
  assert.deepEqual(plain(planned.patch), { status: 'QUOTED', memo: '견적서 발송함' });
  assert.deepEqual(plain(planned.changedKeys), ['status', 'memo']);

  // Same status and memo again is a no-op (idempotent retry).
  const same = planQuoteUpdate({ status: 'REQUESTED', memo: '메모' }, parseQuoteUpdate({ status: 'REQUESTED', memo: ' 메모 ' }));
  assert.equal(same.ok, true);
  assert.deepEqual(plain(same.changedKeys), []);
  assert.deepEqual(plain(same.patch), {});

  const memoOnly = planQuoteUpdate(current, parseQuoteUpdate({ status: 'REQUESTED', memo: '전화 연결 예정' }));
  assert.equal(memoOnly.ok, true);
  assert.deepEqual(plain(memoOnly.patch), { memo: '전화 연결 예정' });
  assert.deepEqual(plain(memoOnly.changedKeys), ['memo']);

  const jump = planQuoteUpdate(current, parseQuoteUpdate({ status: 'ORDERED' }));
  assert.equal(jump.ok, false);
  assert.equal(jump.code, 'INVALID_STATUS_TRANSITION');
  assert.equal(jump.from, 'REQUESTED');
  assert.equal(jump.to, 'ORDERED');
  assert.deepEqual(plain(jump.allowed), ['CONTACTED', 'QUOTED', 'CLOSED', 'CANCELLED']);

  // A terminal quote may still take a closing note but cannot leave its state.
  const closed = planQuoteUpdate({ status: 'CLOSED', memo: null }, parseQuoteUpdate({ status: 'CLOSED', memo: '종료 메모' }));
  assert.equal(closed.ok, true);
  assert.deepEqual(plain(closed.changedKeys), ['memo']);
  const reopen = planQuoteUpdate({ status: 'CLOSED', memo: null }, parseQuoteUpdate({ status: 'REQUESTED' }));
  assert.equal(reopen.ok, false);
  assert.equal(reopen.code, 'INVALID_STATUS_TRANSITION');
});

test('the console keeps the same status table and limits as the server', () => {
  assert.deepEqual(plain(ui.QUOTE_STATUSES), plain(QUOTE_STATUSES));
  assert.deepEqual(plain(ui.QUOTE_TRANSITIONS), plain(QUOTE_TRANSITIONS));
  assert.equal(ui.QUOTE_MEMO_MAX, QUOTE_MEMO_MAX);
  assert.equal(ui.quoteStatusLabel('REQUESTED'), '접수');
  assert.equal(ui.quoteStatusLabel('QUOTED'), '견적 발송');
  assert.equal(ui.quoteStatusLabel('CANCELLED'), '취소');
  assert.deepEqual(plain(ui.quoteStatusOptions('REQUESTED')), ['REQUESTED', 'CONTACTED', 'QUOTED', 'CLOSED', 'CANCELLED']);
  assert.deepEqual(plain(ui.quoteStatusOptions('QUOTED')), ['QUOTED', 'ORDERED', 'CLOSED', 'CANCELLED']);
  assert.deepEqual(plain(ui.quoteStatusOptions('CLOSED')), ['CLOSED']);
});

test('only ADMIN is offered the quote reply controls', () => {
  assert.equal(ui.canUpdateQuote({ ok: true, role: 'ADMIN' }), true);
  assert.equal(ui.canUpdateQuote({ ok: true, role: 'MANAGER' }), false);
  assert.equal(ui.canUpdateQuote({ ok: true, role: 'GUEST' }), false);
  assert.equal(ui.canUpdateQuote({ ok: false, role: 'ADMIN' }), false);
  assert.equal(ui.canUpdateQuote(null), false);
});

test('quote payload, outcome and reply text read the way an operator acts on them', () => {
  const prepared = plain(ui.quoteUpdatePayload({ status: 'quoted', memo: '  견적서 발송함  ' }));
  assert.equal(prepared.ok, true);
  assert.deepEqual(prepared.body, { status: 'QUOTED', memo: '견적서 발송함' });
  assert.equal(ui.quoteUpdatePayload({ status: 'PAID', memo: '' }).code, 'INVALID_STATUS');
  assert.equal(ui.quoteUpdatePayload({ status: 'QUOTED', memo: '가'.repeat(301) }).code, 'MEMO_TOO_LONG');

  const ok = plain(ui.quoteOutcome(200, {
    ok: true, changed: true, changed_keys: ['status', 'memo'],
    quote: { request_code: 'BQ-20261211-AAAAAA', status: 'QUOTED', memo: '견적서 발송함' }
  }));
  assert.equal(ok.ok, true);
  assert.match(ok.message, /BQ-20261211-AAAAAA/);
  assert.match(ok.message, /견적 발송/);
  assert.match(ok.message, /메모/);

  const same = plain(ui.quoteOutcome(200, { ok: true, changed: false, changed_keys: [], quote: { request_code: 'BQ-20261211-AAAAAA', status: 'REQUESTED' } }));
  assert.equal(same.ok, true);
  assert.match(same.message, /변경된 내용이 없습니다/);

  // 200 without the row is not a success claim.
  const unconfirmed = plain(ui.quoteOutcome(200, { ok: true }));
  assert.equal(unconfirmed.ok, false);
  assert.match(unconfirmed.message, /확인하세요/);

  const conflict = plain(ui.quoteOutcome(409, { ok: false, error: 'INVALID_STATUS_TRANSITION', from: 'REQUESTED', to: 'ORDERED', allowed: ['CONTACTED', 'QUOTED', 'CLOSED', 'CANCELLED'] }));
  assert.equal(conflict.ok, false);
  assert.match(conflict.message, /접수/);
  assert.match(conflict.message, /주문/);
  assert.match(conflict.message, /연락함/);

  assert.match(plain(ui.quoteOutcome(403, { ok: false, error: 'ROLE_FORBIDDEN' })).message, /ADMIN만/);
  assert.match(plain(ui.quoteOutcome(404, { ok: false, error: 'QUOTE_NOT_FOUND' })).message, /찾지 못했습니다/);
  assert.match(plain(ui.quoteOutcome(400, { ok: false, error: 'MEMO_TOO_LONG' })).message, /300자/);
  assert.match(plain(ui.quoteOutcome(503, { ok: false, error: 'B2B_QUOTE_UPDATE_UNCONFIRMED' })).message, /확인/);
  assert.equal(plain(ui.quoteOutcome(200, null)).ok, false);
  assert.match(plain(ui.quoteOutcome(200, null)).message, /JSON이 아닌/);
});

test('the copy-ready reply cites the request code, quantity and amount and leaves the internal memo out', () => {
  const rows = plain(ui.quoteRows({ ok: true, quotes: [Object.assign({}, REQUESTED_ROW, { memo: '내부 메모: 다시 연락' })] }));
  assert.equal(rows[0].memoValue, '내부 메모: 다시 연락');
  assert.equal(rows[0].vat, 'excluded');
  assert.equal(rows[0].shipping, 'included');

  const reply = ui.quoteReplyText(rows[0]);
  assert.match(reply, /BQ-20261211-AAAAAA/);
  assert.match(reply, /호텔오라 인천/);
  assert.match(reply, /수량: 30장/);
  assert.match(reply, /249,000원/);
  assert.match(reply, /VAT 별도/);
  assert.match(reply, /배송비 포함/);
  assert.match(reply, /견적 유효기간: 2026-12-18/);
  assert.match(reply, /전화 또는 메일/);
  assert.equal(reply.includes('내부 메모'), false, 'the internal memo is not part of the customer reply');
  assert.equal(reply.includes('010-1234-5678'), false, 'the customer phone is not repeated in the reply');
  assert.equal(ui.quoteTermsText({ vat: 'included', shipping: 'excluded' }), 'VAT 포함 · 배송비 별도');
  assert.equal(ui.quoteTermsText({}), '');
});

test('clipboard copy reports success and failure honestly', async () => {
  const okCopy = await ui.copyText('hello', { navigator: { clipboard: { writeText: async () => {} } } });
  assert.deepEqual(plain(okCopy), { ok: true, method: 'clipboard' });

  const rejected = await ui.copyText('hello', { navigator: { clipboard: { writeText: async () => { throw new Error('denied'); } } } });
  assert.equal(rejected.ok, false, 'no clipboard and no DOM fallback is a failure, never a silent success');

  const execCopy = await ui.copyText('hello', {
    navigator: { clipboard: { writeText: async () => { throw new Error('denied'); } } },
    document: {
      body: { appendChild() {}, removeChild() {} },
      createElement: () => ({ setAttribute() {}, style: {}, select() {}, value: '' }),
      execCommand: () => true
    }
  });
  assert.equal(execCopy.ok, true);
  assert.equal(execCopy.method, 'execCommand');
});

test('the quotes panel has ADMIN controls, a copy button and an empty-state row (D14)', () => {
  // /operator markup: 11 columns including 상태·메모·회신 and the action status line.
  assert.match(html, /id="quoteActionStatus"/);
  assert.match(html, /<th>상태<\/th><th>메모<\/th><th>유효<\/th><th>회신<\/th>/);
  assert.match(html, /\.empty\s*\{/);
  assert.match(source, /empty\.textContent = message/);
  assert.match(source, /renderQuoteEmpty\('접수된 B2B 견적 요청이 없습니다\.'\)/);
  assert.match(source, /empty\.colSpan = columnCount/);
  // The write goes to the same-origin operator route with PATCH and CSRF.
  assert.match(source, /ENDPOINTS\.quotes \+ '\/' \+ encodeURIComponent\(row\.code\)/);
  assert.match(source, /method: 'PATCH'/);
  assert.match(source, /request\(ENDPOINTS\.quotes \+ '\/'/);
  assert.equal(/onclick=/.test(html), false);
  // The CSRF token is also read from the JS-readable cookie after a session restore.
  assert.match(source, /__Host-korual_csrf/);
  assert.match(source, /korual_csrf_dev/);
  // /cc dashboard: 회신 column header, action line, PATCH to the same route.
  assert.match(dashboard, /id="quoteReplyHead"/);
  assert.match(dashboard, /id="quoteActionStatus"/);
  assert.match(ccApp, /method: "PATCH"/);
  assert.match(ccApp, /"\/b2b-quotes\/" \+ encodeURIComponent\(code\)/);
  assert.match(ccApp, /data-quote-code/);
});
