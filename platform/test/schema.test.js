import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

async function load() {
  const metaSrc = await readFile(new URL('../meta.js', import.meta.url), 'utf8');
  const schemaSrc = await readFile(new URL('../schema.js', import.meta.url), 'utf8');
  const ctx = { window: {} };
  vm.runInNewContext(metaSrc, ctx);
  vm.runInNewContext(schemaSrc, ctx);
  return { meta: ctx.window.KORUAL_META, schema: ctx.window.KORUAL_SCHEMA };
}

test('schema validates the shipped KORUAL meta configuration', async () => {
  const { meta, schema } = await load();
  const r = schema.validateConfig(meta);
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(schema.validateOffer(meta.sampleOffers[0]).ok, true);
});

test('schema rejects broken category, locale, weights and secret-like flags', async () => {
  const { meta, schema } = await load();
  const broken = JSON.parse(JSON.stringify(meta));
  broken.categories[0].services.push({ id: 'aircon', ko: '중복', en: 'dup', status: 'bad', prompt: 'x' });
  broken.recommendationWeights[0].weight = 1;
  broken.featureFlags.realCheckout = true;
  broken.locales.en.strings = {};
  broken.integrations[0].status = 'MAYBE';
  const r = schema.validateConfig(broken);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.includes('duplicate service id aircon')));
  assert.ok(r.errors.some(e => e.includes('weights')));
  assert.ok(r.errors.some(e => e.includes('realCheckout')));
  assert.ok(r.errors.some(e => e.includes('locale keys mismatch')));
  assert.ok(r.errors.some(e => e.includes('integration invalid')));
});

test('schema validates offers and parsed conditions', async () => {
  const { schema } = await load();
  assert.equal(schema.validateOffer({ id: 'x' }).ok, false);
  assert.equal(schema.validateParsedCondition({ raw: 'q', missing: [], date: '2026-13-99', maxBudget: -1 }).ok, false);
  assert.equal(schema.validateParsedCondition({ raw: 'q', missing: ['location'], date: '2026-12-19', maxBudget: 100000, time: '오전', intent: 'compare' }).ok, true);
});

test('stored state sanitizer drops unknown ids, caps compare at 3 and clamps filters', async () => {
  const { meta, schema } = await load();
  const raw = {
    lang: 'xx', role: 'superadmin', filters: { minPrice: '-5', maxPrice: 'abc', minRating: '4.5', maxDistance: '8' },
    favorites: ['offer-home', 'offer-home', 'nope', 'aircon'],
    compare: ['offer-home', 'offer-aircon', 'offer-towel', 'offer-flight', 'bad'],
    recent: ['a', '', 3, 'b'], savedConditions: [{ raw: 'q', missing: [] }, { raw: '' }],
    parsed: { raw: 'q', missing: [], maxBudget: 999999999999 },
  };
  const out = JSON.parse(JSON.stringify(schema.sanitizeStoredState(meta, raw).value));
  assert.equal(out.lang, 'ko'); assert.equal(out.role, 'user');
  assert.deepEqual(out.filters, { minPrice: '', maxPrice: '', minRating: '4.5', maxDistance: '8' });
  assert.deepEqual(out.favorites, ['offer-home', 'aircon']);
  assert.equal(out.compare.length, 3);
  assert.deepEqual(out.recent, ['a', 'b']);
  assert.equal(out.savedConditions.length, 1);
  assert.equal(out.parsed, null);
});
