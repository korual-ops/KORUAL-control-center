import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultMcpHandler, MCP_TOOLS } from '../lib/korual-mcp.mjs';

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
});
