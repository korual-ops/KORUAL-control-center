/* 재입고 알림 대기(waitlist) — 품절 SKU 방문자의 연락처가 안전하게 저장되고
 * 운영자에게만 마스킹되어 닿는 범위를 고정한다.
 *
 * 핵심 약속:
 *   1) 허용 SKU는 B2C 구성 3종뿐, 이메일은 소문자·휴대폰은 숫자만으로 정규화,
 *      `consent: true` 없이는 저장하지 않는다.
 *   2) 공개 응답은 연락처를 되돌려 주지 않고, 중복 신청(409)도 새 신청과 같은 응답이다.
 *   3) 운영자 조회는 ADMIN·MANAGER 전용(GUEST 403, 무인증 401, GET 외 405)이며
 *      연락처는 서버가 마스킹한 값만 실린다. 800ms fail-safe로 실패하면 available:false.
 *   4) 테이블 미적용·환경 없음은 전부 빈 상태와 이유 코드로 떨어진다(던지지 않는다).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import {
  RESTOCK_WAITLIST_TABLE, RESTOCK_WAITLIST_SELECT, RESTOCK_WAITLIST_LIMIT, RESTOCK_WAITLIST_RECENT,
  DEFAULT_RESTOCK_WAITLIST_TIMEOUT_MS, DEFAULT_RESTOCK_STORE_TIMEOUT_MS,
  CONSENT_VERSION, CONSENT_PURPOSE, RETENTION_DAYS,
  RESTOCK_WAITLIST_SKUS, RESTOCK_SKU_NAMES,
  normalizeEmail, normalizePhone, detectContactType, validateRestockWaitlist,
  buildRestockWaitlist, publicRestockAnswer, maskEmail, maskPhone,
  createRestockWaitlistStore, createRestockWaitlistReader,
  normalizeRestockRows, loadRestockWaitlistView, emptyRestockWaitlistView,
  RESTOCK_ACTION_STATUSES, RESTOCK_ACTION_FIELDS, RESTOCK_ALLOWED_TRANSITIONS,
  parseRestockId, parseRestockActionBody, planRestockTransition
} from '../lib/restock-waitlist.mjs';
import { VARIANTS } from '../lib/catalog.mjs';
import { API_RATE_LIMITS, createApiRateLimiter } from '../lib/api-rate-limit.mjs';
import { createRestockWaitlistHandler } from '../api/restock-waitlist.js';
import { createOperatorRouter } from '../lib/operator/operator-router.mjs';
import { createOperatorApp } from '../lib/operator/serverless.mjs';
import { createFakeSupabase } from '../../test/helpers/fake-supabase.mjs';

const ENV = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'test-service-key' };
const NOW = new Date('2026-12-27T05:00:00.000Z');
const NOW_MS = NOW.getTime();

function response(status, body, headers) {
  return {
    ok: status >= 200 && status < 300,
    status: status,
    headers: { get: (name) => (headers || {})[String(name).toLowerCase()] || null },
    json: async () => {
      if (body instanceof Error) throw body;
      return body;
    }
  };
}

const VALID_EMAIL = { sku: 'P000000N-2', email: 'Buyer@Example.COM ', consent: true, consent_version: '2026-12-27' };
const VALID_PHONE = { sku: 'P000000N', phone: '010-1234-5678', consent: true };

/* ---- 상수 ------------------------------------------------------------------ */

test('restock-waitlist constants: three B2C SKUs, consent 2026-12-27, 180 days, 800ms reader', () => {
  assert.equal(RESTOCK_WAITLIST_TABLE, 'restock_waitlist');
  assert.equal(RESTOCK_WAITLIST_LIMIT, 200);
  assert.equal(RESTOCK_WAITLIST_RECENT, 20);
  assert.equal(DEFAULT_RESTOCK_WAITLIST_TIMEOUT_MS, 800);
  assert.equal(DEFAULT_RESTOCK_STORE_TIMEOUT_MS, 5000);
  assert.equal(CONSENT_VERSION, '2026-12-27');
  assert.equal(CONSENT_PURPOSE, '재입고 알림 안내');
  assert.equal(RETENTION_DAYS, 180);
  assert.deepEqual([...RESTOCK_WAITLIST_SKUS], ['P000000N', 'P000000N-2', 'P000000N-4']);
  // 허용 SKU는 카탈로그의 B2C 구성(quote_only가 아닌 variant)과 정확히 같다.
  assert.deepEqual([...RESTOCK_WAITLIST_SKUS], VARIANTS.filter((v) => v.availability !== 'quote_only').map((v) => v.sku));
  assert.equal(RESTOCK_SKU_NAMES['P000000N'], 'KORUAL BATH TOWEL 1장(케이스 포함)');
  assert.equal(RESTOCK_WAITLIST_SELECT, 'id,sku,contact,contact_type,consent_version,consent_at,status,created_at');
  assert.equal(API_RATE_LIMITS.restock.max, 5);
  assert.equal(API_RATE_LIMITS.restock.windowMs, 10 * 60 * 1000);
  // restock 표면은 견적 문의(b2b)와 같은 한도를 쓴다.
  const limiter = createApiRateLimiter({ env: {}, surface: 'restock', log: { error() {} } });
  assert.equal(limiter.mode, 'memory');
  assert.equal(limiter.limit, API_RATE_LIMITS.restock.max);
});

/* ---- 정규화 ---------------------------------------------------------------- */

test('email is lowercased and validated; phone is digits only and must be a KR mobile', () => {
  assert.equal(normalizeEmail('  Buyer@Example.COM '), 'buyer@example.com');
  assert.equal(normalizeEmail('a.b+tag@sub.example.co.kr'), 'a.b+tag@sub.example.co.kr');
  for (const bad of ['', '   ', 'no-at-sign', '@example.com', 'user@', 'user@@example.com', 'user@example', 'us er@example.com', 'a@b c.com', 'x'.repeat(65) + '@example.com', '<script>@example.com']) {
    assert.equal(normalizeEmail(bad), '', JSON.stringify(bad));
  }
  assert.equal(normalizeEmail(null), '');
  assert.equal(normalizeEmail(undefined), '');

  assert.equal(normalizePhone('010-1234-5678'), '01012345678');
  assert.equal(normalizePhone('010 1234 5678'), '01012345678');
  assert.equal(normalizePhone('011-123-4567'), '0111234567');
  assert.equal(normalizePhone('019-1234-5678'), '01912345678');
  assert.equal(normalizePhone('+82 10 1234 5678'), '', 'a country-code prefix is refused, not guessed');
  for (const bad of ['', '123', '02-123-4567', '010123456789', '010-1234-56', 'phone', '010-ABCD-EFGH']) {
    assert.equal(normalizePhone(bad), '', JSON.stringify(bad));
  }
  // `+82` is not a 01x mobile pattern — refused rather than guessed.
  assert.equal(normalizePhone('821012345678'), '');
  assert.equal(normalizePhone(null), '');

  assert.equal(detectContactType('a@b.co'), 'email');
  assert.equal(detectContactType('010-1234-5678'), 'phone');
  assert.equal(detectContactType(''), '');
  assert.equal(detectContactType(null), '');
});

/* ---- 검증 ------------------------------------------------------------------ */

test('validateRestockWaitlist: allowed SKUs only, email/phone alias fields, consent required', () => {
  const email = validateRestockWaitlist(VALID_EMAIL);
  assert.equal(email.error, undefined);
  assert.deepEqual(email.value, { sku: 'P000000N-2', contact: 'buyer@example.com', contactType: 'email', consentVersion: '2026-12-27' });

  const phone = validateRestockWaitlist(VALID_PHONE);
  assert.equal(phone.error, undefined);
  assert.deepEqual(phone.value, { sku: 'P000000N', contact: '01012345678', contactType: 'phone', consentVersion: '2026-12-27' });

  // `contact` + declared `contact_type`, and auto-detect without a declared type.
  assert.equal(validateRestockWaitlist({ sku: 'P000000N-4', contact: '01098765432', contact_type: 'phone', consent: true }).value.contactType, 'phone');
  assert.equal(validateRestockWaitlist({ sku: 'P000000N-4', contact: 'Buyer@Example.com', contact_type: 'email', consent: true }).value.contact, 'buyer@example.com');
  assert.equal(validateRestockWaitlist({ sku: 'P000000N-4', contact: 'Buyer@Example.com', consent: true }).value.contactType, 'email');
  assert.equal(validateRestockWaitlist({ sku: 'P000000N-4', contact: '01098765432', consent: true }).value.contactType, 'phone');

  // A future text version is kept as sent; a malformed or missing one falls back to this version.
  assert.equal(validateRestockWaitlist({ ...VALID_PHONE, consent_version: '2027-01-01' }).value.consentVersion, '2027-01-01');
  assert.equal(validateRestockWaitlist({ ...VALID_PHONE, consent_version: 'v2' }).value.consentVersion, CONSENT_VERSION);
  assert.equal(validateRestockWaitlist({ ...VALID_PHONE, consent_version: '2026-12-27\n' }).value.consentVersion, '2026-12-27');

  const cases = [
    [null, 'INVALID_SKU'],
    [[], 'INVALID_SKU'],
    [{}, 'INVALID_SKU'],
    [{ ...VALID_EMAIL, sku: 'P000000N-B2B10' }, 'INVALID_SKU'],
    [{ ...VALID_EMAIL, sku: 'p000000n' }, 'INVALID_SKU'],
    [{ sku: 'P000000N', consent: true }, 'INVALID_CONTACT'],
    [{ sku: 'P000000N', contact: '   ', consent: true }, 'INVALID_CONTACT'],
    [{ sku: 'P000000N', email: 'a@b.co', phone: '01012345678', consent: true }, 'INVALID_CONTACT'],
    [{ sku: 'P000000N', contact: '01012345678', contact_type: 'fax', consent: true }, 'INVALID_CONTACT_TYPE'],
    [{ sku: 'P000000N', email: 'not-an-email', consent: true }, 'INVALID_EMAIL'],
    [{ sku: 'P000000N', contact: 'not-an-email@x', consent: true }, 'INVALID_EMAIL'],
    [{ sku: 'P000000N', phone: '12345', consent: true }, 'INVALID_PHONE'],
    [{ sku: 'P000000N', contact: '02-123-4567', contact_type: 'phone', consent: true }, 'INVALID_PHONE'],
    [{ ...VALID_EMAIL, consent: false }, 'CONSENT_REQUIRED'],
    [{ ...VALID_PHONE, consent: 'true' }, 'CONSENT_REQUIRED'],
    [{ ...VALID_EMAIL, consent: undefined }, 'CONSENT_REQUIRED']
  ];
  for (const [body, code] of cases) {
    assert.equal(validateRestockWaitlist(body).error, code, JSON.stringify(body));
  }
  const accepted = validateRestockWaitlist({ sku: 'nope' }).accepted;
  assert.deepEqual(accepted, ['P000000N', 'P000000N-2', 'P000000N-4']);
});

/* ---- 레코드·공개 응답 ------------------------------------------------------ */

test('buildRestockWaitlist stores normalized contact and consent stamp; the public answer echoes nothing personal', () => {
  const value = validateRestockWaitlist(VALID_EMAIL).value;
  const built = buildRestockWaitlist(value, { now: NOW });
  assert.deepEqual(built.record, {
    sku: 'P000000N-2',
    contact: 'buyer@example.com',
    contact_type: 'email',
    consent_version: '2026-12-27',
    consent_at: NOW.toISOString(),
    status: 'waiting',
    created_at: NOW.toISOString()
  });
  assert.equal(built.answer.ok, true);
  assert.equal(built.answer.status, 'waiting');
  assert.equal(built.answer.sku, 'P000000N-2');
  assert.match(built.answer.message, /재입고/);
  assert.deepEqual(built.answer.consent, { purpose: CONSENT_PURPOSE, version: CONSENT_VERSION, retention_days: RETENTION_DAYS });
  const text = JSON.stringify(built.answer);
  assert.equal(text.includes('buyer@example.com'), false);
  assert.equal(text.includes('@'), false);

  // No `now` option still stamps an ISO instant.
  const unstamped = buildRestockWaitlist(value);
  assert.match(unstamped.record.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.deepEqual(publicRestockAnswer(value), built.answer);
});

/* ---- 마스킹 ---------------------------------------------------------------- */

test('maskEmail and maskPhone hide the middle of every contact', () => {
  assert.equal(maskEmail('buyer@example.com'), 'bu***@example.com');
  assert.equal(maskEmail('A@B.CO'), 'a***@b.co');
  assert.equal(maskEmail('ab@x.kr'), 'a***@x.kr');
  assert.equal(maskEmail(''), '');
  assert.equal(maskEmail(null), '');
  assert.equal(maskEmail('no-at'), '***');
  assert.equal(maskEmail('user@'), '***');

  assert.equal(maskPhone('01012345678'), '010-****-5678');
  assert.equal(maskPhone('010-1234-5678'), '010-****-5678');
  assert.equal(maskPhone('1234567'), '12***');
  assert.equal(maskPhone('12'), '***');
  assert.equal(maskPhone(''), '');
  assert.equal(maskPhone(null), '');
});

/* ---- 저장소 ---------------------------------------------------------------- */

test('waitlist store: configured env, POST with the service key, duplicate 409 and failure codes', async () => {
  const calls = [];
  const store = createRestockWaitlistStore({
    env: ENV,
    fetchImpl: async (url, init) => { calls.push({ url, init }); return response(201); }
  });
  assert.equal(store.configured, true);
  assert.equal(store.endpoint, 'https://example.supabase.co/rest/v1/' + RESTOCK_WAITLIST_TABLE);
  const record = buildRestockWaitlist(validateRestockWaitlist(VALID_PHONE).value, { now: NOW }).record;
  assert.deepEqual(await store.insert(record), { ok: true, duplicate: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.apikey, 'test-service-key');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-service-key');
  assert.equal(calls[0].init.headers.Prefer, 'return=minimal');
  assert.equal(calls[0].init.redirect, 'error');
  assert.ok(calls[0].init.signal, 'timeout signal is attached');
  assert.deepEqual(JSON.parse(calls[0].init.body), record);

  const duplicate = createRestockWaitlistStore({ env: ENV, fetchImpl: async () => response(409) });
  assert.deepEqual(await duplicate.insert(record), { ok: true, duplicate: true });

  const rejected = createRestockWaitlistStore({ env: ENV, fetchImpl: async () => response(400) });
  assert.deepEqual(await rejected.insert(record), { ok: false, code: 'WAITLIST_STORE_REJECTED' });

  const broken = createRestockWaitlistStore({ env: ENV, fetchImpl: async () => response(500) });
  assert.deepEqual(await broken.insert(record), { ok: false, code: 'WAITLIST_STORE_UNAVAILABLE' });

  const noResponse = createRestockWaitlistStore({ env: ENV, fetchImpl: async () => null });
  assert.deepEqual(await noResponse.insert(record), { ok: false, code: 'WAITLIST_STORE_UNAVAILABLE' });

  const network = createRestockWaitlistStore({ env: ENV, fetchImpl: async () => { throw new Error('boom'); } });
  assert.deepEqual(await network.insert(record), { ok: false, code: 'WAITLIST_STORE_UNAVAILABLE' });

  const timeout = createRestockWaitlistStore({
    env: ENV, timeoutMs: 30,
    fetchImpl: async () => { const error = new Error('timed out'); error.name = 'TimeoutError'; throw error; }
  });
  assert.deepEqual(await timeout.insert(record), { ok: false, code: 'WAITLIST_STORE_TIMEOUT' });
  const aborted = createRestockWaitlistStore({
    env: ENV,
    fetchImpl: async () => { const error = new Error('aborted'); error.name = 'AbortError'; throw error; }
  });
  assert.deepEqual(await aborted.insert(record), { ok: false, code: 'WAITLIST_STORE_TIMEOUT' });

  // Alternate env names are accepted; missing/bad env means unconfigured and no network call.
  const alt = createRestockWaitlistStore({
    env: { NEXT_PUBLIC_SUPABASE_URL: 'https://alt.supabase.co/', SUPABASE_SERVICE_KEY: 'alt-key' },
    fetchImpl: async () => response(201)
  });
  assert.equal(alt.configured, true);
  assert.equal(alt.endpoint, 'https://alt.supabase.co/rest/v1/' + RESTOCK_WAITLIST_TABLE);
  for (const env of [{}, { SUPABASE_URL: 'http://example.supabase.co', SUPABASE_SECRET_KEY: 'k' }, { SUPABASE_URL: 'not a url', SUPABASE_SECRET_KEY: 'k' }]) {
    const off = createRestockWaitlistStore({ env, fetchImpl: async () => { throw new Error('must not fetch'); } });
    assert.equal(off.configured, false);
    assert.equal(off.endpoint, null);
    assert.deepEqual(await off.insert(record), { ok: false, code: 'WAITLIST_STORE_NOT_CONFIGURED' });
  }
});

/* ---- 운영자 조회 reader ---------------------------------------------------- */

test('waitlist reader: newest 200 rows with the service key, and every failure becomes a reason code', async () => {
  const calls = [];
  const reader = createRestockWaitlistReader({
    env: ENV,
    fetchImpl: async (url, init) => { calls.push({ url, init }); return response(200, []); }
  });
  assert.equal(reader.configured, true);
  const url = new URL(reader.endpoint);
  assert.equal(url.origin + url.pathname, 'https://example.supabase.co/rest/v1/' + RESTOCK_WAITLIST_TABLE);
  assert.equal(url.searchParams.get('select'), RESTOCK_WAITLIST_SELECT);
  assert.equal(url.searchParams.get('order'), 'created_at.desc,id.desc');
  assert.equal(url.searchParams.get('limit'), '200');
  assert.deepEqual(await reader.read(), { ok: true, rows: [] });
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.apikey, 'test-service-key');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-service-key');
  assert.equal(calls[0].init.redirect, 'error');
  assert.ok(calls[0].init.signal);

  const alt = createRestockWaitlistReader({ env: { NEXT_PUBLIC_SUPABASE_URL: 'https://alt.supabase.co', SUPABASE_SERVICE_KEY: 'k' } });
  assert.equal(alt.configured, true);
  for (const env of [{}, { SUPABASE_URL: 'http://x.supabase.co', SUPABASE_SECRET_KEY: 'k' }, { SUPABASE_URL: '::bad::', SUPABASE_SECRET_KEY: 'k' }]) {
    const off = createRestockWaitlistReader({ env });
    assert.equal(off.configured, false);
    assert.equal(off.endpoint, null);
    assert.deepEqual(await off.read(), { ok: false, code: 'RESTOCK_WAITLIST_NOT_CONFIGURED', rows: [] });
  }

  const timeout = createRestockWaitlistReader({
    env: ENV, timeoutMs: 30,
    fetchImpl: async () => { const error = new Error('t'); error.name = 'TimeoutError'; throw error; }
  });
  assert.deepEqual(await timeout.read(), { ok: false, code: 'RESTOCK_WAITLIST_TIMEOUT', rows: [] });

  const aborted = createRestockWaitlistReader({
    env: ENV,
    fetchImpl: async () => { const error = new Error('a'); error.name = 'AbortError'; throw error; }
  });
  assert.deepEqual(await aborted.read(), { ok: false, code: 'RESTOCK_WAITLIST_TIMEOUT', rows: [] });

  const network = createRestockWaitlistReader({ env: ENV, fetchImpl: async () => { throw new Error('down'); } });
  assert.deepEqual(await network.read(), { ok: false, code: 'RESTOCK_WAITLIST_UNAVAILABLE', rows: [] });

  const missingTable = createRestockWaitlistReader({
    env: ENV,
    fetchImpl: async () => response(404, { code: 'PGRST205', message: "Could not find the table 'public.restock_waitlist' in the schema cache" })
  });
  assert.deepEqual(await missingTable.read(), { ok: false, code: 'RESTOCK_WAITLIST_TABLE_MISSING', status: 404, rows: [] });

  const schemaCache = createRestockWaitlistReader({
    env: ENV, fetchImpl: async () => response(400, { message: 'relation does not exist in schema cache' })
  });
  assert.deepEqual(await schemaCache.read(), { ok: false, code: 'RESTOCK_WAITLIST_TABLE_MISSING', status: 400, rows: [] });

  const notFound = createRestockWaitlistReader({ env: ENV, fetchImpl: async () => response(404) });
  assert.deepEqual(await notFound.read(), { ok: false, code: 'RESTOCK_WAITLIST_TABLE_MISSING', status: 404, rows: [] });

  const serverError = createRestockWaitlistReader({ env: ENV, fetchImpl: async () => response(500, { message: 'boom' }) });
  assert.deepEqual(await serverError.read(), { ok: false, code: 'RESTOCK_WAITLIST_UNAVAILABLE', status: 500, rows: [] });

  const unreadableBody = createRestockWaitlistReader({ env: ENV, fetchImpl: async () => response(503, new Error('not json')) });
  assert.deepEqual(await unreadableBody.read(), { ok: false, code: 'RESTOCK_WAITLIST_UNAVAILABLE', status: 503, rows: [] });

  const noResponse = createRestockWaitlistReader({ env: ENV, fetchImpl: async () => null });
  assert.deepEqual(await noResponse.read(), { ok: false, code: 'RESTOCK_WAITLIST_UNAVAILABLE', status: null, rows: [] });

  const badJson = createRestockWaitlistReader({ env: ENV, fetchImpl: async () => response(200, new Error('bad json')) });
  assert.deepEqual(await badJson.read(), { ok: false, code: 'RESTOCK_WAITLIST_INVALID', rows: [] });

  const notArray = createRestockWaitlistReader({ env: ENV, fetchImpl: async () => response(200, { rows: [] }) });
  assert.deepEqual(await notArray.read(), { ok: false, code: 'RESTOCK_WAITLIST_INVALID', rows: [] });
});

/* ---- 행 정규화 ------------------------------------------------------------- */

const ROW_EMAIL = {
  id: 12, sku: 'P000000N-2', contact: 'buyer@example.com', contact_type: 'email',
  consent_version: '2026-12-27', consent_at: '2026-12-27T04:50:00+00:00', status: 'waiting',
  created_at: '2026-12-27T04:55:00+00:00'
};
const ROW_PHONE = {
  id: '13', sku: 'P000000N', contact: '01012345678', contact_type: 'phone',
  consent_version: '2026-12-27', consent_at: '2026-12-26T10:00:00+00:00', status: 'notified',
  created_at: '2026-12-26T09:59:00+00:00'
};

test('normalizeRestockRows masks contacts, drops unknown rows and never passes the raw contact through', () => {
  assert.deepEqual(normalizeRestockRows(null), []);
  assert.deepEqual(normalizeRestockRows('nope'), []);

  const rows = normalizeRestockRows([
    ROW_EMAIL, ROW_PHONE,
    null, [], 'text',
    { ...ROW_EMAIL, sku: 'P000000N-B2B10' },
    { ...ROW_EMAIL, contact_type: 'fax' },
    { ...ROW_EMAIL, contact: '' },
    { ...ROW_EMAIL, status: 'pending' },
    { ...ROW_EMAIL, created_at: 'not a date' },
    { ...ROW_EMAIL, id: 'abc', consent_version: '', consent_at: 'bad' }
  ]);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], {
    id: 12, sku: 'P000000N-2', name: 'KORUAL BATH TOWEL 2장 세트', contact: 'bu***@example.com',
    contact_type: 'email', status: 'waiting', consent_version: '2026-12-27',
    consent_at: '2026-12-27T04:50:00.000Z', created_at: '2026-12-27T04:55:00.000Z'
  });
  assert.equal(rows[1].contact, '010-****-5678');
  assert.equal(rows[1].id, 13);
  assert.equal(rows[2].id, null);
  assert.equal(rows[2].consent_version, null);
  assert.equal(rows[2].consent_at, null);
  const text = JSON.stringify(rows);
  assert.equal(text.includes('buyer@example.com'), false);
  assert.equal(text.includes('01012345678'), false);

  // The reader stops at the documented cap even if the DB returned more.
  const many = Array.from({ length: 205 }, (_, index) => ({ ...ROW_EMAIL, id: index + 1 }));
  assert.equal(normalizeRestockRows(many).length, RESTOCK_WAITLIST_LIMIT);
});

/* ---- 운영자 조회 view ------------------------------------------------------ */

test('loadRestockWaitlistView: counts per SKU and status, 20 recent items, truncated flag, fail-safe states', async () => {
  const rows = [ROW_EMAIL, { ...ROW_EMAIL, id: 14, sku: 'P000000N', status: 'cancelled' }, ROW_PHONE];
  const view = await loadRestockWaitlistView({
    env: ENV, now: () => NOW_MS,
    fetchImpl: async () => response(200, rows)
  });
  assert.equal(view.ok, true);
  assert.equal(view.available, true);
  assert.equal(view.source, RESTOCK_WAITLIST_TABLE);
  assert.equal(view.reason, null);
  assert.equal(view.checked_at, NOW.toISOString());
  assert.equal(view.truncated, false);
  assert.deepEqual(view.count, { waiting: 1, notified: 1, cancelled: 1, total: 3 });
  assert.deepEqual(view.skus, [
    { sku: 'P000000N', name: 'KORUAL BATH TOWEL 1장(케이스 포함)', waiting: 0 },
    { sku: 'P000000N-2', name: 'KORUAL BATH TOWEL 2장 세트', waiting: 1 },
    { sku: 'P000000N-4', name: 'KORUAL BATH TOWEL 4장 세트', waiting: 0 }
  ]);
  assert.equal(view.items.length, 3);
  assert.equal(JSON.stringify(view).includes('buyer@example.com'), false);

  // Empty table: available, but the reason says there is nothing yet.
  const empty = await loadRestockWaitlistView({ env: ENV, fetchImpl: async () => response(200, []) });
  assert.equal(empty.available, true);
  assert.equal(empty.reason, 'RESTOCK_WAITLIST_EMPTY');
  assert.deepEqual(empty.count, { waiting: 0, notified: 0, cancelled: 0, total: 0 });
  assert.deepEqual(empty.items, []);
  assert.match(empty.checked_at, /^\d{4}-\d{2}-\d{2}T/);

  // 20 recent items in the answer, 200 rows make `truncated` true.
  const many = Array.from({ length: 200 }, (_, index) => ({ ...ROW_EMAIL, id: index + 1, created_at: new Date(NOW_MS - index * 1000).toISOString() }));
  const big = await loadRestockWaitlistView({ env: ENV, fetchImpl: async () => response(200, many) });
  assert.equal(big.items.length, RESTOCK_WAITLIST_RECENT);
  assert.equal(big.count.waiting, 200);
  assert.equal(big.truncated, true);

  // Missing env, table missing (PGRST205), timeout, network error: available:false with the code.
  const notConfigured = await loadRestockWaitlistView({ env: {}, now: () => NOW_MS });
  assert.equal(notConfigured.ok, true);
  assert.equal(notConfigured.available, false);
  assert.equal(notConfigured.reason, 'RESTOCK_WAITLIST_NOT_CONFIGURED');
  assert.deepEqual(notConfigured.items, []);
  assert.deepEqual(notConfigured.skus, []);

  const missing = await loadRestockWaitlistView({
    env: ENV, now: () => NOW_MS,
    fetchImpl: async () => response(404, { code: 'PGRST205', message: 'schema cache' })
  });
  assert.equal(missing.available, false);
  assert.equal(missing.reason, 'RESTOCK_WAITLIST_TABLE_MISSING');

  const timedOut = await loadRestockWaitlistView({
    env: ENV, now: () => NOW_MS, timeoutMs: 25,
    fetchImpl: async () => { const error = new Error('t'); error.name = 'TimeoutError'; throw error; }
  });
  assert.equal(timedOut.available, false);
  assert.equal(timedOut.reason, 'RESTOCK_WAITLIST_TIMEOUT');

  const unknownCode = await loadRestockWaitlistView({
    env: ENV, fetchImpl: async () => ({ ok: false, status: 500, json: async () => null })
  });
  assert.equal(unknownCode.available, false);
  assert.equal(unknownCode.reason, 'RESTOCK_WAITLIST_UNAVAILABLE');

  // A reader constructor that throws still answers the empty state.
  const exploding = {};
  Object.defineProperty(exploding, 'env', { get() { return ENV; } });
  Object.defineProperty(exploding, 'fetchImpl', { get() { throw new Error('no fetch'); } });
  const thrown = await loadRestockWaitlistView(exploding);
  assert.equal(thrown.available, false);
  assert.equal(thrown.reason, 'RESTOCK_WAITLIST_UNAVAILABLE');

  const fallback = emptyRestockWaitlistView();
  assert.equal(fallback.reason, 'RESTOCK_WAITLIST_NOT_CONFIGURED');
  assert.equal(fallback.available, false);
  const given = emptyRestockWaitlistView('RESTOCK_WAITLIST_TABLE_MISSING', NOW_MS);
  assert.equal(given.reason, 'RESTOCK_WAITLIST_TABLE_MISSING');
  assert.equal(given.checked_at, NOW.toISOString());
});

/* ---- 공개 API: POST /api/restock-waitlist ---------------------------------- */

function fakeStore(outcome) {
  const inserts = [];
  const result = outcome || { ok: true, duplicate: false };
  return {
    configured: true,
    inserts,
    async insert(record) {
      inserts.push(record);
      return typeof result === 'function' ? result(record) : result;
    }
  };
}

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

async function call(handler, request) {
  const res = fakeRes();
  await handler.handle(request, res);
  return res;
}

const ON_ENV = { KORUAL_RESTOCK_WAITLIST_ENABLED: 'true' };

test('the public endpoint stays off unless the flag is exactly true', async () => {
  for (const value of ['', 'false', 'truex', 'TRUE', 'yes']) {
    const handler = createRestockWaitlistHandler({ env: { KORUAL_RESTOCK_WAITLIST_ENABLED: value }, store: fakeStore(), now: () => NOW });
    const res = await call(handler, { method: 'POST', headers: {}, body: VALID_EMAIL });
    assert.equal(res.statusCode, 503, JSON.stringify(value));
    assert.equal(res.body.error, 'FEATURE_DISABLED');
  }
  // The default export reads the live env, so this assertion holds only while the
  // flag is unset (as in CI). The Vercel production build runs with the flag set
  // to 'true' to turn the waitlist on (#110) and failed here, so clear it for
  // this assertion only, the way operator-router-edges.test.js does for
  // KORUAL_OPERATOR_BFF_ENABLED.
  const saved = process.env.KORUAL_RESTOCK_WAITLIST_ENABLED;
  delete process.env.KORUAL_RESTOCK_WAITLIST_ENABLED;
  try {
    const { default: defaultHandler } = await import('../api/restock-waitlist.js');
    const res = fakeRes();
    await defaultHandler({ method: 'POST', headers: {}, body: VALID_EMAIL }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error, 'FEATURE_DISABLED');
  } finally {
    if (saved === undefined) delete process.env.KORUAL_RESTOCK_WAITLIST_ENABLED;
    else process.env.KORUAL_RESTOCK_WAITLIST_ENABLED = saved;
  }
});

test('the endpoint refuses anything but POST, a missing store, a wrong content type and a flooded IP', async () => {
  const notPost = createRestockWaitlistHandler({ env: ON_ENV, store: fakeStore(), now: () => NOW });
  const get = await call(notPost, { method: 'GET', headers: {}, body: undefined });
  assert.equal(get.statusCode, 405);
  assert.equal(get.headers.Allow, 'POST');
  assert.equal(get.body.error, 'METHOD_NOT_ALLOWED');

  const noStore = createRestockWaitlistHandler({
    env: ON_ENV, store: { configured: false, insert: async () => ({ ok: true }) }, now: () => NOW
  });
  const closed = await call(noStore, { method: 'POST', headers: {}, body: VALID_EMAIL });
  assert.equal(closed.statusCode, 503);
  assert.equal(closed.body.error, 'WAITLIST_STORE_NOT_CONFIGURED');

  const media = createRestockWaitlistHandler({ env: ON_ENV, store: fakeStore(), now: () => NOW });
  const plain = await call(media, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: VALID_EMAIL });
  assert.equal(plain.statusCode, 415);
  assert.equal(plain.body.error, 'UNSUPPORTED_MEDIA_TYPE');

  const limited = createRestockWaitlistHandler({ env: ON_ENV, store: fakeStore(), now: () => NOW, limit: 2, windowMs: 600000 });
  const request = { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.5' }, body: VALID_EMAIL };
  assert.equal((await call(limited, request)).statusCode, 201);
  assert.equal((await call(limited, request)).statusCode, 201);
  const third = await call(limited, request);
  assert.equal(third.statusCode, 429);
  assert.equal(third.body.error, 'RATE_LIMITED');
  assert.equal(third.headers['Retry-After'], String(third.body.retry_after));
  // A different caller is unaffected.
  assert.equal((await call(limited, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.6' }, body: VALID_EMAIL })).statusCode, 201);
});

test('body errors and validation failures answer 400/413/422 with the offending field named', async () => {
  const handler = createRestockWaitlistHandler({ env: ON_ENV, store: fakeStore(), now: () => NOW, limit: 100, windowMs: 600000 });
  const header = { 'content-type': 'application/json' };

  const invalidJson = await call(handler, { method: 'POST', headers: header, body: '{not json' });
  assert.equal(invalidJson.statusCode, 400);
  assert.equal(invalidJson.body.error, 'INVALID_JSON');

  const notObject = await call(handler, { method: 'POST', headers: header, body: [1, 2, 3] });
  assert.equal(notObject.statusCode, 400);
  assert.equal(notObject.body.error, 'INVALID_BODY');

  const tooLarge = await call(handler, { method: 'POST', headers: header, body: JSON.stringify({ sku: 'P000000N', email: 'a@b.co', consent: true, memo: 'x'.repeat(9000) }) });
  assert.equal(tooLarge.statusCode, 413);
  assert.equal(tooLarge.body.error, 'BODY_TOO_LARGE');

  const cases = [
    [{ ...VALID_EMAIL, sku: 'P000000N-B2B10' }, 'INVALID_SKU', 'sku'],
    [{ ...VALID_EMAIL, email: 'bad' }, 'INVALID_EMAIL', 'email'],
    [{ sku: 'P000000N', phone: '123', consent: true }, 'INVALID_PHONE', 'phone'],
    [{ sku: 'P000000N', consent: true }, 'INVALID_CONTACT', 'contact'],
    [{ sku: 'P000000N', contact: '01012345678', contact_type: 'fax', consent: true }, 'INVALID_CONTACT_TYPE', 'contact_type'],
    [{ ...VALID_EMAIL, consent: false }, 'CONSENT_REQUIRED', 'consent']
  ];
  for (const [body, code, field] of cases) {
    const res = await call(handler, { method: 'POST', headers: header, body });
    assert.equal(res.statusCode, 422, code);
    assert.equal(res.body.code, 'VALIDATION_FAILED');
    assert.equal(res.body.error, code);
    assert.deepEqual(res.body.fields, [{ field, code }]);
    if (code === 'INVALID_SKU') assert.deepEqual(res.body.accepted, ['P000000N', 'P000000N-2', 'P000000N-4']);
  }
});

test('a stored signup answers 201 with no contact; a duplicate is indistinguishable; failures are 503', async () => {
  const store = fakeStore();
  const handler = createRestockWaitlistHandler({ env: ON_ENV, store, now: () => NOW });
  const res = await call(handler, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.7' }, body: VALID_EMAIL });
  assert.equal(res.statusCode, 201);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(res.body.ok, true);
  assert.equal(res.body.status, 'waiting');
  assert.equal(res.body.sku, 'P000000N-2');
  assert.equal(store.inserts.length, 1);
  assert.equal(store.inserts[0].contact, 'buyer@example.com');
  assert.equal(store.inserts[0].contact_type, 'email');
  assert.equal(store.inserts[0].status, 'waiting');
  assert.equal(store.inserts[0].consent_version, '2026-12-27');
  assert.equal(store.inserts[0].consent_at, NOW.toISOString());
  assert.equal(JSON.stringify(res.body).includes('buyer@example.com'), false);

  // Phone via `phone` field stores digits only.
  const phoneRes = await call(handler, { method: 'POST', headers: { 'content-type': 'application/json' }, body: VALID_PHONE });
  assert.equal(phoneRes.statusCode, 201);
  assert.equal(store.inserts[1].contact, '01012345678');
  assert.equal(store.inserts[1].contact_type, 'phone');
  assert.equal(JSON.stringify(phoneRes.body).includes('01012345678'), false);

  // Duplicate (409 -> ok, duplicate true) returns exactly the same status and body.
  const duplicateStore = fakeStore({ ok: true, duplicate: true });
  const duplicateHandler = createRestockWaitlistHandler({ env: ON_ENV, store: duplicateStore, now: () => NOW });
  const dup = await call(duplicateHandler, { method: 'POST', headers: {}, body: VALID_EMAIL });
  assert.equal(dup.statusCode, 201);
  assert.deepEqual(dup.body, res.body);
  assert.equal(JSON.stringify(dup.body).includes('duplicate'), false);

  // Storage failures never claim success.
  for (const outcome of [
    { ok: false, code: 'WAITLIST_STORE_UNAVAILABLE' },
    { ok: false, code: 'WAITLIST_STORE_TIMEOUT' },
    { ok: false, code: 'WAITLIST_STORE_REJECTED' },
    { ok: false }
  ]) {
    const failing = createRestockWaitlistHandler({ env: ON_ENV, store: fakeStore(outcome), now: () => NOW });
    const failRes = await call(failing, { method: 'POST', headers: {}, body: VALID_EMAIL });
    assert.equal(failRes.statusCode, 503);
    assert.equal(failRes.body.ok, false);
    assert.equal(failRes.body.error, outcome.code || 'WAITLIST_STORE_UNAVAILABLE');
    assert.equal(failRes.body.status, undefined);
  }
});

test('the storefront waitlist consent text stays in step with the server policy', async () => {
  const context = vm.createContext({});
  vm.runInContext(await readFile(new URL('../storefront.js', import.meta.url), 'utf8'), context, { filename: 'storefront.js' });
  const store = context.KorualStorefront;
  assert.equal(store.RESTOCK_ENDPOINT, '/api/restock-waitlist');
  assert.equal(store.RESTOCK_CONSENT.version, CONSENT_VERSION);
  assert.equal(store.RESTOCK_CONSENT.purpose, CONSENT_PURPOSE);
  assert.equal(store.RESTOCK_CONSENT.retention_days, RETENTION_DAYS);
  assert.match(store.RESTOCK_CONSENT_SENTENCE, /재입고 알림/);
  const block = store.restockConsentBlock();
  assert.equal(block.version, CONSENT_VERSION);
  assert.equal(block.lines.length, store.RESTOCK_NOTICE.length);
  assert.equal(block.lines.every((line) => line.label && line.text), true);
});

/* ---- 운영자 라우트: GET /api/operator/restock-waitlist --------------------- */

const ORIGIN = 'https://admin.example';
const USERS = {
  'admin@korual.test': { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true },
  'manager@korual.test': { id: 'u-manager', email: 'manager@korual.test', display_name: '매니저', role: 'MANAGER', active: true },
  'guest@korual.test': { id: 'u-guest', email: 'guest@korual.test', display_name: '게스트', role: 'GUEST', active: true }
};
const PASSWORDS = { 'admin@korual.test': 'admin-pass', 'manager@korual.test': 'manager-pass', 'guest@korual.test': 'guest-pass' };
const allowHit = async () => ({ allowed: true, remaining: 10, retryAfterSeconds: 0, limit: 100, windowMs: 60000 });

async function startApp(options = {}) {
  const db = options.db || createFakeSupabase({ seed: options.seed || {} });
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: ORIGIN };
  const logs = [];
  const log = { error: (...args) => logs.push(args.map(String).join(' ')), warn: (...args) => logs.push(args.map(String).join(' ')), info() {} };
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());
  app.use('/operator/api', createOperatorRouter({
    db: db,
    env: env,
    now: () => NOW_MS,
    limits: { ip: { windowMs: 60000, max: 10_000 }, operator: { windowMs: 60000, max: 1_000 } },
    limiters: { ip: { hit: allowHit }, operator: { hit: allowHit }, session: { hit: allowHit }, account: { hit: allowHit }, sync: { hit: allowHit } },
    authenticate: async ({ username, password }) => {
      const user = USERS[String(username).toLowerCase()];
      if (!user || PASSWORDS[user.email] !== password) return { ok: false, status: 401, code: 'INVALID_CREDENTIALS' };
      return { ok: true, profile: user };
    },
    getProfileById: async (id) => Object.values(USERS).find((user) => user.id === id) || null,
    loadRestockWaitlist: options.loadRestockWaitlist,
    log: log
  }));
  const server = await new Promise((resolve) => { const listener = app.listen(0, () => resolve(listener)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    logs,
    db,
    async request(path, { method = 'GET', cookie, headers: extraHeaders, body } = {}) {
      const headers = Object.assign({ 'x-korual-operator': '1', origin: ORIGIN }, extraHeaders || {});
      if (cookie) headers.cookie = cookie;
      const res = await fetch(base + path, { method: method, headers: headers, body: body });
      const text = await res.text();
      let parsed;
      try { parsed = JSON.parse(text); } catch (error) { parsed = text; }
      return { status: res.status, body: parsed, text: text, allow: res.headers.get('allow') };
    },
    async login(email) {
      const res = await fetch(base + '/operator/api/session', {
        method: 'POST',
        headers: { 'x-korual-operator': '1', origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ username: email, password: PASSWORDS[email] })
      });
      const jar = {};
      for (const header of res.headers.getSetCookie()) {
        const [pair] = header.split(';');
        const [name, value] = pair.split('=');
        jar[name] = value;
      }
      return {
        status: res.status,
        cookie: Object.entries(jar).map(([name, value]) => name + '=' + value).join('; '),
        csrf: jar['korual_csrf_dev'] || ''
      };
    },
    close() { return new Promise((resolve) => server.close(resolve)); }
  };
}

function samplePayload() {
  return {
    ok: true, available: true, source: 'restock_waitlist', reason: null, checked_at: '2026-12-27T05:00:00.000Z',
    truncated: false,
    count: { waiting: 1, notified: 0, cancelled: 0, total: 1 },
    skus: [{ sku: 'P000000N', name: 'KORUAL BATH TOWEL 1장(케이스 포함)', waiting: 1 }],
    items: [{
      id: 12, sku: 'P000000N', name: 'KORUAL BATH TOWEL 1장(케이스 포함)', contact: '010-****-5678',
      contact_type: 'phone', status: 'waiting', consent_version: '2026-12-27',
      consent_at: '2026-12-27T04:50:00.000Z', created_at: '2026-12-27T04:55:00.000Z'
    }]
  };
}

test('GET /operator/api/restock-waitlist: anonymous 401, GUEST 403, ADMIN·MANAGER 200', async (t) => {
  const custom = await startApp({ loadRestockWaitlist: async () => samplePayload() });
  t.after(() => custom.close());

  const anonymous = await custom.request('/operator/api/restock-waitlist');
  assert.equal(anonymous.status, 401);

  const guest = await custom.login('guest@korual.test');
  assert.equal(guest.status, 200);
  const denied = await custom.request('/operator/api/restock-waitlist', { cookie: guest.cookie });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, 'ROLE_FORBIDDEN');
  assert.equal(denied.text.includes('010-****-5678'), false, 'GUEST gets no waitlist rows');

  const admin = await custom.login('admin@korual.test');
  const live = await custom.request('/operator/api/restock-waitlist', { cookie: admin.cookie });
  assert.equal(live.status, 200);
  assert.equal(live.body.ok, true);
  assert.equal(live.body.available, true);
  assert.equal(live.body.count.waiting, 1);
  assert.equal(live.body.items[0].contact, '010-****-5678');

  const manager = await custom.login('manager@korual.test');
  const managerRead = await custom.request('/operator/api/restock-waitlist', { cookie: manager.cookie });
  assert.equal(managerRead.status, 200);
  assert.equal(managerRead.body.items.length, 1);
});

test('GET /operator/api/restock-waitlist: wired to the reader and never leaks the raw contact or service key', async (t) => {
  const custom = await startApp({
    loadRestockWaitlist: () => loadRestockWaitlistView({
      env: ENV, now: () => NOW_MS,
      fetchImpl: async () => response(200, [ROW_EMAIL, ROW_PHONE])
    })
  });
  t.after(() => custom.close());
  const admin = await custom.login('admin@korual.test');
  const res = await custom.request('/operator/api/restock-waitlist', { cookie: admin.cookie });
  assert.equal(res.status, 200);
  assert.equal(res.body.available, true);
  assert.equal(res.body.count.waiting, 1);
  assert.equal(res.body.count.notified, 1);
  assert.equal(res.body.items[0].contact, 'bu***@example.com');
  assert.equal(res.text.includes('buyer@example.com'), false);
  assert.equal(res.text.includes('01012345678'), false);
  assert.equal(res.text.includes('test-service-key'), false);
});

test('GET /operator/api/restock-waitlist: failing loader, failed payload and missing loader all answer available:false', async (t) => {
  const broken = await startApp({ loadRestockWaitlist: async () => { throw new Error('boom'); } });
  t.after(() => broken.close());
  const admin = await broken.login('admin@korual.test');
  const failed = await broken.request('/operator/api/restock-waitlist', { cookie: admin.cookie });
  assert.equal(failed.status, 200);
  assert.equal(failed.body.ok, true);
  assert.equal(failed.body.available, false);
  assert.equal(failed.body.reason, 'RESTOCK_WAITLIST_UNAVAILABLE');
  assert.deepEqual(failed.body.items, []);
  assert.ok(broken.logs.some((line) => /restock waitlist loader failed/.test(line)));

  const badPayload = await startApp({ loadRestockWaitlist: async () => ({ ok: false, reason: 'RESTOCK_WAITLIST_TABLE_MISSING' }) });
  t.after(() => badPayload.close());
  const admin2 = await badPayload.login('admin@korual.test');
  const missing = await badPayload.request('/operator/api/restock-waitlist', { cookie: admin2.cookie });
  assert.equal(missing.body.available, false);
  assert.equal(missing.body.reason, 'RESTOCK_WAITLIST_TABLE_MISSING');

  const noReason = await startApp({ loadRestockWaitlist: async () => ({ ok: false }) });
  t.after(() => noReason.close());
  const admin3 = await noReason.login('admin@korual.test');
  const generic = await noReason.request('/operator/api/restock-waitlist', { cookie: admin3.cookie });
  assert.equal(generic.body.reason, 'RESTOCK_WAITLIST_UNAVAILABLE');

  const none = await startApp({});
  t.after(() => none.close());
  const admin4 = await none.login('admin@korual.test');
  const unconfigured = await none.request('/operator/api/restock-waitlist', { cookie: admin4.cookie });
  assert.equal(unconfigured.body.available, false);
  assert.equal(unconfigured.body.reason, 'RESTOCK_WAITLIST_NOT_CONFIGURED');
});

test('restock-waitlist route is GET-only: POST, PUT, PATCH and DELETE answer 405 METHOD_NOT_ALLOWED', async (t) => {
  let loaderCalls = 0;
  const custom = await startApp({ loadRestockWaitlist: async () => { loaderCalls += 1; return samplePayload(); } });
  t.after(() => custom.close());
  const admin = await custom.login('admin@korual.test');

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = await custom.request('/operator/api/restock-waitlist', {
      method: method,
      cookie: admin.cookie,
      headers: { 'content-type': 'application/json', 'x-korual-csrf': admin.csrf },
      body: method === 'DELETE' ? undefined : '{}'
    });
    assert.equal(res.status, 405, method + ' must be 405');
    assert.equal(res.body.ok, false);
    assert.equal(res.body.error, 'METHOD_NOT_ALLOWED');
    assert.deepEqual(res.body.allow, ['GET']);
    assert.equal(res.allow, 'GET');
  }
  assert.equal(loaderCalls, 0, 'writes never reach the loader');

  const anonymous = await custom.request('/operator/api/restock-waitlist', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  });
  assert.equal(anonymous.status, 401);

  const read = await custom.request('/operator/api/restock-waitlist', { cookie: admin.cookie });
  assert.equal(read.status, 200);
  assert.equal(loaderCalls, 1);
});

test('serverless adapter wires /api/operator/restock-waitlist to loadRestockWaitlistView with the deployment env', async (t) => {
  const profile = { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true };
  const service = {
    configured: true,
    missing: [],
    db: createFakeSupabase({ seed: {} }),
    authenticate: async () => ({ ok: true, profile }),
    getProfileById: async (id) => (id === profile.id ? profile : null)
  };
  // Supabase 환경변수가 없는 배포: 로더가 loadRestockWaitlistView로 이어져 available:false를 낸다(네트워크 없음).
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: ORIGIN };
  const { app } = createOperatorApp({ service: service, env: env });
  const server = await new Promise((resolve) => { const listener = app.listen(0, () => resolve(listener)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(base + '/operator/api/session', {
    method: 'POST',
    headers: { 'x-korual-operator': '1', origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin@korual.test', password: 'admin-pass' })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().map((header) => header.split(';')[0]).join('; ');
  const res = await fetch(base + '/api/operator/restock-waitlist', {
    headers: { 'x-korual-operator': '1', origin: ORIGIN, cookie: cookie }
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.available, false);
  assert.equal(body.source, 'unavailable');
  assert.equal(body.reason, 'RESTOCK_WAITLIST_NOT_CONFIGURED');
  assert.deepEqual(body.items, []);

  const write = await fetch(base + '/api/operator/restock-waitlist', {
    method: 'POST',
    headers: { 'x-korual-operator': '1', origin: ORIGIN, cookie: cookie, 'content-type': 'application/json' },
    body: '{}'
  });
  // CSRF 헤더가 없으면 파이프라인이 먼저 403으로 막는다 — 405는 CSRF를 통과한 쓰기에만.
  assert.equal(write.status, 403);
  assert.equal((await write.json()).error, 'CSRF_INVALID');
});

/* ---- 운영자 상태 변경: PATCH /api/operator/restock-waitlist/:id -------------- */

const ACTION_ROW = {
  id: 12, sku: 'P000000N-2', contact: 'buyer@example.com', contact_type: 'email',
  consent_version: '2026-12-27', consent_at: '2026-12-27T04:50:00.000Z', status: 'waiting',
  created_at: '2026-12-27T04:55:00.000Z'
};
const ACTION_ROW_NOTIFIED = { ...ACTION_ROW, id: 13, contact: '01012345678', contact_type: 'phone', status: 'notified' };
const ACTION_ROW_CANCELLED = { ...ACTION_ROW, id: 14, status: 'cancelled' };

function actionHeaders(login) {
  return { 'content-type': 'application/json', 'x-korual-csrf': login.csrf };
}

function patchWaitlist(app, login, id, body) {
  return app.request('/operator/api/restock-waitlist/' + id, {
    method: 'PATCH', cookie: login.cookie, headers: actionHeaders(login), body: JSON.stringify(body)
  });
}

/** Replaces one query-builder method for `table` on the fake Supabase client. */
function overrideQueryMethod(db, table, method, factory) {
  const originalFrom = db.from.bind(db);
  db.from = function (name) {
    const query = originalFrom(name);
    if (name === table) query[method] = factory;
    return query;
  };
  return db;
}

/** A thenable update()/delete() chain that ends in the given outcome (or throws it). */
function chainEnding(outcome) {
  const chain = {
    eq() { return chain; },
    select() {
      if (outcome instanceof Error) throw outcome;
      return Promise.resolve(outcome);
    }
  };
  return () => chain;
}

test('restock action constants and parseRestockId accept only positive bigserial ids', () => {
  assert.deepEqual([...RESTOCK_ACTION_STATUSES], ['notified', 'cancelled']);
  assert.deepEqual([...RESTOCK_ACTION_FIELDS], ['status']);
  assert.deepEqual(JSON.parse(JSON.stringify(RESTOCK_ALLOWED_TRANSITIONS)), {
    waiting: ['notified', 'cancelled'], notified: ['cancelled'], cancelled: ['cancelled']
  });
  assert.equal(parseRestockId('12'), 12);
  assert.equal(parseRestockId(12), 12);
  assert.equal(parseRestockId(' 7 '), 7);
  assert.equal(parseRestockId('999999999999'), 999999999999);
  for (const bad of ['0', '012', '-1', '1.5', 'abc', '', '12a', '1234567890123', null, undefined, 0, -1, 1.5, NaN]) {
    assert.equal(parseRestockId(bad), null, 'bad id: ' + String(bad));
  }
});

test('parseRestockActionBody takes only { status: notified|cancelled } and refuses everything else by name', () => {
  assert.deepEqual(parseRestockActionBody({ status: 'notified' }), { ok: true, status: 'notified' });
  assert.deepEqual(parseRestockActionBody({ status: ' CANCELLED ' }), { ok: true, status: 'cancelled' });
  for (const bad of [null, undefined, 'text', [], 12]) {
    assert.deepEqual(parseRestockActionBody(bad), { ok: false, code: 'INVALID_BODY' });
  }
  assert.deepEqual(parseRestockActionBody({}), { ok: false, code: 'INVALID_STATUS', accepted: ['notified', 'cancelled'] });
  assert.deepEqual(parseRestockActionBody({ status: 'waiting' }), { ok: false, code: 'INVALID_STATUS', accepted: ['notified', 'cancelled'] });
  assert.deepEqual(parseRestockActionBody({ status: 'done' }), { ok: false, code: 'INVALID_STATUS', accepted: ['notified', 'cancelled'] });
  assert.deepEqual(parseRestockActionBody({ status: 'notified', contact: 'buyer@example.com' }), {
    ok: false, code: 'FIELD_NOT_ALLOWED', fields: ['contact'], allowed: ['status']
  });
  const noisy = parseRestockActionBody({ status: 'cancelled', a: 1, b: 2 });
  assert.equal(noisy.code, 'FIELD_NOT_ALLOWED');
  assert.deepEqual(noisy.fields, ['a', 'b']);
});

test('planRestockTransition: waiting→notified updates, cancel deletes, notified retry is a no-op, cancelled cannot be notified', () => {
  assert.deepEqual(planRestockTransition('waiting', 'notified'), { ok: true, action: 'update', changed: true, status: 'notified' });
  assert.deepEqual(planRestockTransition('waiting', 'cancelled'), { ok: true, action: 'delete', changed: true, status: 'cancelled' });
  assert.deepEqual(planRestockTransition('notified', 'cancelled'), { ok: true, action: 'delete', changed: true, status: 'cancelled' });
  assert.deepEqual(planRestockTransition('notified', 'notified'), { ok: true, action: 'noop', changed: false, status: 'notified' });
  assert.deepEqual(planRestockTransition('cancelled', 'cancelled'), { ok: true, action: 'delete', changed: true, status: 'cancelled' });
  assert.deepEqual(planRestockTransition('cancelled', 'notified'), {
    ok: false, code: 'INVALID_STATUS_TRANSITION', from: 'cancelled', to: 'notified', allowed: ['cancelled']
  });
  assert.deepEqual(planRestockTransition('pending', 'notified'), {
    ok: false, code: 'INVALID_STATUS_TRANSITION', from: 'pending', to: 'notified', allowed: []
  });
  assert.deepEqual(planRestockTransition('pending', 'cancelled'), {
    ok: false, code: 'INVALID_STATUS_TRANSITION', from: 'pending', to: 'cancelled', allowed: []
  });
  assert.deepEqual(planRestockTransition('waiting', 'waiting'), {
    ok: false, code: 'INVALID_STATUS', from: 'waiting', to: 'waiting', accepted: ['notified', 'cancelled']
  });
  // Upper-case DB values are normalised the same way normalizeRestockRows does.
  assert.deepEqual(planRestockTransition('WAITING', 'Notified'), { ok: true, action: 'update', changed: true, status: 'notified' });
});

test('PATCH restock-waitlist: anonymous 401, GUEST 403 (audited), CSRF required', async (t) => {
  const app = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }] } });
  t.after(() => app.close());

  const anonymous = await app.request('/operator/api/restock-waitlist/12', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'notified' })
  });
  assert.equal(anonymous.status, 401);

  const guest = await app.login('guest@korual.test');
  const denied = await patchWaitlist(app, guest, 12, { status: 'notified' });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, 'ROLE_FORBIDDEN');
  assert.equal(app.db.rows('restock_waitlist')[0].status, 'waiting');

  const admin = await app.login('admin@korual.test');
  const noCsrf = await app.request('/operator/api/restock-waitlist/12', {
    method: 'PATCH', cookie: admin.cookie, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'notified' })
  });
  assert.equal(noCsrf.status, 403);
  assert.equal(noCsrf.body.error, 'CSRF_INVALID');
  assert.equal(app.db.rows('restock_waitlist')[0].status, 'waiting');

  const audits = app.db.rows('operator_audit_log');
  assert.equal(audits.length, 1, 'only the GUEST denial reached the audit');
  assert.equal(audits[0].action, 'updateRestockWaitlist');
  assert.equal(audits[0].entity, 'restock_waitlist');
  assert.equal(audits[0].outcome, 'denied');
  assert.equal(audits[0].actor_role, 'GUEST');
  assert.equal(audits[0].status_code, 403);
});

test('PATCH notified: ADMIN marks a waiting row notified, answers the masked row and audits the change', async (t) => {
  const app = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }] } });
  t.after(() => app.close());
  const admin = await app.login('admin@korual.test');
  const res = await patchWaitlist(app, admin, 12, { status: 'notified' });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.id, 12);
  assert.equal(res.body.status, 'notified');
  assert.equal(res.body.action, 'update');
  assert.equal(res.body.changed, true);
  assert.equal(res.body.item.status, 'notified');
  assert.equal(res.body.item.contact, 'bu***@example.com');
  assert.equal(res.text.includes('buyer@example.com'), false, 'raw contact never leaves the route');
  assert.equal(app.db.rows('restock_waitlist')[0].status, 'notified');

  // The same button again: an idempotent retry, not a second change.
  const again = await patchWaitlist(app, admin, 12, { status: 'notified' });
  assert.equal(again.status, 200);
  assert.equal(again.body.changed, false);
  assert.equal(again.body.action, 'noop');
  assert.equal(again.body.item.contact, 'bu***@example.com');

  const audits = app.db.rows('operator_audit_log');
  assert.equal(audits.length, 2);
  assert.equal(audits[0].outcome, 'allowed');
  assert.equal(audits[0].status_code, 200);
  assert.equal(audits[0].record_id, '12');
  assert.equal(audits[0].actor_role, 'ADMIN');
  assert.deepEqual(audits[0].changed_keys, ['status']);
  assert.deepEqual(audits[1].changed_keys, []);
  assert.equal(JSON.stringify(audits).includes('buyer@example.com'), false);
});

test('PATCH cancelled: MANAGER cancels — the row is deleted immediately and the response carries no contact', async (t) => {
  const app = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }, { ...ACTION_ROW_NOTIFIED }] } });
  t.after(() => app.close());
  const manager = await app.login('manager@korual.test');

  const res = await patchWaitlist(app, manager, 12, { status: 'cancelled' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, id: 12, status: 'cancelled', action: 'delete', changed: true, deleted: true });
  assert.equal(res.text.includes('buyer@example.com'), false);
  assert.deepEqual(app.db.rows('restock_waitlist').map((row) => row.id), [13]);

  // notified → cancelled also deletes right away (privacy notice: cancelled = erased now).
  const second = await patchWaitlist(app, manager, 13, { status: 'cancelled' });
  assert.equal(second.status, 200);
  assert.equal(second.body.deleted, true);
  assert.equal(second.text.includes('01012345678'), false);
  assert.equal(app.db.rows('restock_waitlist').length, 0);

  const audits = app.db.rows('operator_audit_log');
  assert.equal(audits.length, 2);
  assert.equal(audits[0].action, 'updateRestockWaitlist');
  assert.equal(audits[0].outcome, 'allowed');
  assert.equal(audits[0].status_code, 200);
  assert.deepEqual(audits[0].changed_keys, ['deleted']);
  assert.equal(audits[0].actor_role, 'MANAGER');
  assert.equal(JSON.stringify(audits).includes('buyer@example.com'), false);
  assert.equal(JSON.stringify(audits).includes('01012345678'), false);
});

test('PATCH validates id, body and transition; unknown ids are 404, refused transitions 409, all audited as invalid', async (t) => {
  const app = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }, { ...ACTION_ROW_CANCELLED }] } });
  t.after(() => app.close());
  const admin = await app.login('admin@korual.test');

  for (const badId of ['abc', '0', '-3', '1.5']) {
    const res = await patchWaitlist(app, admin, badId, { status: 'notified' });
    assert.equal(res.status, 400, 'bad id ' + badId);
    assert.equal(res.body.error, 'INVALID_ID');
  }

  const missing = await patchWaitlist(app, admin, 999, { status: 'notified' });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'RESTOCK_WAITLIST_NOT_FOUND');

  const waiting = await patchWaitlist(app, admin, 12, { status: 'waiting' });
  assert.equal(waiting.status, 400);
  assert.equal(waiting.body.error, 'INVALID_STATUS');
  assert.deepEqual(waiting.body.accepted, ['notified', 'cancelled']);

  const extraField = await patchWaitlist(app, admin, 12, { status: 'notified', contact: 'x@y.co' });
  assert.equal(extraField.status, 400);
  assert.equal(extraField.body.error, 'FIELD_NOT_ALLOWED');
  assert.deepEqual(extraField.body.fields, ['contact']);
  assert.deepEqual(extraField.body.allowed, ['status']);

  const arrayBody = await app.request('/operator/api/restock-waitlist/12', {
    method: 'PATCH', cookie: admin.cookie, headers: actionHeaders(admin), body: '[]'
  });
  assert.equal(arrayBody.status, 400);
  assert.equal(arrayBody.body.error, 'INVALID_BODY');

  const refused = await patchWaitlist(app, admin, 14, { status: 'notified' });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, 'INVALID_STATUS_TRANSITION');
  assert.equal(refused.body.from, 'cancelled');
  assert.equal(refused.body.to, 'notified');
  assert.deepEqual(refused.body.allowed, ['cancelled']);

  // Nothing was changed by any refused request.
  assert.deepEqual(app.db.rows('restock_waitlist').map((row) => [row.id, row.status]), [[12, 'waiting'], [14, 'cancelled']]);
  const audits = app.db.rows('operator_audit_log');
  assert.equal(audits.length, 9); // 4 bad ids + 404 + 400 status + 400 field + 400 body + 409
  assert.equal(audits.every((row) => row.outcome === 'invalid'), true);
  assert.equal(audits[0].record_id, null, 'an unparsable id is not written as a record id');
  assert.equal(audits[1].record_id, null);

  // A leftover 'cancelled' row is cleaned up by cancelling it (deleted, not left behind).
  const cleanup = await patchWaitlist(app, admin, 14, { status: 'cancelled' });
  assert.equal(cleanup.status, 200);
  assert.equal(cleanup.body.deleted, true);
  assert.deepEqual(app.db.rows('restock_waitlist').map((row) => row.id), [12]);
});

test('PATCH fails closed: a delete without an audit row does not run', async (t) => {
  const app = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }] } });
  t.after(() => app.close());
  const originalFrom = app.db.from.bind(app.db);
  app.db.from = function (name) {
    if (name === 'operator_audit_log') throw new Error('audit down');
    return originalFrom(name);
  };
  const admin = await app.login('admin@korual.test');
  const res = await patchWaitlist(app, admin, 12, { status: 'cancelled' });
  assert.equal(res.status, 503);
  assert.equal(res.body.error, 'AUDIT_UNAVAILABLE');
  assert.equal(app.db.rows('restock_waitlist').length, 1, 'no audit row means no deletion');
  assert.equal(app.db.rows('restock_waitlist')[0].status, 'waiting');
});

test('PATCH answers 503 RESTOCK_WAITLIST_UNAVAILABLE when the row cannot be read', async (t) => {
  const thrown = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }] } });
  t.after(() => thrown.close());
  const admin1 = await thrown.login('admin@korual.test');
  overrideQueryMethod(thrown.db, 'restock_waitlist', 'select', () => { throw new Error('connection lost'); });
  const readFailed = await patchWaitlist(thrown, admin1, 12, { status: 'notified' });
  assert.equal(readFailed.status, 503);
  assert.equal(readFailed.body.error, 'RESTOCK_WAITLIST_UNAVAILABLE');
  assert.ok(thrown.logs.some((line) => /restock waitlist action read failed: connection lost/.test(line)));

  const errored = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }] } });
  t.after(() => errored.close());
  const admin2 = await errored.login('admin@korual.test');
  overrideQueryMethod(errored.db, 'restock_waitlist', 'maybeSingle', () => ({ data: null, error: { message: 'read down' } }));
  const readError = await patchWaitlist(errored, admin2, 12, { status: 'notified' });
  assert.equal(readError.status, 503);
  assert.equal(readError.body.error, 'RESTOCK_WAITLIST_UNAVAILABLE');
  assert.ok(errored.logs.some((line) => /restock waitlist action read failed: read down/.test(line)));
});

test('PATCH answers 503 when the delete or update fails, and never claims an unconfirmed write', async (t) => {
  // delete → error object
  const delError = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }] } });
  t.after(() => delError.close());
  const admin1 = await delError.login('admin@korual.test');
  overrideQueryMethod(delError.db, 'restock_waitlist', 'delete', chainEnding({ data: null, error: { message: 'delete down' } }));
  const r1 = await patchWaitlist(delError, admin1, 12, { status: 'cancelled' });
  assert.equal(r1.status, 503);
  assert.equal(r1.body.error, 'RESTOCK_WAITLIST_DELETE_FAILED');
  assert.equal(delError.db.rows('restock_waitlist').length, 1);
  assert.equal(delError.db.rows('operator_audit_log')[0].outcome, 'upstream_error');
  assert.ok(delError.logs.some((line) => /restock waitlist delete failed: delete down/.test(line)));

  // delete → thrown
  const delThrow = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }] } });
  t.after(() => delThrow.close());
  const admin2 = await delThrow.login('admin@korual.test');
  overrideQueryMethod(delThrow.db, 'restock_waitlist', 'delete', chainEnding(new Error('socket hang up')));
  const r2 = await patchWaitlist(delThrow, admin2, 12, { status: 'cancelled' });
  assert.equal(r2.status, 503);
  assert.equal(r2.body.error, 'RESTOCK_WAITLIST_DELETE_FAILED');
  assert.ok(delThrow.logs.some((line) => /restock waitlist delete failed: socket hang up/.test(line)));

  // delete → the row was already gone (someone else cancelled it first)
  const delRaced = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }] } });
  t.after(() => delRaced.close());
  const admin3 = await delRaced.login('admin@korual.test');
  overrideQueryMethod(delRaced.db, 'restock_waitlist', 'delete', chainEnding({ data: [], error: null }));
  const r3 = await patchWaitlist(delRaced, admin3, 12, { status: 'cancelled' });
  assert.equal(r3.status, 404);
  assert.equal(r3.body.error, 'RESTOCK_WAITLIST_NOT_FOUND');

  // update → error object / thrown
  const updError = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }] } });
  t.after(() => updError.close());
  const admin4 = await updError.login('admin@korual.test');
  overrideQueryMethod(updError.db, 'restock_waitlist', 'update', chainEnding({ data: null, error: { message: 'update down' } }));
  const r4 = await patchWaitlist(updError, admin4, 12, { status: 'notified' });
  assert.equal(r4.status, 503);
  assert.equal(r4.body.error, 'RESTOCK_WAITLIST_UPDATE_FAILED');
  assert.ok(updError.logs.some((line) => /restock waitlist update failed: update down/.test(line)));

  const updThrow = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }] } });
  t.after(() => updThrow.close());
  const admin5 = await updThrow.login('admin@korual.test');
  overrideQueryMethod(updThrow.db, 'restock_waitlist', 'update', chainEnding(new Error('reset by peer')));
  const r5 = await patchWaitlist(updThrow, admin5, 12, { status: 'notified' });
  assert.equal(r5.status, 503);
  assert.equal(r5.body.error, 'RESTOCK_WAITLIST_UPDATE_FAILED');
  assert.ok(updThrow.logs.some((line) => /restock waitlist update failed: reset by peer/.test(line)));

  // update → no row changed: the row was cancelled between read and write
  const updRaced = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }] } });
  t.after(() => updRaced.close());
  const admin6 = await updRaced.login('admin@korual.test');
  overrideQueryMethod(updRaced.db, 'restock_waitlist', 'update', chainEnding({ data: [], error: null }));
  const r6 = await patchWaitlist(updRaced, admin6, 12, { status: 'notified' });
  assert.equal(r6.status, 409);
  assert.equal(r6.body.error, 'RESTOCK_WAITLIST_CHANGED');
  assert.deepEqual(r6.body.allowed, ['cancelled']);
  assert.equal(updRaced.db.rows('operator_audit_log')[0].outcome, 'invalid');

  // update → returned row does not carry the status that was asked for: unconfirmed, not success
  const updWrong = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }] } });
  t.after(() => updWrong.close());
  const admin7 = await updWrong.login('admin@korual.test');
  overrideQueryMethod(updWrong.db, 'restock_waitlist', 'update', chainEnding({ data: [{ ...ACTION_ROW, status: 'waiting' }], error: null }));
  const r7 = await patchWaitlist(updWrong, admin7, 12, { status: 'notified' });
  assert.equal(r7.status, 503);
  assert.equal(r7.body.error, 'RESTOCK_WAITLIST_UPDATE_UNCONFIRMED');
  assert.ok(updWrong.logs.some((line) => /restock waitlist action verification failed/.test(line)));
});

test('PATCH /operator/api/restock-waitlist/:id is PATCH-only: GET, POST, PUT and DELETE answer 405 with Allow: PATCH', async (t) => {
  const app = await startApp({ seed: { restock_waitlist: [{ ...ACTION_ROW }] } });
  t.after(() => app.close());
  const admin = await app.login('admin@korual.test');
  for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
    const res = await app.request('/operator/api/restock-waitlist/12', {
      method: method,
      cookie: admin.cookie,
      headers: method === 'GET' ? {} : actionHeaders(admin),
      body: method === 'POST' || method === 'PUT' ? '{}' : undefined
    });
    assert.equal(res.status, 405, method + ' must be 405');
    assert.equal(res.body.error, 'METHOD_NOT_ALLOWED');
    assert.deepEqual(res.body.allow, ['PATCH']);
    assert.equal(res.allow, 'PATCH');
  }
  assert.equal(app.db.rows('restock_waitlist')[0].status, 'waiting');

  const anonymous = await app.request('/operator/api/restock-waitlist/12', { method: 'GET' });
  assert.equal(anonymous.status, 401);
});

test('serverless adapter routes PATCH /api/operator/restock-waitlist/:id through the same router', async (t) => {
  const profile = { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true };
  const db = createFakeSupabase({ seed: { restock_waitlist: [{ ...ACTION_ROW }] } });
  const service = {
    configured: true, missing: [], db: db,
    authenticate: async () => ({ ok: true, profile }),
    getProfileById: async (id) => (id === profile.id ? profile : null)
  };
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: ORIGIN };
  const { app } = createOperatorApp({ service: service, env: env });
  const server = await new Promise((resolve) => { const listener = app.listen(0, () => resolve(listener)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(base + '/operator/api/session', {
    method: 'POST',
    headers: { 'x-korual-operator': '1', origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin@korual.test', password: 'admin-pass' })
  });
  assert.equal(login.status, 200);
  const setCookies = login.headers.getSetCookie();
  const cookie = setCookies.map((header) => header.split(';')[0]).join('; ');
  const csrfPair = setCookies.map((header) => header.split(';')[0]).find((pair) => pair.startsWith('korual_csrf_dev='));
  const csrf = csrfPair.split('=')[1];

  const res = await fetch(base + '/api/operator/restock-waitlist/12', {
    method: 'PATCH',
    headers: { 'x-korual-operator': '1', origin: ORIGIN, cookie: cookie, 'content-type': 'application/json', 'x-korual-csrf': csrf },
    body: JSON.stringify({ status: 'notified' })
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.status, 'notified');
  assert.equal(body.item.contact, 'bu***@example.com');
  assert.equal(db.rows('restock_waitlist')[0].status, 'notified');
});
