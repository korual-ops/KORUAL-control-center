import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEntry, canonicalJson, completeAudit, payloadHash, requireAudit, writeAudit } from '../platform/lib/operator/operator-audit.mjs';
import { createFakeSupabase } from './helpers/fake-supabase.mjs';

test('canonical JSON is stable across key order and hashes raw payloads away', () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }));
  assert.equal(canonicalJson({ a: [1, { d: 4, c: 3 }] }), '{"a":[1,{"c":3,"d":4}]}');
  assert.equal(payloadHash({ a: 1, b: 2 }), payloadHash({ b: 2, a: 1 }));
  assert.notEqual(payloadHash({ a: 1 }), payloadHash({ a: 2 }));
});

test('an audit entry never carries the raw payload', () => {
  const entry = buildEntry({
    actorUserId: 'user-1',
    actorRole: 'ADMIN',
    sessionRowId: 'session-1',
    action: 'updateRecord',
    entity: 'orders',
    recordId: 'ORD-1',
    outcome: 'allowed',
    statusCode: 200,
    payload: { entity: 'orders', record: { 고객연락처: '010-1234-5678' } },
    changedKeys: ['고객연락처'],
    ip: '10.0.0.1',
    userAgent: 'x'.repeat(400)
  });
  assert.equal(entry.action, 'updateRecord');
  assert.equal(entry.outcome, 'allowed');
  assert.equal(entry.status_code, 200);
  assert.equal(entry.user_agent.length, 300);
  assert.deepEqual(entry.changed_keys, ['고객연락처']);
  assert.match(entry.payload_hash, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(entry).includes('010-1234-5678'), false);
});

test('a successful write returns the row id', async () => {
  const db = createFakeSupabase();
  const written = await writeAudit(db, { action: 'summary', outcome: 'allowed' });
  assert.equal(written.ok, true);
  assert.ok(written.id);
  assert.equal(db.rows('operator_audit_log').length, 1);
});

test('a failed audit write is reported, and destructive actions fail closed', async () => {
  const db = createFakeSupabase();
  db.failNext = 'network down';
  const written = await writeAudit(db, { action: 'summary', outcome: 'allowed' });
  assert.equal(written.ok, false);

  db.failNext = 'network down';
  await assert.rejects(() => requireAudit(db, { action: 'deleteRecord', outcome: 'allowed' }), /AUDIT_UNAVAILABLE/);
});

test('completion patches only the allowed columns', async () => {
  const db = createFakeSupabase();
  const written = await writeAudit(db, { action: 'listRecords', outcome: 'allowed' });
  await completeAudit(db, written.id, { statusCode: 200, upstreamStatus: 200, latencyMs: 42, outcome: 'allowed' });
  const [row] = db.rows('operator_audit_log');
  assert.equal(row.status_code, 200);
  assert.equal(row.upstream_status, 200);
  assert.equal(row.latency_ms, 42);
  await completeAudit(db, null, { statusCode: 500 });
  assert.equal(db.rows('operator_audit_log').length, 1);
});
