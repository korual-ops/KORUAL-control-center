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
