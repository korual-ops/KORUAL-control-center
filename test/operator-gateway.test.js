import test from 'node:test';
import assert from 'node:assert/strict';
import { callAutomationGateway, gatewayConfig, sanitizeAutomationPayload, whitelistResponse } from '../platform/lib/operator/operator-gateway.mjs';

const ENV = {
  KORUAL_INTERNAL_API_TOKEN: 'x'.repeat(40),
  KORUAL_PLATFORM_BASE_URL: 'https://korual-control-center.vercel.app'
};

test('only allowlisted fields survive payload sanitisation', () => {
  const created = sanitizeAutomationPayload('createRecord', {
    entity: 'products',
    record: { SKU: 'P-1', 상품명: '정수기 필터', 원가: 12000, 판매가: 39000, 악성필드: 'drop table', __proto__: { polluted: true } },
    extra: 'ignored'
  });
  assert.equal(created.ok, true);
  assert.deepEqual(created.payload, { entity: 'products', record: { SKU: 'P-1', '상품명': '정수기 필터', '원가': '12000', '판매가': '39000' } });
  assert.equal(created.recordId, 'P-1');
  assert.deepEqual(created.changedKeys, ['SKU', '상품명', '원가', '판매가']);
  assert.equal({}.polluted, undefined);
});

test('a record cannot carry objects, control characters or an oversized value', () => {
  const nested = sanitizeAutomationPayload('createRecord', { entity: 'products', record: { SKU: 'P-1', 상품명: { evil: true } } });
  assert.equal(nested.ok, true);
  assert.equal('상품명' in nested.payload.record, false);

  const controlled = sanitizeAutomationPayload('updateRecord', { entity: 'products', id: 'P-1', record: { 상품명: 'a\u0000b' } });
  assert.equal(controlled.ok, true);
  assert.equal(controlled.payload.record['상품명'], 'ab');

  const long = sanitizeAutomationPayload('updateRecord', { entity: 'products', id: 'P-1', record: { 상품명: 'x'.repeat(1000) } });
  assert.equal(long.payload.record['상품명'].length, 400);
});

test('ids, entities and actions are validated before any upstream call', () => {
  assert.deepEqual(sanitizeAutomationPayload('listRecords', { entity: 'payments' }), { ok: false, code: 'ENTITY_UNKNOWN' });
  assert.deepEqual(sanitizeAutomationPayload('dropRecords', { entity: 'products' }), { ok: false, code: 'ACTION_UNKNOWN' });
  assert.deepEqual(sanitizeAutomationPayload('deleteRecord', { entity: 'products' }), { ok: false, code: 'INVALID_ID' });
  assert.deepEqual(sanitizeAutomationPayload('deleteRecord', { entity: 'products', id: 'x'.repeat(200) }), { ok: false, code: 'INVALID_ID' });
  assert.deepEqual(sanitizeAutomationPayload('createRecord', { entity: 'orders', record: { 주문ID: 'A-1' } }).ok, true);
  assert.deepEqual(sanitizeAutomationPayload('summary', { anything: true }), { ok: true, payload: {}, entity: null, recordId: null, changedKeys: [] });
  assert.deepEqual(sanitizeAutomationPayload('syncOrders', null).payload, {});
});

test('updates send the id separately and never inside the record patch', () => {
  const update = sanitizeAutomationPayload('updateRecord', { entity: 'suppliers', record: { '공급처ID': 'S-9', '상태': '중지', 'x': 'y' } });
  assert.equal(update.ok, true);
  assert.equal(update.recordId, 'S-9');
  assert.deepEqual(update.payload, { entity: 'suppliers', id: 'S-9', record: { '상태': '중지' } });
});

test('the gateway refuses to run without a server-side token and https base', () => {
  assert.deepEqual(gatewayConfig({}), { ok: false, code: 'INTERNAL_AUTH_NOT_CONFIGURED' });
  assert.deepEqual(gatewayConfig({ KORUAL_INTERNAL_API_TOKEN: 'short', KORUAL_PLATFORM_BASE_URL: 'https://a.example' }), { ok: false, code: 'INTERNAL_AUTH_NOT_CONFIGURED' });
  assert.deepEqual(gatewayConfig({ KORUAL_INTERNAL_API_TOKEN: 'x'.repeat(40) }), { ok: false, code: 'GATEWAY_BASE_NOT_CONFIGURED' });
  assert.deepEqual(gatewayConfig({ KORUAL_INTERNAL_API_TOKEN: 'x'.repeat(40), KORUAL_PLATFORM_BASE_URL: 'http://a.example' }), { ok: false, code: 'GATEWAY_BASE_INVALID' });
  const ok = gatewayConfig(ENV);
  assert.equal(ok.ok, true);
  assert.equal(ok.endpoint, 'https://korual-control-center.vercel.app/api/korual');
});

test('the upstream call sends the bearer token and never follows redirects', async () => {
  let seen = null;
  const result = await callAutomationGateway('listRecords', { entity: 'products' }, {
    env: ENV,
    fetch: async (url, options) => {
      seen = { url, options };
      return { status: 200, text: async () => JSON.stringify({ ok: true, records: [{ SKU: 'P-1' }] }) };
    }
  });
  assert.equal(seen.url, 'https://korual-control-center.vercel.app/api/korual');
  assert.equal(seen.options.method, 'POST');
  assert.equal(seen.options.redirect, 'error');
  assert.equal(seen.options.headers.Authorization, 'Bearer ' + 'x'.repeat(40));
  assert.deepEqual(JSON.parse(seen.options.body), { action: 'listRecords', payload: { entity: 'products' } });
  assert.equal(result.status, 200);
  assert.equal(result.body.records.length, 1);
});

test('network failure and timeouts become a 502-level error with a code', async () => {
  await assert.rejects(
    () => callAutomationGateway('summary', {}, { env: ENV, fetch: async () => { throw new Error('ECONNRESET'); } }),
    (error) => error.code === 'UPSTREAM_UNAVAILABLE'
  );
  const abortError = new Error('aborted');
  abortError.name = 'AbortError';
  await assert.rejects(
    () => callAutomationGateway('summary', {}, { env: ENV, fetch: async () => { throw abortError; } }),
    (error) => error.code === 'UPSTREAM_TIMEOUT'
  );
  await assert.rejects(
    () => callAutomationGateway('summary', {}, { env: {}, fetch: async () => ({}) }),
    (error) => error.code === 'INTERNAL_AUTH_NOT_CONFIGURED'
  );
});

test('malformed upstream bodies are contained and responses are whitelisted', async () => {
  const result = await callAutomationGateway('summary', {}, {
    env: ENV,
    fetch: async () => ({ status: 200, text: async () => '<html>oops</html>' })
  });
  assert.deepEqual(result.body, { ok: false, error: 'BAD_UPSTREAM_RESPONSE' });

  assert.deepEqual(whitelistResponse({ ok: true, records: [], stack: 'secret', spreadsheetId: '1-XY' }), { ok: true, records: [] });
  assert.deepEqual(whitelistResponse(null), { ok: false, error: 'BAD_UPSTREAM_RESPONSE' });
  assert.deepEqual(whitelistResponse([1, 2]), { ok: false, error: 'BAD_UPSTREAM_RESPONSE' });
  assert.deepEqual(whitelistResponse({ ok: true, summary: { products: 3 }, extra: { token: 'x', keep: 1 } }), { ok: true, summary: { products: 3 }, extra: { keep: 1 } });
  assert.equal(whitelistResponse({ records: new Array(3000).fill({ SKU: 'P' }) }).records.length, 2000);
});
