import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultMcpHandler, MCP_TOOLS } from '../lib/korual-mcp.mjs';
import { publicCatalog } from '../lib/catalog.mjs';

const QUOTE_URL = 'https://korual-control-center.vercel.app/product#quoteForm';

function callTool(handler, name, args) {
  return call(handler, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } })
    .then((r) => ({ status: r.status, isError: r.body.result.isError, payload: JSON.parse(r.body.result.content[0].text), raw: r.body.result.content[0].text }));
}

function call(handler, body, method='POST') {
  return new Promise((resolve) => {
    const req = { method, query: {}, body };
    const res = {
      statusCode: 0,
      setHeader() {},
      status(c) { this.statusCode = c; return this; },
      json(x) { resolve({ status: this.statusCode, body: x }); },
      end() { resolve({ status: this.statusCode }); },
    };
    handler.handle(req, res);
  });
}

test('MCP exposes read-only tools', async () => {
  const h = createDefaultMcpHandler({ loadCatalog: async () => ({ product: { name: 'KORUAL' } }) });
  const r = await call(h, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.result.tools.map(t => t.name), MCP_TOOLS.map(t => t.name));
  // 4번째 도구: korual_quote_estimate (읽기 전용).
  assert.deepEqual(r.body.result.tools.map(t => t.name), ['korual_catalog', 'korual_site_status', 'korual_b2b_guide', 'korual_quote_estimate']);
  const estimate = r.body.result.tools.find(t => t.name === 'korual_quote_estimate');
  assert.match(estimate.description, /단가표/);
  assert.match(estimate.description, /lower_tier/);
  assert.match(estimate.description, /higher_tier/);
  assert.equal(estimate.inputSchema.type, 'object');
  assert.equal(estimate.inputSchema.properties.quantity.type, 'integer');
  assert.equal(estimate.inputSchema.properties.quantity.minimum, 1);
  assert.deepEqual(estimate.inputSchema.required, ['quantity']);
});

test('MCP initialize and catalog call', async () => {
  const h = createDefaultMcpHandler({ loadCatalog: async () => ({ product: { name: 'KORUAL' }, price_source: 'internal' }) });
  const init = await call(h, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.body.result.serverInfo.name, 'korual-mcp');
  const r = await call(h, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'korual_catalog', arguments: {} } });
  const payload = JSON.parse(r.body.result.content[0].text);
  assert.equal(payload.ok, true);
  assert.equal(payload.catalog.price_source, undefined);
});

test('MCP rejects malformed request', async () => {
  const h = createDefaultMcpHandler();
  const r = await call(h, { nope: true });
  assert.equal(r.status, 400);
});

test('MCP blocks unknown tools and malformed params', async () => {
  const h = createDefaultMcpHandler({ loadCatalog: async () => ({}) });
  const bad = await call(h, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nope', arguments: {} } });
  const payload = JSON.parse(bad.body.result.content[0].text);
  assert.equal(payload.error, 'UNKNOWN_TOOL');
  const arr = await call(h, []);
  assert.equal(arr.status, 400);
});

test('MCP rate limit returns 429', async () => {
  let allowed = false;
  const limiter = { hit: async () => ({ allowed, retryAfterSeconds: 12 }) };
  const h = createDefaultMcpHandler({ limiter, loadCatalog: async () => ({}) });
  const r = await call(h, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(r.status, 429);
});

test('MCP catalog filters by sku and B2B returns tiers', async () => {
  const catalog = { product: { name: 'KORUAL' }, variants: [{ sku: 'P000000N', price: 42000 }, { sku: 'P000000N-2', price: 75600 }], b2b: { tiers: [{ quantity: 100, amount: 800000 }] } };
  const h = createDefaultMcpHandler({ loadCatalog: async () => catalog });
  const r = await call(h, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'korual_catalog', arguments: { sku: 'P000000N-2' } } });
  const payload = JSON.parse(r.body.result.content[0].text);
  assert.equal(payload.catalog.variants.length, 1);
  assert.equal(payload.catalog.variants[0].sku, 'P000000N-2');
  const b = await call(h, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'korual_b2b_guide', arguments: {} } });
  const bp = JSON.parse(b.body.result.content[0].text);
  assert.equal(bp.b2b.tiers[0].amount, 800000);
});

test('MCP b2b guide points at the real quote form and site status lists public endpoints', async () => {
  const h = createDefaultMcpHandler({ loadCatalog: async () => ({ product: { name: 'KORUAL' } }) });
  const b = await call(h, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'korual_b2b_guide', arguments: {} } });
  const bp = JSON.parse(b.body.result.content[0].text);
  assert.equal(bp.url, 'https://korual-control-center.vercel.app/product#quoteForm');
  assert.equal(JSON.stringify(bp).includes('#match'), false);
  const s = await call(h, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'korual_site_status', arguments: {} } });
  const sp = JSON.parse(s.body.result.content[0].text);
  assert.equal(sp.ok, true);
  assert.equal(sp.pages.product, 'https://korual-control-center.vercel.app/product');
  assert.equal(sp.pages.ai, 'https://korual-control-center.vercel.app/ai');
  assert.equal(sp.pages.llms, 'https://korual-control-center.vercel.app/llms.txt');
  assert.equal(sp.endpoints.catalog, 'https://korual-control-center.vercel.app/api/catalog');
  assert.equal(sp.endpoints.feed, 'https://korual-control-center.vercel.app/api/catalog/feed');
  assert.equal(sp.endpoints.ai, 'https://korual-control-center.vercel.app/api/ai');
  assert.match(bp.summary, /korual_quote_estimate/);
});

/* ---- korual_quote_estimate: 공개 B2B 단가표 견적 계산 ----------------------- */

test('korual_quote_estimate: 실제 공개 카탈로그의 단가표 수량이면 총액·장당 단가를 계산한다', async () => {
  const h = createDefaultMcpHandler({ loadCatalog: async () => publicCatalog() });
  const expected = [[10, 85000, 8500], [30, 249000, 8300], [50, 405000, 8100], [100, 800000, 8000]];
  for (const [quantity, amount, perUnit] of expected) {
    const r = await callTool(h, 'korual_quote_estimate', { quantity });
    assert.equal(r.status, 200);
    assert.equal(r.isError, false);
    assert.deepEqual(r.payload, {
      ok: true,
      matched: true,
      quantity,
      amount,
      per_unit: perUnit,
      vat: '별도',
      shipping: '포함',
      notice: '정확한 견적·납기는 담당자 확인 후 확정됩니다.',
      quote_url: QUOTE_URL,
    });
  }
});

test('korual_quote_estimate: 단가표에 없는 수량은 가장 가까운 아래·위 단가표 수량과 안내를 돌려준다', async () => {
  const h = createDefaultMcpHandler({ loadCatalog: async () => publicCatalog() });
  const tiers = [
    { quantity: 10, amount: 85000 },
    { quantity: 30, amount: 249000 },
    { quantity: 50, amount: 405000 },
    { quantity: 100, amount: 800000 },
  ];
  const cases = [
    // [요청 수량, 가장 가까운 아래, 가장 가까운 위]
    [1, null, { quantity: 10, amount: 85000, per_unit: 8500 }],
    [5, null, { quantity: 10, amount: 85000, per_unit: 8500 }],
    [25, { quantity: 10, amount: 85000, per_unit: 8500 }, { quantity: 30, amount: 249000, per_unit: 8300 }],
    [75, { quantity: 50, amount: 405000, per_unit: 8100 }, { quantity: 100, amount: 800000, per_unit: 8000 }],
    [200, { quantity: 100, amount: 800000, per_unit: 8000 }, null],
    [500, { quantity: 100, amount: 800000, per_unit: 8000 }, null],
    [1000, { quantity: 100, amount: 800000, per_unit: 8000 }, null],
  ];
  for (const [quantity, lower, higher] of cases) {
    const r = await callTool(h, 'korual_quote_estimate', { quantity });
    assert.equal(r.status, 200);
    assert.equal(r.isError, false);
    assert.deepEqual(r.payload, {
      ok: true,
      matched: false,
      quantity,
      lower_tier: lower,
      higher_tier: higher,
      available_tiers: tiers,
      message: '단가표(10·30·50·100장)에 없는 수량입니다. 임의로 가까운 수량의 단가를 적용하지 않으며, 견적은 B2B 견적 요청으로 접수해 주세요.',
      quote_url: QUOTE_URL,
    }, String(quantity));
    // 이 수량의 금액(amount)은 돌려주지 않는다 — 아래·위 수량의 참고 금액만 있다.
    assert.equal(Object.prototype.hasOwnProperty.call(r.payload, 'amount'), false, String(quantity));
    assert.equal(Object.prototype.hasOwnProperty.call(r.payload, 'per_unit'), false, String(quantity));
  }
});

test('korual_quote_estimate: 단가표 행 순서가 달라도 가장 가까운 아래·위 수량을 고른다', async () => {
  const reversed = [
    { quantity: 100, amount: 800000 },
    { quantity: 50, amount: 405000 },
    { quantity: 30, amount: 249000 },
    { quantity: 10, amount: 85000 },
  ];
  const h = createDefaultMcpHandler({ loadCatalog: async () => ({ b2b: { tiers: reversed } }) });
  const r = await callTool(h, 'korual_quote_estimate', { quantity: 75 });
  assert.equal(r.payload.matched, false);
  assert.deepEqual(r.payload.lower_tier, { quantity: 50, amount: 405000, per_unit: 8100 });
  assert.deepEqual(r.payload.higher_tier, { quantity: 100, amount: 800000, per_unit: 8000 });
  assert.deepEqual(r.payload.available_tiers, reversed);
});

test('korual_quote_estimate: 잘못된 수량은 카탈로그를 부르지 않고 INVALID_QUANTITY 오류', async () => {
  let loads = 0;
  const h = createDefaultMcpHandler({ loadCatalog: async () => { loads += 1; return publicCatalog(); } });
  const badArgs = [{}, { quantity: 0 }, { quantity: -5 }, { quantity: 2.5 }, { quantity: '100' }, { quantity: null }, { quantity: true }, { quantity: [100] }, { quantity: { n: 100 } }];
  for (const args of badArgs) {
    const r = await callTool(h, 'korual_quote_estimate', args);
    assert.equal(r.status, 200);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.deepEqual(r.payload, { ok: false, error: 'INVALID_QUANTITY' }, JSON.stringify(args));
  }
  assert.equal(loads, 0, 'invalid quantity must not load the catalog');
});

test('korual_quote_estimate: 응답에 원가·마진 같은 내부 필드를 싣지 않는다', async () => {
  const dirty = {
    price_source: 'internal',
    economics: { margin: 0.9 },
    margin: 99,
    cost: 100,
    product: { name: 'KORUAL', unit_cost: 8800 },
    b2b: {
      tiers: [
        { quantity: 100, amount: 800000, unit_cost: 51000, contribution: 700000, margin_pct: 88, price_source: 'x', savings: { savings_total: 1 } },
      ],
    },
  };
  const h = createDefaultMcpHandler({ loadCatalog: async () => dirty });
  const matched = await callTool(h, 'korual_quote_estimate', { quantity: 100 });
  assert.equal(matched.isError, false);
  assert.equal(matched.payload.amount, 800000);
  assert.equal(matched.payload.per_unit, 8000);
  for (const secret of ['unit_cost', 'margin', 'contribution', 'price_source', 'economics', 'cost', 'savings']) {
    assert.equal(matched.raw.includes(secret), false, secret + ' must not leak: ' + matched.raw);
  }
  assert.deepEqual(Object.keys(matched.payload).sort(), ['amount', 'matched', 'notice', 'ok', 'per_unit', 'quantity', 'quote_url', 'shipping', 'vat']);

  const missed = await callTool(h, 'korual_quote_estimate', { quantity: 25 });
  assert.deepEqual(missed.payload.available_tiers, [{ quantity: 100, amount: 800000 }]);
  assert.equal(missed.payload.lower_tier, null);
  assert.deepEqual(missed.payload.higher_tier, { quantity: 100, amount: 800000, per_unit: 8000 });
  for (const secret of ['unit_cost', 'margin', 'contribution', 'price_source', 'economics', 'cost', 'savings']) {
    assert.equal(missed.raw.includes(secret), false, secret + ' must not leak: ' + missed.raw);
  }
  assert.deepEqual(Object.keys(missed.payload).sort(), ['available_tiers', 'higher_tier', 'lower_tier', 'matched', 'message', 'ok', 'quantity', 'quote_url']);
});

test('korual_quote_estimate: 카탈로그에 단가표가 없거나 행이 이상하면 버리고, 로드 실패는 오류로 돌려준다', async () => {
  // 카탈로그에 b2b 단가표가 없는 경우(행이 비정상인 경우 포함).
  const weirdRows = [null, 42, { quantity: 0, amount: 100 }, { quantity: 10, amount: -1 }, { quantity: 'x', amount: 1 }, { quantity: 30, amount: 249000 }];
  const h = createDefaultMcpHandler({ loadCatalog: async () => ({ b2b: { tiers: weirdRows } }) });
  const r = await callTool(h, 'korual_quote_estimate', { quantity: 30 });
  assert.equal(r.payload.matched, true);
  assert.equal(r.payload.amount, 249000);
  const r2 = await callTool(h, 'korual_quote_estimate', { quantity: 50 });
  assert.equal(r2.payload.matched, false);
  assert.deepEqual(r2.payload.available_tiers, [{ quantity: 30, amount: 249000 }]);
  assert.deepEqual(r2.payload.lower_tier, { quantity: 30, amount: 249000, per_unit: 8300 });
  assert.equal(r2.payload.higher_tier, null);
  assert.match(r2.payload.message, /^단가표\(30장\)에 없는 수량입니다\./);

  for (const empty of [{}, { b2b: {} }, { b2b: { tiers: 'nope' } }, { b2b: { tiers: null } }]) {
    const h2 = createDefaultMcpHandler({ loadCatalog: async () => empty });
    const e = await callTool(h2, 'korual_quote_estimate', { quantity: 100 });
    assert.equal(e.isError, false);
    assert.equal(e.payload.matched, false);
    assert.deepEqual(e.payload.available_tiers, []);
    assert.equal(e.payload.lower_tier, null);
    assert.equal(e.payload.higher_tier, null);
    assert.equal(e.payload.message, '단가표를 불러오지 못해 이 수량의 단가를 계산할 수 없습니다. B2B 견적 요청으로 접수해 주세요.');
  }

  // 카탈로그 로드 실패 → 공통 catch의 오류 결과.
  const failing = createDefaultMcpHandler({ loadCatalog: async () => { throw new Error('CATALOG_UNAVAILABLE'); } });
  const f = await callTool(failing, 'korual_quote_estimate', { quantity: 100 });
  assert.equal(f.isError, true);
  assert.deepEqual(f.payload, { ok: false, error: 'CATALOG_UNAVAILABLE' });
});
