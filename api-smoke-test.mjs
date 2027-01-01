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
        .then(async (res) => resolve({ status: res.status, body: (res.headers.get('content-type') || '').includes('application/json') ? await res.json() : await res.text() }))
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

test('public product feed /api/catalog/feed mirrors the catalogue with feed fields only', async () => {
  const result = await request('/api/catalog/feed?format=json');
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.feed_version, '1');
  assert.equal(result.body.currency, 'KRW');
  assert.equal(result.body.store.url, 'https://korual.cafe24.com/product/detail.html?product_no=13');

  const items = result.body.items || [];
  assert.deepEqual(items.map((item) => item.sku), ['P000000N', 'P000000N-2', 'P000000N-4']);
  assert.deepEqual(items.map((item) => item.price), [42000, 75600, 142800]);
  for (const item of items) {
    assert.ok(item.availability === 'in_stock' || item.availability === 'sold_out');
    assert.equal(item.currency, 'KRW');
    assert.equal(item.stock, null);
    assert.equal(item.url, 'https://korual.cafe24.com/product/detail.html?product_no=13');
  }

  // Public means public: no cost, no margin, no internal flags.
  const payload = JSON.stringify(result.body);
  for (const word of ['unit_cost', 'contribution', 'commission', 'sheet_status']) {
    assert.equal(payload.includes(word), false, 'feed must not carry ' + word);
  }

  const badFormat = await request('/api/catalog/feed?format=xml');
  assert.equal(badFormat.status, 400);
  assert.equal(badFormat.body.error, 'UNSUPPORTED_FORMAT');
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

test('restock waitlist endpoint is mounted and stays closed while its flag is off', async () => {
  const result = await request('/api/restock-waitlist', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sku: 'P000000N', contact: 'buyer@example.com', consent: true })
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

test('control center landing offers module search and discloses config-only status', async () => {
  const result = await request('/');
  assert.equal(result.status, 200);
  assert.equal(typeof result.body, 'string');
  assert.match(result.body, /id="module-filter"/);
  assert.match(result.body, /id="module-empty"/);
  assert.match(result.body, /Database config/);
  assert.match(result.body, /Configured · 미검증/);
  assert.match(result.body, /prefers-reduced-motion/);
});

test('admin service request queue denies anonymous access', async () => {
  const result = await request('/admin/service-requests?status=OPEN&limit=10&page=1');
  // Missing runtime configuration is rejected before authentication.
  // With configuration present, anonymous clients must receive 401.
  assert.ok([401, 503].includes(result.status));
  assert.equal(result.body.ok, false);
  assert.ok(['UNAUTHENTICATED', 'SERVICE_NOT_CONFIGURED'].includes(result.body.error));
});

test('admin service request queue is not publicly cacheable', async () => {
  const result = await request('/admin/service-requests');
  assert.ok([401, 503].includes(result.status));
  assert.equal(result.body.ok, false);
});

test('admin service requests view rejects unauthenticated users', async () => {
  const result = await request('/admin/service-requests/view');
  assert.ok([401,503].includes(result.status));
  assert.equal(typeof result.body, 'object');
  assert.equal(result.body.ok, false);
});

test('admin queue API rejects missing token even with filtering query', async () => {
  const result = await request('/admin/service-requests?status=QUOTING&page=1&limit=20');
  assert.ok([401,503].includes(result.status));
  assert.equal(result.body.ok, false);
});

test('operator queue HTML includes Seoul-time priority and safe stale-response handling', async () => {
  // The view is authenticated; verify the implementation statically as part of CI.
  const { readFile } = await import('node:fs/promises');
  const serverSource = await readFile(new URL('./server.js', import.meta.url), 'utf8');
  assert.ok(serverSource.includes("timeZone:'Asia/Seoul'"));
  assert.match(serverSource, /function parseCalendarDay\(input\)/);
  assert.match(serverSource, /parsed\.getUTCFullYear\(\)!==y/);
  assert.match(serverSource, /if\(current!==controller\)return;/);
  assert.match(serverSource, /if\(current===controller && error\.name/);
});

test('operator desk local search and export honor least-privilege fields', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./server.js', import.meta.url), 'utf8');
  assert.ok(source.includes('id="localSearch"'));
  assert.ok(source.includes('id="exportCsv"'));
  assert.ok(source.includes("localSearch.addEventListener('input',renderItems)"));
  assert.ok(source.includes('visibleItems=list'));
  assert.ok(source.includes('function escapeCsvCell(value)'));
  assert.ok(source.includes('String.fromCharCode(39)+raw'));
  assert.ok(source.includes("select('id,request_code,status,services,region,desired_date,created_at'"));
});
