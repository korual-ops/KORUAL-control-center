/* shared/quote-gates.mjs 의 기본값·빈 후보·토큰 모양 갈래.
 *
 * 정상 견적·예약 판단은 booking-gate.test.js가 본다. 여기서는 인자 없음,
 * 빈 후보, 비정상 행·토큰이 모두 보수적인 쪽(차단 또는 안전한 기본값)으로
 * 떨어지는지 고정한다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { annotateEstimateQuote, issuanceDecision, bookingDecision, bookingSnapshot } from '../../shared/quote-gates.mjs';

const NOW = 1_791_534_000_000;
const HOUR = 60 * 60 * 1000;

test('annotateEstimateQuote fills safe defaults for empty candidates and contexts', () => {
  const bare = annotateEstimateQuote();
  assert.equal(bare.source_type, 'estimate');
  assert.equal(bare.currency, 'KRW');
  assert.deepEqual(bare.fee_breakdown, []);
  assert.deepEqual(bare.optional_fees, []);
  assert.deepEqual(bare.included_scope, []);
  assert.deepEqual(bare.excluded_scope, []);
  assert.equal(bare.cancellation_policy, null);
  assert.equal(bare.eligibility.verified, false);
  assert.equal(bare.eligibility.active, true);
  assert.equal(bare.eligibility.region_match, true);
  assert.equal(bare.eligibility.service_coverage, 'unknown');
  assert.equal(bare.eligibility.desired_date, 'not_requested');
  assert.equal(bare.eligibility.max_quote_age_minutes, 30);
  assert.ok(bare.eligibility.excluded_reasons.includes('UNVERIFIED_PROVIDER'));

  const odd = annotateEstimateQuote(
    {
      amount: 100000,
      fee_breakdown: 'nope',
      optional_fees: {},
      included_scope: 5,
      excluded_scope: null,
      cancellation_policy: '3일 전 무료',
      verified: true,
      active: false,
      acceptance_rate: 80,
      availability: { status: '' }
    },
    { issuedAt: NOW, ttlSeconds: 0, currency: 'usd', serviceCoverage: 'partial', regionMatch: false }
  );
  assert.equal(odd.currency, 'USD');
  assert.equal(odd.valid_until, new Date(NOW + 1800 * 1000).toISOString(), 'zero ttl falls back to 30 minutes');
  assert.deepEqual(odd.fee_breakdown, []);
  assert.deepEqual(odd.optional_fees, []);
  assert.deepEqual(odd.included_scope, []);
  assert.deepEqual(odd.excluded_scope, []);
  assert.equal(odd.cancellation_policy, '3일 전 무료');
  assert.equal(odd.eligibility.active, false);
  assert.equal(odd.eligibility.region_match, false);
  assert.equal(odd.eligibility.service_coverage, 'partial');
  assert.equal(odd.eligibility.desired_date, 'not_requested');
  assert.equal(odd.eligibility.max_quote_age_minutes, 0, 'a finite zero ttl is reported as 0 minutes of age');

  const nonNumericTtl = annotateEstimateQuote({ amount: 5000 }, { issuedAt: NOW, ttlSeconds: 'long' });
  assert.equal(nonNumericTtl.valid_until, new Date(NOW + 1800 * 1000).toISOString());

  const defaultIssuedAt = annotateEstimateQuote({ amount: 5000 }, { ttlSeconds: 600 });
  assert.ok(Date.parse(defaultIssuedAt.valid_until) > Date.now());
});

test('issuanceDecision keeps a clean estimate and flags a broken one', () => {
  const clean = annotateEstimateQuote({ amount: 100000, verified: true }, { issuedAt: NOW, ttlSeconds: 1800 });
  const kept = issuanceDecision(clean, { now: NOW, receivedAt: NOW, ttlSeconds: 1800 });
  assert.equal(kept.keep, true);
  assert.deepEqual(kept.blocking, []);

  const broken = issuanceDecision({ amount: 0 }, { now: NOW, receivedAt: NOW, ttlSeconds: 1800 });
  assert.equal(broken.keep, false);
  assert.ok(broken.blocking.length > 0);
});

test('bookingDecision defaults missing input, missing token and an unparseable clock', () => {
  assert.equal(bookingDecision().code, 'QUOTE_TOKEN_INVALID');
  assert.equal(bookingDecision().amount, null);
  const badToken = bookingDecision({ token: 'not-an-object' });
  assert.equal(badToken.code, 'QUOTE_TOKEN_INVALID');
  assert.equal(badToken.sourceType, '');
  assert.equal(bookingDecision({ token: { exp: null } }).code, 'QUOTE_TOKEN_EXPIRED');

  const farFuture = { amount: 100000, exp: new Date(Date.now() + 24 * HOUR).toISOString() };
  const allowedWithDefaultNow = bookingDecision({ token: farFuture, now: Number.NaN });
  assert.equal(allowedWithDefaultNow.decision, 'allow');
  assert.equal(allowedWithDefaultNow.sourceType, 'estimate');
});

test('bookingDecision lowercases the source type and defaults a missing one to estimate', () => {
  const token = { amount: 120000, exp: NOW + HOUR, source_type: 'ESTIMATE' };
  const res = bookingDecision({ token, now: NOW, claimedTotal: '120000' });
  assert.equal(res.decision, 'allow');
  assert.equal(res.sourceType, 'estimate');

  const confirmed = bookingDecision({ token: { amount: 120000, exp: NOW + HOUR, source_type: 'provider_confirmed' }, now: NOW });
  assert.equal(confirmed.code, 'QUOTE_STATE_INVALID');

  const nullClaim = bookingDecision({ token, now: NOW, claimedTotal: null });
  assert.equal(nullClaim.decision, 'allow');
});

test('bookingDecision row checks: blank status, numeric expiry, provider match by key only, no provider', () => {
  const token = { amount: 150000, total: 150000, exp: NOW + HOUR, source_type: 'estimate' };
  const row = {
    provider_id: 'prov-1', provider_key: 'p-1', status: '',
    quote_expires_at: NOW + HOUR, total_amount: 150000
  };

  // Blank status is not treated as an invalid state; numeric expiry is accepted.
  assert.equal(bookingDecision({ token, now: NOW, row }).decision, 'allow');

  // Provider matches on key alone even if the id differs.
  const byKey = bookingDecision({ token, now: NOW, row, provider: { id: 'other', provider_key: 'p-1' } });
  assert.equal(byKey.decision, 'allow');

  // Provider matches on id alone.
  const byId = bookingDecision({ token, now: NOW, row, provider: { id: 'prov-1' } });
  assert.equal(byId.decision, 'allow');

  // No provider object skips the provider comparison.
  assert.equal(bookingDecision({ token, now: NOW, row, provider: null }).decision, 'allow');

  // Row total missing is not compared.
  const noTotal = bookingDecision({ token, now: NOW, row: { ...row, total_amount: null } });
  assert.equal(noTotal.decision, 'allow');

  // Row total present and different is refused.
  assert.equal(bookingDecision({ token, now: NOW, row: { ...row, total_amount: 1 } }).code, 'QUOTE_TOTAL_MISMATCH');
});

test('bookingSnapshot fills defaults for empty or non-object inputs', () => {
  const bare = bookingSnapshot();
  assert.equal(bare.quote_id, null);
  assert.equal(bare.provider_key, null);
  assert.equal(bare.currency, 'KRW');
  assert.equal(bare.base_amount, null);
  assert.equal(bare.mandatory_fees, null);
  assert.equal(bare.total_amount, null);
  assert.equal(bare.source_type, 'estimate');
  assert.equal(bare.provider_confirmed_at, null);
  assert.equal(bare.booking_mode, 'standard');
  assert.match(bare.captured_at, /^\d{4}-\d{2}-\d{2}T/);

  const fromBooking = bookingSnapshot('not-an-object', { quote_id: 'bq-1', provider_key: 'bk-1', booking_mode: 'express' });
  assert.equal(fromBooking.quote_id, 'bq-1');
  assert.equal(fromBooking.provider_key, 'bk-1');
  assert.equal(fromBooking.booking_mode, 'express');

  const fromToken = bookingSnapshot({ qid: 'tq-1', provider_key: 'tk-1', currency: 'usd', base: 0, fees_total: 0, total: 1000 });
  assert.equal(fromToken.quote_id, 'tq-1');
  assert.equal(fromToken.provider_key, 'tk-1');
  assert.equal(fromToken.currency, 'USD');
  assert.equal(fromToken.base_amount, 0);
  assert.equal(fromToken.mandatory_fees, 0);
  assert.equal(fromToken.total_amount, 1000);
});
