import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../../shared/quote-trust.mjs';
import { annotateEstimateQuote, bookingDecision } from '../../shared/quote-gates.mjs';

const NOW = 1_791_534_000_000;

function quote(overrides) {
  return {
    provider_key: 'p-1',
    amount: 150000,
    line_items: [{ amount: 150000 }],
    verified: true,
    quote_token: 'signed',
    availability: { status: 'available' },
    ...overrides
  };
}

test('the validity boundary is inclusive at +1s and expired at the exact second', () => {
  const issued = annotateEstimateQuote(quote(), { issuedAt: NOW, ttlSeconds: 600 });
  assert.equal(evaluate(issued, { now: NOW + 599_000, receivedAt: NOW, ttlSeconds: 600 }).requestable, true);
  assert.equal(evaluate(issued, { now: NOW + 599_999, receivedAt: NOW, ttlSeconds: 600 }).requestable, true);
  const expired = evaluate(issued, { now: NOW + 600_000, receivedAt: NOW, ttlSeconds: 600 });
  assert.equal(expired.requestable, false);
  assert.ok(expired.flags.includes('EXPIRED'));
});

test('re-rendering does not extend the life of a quote', () => {
  const issued = annotateEstimateQuote(quote(), { issuedAt: NOW, ttlSeconds: 600 });
  // A render at t+590s sees the original deadline, not a new 600s window.
  const first = evaluate(issued, { now: NOW + 590_000, receivedAt: NOW, ttlSeconds: 600 });
  assert.equal(first.expiresAt, NOW + 600_000);
  const later = evaluate(issued, { now: NOW + 610_000, receivedAt: NOW + 590_000, ttlSeconds: 600 });
  assert.equal(later.requestable, false, 'receivedAt from the server response, not the render clock');
  assert.equal(later.expiresAt, NOW + 600_000);

  // No explicit valid_until: the TTL is anchored to reception.
  const withoutValidUntil = { ...issued };
  delete withoutValidUntil.valid_until;
  assert.equal(evaluate(withoutValidUntil, { now: NOW + 590_000, receivedAt: NOW, ttlSeconds: 600 }).requestable, true);
  assert.equal(evaluate(withoutValidUntil, { now: NOW + 610_000, receivedAt: NOW, ttlSeconds: 600 }).requestable, false);
});

test('an unparseable expiry is refused rather than ignored', () => {
  const broken = evaluate(quote({ valid_until: '2026-13-45' }), { now: NOW, receivedAt: NOW });
  assert.equal(broken.requestable, false);
  assert.ok(broken.flags.includes('INVALID_EXPIRY'));
});

test('the stored quote expiry is re-checked at booking time', () => {
  const token = { amount: 150000, total: 150000, exp: NOW + 600_000, source_type: 'estimate', qid: 'q-1' };
  const row = { id: 'q-1', provider_id: 'prov-1', status: 'submitted', quote_expires_at: new Date(NOW + 300_000).toISOString(), total_amount: 150000 };
  assert.equal(bookingDecision({ token, now: NOW, row, provider: { id: 'prov-1' } }).decision, 'allow');
  assert.equal(bookingDecision({ token, now: NOW + 300_000, row, provider: { id: 'prov-1' } }).code, 'QUOTE_EXPIRED');
  // The token may outlive the row; the row is the stricter authority.
  assert.equal(bookingDecision({ token: { ...token, exp: NOW - 1 }, now: NOW, row, provider: { id: 'prov-1' } }).code, 'QUOTE_TOKEN_EXPIRED');
});
