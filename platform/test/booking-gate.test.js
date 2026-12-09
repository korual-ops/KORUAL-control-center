import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../../shared/quote-trust.mjs';
import { annotateEstimateQuote, bookingDecision, bookingSnapshot, issuanceDecision } from '../../shared/quote-gates.mjs';

const NOW = 1_791_534_000_000;
const HOUR = 60 * 60 * 1000;

function estimate(overrides) {
  return {
    provider_key: 'p-1',
    provider_name: '테스트 업체',
    amount: 150000,
    line_items: [{ service: '입주청소', amount: 150000 }],
    verified: true,
    active: true,
    coverage_score: 3,
    quote_token: 'signed',
    availability: { status: 'available' },
    ...overrides
  };
}

test('an issued estimate declares unknown mandatory fees instead of zero', () => {
  const quote = annotateEstimateQuote(estimate(), { issuedAt: NOW, ttlSeconds: 1800, desiredDate: '2026-12-20' });
  assert.equal(quote.source_type, 'estimate');
  assert.equal(quote.base_amount, 150000);
  assert.equal(quote.mandatory_fees, null);
  assert.equal(quote.total_amount, 150000);
  assert.deepEqual(quote.fee_breakdown, []);
  assert.equal(quote.tax_included, null);
  assert.equal(quote.cancellation_policy, null);
  assert.equal(quote.valid_until, new Date(NOW + 1800 * 1000).toISOString());
  assert.equal(quote.requestable, true);
  assert.equal(quote.comparison_basis, 'base_only_with_unknown_fees');
  assert.ok(quote.trust_flags.includes('FEES_UNKNOWN'));
  assert.ok(quote.trust_flags.includes('ESTIMATED_NOT_FINAL'));
});

test('eligibility explains why a candidate is excluded', () => {
  const verified = annotateEstimateQuote(estimate(), { issuedAt: NOW, ttlSeconds: 1800, serviceCoverage: 'full' });
  assert.deepEqual(verified.eligibility.excluded_reasons, []);
  assert.equal(verified.eligibility.service_coverage, 'full');
  const unknownCoverage = annotateEstimateQuote(estimate(), { issuedAt: NOW, ttlSeconds: 1800 });
  assert.equal(unknownCoverage.eligibility.service_coverage, 'unknown');

  const unverified = annotateEstimateQuote(estimate({ verified: false }), { issuedAt: NOW, ttlSeconds: 1800 });
  assert.deepEqual(unverified.eligibility.excluded_reasons, ['UNVERIFIED_PROVIDER']);
  assert.equal(unverified.eligibility.verified, false);

  const demo = annotateEstimateQuote(estimate({ demo: true }), { issuedAt: NOW, ttlSeconds: 1800 });
  assert.ok(demo.eligibility.excluded_reasons.includes('DEMO_PROVIDER'));
});

test('issuance keeps demo quotes but drops untrustworthy amounts', () => {
  const good = annotateEstimateQuote(estimate(), { issuedAt: NOW, ttlSeconds: 1800 });
  assert.equal(issuanceDecision(good, { now: NOW, receivedAt: NOW, ttlSeconds: 1800 }).keep, true);

  const demo = annotateEstimateQuote(estimate({ demo: true }), { issuedAt: NOW, ttlSeconds: 1800 });
  const demoDecision = issuanceDecision(demo, { now: NOW, receivedAt: NOW, ttlSeconds: 1800 });
  assert.equal(demoDecision.keep, true, 'demo quotes stay visible, only labelled');
  assert.ok(demoDecision.flags.includes('DEMO'));

  for (const broken of [
    { ...good, amount: null, total_amount: null },
    { ...good, amount: 0 },
    { ...good, total_amount: 160000 },
    { ...good, line_items: [{ amount: 140000 }] },
    { ...good, valid_until: 'not-a-date' },
    { ...good, valid_until: new Date(NOW - 1000).toISOString() }
  ]) {
    assert.equal(issuanceDecision(broken, { now: NOW, receivedAt: NOW, ttlSeconds: 1800 }).keep, false, JSON.stringify(broken));
  }
});

test('an estimate token may proceed; a sample token never can', () => {
  const token = { v: 1, provider_key: 'p-1', amount: 150000, total: 150000, source_type: 'estimate', exp: NOW + 60_000 };
  const allowed = bookingDecision({ token, now: NOW });
  assert.equal(allowed.decision, 'allow');
  assert.equal(allowed.code, null);
  assert.equal(allowed.amount, 150000);

  const sample = bookingDecision({ token: { ...token, source_type: 'sample' }, now: NOW });
  assert.equal(sample.decision, 'reject');
  assert.equal(sample.code, 'DEMO_BOOKING_DISABLED');

  const demoFlag = bookingDecision({ token: { ...token, demo: true }, now: NOW });
  assert.equal(demoFlag.code, 'DEMO_BOOKING_DISABLED');
});

test('missing, malformed and expired tokens are rejected with distinct codes', () => {
  assert.equal(bookingDecision({ token: null, now: NOW }).code, 'QUOTE_TOKEN_INVALID');
  assert.equal(bookingDecision({ token: { amount: 1000 }, now: NOW }).code, 'QUOTE_TOKEN_EXPIRED');
  assert.equal(bookingDecision({ token: { amount: 1000, exp: NOW - 1 }, now: NOW }).code, 'QUOTE_TOKEN_EXPIRED');
  assert.equal(bookingDecision({ token: { exp: NOW + 1000 }, now: NOW }).code, 'QUOTE_TOTAL_INVALID');
  assert.equal(bookingDecision({ token: { amount: 1000, exp: NOW + 1000, source_type: 'seed' }, now: NOW }).code, 'QUOTE_SOURCE_UNKNOWN');
});

test('a token total that disagrees with the booking request is refused', () => {
  const token = { amount: 150000, total: 150000, exp: NOW + 1000, source_type: 'estimate' };
  assert.equal(bookingDecision({ token, now: NOW, claimedTotal: 150000 }).decision, 'allow');
  assert.equal(bookingDecision({ token, now: NOW, claimedTotal: 140000 }).code, 'QUOTE_TOTAL_MISMATCH');
});

test('a stored quote row must still be open, unexpired, matching and equal in total', () => {
  const token = { amount: 150000, total: 150000, exp: NOW + 1000, source_type: 'estimate', qid: 'q-1' };
  const row = { id: 'q-1', provider_id: 'prov-1', provider_key: 'p-1', status: 'submitted', quote_expires_at: new Date(NOW + HOUR).toISOString(), total_amount: 150000 };
  const provider = { id: 'prov-1', provider_key: 'p-1' };

  assert.equal(bookingDecision({ token, now: NOW, row, provider }).decision, 'allow');
  assert.equal(bookingDecision({ token, now: NOW, row: { ...row, status: 'expired' }, provider }).code, 'QUOTE_STATE_INVALID');
  assert.equal(bookingDecision({ token, now: NOW, row: { ...row, quote_expires_at: new Date(NOW - 1).toISOString() }, provider }).code, 'QUOTE_EXPIRED');
  assert.equal(bookingDecision({ token, now: NOW, row: { ...row, total_amount: 149000 }, provider }).code, 'QUOTE_TOTAL_MISMATCH');
  assert.equal(bookingDecision({ token, now: NOW, row, provider: { id: 'other', provider_key: 'p-2' } }).code, 'QUOTE_PROVIDER_MISMATCH');
  assert.equal(bookingDecision({ token, now: NOW, row: { ...row, quote_expires_at: null }, provider }).code, 'QUOTE_STATE_INVALID');
});

test('a token that names a quote row the database does not have is refused', () => {
  const token = { amount: 150000, total: 150000, exp: NOW + 1000, source_type: 'estimate', qid: 'missing' };
  assert.equal(bookingDecision({ token, now: NOW, row: null }).code, 'QUOTE_STATE_INVALID');
});

test('a provider-confirmed quote must be bound to a confirmed row', () => {
  const token = { amount: 150000, total: 150000, exp: NOW + 1000, source_type: 'provider_confirmed' };
  assert.equal(bookingDecision({ token, now: NOW }).code, 'QUOTE_STATE_INVALID');

  const row = { id: 'q-2', provider_id: 'prov-1', status: 'submitted', quote_expires_at: new Date(NOW + HOUR).toISOString(), total_amount: 150000, provider_confirmed_at: new Date(NOW - 60_000).toISOString() };
  assert.equal(bookingDecision({ token, now: NOW, row, provider: { id: 'prov-1' } }).decision, 'allow');

  const unconfirmed = { ...row, provider_confirmed_at: null };
  assert.equal(bookingDecision({ token, now: NOW, row: unconfirmed, provider: { id: 'prov-1' } }).code, 'QUOTE_STATE_INVALID');
});

test('the booking snapshot records the composition that was agreed', () => {
  const token = { qid: 'q-1', provider_key: 'p-1', currency: 'krw', base: 140000, fees_total: 10000, total: 150000, source_type: 'provider_confirmed', confirmed_at: '2026-12-09T02:00:00.000Z' };
  const snapshot = bookingSnapshot(token, { booking_mode: 'standard' });
  assert.equal(snapshot.quote_id, 'q-1');
  assert.equal(snapshot.currency, 'KRW');
  assert.equal(snapshot.base_amount, 140000);
  assert.equal(snapshot.mandatory_fees, 10000);
  assert.equal(snapshot.total_amount, 150000);
  assert.equal(snapshot.source_type, 'provider_confirmed');
  assert.equal(snapshot.provider_confirmed_at, '2026-12-09T02:00:00.000Z');
});

test('expiry is anchored to the moment the quote was issued', () => {
  const quote = annotateEstimateQuote(estimate(), { issuedAt: NOW, ttlSeconds: 1800 });
  assert.equal(evaluate(quote, { now: NOW + 1799_000, receivedAt: NOW, ttlSeconds: 1800 }).requestable, true);
  assert.equal(evaluate(quote, { now: NOW + 1800_000, receivedAt: NOW, ttlSeconds: 1800 }).requestable, false);
});
