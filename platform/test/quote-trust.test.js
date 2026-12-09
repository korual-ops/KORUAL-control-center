import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluate, validateUnique, feeSummary, rankByTotal, comparableTotal, comparisonGroup
} from '../../shared/quote-trust.mjs';

const NOW = 1791534000000;
const context = {
  now: NOW,
  receivedAt: NOW,
  ttlSeconds: 600,
  desiredDate: '2026-10-20',
  pricingBasis: 'database_benchmark_profiles'
};
const baseline = {
  provider_key: 'provider_1',
  provider_name: 'Test provider',
  amount: 150000,
  line_items: [{ service: '청소', amount: 150000 }],
  verified: true,
  quote_token: 'signed-server-token',
  availability: { status: 'available' }
};
const confirmed = {
  ...baseline,
  source_type: 'provider_confirmed',
  provider_confirmed_at: new Date(NOW - 60_000).toISOString(),
  base_amount: 140000,
  mandatory_fees: 10000,
  fee_breakdown: [{ code: 'travel', label: '출장비', amount: 10000, mandatory: true }],
  included_scope: ['기본 청소', '폐기물 처리'],
  excluded_scope: ['에어컨 분해'],
  cancellation_policy: '방문 24시간 전까지 무료 취소',
  warranty_days: 7
};

test('estimate is requestable but never payment-ready and never labelled final', () => {
  const result = evaluate(baseline, context);
  assert.equal(result.amount, 150000);
  assert.equal(result.kind, 'estimate');
  assert.equal(result.requestable, true);
  assert.equal(result.paymentReady, false);
  assert.equal(result.label, '서버 계산 예상가');
  assert.ok(result.flags.includes('FEES_UNKNOWN'));
  assert.ok(result.flags.includes('ESTIMATED_NOT_FINAL'));
});

test('demo, invalid amount, missing token and unverified provider are never requestable', () => {
  for (const quote of [
    { ...baseline, demo: true },
    { ...baseline, amount: null },
    { ...baseline, amount: 0 },
    { ...baseline, quote_token: '' },
    { ...baseline, verified: false },
    { ...baseline, source_type: 'sample' }
  ]) {
    assert.equal(evaluate(quote, context).requestable, false, JSON.stringify(quote));
  }
});

test('line items, base and mandatory fees must reconcile with the total', () => {
  assert.equal(evaluate({ ...baseline, line_items: [{ amount: 140000 }] }, context).requestable, false);
  assert.equal(evaluate({ ...baseline, base_amount: 140000, mandatory_fees: 10000 }, context).requestable, true);
  assert.equal(evaluate({ ...baseline, base_amount: 140000, mandatory_fees: 20000 }, context).requestable, false);
  assert.equal(evaluate({ ...baseline, mandatory_fees: -1000 }, context).requestable, false);
  assert.equal(evaluate({ ...baseline, total_amount: 155000 }, context).requestable, false);
  assert.equal(evaluate({ ...baseline, valid_until: 'unparseable-date' }, context).requestable, false);
});

test('a declared zero fee is known; an omitted fee is unknown', () => {
  const zero = evaluate({ ...baseline, base_amount: 150000, mandatory_fees: 0, fee_breakdown: [] }, context);
  assert.equal(zero.fees.known, true);
  assert.equal(zero.mandatoryFees, 0);
  assert.equal(zero.requestable, true);
  assert.equal(zero.paymentReady, false); // still an estimate

  const unknown = evaluate({ ...baseline, base_amount: 140000 }, context);
  assert.equal(unknown.fees.known, false);
  assert.ok(unknown.flags.includes('FEES_UNKNOWN'));
  assert.equal(comparableTotal({ ...baseline, base_amount: 140000 }, context), null);

  const summary = feeSummary({ ...baseline, base_amount: 140000 });
  assert.equal(summary.total, null);
  assert.equal(summary.known, false);
});

test('fee breakdown must sum to the declared mandatory fee', () => {
  const mismatched = evaluate({
    ...baseline,
    base_amount: 140000,
    mandatory_fees: 10000,
    fee_breakdown: [{ code: 'travel', label: '출장비', amount: 5000, mandatory: true }]
  }, context);
  assert.equal(mismatched.requestable, false);
  assert.ok(mismatched.flags.includes('FEE_TOTAL_MISMATCH'));
});

test('quote expiration is anchored to reception, not to each render', () => {
  assert.equal(evaluate(baseline, { ...context, now: NOW + 599000 }).requestable, true);
  const expired = evaluate(baseline, { ...context, now: NOW + 601000 });
  assert.equal(expired.requestable, false);
  assert.ok(expired.flags.includes('EXPIRED'));
  assert.equal(
    evaluate({ ...baseline, valid_until: new Date(NOW + 1000).toISOString() }, { ...context, now: NOW + 2000 }).requestable,
    false
  );
});

test('desired-date availability must be confirmed; an inquiry without a date may proceed', () => {
  assert.equal(evaluate({ ...baseline, availability: { status: 'unknown' } }, context).requestable, false);
  assert.equal(
    evaluate({ ...baseline, availability: { status: 'unknown' } }, { ...context, desiredDate: null }).requestable,
    true
  );
});

test('duplicate providers and untrustworthy totals never occupy a comparison slot', () => {
  const quotes = [
    baseline,
    { ...baseline, amount: 120000, provider_key: 'provider_1' },
    { ...baseline, provider_key: 'mismatch', line_items: [{ amount: 130000 }] },
    { ...baseline, provider_key: 'expired', valid_until: new Date(NOW - 1000).toISOString() },
    { ...baseline, provider_key: 'clean', amount: 110000, line_items: [{ amount: 110000 }] }
  ];
  assert.deepEqual(validateUnique(quotes, context).map((quote) => quote.provider_key), ['provider_1', 'clean']);
});

test('provider confirmation alone is not payment-ready without scope and cancellation terms', () => {
  const full = evaluate(confirmed, { ...context, pricingBasis: 'provider_quote' });
  assert.equal(full.kind, 'confirmed');
  assert.equal(full.paymentReady, true);
  assert.equal(full.label, '업체 확인 견적');
  assert.equal(full.amount, 150000);
  assert.equal(full.fees.total, 10000);

  const { included_scope, cancellation_policy, ...noTerms } = confirmed;
  const withoutTerms = evaluate(noTerms, { ...context, pricingBasis: 'provider_quote' });
  assert.equal(withoutTerms.kind, 'confirmed');
  assert.equal(withoutTerms.paymentReady, false);
});

test('a confirmation without a timestamp cannot claim confirmed provenance', () => {
  const { provider_confirmed_at, ...noTimestamp } = confirmed;
  const result = evaluate(noTimestamp, { ...context, pricingBasis: 'provider_quote' });
  assert.notEqual(result.kind, 'confirmed');
  assert.equal(result.paymentReady, false);
});

test('ranking sorts by disclosed total and keeps unknown totals in their own group', () => {
  const low = {
    ...baseline, provider_key: 'low', amount: 120000, base_amount: 120000, mandatory_fees: 0,
    fee_breakdown: [], line_items: [{ amount: 120000 }]
  };
  const high = {
    ...baseline, provider_key: 'high', amount: 180000, base_amount: 175000, mandatory_fees: 5000,
    fee_breakdown: [{ code: 'travel', label: '출장비', amount: 5000, mandatory: true }],
    line_items: [{ amount: 180000 }]
  };
  const unknownTotal = { ...baseline, provider_key: 'unknown', amount: 100000, base_amount: 90000, line_items: [{ amount: 100000 }] };
  const ranked = rankByTotal([unknownTotal, high, low], context).map((quote) => quote.provider_key);
  assert.deepEqual(ranked, ['low', 'high', 'unknown']);
  assert.equal(comparisonGroup(low, context), 'total');
  assert.equal(comparisonGroup(unknownTotal, context), 'base_only');
});
