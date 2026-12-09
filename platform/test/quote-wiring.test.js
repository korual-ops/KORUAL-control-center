import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/* Wiring guard. The decision logic is unit-tested in booking-gate/quote-*; here
 * we assert that the three surfaces actually call it, because a shared engine
 * nobody calls protects nobody. Deno is not available in CI, so this is the
 * cheapest way to catch a silently dropped import or call site.
 */

const edge = readFileSync(new URL('../supabase/functions/korual-public-api/index.ts', import.meta.url), 'utf8');
const site = readFileSync(new URL('../site.js', import.meta.url), 'utf8');
const build = readFileSync(new URL('../build.mjs', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('the edge function imports the shared gates', () => {
  assert.match(edge, /from "\.\.\/\.\.\/\.\.\/\.\.\/shared\/quote-gates\.mjs"/);
  assert.match(edge, /import \{ annotateEstimateQuote, bookingDecision, issuanceDecision \}/);
});

test('issued quotes are annotated, filtered and signed with provenance', () => {
  assert.match(edge, /annotateEstimateQuote\(c, \{/);
  assert.match(edge, /issuanceDecision\(c, quoteContext\)\.keep/);
  assert.match(edge, /source_type: c\.source_type/);
  assert.match(edge, /total: c\.total_amount/);
  assert.match(edge, /quote_policy: \{/);
});

test('booking, holds and bundle holds all pass through the gate', () => {
  const gateCalls = edge.match(/bookingDecision\(/g) || [];
  assert.ok(gateCalls.length >= 4, `expected several gate calls, saw ${gateCalls.length}`);
  assert.match(edge, /tokenGate\.decision\s*!==\s*"allow"/);
  assert.match(edge, /holdGate\.decision\s*!==\s*"allow"/);
  assert.match(edge, /bundleHoldGate\.decision\s*!==\s*"allow"/);
  assert.match(edge, /rowGate\.decision\s*!==\s*"allow"/);
  assert.match(edge, /amount = Math\.round\(Number\(tokenGate\.amount\)\)/);
});

test('the customer site loads and uses the generated trust engine', () => {
  assert.match(site, /window\.KorualQuoteTrust/);
  assert.match(site, /trust\.cardCopy\(q,/);
  assert.match(site, /copy\.feeLine/);
  assert.match(site, /card\.dataset\.trustKind/);
  assert.match(site, /notExpired/);
});

test('the build emits the browser artifact before site.js runs', () => {
  assert.match(build, /quote-trust\.js/);
  assert.match(build, /toBrowserModule/);
  const trustTag = html.indexOf('/quote-trust.js');
  const siteTag = html.indexOf('/site.js');
  assert.ok(trustTag > 0 && siteTag > 0);
  assert.ok(trustTag < siteTag, 'quote-trust.js must be declared before site.js');
});
