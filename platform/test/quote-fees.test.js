import test from 'node:test';
import assert from 'node:assert/strict';
import { cardCopy, evaluate, feeLineText, feeSummary } from '../../shared/quote-trust.mjs';

const NOW = 1_791_534_000_000;
const base = {
  provider_key: 'p-1',
  amount: 150000,
  base_amount: 140000,
  mandatory_fees: 10000,
  total_amount: 150000,
  fee_breakdown: [
    { code: 'travel', label: '출장비', amount: 6000, mandatory: true },
    { code: 'waste', label: '폐기물', amount: 4000, mandatory: true },
    { code: 'ladder', label: '사다리 옵션', amount: 5000, mandatory: false }
  ],
  line_items: [{ amount: 150000 }],
  verified: true,
  quote_token: 'token',
  availability: { status: 'available' }
};
const ctx = { now: NOW, receivedAt: NOW, ttlSeconds: 1800 };

test('the mandatory breakdown must sum to the declared fee total', () => {
  const summary = feeSummary(base);
  assert.equal(summary.known, true);
  assert.equal(summary.total, 10000);
  assert.equal(summary.items.length, 2, 'optional fees are excluded');
  assert.equal(summary.mismatch, false);

  const broken = feeSummary({ ...base, fee_breakdown: [{ label: '출장비', amount: 5000 }] });
  assert.equal(broken.mismatch, true);
  assert.equal(broken.known, false);
});

test('optional fees never inflate the compared total', () => {
  const assessed = evaluate(base, ctx);
  assert.equal(assessed.amount, 150000);
  assert.equal(assessed.mandatoryFees, 10000);
  assert.equal(assessed.fees.total, 10000);
});

test('an omitted fee is unknown and a declared zero is known', () => {
  const unknown = evaluate({ ...base, base_amount: 150000, mandatory_fees: null, fee_breakdown: [], total_amount: 150000 }, ctx);
  assert.equal(unknown.fees.known, false);
  assert.ok(unknown.flags.includes('FEES_UNKNOWN'));

  const zero = evaluate({ ...base, base_amount: 150000, mandatory_fees: 0, fee_breakdown: [] }, ctx);
  assert.equal(zero.fees.known, true);
  assert.equal(zero.fees.total, 0);
  assert.equal(zero.flags.includes('FEES_UNKNOWN'), false);
});

test('the displayed fee line shows the composition, or says it is unknown', () => {
  assert.equal(feeLineText(base), '기본 ₩140,000 + 출장비 ₩6,000 + 폐기물 ₩4,000 = ₩150,000');
  assert.equal(feeLineText({ ...base, base_amount: 150000, mandatory_fees: 0, fee_breakdown: [] }), '기본가 외 필수 추가비용 없음');
  assert.equal(feeLineText({ ...base, base_amount: 150000, mandatory_fees: null, fee_breakdown: [], total_amount: 150000 }), '총액 미확인 · 추가 비용 확인 필요');
  assert.equal(feeLineText({ ...base, fee_breakdown: [{ label: '출장비', amount: 5000 }] }), '비용 구성 확인 필요');
});

test('tax inclusion is reported but never guessed', () => {
  const declared = evaluate({ ...base, tax_included: true }, ctx);
  const unknownTax = evaluate({ ...base, tax_included: null }, ctx);
  assert.equal(declared.currency, 'KRW');
  assert.equal(unknownTax.amount, declared.amount);
  assert.equal(unknownTax.fees.total, declared.fees.total);
  assert.deepEqual(unknownTax.flags, declared.flags);
});

test('a card copy carries the label and the fee line that belong together', () => {
  const estimate = cardCopy({ ...base, source_type: 'estimate', base_amount: 150000, mandatory_fees: null, fee_breakdown: [], total_amount: 150000 }, ctx);
  assert.equal(estimate.label, '서버 계산 예상가');
  assert.equal(estimate.feeLine, '총액 미확인 · 추가 비용 확인 필요');
  assert.equal(estimate.requestable, true);

  const sample = cardCopy({ ...base, demo: true }, ctx);
  assert.equal(sample.label, '예시 · 예약 불가');
  assert.equal(sample.feeLine, '예시 가격 · 실제 예약 불가');
  assert.equal(sample.requestable, false);

  const confirmed = cardCopy({
    ...base,
    source_type: 'provider_confirmed',
    provider_confirmed_at: new Date(NOW - 1000).toISOString(),
    included_scope: ['기본 청소'],
    cancellation_policy: '방문 24시간 전까지 무료 취소'
  }, ctx);
  assert.equal(confirmed.label, '업체 확인 견적');
  assert.equal(confirmed.feeLine, '기본 ₩140,000 + 출장비 ₩6,000 + 폐기물 ₩4,000 = ₩150,000');

  const expired = cardCopy({ ...base, valid_until: new Date(NOW - 1).toISOString() }, ctx);
  assert.equal(expired.requestable, false);
});
