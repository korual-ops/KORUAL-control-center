import assert from 'node:assert/strict';
import test from 'node:test';

process.env.VERCEL = '1';
process.env.JWT_SECRET = 'test-only-secret';
// The runtime-config gate answers 503 before routing when Supabase is unset, so
// these two tests only passed because CI's job environment happened to supply
// SUPABASE_URL / SUPABASE_SECRET_KEY. Pin dummies here so a clean checkout gets
// the same 119/119 as CI, and so a developer's real .env is never exercised
// (dotenv does not override values that are already set).
process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SECRET_KEY ||= 'test-only-secret-key';

const { default: app } = await import('./server.js');

function request(path, options = {}) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const address = server.address();
      fetch(`http://127.0.0.1:${address.port}${path}`, options)
        .then(async (res) => resolve({ status: res.status, body: await res.json() }))
        .catch(reject)
        .finally(() => server.close());
    });
    server.on('error', reject);
  });
}

test('health endpoint', async () => {
  const result = await request('/health');
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
});

test('platform summary endpoint', async () => {
  const result = await request('/platform/summary');
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.platform, 'KORUAL Super Platform');
  assert.ok(Array.isArray(result.body.modules));
  assert.ok(result.body.modules.includes('life-services'));
});

test('product catalogue is served with the real product 13 prices', async () => {
  const result = await request('/api/catalog');
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.product.id, 13);
  assert.equal(result.body.product.name, 'KORUAL BATH TOWEL');

  // The sales surface must expose the real product, not a placeholder. If a
  // deployment predates the catalogue, this fails instead of returning 404 HTML.
  const variants = result.body.variants || [];
  assert.deepEqual(variants.map((variant) => variant.sku), ['P000000N', 'P000000N-2', 'P000000N-4']);
  assert.equal(variants[0].price, 42000);
  assert.equal(variants[1].price, 75600);
  assert.equal(variants[2].price, 142800);
  assert.deepEqual(result.body.b2b.tiers.map((tier) => tier.amount), [85000, 249000, 405000, 800000]);

  // Public means public: no cost, no margin.
  const payload = JSON.stringify(result.body);
  assert.equal(payload.includes('unit_cost'), false);
  assert.equal(payload.includes('contribution'), false);
});

test('B2B quote endpoint is mounted and stays closed while its flag is off', async () => {
  const result = await request('/api/b2b-quote', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ quantity: 30 })
  });
  // Mounted on this host and refusing by policy — not a 404 HTML page.
  assert.equal(result.status, 503);
  assert.equal(result.body.ok, false);
  assert.equal(result.body.error, 'FEATURE_DISABLED');
});

test('service request validation rejects missing fields before database access', async () => {
  const result = await request('/service-requests', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ services: ['입주청소'] })
  });
  assert.equal(result.status, 400);
  assert.equal(result.body.ok, false);
  assert.equal(result.body.error, 'INVALID_REGION');
});
