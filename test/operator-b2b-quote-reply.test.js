/* B2B 견적 회신 라우트 — PATCH /operator/api/b2b-quotes/:request_code.
 *
 * What is pinned here is the boundary of the reply workflow the console was
 * missing:
 *  - only ADMIN; MANAGER/GUEST are refused by the server (403 ROLE_FORBIDDEN)
 *  - only `status` and `memo` are written; phone, consent, amounts, quantity
 *    stay exactly as the customer submitted them
 *  - status follows the transition table; repeating the current status is an
 *    idempotent 200 without a write
 *  - memo is trimmed and capped at 300 characters
 *  - every outcome is audited without storing the phone or the raw memo
 *  - a failed or unconfirmed write is never answered as success
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { startApp } from './helpers/operator-harness.mjs';

const CODE_A = 'BQ-20261211-AAAAAA';
const CODE_B = 'BQ-20261210-BBBBBB';
const PATH_A = '/operator/api/b2b-quotes/' + CODE_A;
const PATH_B = '/operator/api/b2b-quotes/' + CODE_B;
const VALID_AT = new Date(1_797_003_000_000).toISOString();

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

async function adminApp(t, options) {
  const app = await startApp(options);
  t.after(() => app.close());
  const { cookie, jar } = await app.login('admin@korual.test');
  return { app, cookie, csrf: jar.korual_csrf_dev };
}

function rowOf(app, code) {
  return app.db.rows('b2b_quote_requests').find((row) => row.request_code === code);
}

test('ADMIN changes status and memo; the rest of the row is untouched', async (t) => {
  const { app, cookie, csrf } = await adminApp(t);
  const before = plain(rowOf(app, CODE_A));

  const response = await app.request(PATH_A, {
    method: 'PATCH', cookie, csrf, body: { status: 'QUOTED', memo: '  견적서 메일 발송함  ' }
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.changed, true);
  assert.deepEqual(response.body.changed_keys, ['status', 'memo']);
  assert.equal(response.body.quote.request_code, CODE_A);
  assert.equal(response.body.quote.status, 'QUOTED');
  assert.equal(response.body.quote.memo, '견적서 메일 발송함');

  const after = rowOf(app, CODE_A);
  assert.equal(after.status, 'QUOTED');
  assert.equal(after.memo, '견적서 메일 발송함');
  assert.equal(after.updated_at, VALID_AT, 'updated_at is stamped by the route (no trigger in the schema)');
  // Every other column is byte-for-byte what the customer submitted.
  for (const column of ['request_code', 'company', 'contact_name', 'phone', 'region', 'desired_date', 'quantity', 'sku',
    'unit_amount', 'total_amount', 'vat', 'shipping', 'lead_time_business_days', 'consent_version', 'consented_at',
    'valid_until', 'purge_after', 'created_at']) {
    assert.deepEqual(after[column], before[column], column + ' changed');
  }

  const audit = app.db.rows('operator_audit_log');
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'updateB2BQuote');
  assert.equal(audit[0].entity, 'b2b_quote_requests');
  assert.equal(audit[0].record_id, CODE_A);
  assert.equal(audit[0].outcome, 'allowed');
  assert.equal(audit[0].status_code, 200);
  assert.deepEqual(plain(audit[0].changed_keys), ['status', 'memo']);
  assert.equal(audit[0].payload_hash.length, 64, 'only the hash is stored, never the payload');
  assert.equal(JSON.stringify(audit[0]).includes('010-1234-5678'), false, 'the phone must not reach the audit log');
  assert.equal(JSON.stringify(audit[0]).includes('견적서 메일 발송함'), false, 'raw memo text is not stored in the audit');
});

test('MANAGER and GUEST are refused by the server, anonymous is 401, missing CSRF is 403', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const manager = await app.login('manager@korual.test');
  const managerTry = await app.request(PATH_A, {
    method: 'PATCH', cookie: manager.cookie, csrf: manager.jar.korual_csrf_dev, body: { status: 'CONTACTED' }
  });
  assert.equal(managerTry.status, 403);
  assert.equal(managerTry.body.error, 'ROLE_FORBIDDEN');

  const guest = await app.login('guest@korual.test');
  const guestTry = await app.request(PATH_A, {
    method: 'PATCH', cookie: guest.cookie, csrf: guest.jar.korual_csrf_dev, body: { status: 'CONTACTED' }
  });
  assert.equal(guestTry.status, 403);
  assert.equal(guestTry.body.error, 'ROLE_FORBIDDEN');

  const anonymous = await app.request(PATH_A, { method: 'PATCH', body: { status: 'CONTACTED' } });
  assert.equal(anonymous.status, 401);

  const admin = await app.login('admin@korual.test');
  const noCsrf = await app.request(PATH_A, { method: 'PATCH', cookie: admin.cookie, body: { status: 'CONTACTED' } });
  assert.equal(noCsrf.status, 403);
  assert.equal(noCsrf.body.error, 'CSRF_INVALID');

  const wrongOrigin = await app.request(PATH_A, {
    method: 'PATCH', cookie: admin.cookie, csrf: admin.jar.korual_csrf_dev, headers: { origin: 'https://evil.example' }, body: { status: 'CONTACTED' }
  });
  assert.equal(wrongOrigin.status, 403);
  assert.equal(wrongOrigin.body.error, 'ORIGIN_NOT_ALLOWED');

  assert.equal(rowOf(app, CODE_A).status, 'REQUESTED', 'no refused call may move the row');
  const denied = app.db.rows('operator_audit_log').filter((entry) => entry.outcome === 'denied');
  assert.ok(denied.length >= 2, 'refused ADMIN-only attempts are audited');
  assert.ok(denied.every((entry) => entry.status_code === 403));
});

test('invalid status, memo length, request code and extra columns are 400 and write nothing', async (t) => {
  const { app, cookie, csrf } = await adminApp(t);
  const put = (path, body) => app.request(path, { method: 'PATCH', cookie, csrf, body });

  const badStatus = await put(PATH_A, { status: 'PAID' });
  assert.equal(badStatus.status, 400);
  assert.equal(badStatus.body.error, 'INVALID_STATUS');
  assert.deepEqual(badStatus.body.accepted, ['REQUESTED', 'CONTACTED', 'QUOTED', 'ORDERED', 'CLOSED', 'CANCELLED']);
  assert.equal((await put(PATH_A, { status: 30 })).body.error, 'INVALID_STATUS');

  const longMemo = await put(PATH_A, { memo: '가'.repeat(301) });
  assert.equal(longMemo.status, 400);
  assert.equal(longMemo.body.error, 'MEMO_TOO_LONG');
  assert.equal(longMemo.body.max, 300);
  assert.equal((await put(PATH_A, { memo: '가'.repeat(300) })).status, 200, '300 characters is allowed');

  const badCode = await put('/operator/api/b2b-quotes/BQ-TEST-1', { status: 'CONTACTED' });
  assert.equal(badCode.status, 400);
  assert.equal(badCode.body.error, 'INVALID_REQUEST_CODE');
  const traversal = await put('/operator/api/b2b-quotes/BQ-20261211-AAAAAA%20OR%201=1', { status: 'CONTACTED' });
  assert.equal(traversal.status, 400);

  // Trying to change the phone (or any other column) is refused outright.
  const withPhone = await put(PATH_A, { status: 'CONTACTED', phone: '010-0000-0000' });
  assert.equal(withPhone.status, 400);
  assert.equal(withPhone.body.error, 'FIELD_NOT_ALLOWED');
  assert.deepEqual(withPhone.body.allowed, ['status', 'memo']);
  assert.deepEqual(withPhone.body.fields, ['phone']);
  assert.equal(rowOf(app, CODE_A).phone, '010-1234-5678');
  for (const key of ['company', 'contact_name', 'quantity', 'total_amount', 'vat', 'consented_at']) {
    const attempt = await put(PATH_A, { memo: 'x', [key]: 'tampered' });
    assert.equal(attempt.status, 400, key);
    assert.equal(attempt.body.error, 'FIELD_NOT_ALLOWED', key);
  }

  const empty = await put(PATH_A, {});
  assert.equal(empty.status, 400);
  assert.equal(empty.body.error, 'EMPTY_UPDATE');
  const notObject = await put(PATH_A, ['CONTACTED']);
  assert.equal(notObject.status, 400);
  assert.equal(notObject.body.error, 'INVALID_UPDATE');

  // Status stayed REQUESTED unless the valid 300-char memo call was the only success.
  assert.equal(rowOf(app, CODE_A).status, 'REQUESTED');
  assert.equal(rowOf(app, CODE_A).phone, '010-1234-5678');
  assert.equal(rowOf(app, CODE_A).company, '호텔오라 인천');
  assert.equal(rowOf(app, CODE_A).total_amount, 249000);
  assert.equal(rowOf(app, CODE_A).consent_version, '2026-12-11');

  const invalidAudit = app.db.rows('operator_audit_log').filter((entry) => entry.outcome === 'invalid');
  assert.ok(invalidAudit.length >= 8);
  assert.ok(invalidAudit.every((entry) => entry.status_code === 400));
});

test('status follows the transition table; terminal states stay closed', async (t) => {
  const { app, cookie, csrf } = await adminApp(t);
  const put = (path, body) => app.request(path, { method: 'PATCH', cookie, csrf, body });

  // REQUESTED may not jump straight to ORDERED.
  const jump = await put(PATH_A, { status: 'ORDERED' });
  assert.equal(jump.status, 409);
  assert.equal(jump.body.error, 'INVALID_STATUS_TRANSITION');
  assert.equal(jump.body.from, 'REQUESTED');
  assert.equal(jump.body.to, 'ORDERED');
  assert.deepEqual(jump.body.allowed, ['CONTACTED', 'QUOTED', 'CLOSED', 'CANCELLED']);
  assert.equal(rowOf(app, CODE_A).status, 'REQUESTED');

  // REQUESTED → CONTACTED → QUOTED → ORDERED → CLOSED walks the whole path.
  for (const next of ['CONTACTED', 'QUOTED', 'ORDERED', 'CLOSED']) {
    const step = await put(PATH_A, { status: next });
    assert.equal(step.status, 200, next);
    assert.equal(step.body.quote.status, next);
  }
  // CLOSED is terminal: no status change, not even to CANCELLED.
  for (const next of ['REQUESTED', 'CANCELLED', 'QUOTED']) {
    const refused = await put(PATH_A, { status: next });
    assert.equal(refused.status, 409, next);
    assert.equal(refused.body.error, 'INVALID_STATUS_TRANSITION');
    assert.deepEqual(refused.body.allowed, []);
  }
  // A closing memo is still allowed on a closed quote.
  const note = await put(PATH_A, { status: 'CLOSED', memo: '종료 후 메모' });
  assert.equal(note.status, 200);
  assert.equal(note.body.changed_keys.join(','), 'memo');

  // CODE_B is seeded QUOTED: backwards move refused, ORDERED allowed.
  const backwards = await put(PATH_B, { status: 'CONTACTED' });
  assert.equal(backwards.status, 409);
  assert.deepEqual(backwards.body.allowed, ['ORDERED', 'CLOSED', 'CANCELLED']);
  const ordered = await put(PATH_B, { status: 'ORDERED' });
  assert.equal(ordered.status, 200);
  assert.equal(ordered.body.quote.status, 'ORDERED');
});

test('repeating the current status is an idempotent 200 without a second write', async (t) => {
  const { app, cookie, csrf } = await adminApp(t);
  const put = (body) => app.request(PATH_A, { method: 'PATCH', cookie, csrf, body });

  const first = await put({ status: 'CONTACTED', memo: '1차 통화' });
  assert.equal(first.status, 200);
  assert.equal(first.body.changed, true);
  assert.equal(rowOf(app, CODE_A).updated_at, VALID_AT);

  // Move the clock: a real second write would change updated_at.
  app.state.now = 1_797_003_600_000;
  const same = await put({ status: 'CONTACTED', memo: ' 1차 통화 ' });
  assert.equal(same.status, 200);
  assert.equal(same.body.ok, true);
  assert.equal(same.body.changed, false);
  assert.deepEqual(same.body.changed_keys, []);
  assert.equal(same.body.quote.status, 'CONTACTED');
  assert.equal(same.body.quote.memo, '1차 통화');
  assert.equal(rowOf(app, CODE_A).updated_at, VALID_AT, 'an idempotent repeat does not touch the row');

  // Status-only repeat is also a no-op when memo matches (or is omitted).
  const statusOnly = await put({ status: 'CONTACTED' });
  assert.equal(statusOnly.status, 200);
  assert.equal(statusOnly.body.changed, false);

  // A changed memo is a real write even when status is repeated.
  const memoChange = await put({ status: 'CONTACTED', memo: '재통화 완료' });
  assert.equal(memoChange.status, 200);
  assert.equal(memoChange.body.changed, true);
  assert.deepEqual(memoChange.body.changed_keys, ['memo']);
  assert.equal(rowOf(app, CODE_A).updated_at, new Date(1_797_003_600_000).toISOString());

  const allowedAudit = app.db.rows('operator_audit_log').filter((entry) => entry.outcome === 'allowed');
  assert.ok(allowedAudit.length >= 3);
  assert.ok(allowedAudit.some((entry) => plain(entry.changed_keys).length === 0), 'the idempotent repeat is audited too');
});

test('an unknown request code is 404, and a failing table is 503 — never a success', async (t) => {
  const { app, cookie, csrf } = await adminApp(t);
  const missing = await app.request('/operator/api/b2b-quotes/BQ-20261211-FFFFFF', {
    method: 'PATCH', cookie, csrf, body: { status: 'CONTACTED' }
  });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'QUOTE_NOT_FOUND');

  // Read failure on the quote table → 503 B2B_QUOTES_UNAVAILABLE.
  const db = app.db;
  const originalFrom = db.from.bind(db);
  db.from = (name) => name === 'b2b_quote_requests'
    ? { select() { return this; }, eq() { return this; }, maybeSingle() { return Promise.resolve({ data: null, error: { message: 'relation does not exist' } }); } }
    : originalFrom(name);
  const readFailed = await app.request(PATH_A, { method: 'PATCH', cookie, csrf, body: { status: 'CONTACTED' } });
  assert.equal(readFailed.status, 503);
  assert.equal(readFailed.body.error, 'B2B_QUOTES_UNAVAILABLE');

  // Write failure → 503 B2B_QUOTE_UPDATE_FAILED, row unchanged.
  db.from = (name) => {
    if (name !== 'b2b_quote_requests') return originalFrom(name);
    return {
      select() { return this; },
      eq() { return this; },
      maybeSingle() { return Promise.resolve({ data: Object.assign({}, rowOf(app, CODE_A)), error: null }); },
      update() { return this; },
      then(resolve) { resolve({ data: null, error: { message: 'permission denied' } }); }
    };
  };
  const writeFailed = await app.request(PATH_A, { method: 'PATCH', cookie, csrf, body: { status: 'CONTACTED' } });
  assert.equal(writeFailed.status, 503);
  assert.equal(writeFailed.body.error, 'B2B_QUOTE_UPDATE_FAILED');
  assert.equal(rowOf(app, CODE_A).status, 'REQUESTED');
  db.from = originalFrom;
  const failedAudit = app.db.rows('operator_audit_log').filter((entry) => entry.outcome === 'upstream_error');
  assert.equal(failedAudit.length, 1);
  assert.equal(failedAudit[0].status_code, 503);
});

test('a write the database returns with different values is reported as unconfirmed, not success', async (t) => {
  const { app, cookie, csrf } = await adminApp(t);
  const db = app.db;
  const originalFrom = db.from.bind(db);
  db.from = (name) => {
    if (name !== 'b2b_quote_requests') return originalFrom(name);
    return {
      select() { return this; },
      eq() { return this; },
      maybeSingle() { return Promise.resolve({ data: Object.assign({}, rowOf(app, CODE_A)), error: null }); },
      update() { return this; },
      // The row comes back still REQUESTED although the route asked for QUOTED.
      then(resolve) { resolve({ data: [Object.assign({}, rowOf(app, CODE_A))], error: null }); }
    };
  };
  const response = await app.request(PATH_A, { method: 'PATCH', cookie, csrf, body: { status: 'QUOTED' } });
  assert.equal(response.status, 503);
  assert.equal(response.body.error, 'B2B_QUOTE_UPDATE_UNCONFIRMED');
  assert.equal(response.body.ok, false);
  db.from = originalFrom;
});

test('the body the console builds is accepted by the route', async (t) => {
  const context = vm.createContext({});
  vm.runInContext(await readFile(new URL('../platform/operator-ui.js', import.meta.url), 'utf8'), context, { filename: 'operator-ui.js' });
  const ui = context.KorualOperator;
  const { app, cookie, csrf } = await adminApp(t);

  const prepared = plain(ui.quoteUpdatePayload({ status: 'quoted', memo: '  견적서 발송함  ' }));
  assert.equal(prepared.ok, true);
  const response = await app.request(PATH_A, { method: 'PATCH', cookie, csrf, body: prepared.body });
  assert.equal(response.status, 200);
  const outcome = plain(ui.quoteOutcome(response.status, response.body));
  assert.equal(outcome.ok, true);
  assert.match(outcome.message, /BQ-20261211-AAAAAA/);
  assert.match(outcome.message, /견적 발송/);
  assert.equal(rowOf(app, CODE_A).status, 'QUOTED');
  assert.equal(rowOf(app, CODE_A).memo, '견적서 발송함');
});
