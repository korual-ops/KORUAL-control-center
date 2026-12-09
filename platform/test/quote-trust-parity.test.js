import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { toBrowserModule } from '../../shared/quote-trust-build.mjs';
import { evaluate, feeLineText, rankByTotal, validateUnique } from '../../shared/quote-trust.mjs';

/* The browser artifact must make the same judgement as the server engine.
 * A drift between them is how a quote looks bookable in the UI but is refused
 * by the API (or the reverse).
 */

const source = readFileSync(new URL('../../shared/quote-trust.mjs', import.meta.url), 'utf8');
const browserSource = toBrowserModule(source);
const context = vm.createContext({});
vm.runInContext(browserSource, context, { filename: 'quote-trust.js' });
const browser = context.KorualQuoteTrust;

const NOW = 1_791_534_000_000;
const ctx = { now: NOW, receivedAt: NOW, ttlSeconds: 600, desiredDate: '2026-12-20' };

const fixtures = [
  { provider_key: 'a', amount: 150000, line_items: [{ amount: 150000 }], verified: true, quote_token: 't', availability: { status: 'available' } },
  { provider_key: 'b', amount: 140000, base_amount: 130000, mandatory_fees: 10000, total_amount: 140000, fee_breakdown: [{ code: 'travel', label: '출장비', amount: 10000, mandatory: true }], line_items: [{ amount: 140000 }], verified: true, quote_token: 't', availability: { status: 'available' }, source_type: 'provider_confirmed', provider_confirmed_at: new Date(NOW - 1000).toISOString(), included_scope: ['기본'], cancellation_policy: '24시간 전 무료', tax_included: true },
  { provider_key: 'c', amount: 0, verified: false, quote_token: '', availability: { status: 'unknown' }, demo: true },
  { provider_key: 'd', amount: 90000, base_amount: 80000, mandatory_fees: 5000, total_amount: 95000, line_items: [{ amount: 95000 }], verified: true, quote_token: 't', availability: { status: 'available' } },
  { provider_key: 'e', amount: 120000, base_amount: 120000, mandatory_fees: 0, fee_breakdown: [], total_amount: 120000, line_items: [{ amount: 120000 }], verified: true, quote_token: 't', valid_until: new Date(NOW - 1).toISOString(), availability: { status: 'available' } }
];

test('the generated browser artifact exposes the public API', () => {
  for (const name of ['evaluate', 'feeSummary', 'feeLineText', 'comparableTotal', 'comparisonGroup', 'rankByTotal', 'validateUnique']) {
    assert.equal(typeof browser[name], 'function', name);
  }
  assert.equal(typeof browser.money, 'function');
});

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('evaluate agrees field by field on every fixture', () => {
  for (const fixture of fixtures) {
    assert.deepEqual(plain(browser.evaluate(fixture, ctx)), plain(evaluate(fixture, ctx)), fixture.provider_key);
  }
});

test('labels, fee lines and ordering agree', () => {
  for (const fixture of fixtures) {
    assert.equal(browser.feeLineText(fixture), feeLineText(fixture), fixture.provider_key);
  }
  assert.deepEqual(browser.rankByTotal(fixtures, ctx).map((q) => q.provider_key), rankByTotal(fixtures, ctx).map((q) => q.provider_key));
  assert.deepEqual(browser.validateUnique(fixtures, ctx).map((q) => q.provider_key), validateUnique(fixtures, ctx).map((q) => q.provider_key));
});

test('the artifact runs as a classic script without ESM syntax', () => {
  assert.equal(/^\s*export\s/m.test(browserSource), false);
  assert.equal(browserSource.includes('import '), false);
  assert.match(browserSource, /globalThis\.KorualQuoteTrust/);
});
