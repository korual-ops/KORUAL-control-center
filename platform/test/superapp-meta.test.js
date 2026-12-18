import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

async function loadMeta() {
  const source = await readFile(new URL('../meta.js', import.meta.url), 'utf8');
  const context = { window: {} };
  vm.runInNewContext(source, context);
  return context.window.KORUAL_META;
}

test('superapp meta exposes KORUAL_CONFIG and all required P0 sections', async () => {
  const meta = await loadMeta();
  assert.equal(meta.brand.name, 'KORUAL');
  const cfg = meta.config;
  for (const key of ['BRAND','VERSION','NAVIGATION','CATEGORIES','SERVICES','BANNERS','TRANSLATIONS','SUPPORTED_LOCALES','CURRENCIES','MEMBERSHIP','USER_ROLES','FEATURE_FLAGS','PUBLIC_API_PATHS','SEO','FILTER_SCHEMAS','RECOMMENDATION_WEIGHTS','STATUS_LABELS','VALIDATION_RULES']) {
    assert.ok(cfg[key] !== undefined, `missing KORUAL_CONFIG.${key}`);
  }
  assert.equal(meta.categories.length, 7);
  assert.equal(new Set(meta.categories.map(c => c.id)).size, 7);
});

test('legacy nine IDs are preserved and services carry required fields', async () => {
  const meta = await loadMeta();
  const services = meta.config.SERVICES;
  const ids = new Set(services.map(s => s.id));
  for (const legacy of ['home','aircon','move','repair','interior','moving','travel','charter','business']) {
    assert.ok(ids.has(legacy), `legacy service id ${legacy} must stay`);
  }
  for (const s of services) {
    assert.ok(s.id && s.ko && s.status, `service shape: ${JSON.stringify(s)}`);
    assert.ok(['available','inquiry','planned'].includes(s.status));
  }
  for (const c of meta.categories) {
    for (const field of ['id','parentId','slug','name','description','image','icon','keywords','sortOrder','enabled','availabilityStatus','actionType','route']) {
      assert.ok(c[field] !== undefined, `${c.id}.${field}`);
    }
  }
});

test('recommendation weights total 100 and support five languages', async () => {
  const meta = await loadMeta();
  const total = meta.recommendationWeights.reduce((sum, w) => sum + w.weight, 0);
  assert.equal(total, 100);
  assert.deepEqual(Object.keys(meta.locales), ['ko','en','zh','ja','vi']);
  const koKeys = Object.keys(meta.locales.ko.strings).sort();
  for (const lang of ['en','zh','ja','vi']) {
    const keys = Object.keys(meta.locales[lang].strings).sort();
    assert.deepEqual(keys, koKeys, `${lang} translation keys must match ko`);
  }
  assert.equal(meta.membership.tiers.map(t => `${t.name}:${t.discountPct}`).join(','), 'BRZ:3,SLV:5,GLD:7,BLK:10');
  assert.equal(meta.membership.requiresServerVerification, true);
});

test('integration and transaction flags are honest and no secrets are embedded', async () => {
  const meta = await loadMeta();
  assert.equal(meta.featureFlags.realCheckout, false);
  assert.equal(meta.featureFlags.realBooking, false);
  assert.equal(meta.featureFlags.realPayments, false);
  assert.ok(meta.integrations.every(i => i.status && i.status !== 'CONNECTED' || i.id === 'google_sheets'));
  const source = await readFile(new URL('../meta.js', import.meta.url), 'utf8');
  assert.equal(/sk-[A-Za-z0-9]{10,}|Bearer\s+[A-Za-z0-9._-]{10,}|KORUAL_GAS_SECRET\s*[:=]\s*['"][^'"]+/.test(source), false);
});
