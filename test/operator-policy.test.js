import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTOMATION_ACTIONS, ENTITIES, authorize, authorizeAdminArea, capabilitiesFor, isOperatorRole, maskRecords, maskPhone
} from '../platform/lib/operator/operator-policy.mjs';

test('ADMIN may run every automation action on every entity', () => {
  for (const op of AUTOMATION_ACTIONS) {
    for (const entity of ENTITIES) {
      const result = authorize({ role: 'ADMIN', op, entity });
      assert.equal(result.ok, true, `${op}/${entity}`);
    }
  }
  assert.equal(authorize({ role: 'admin', op: 'deleteRecord', entity: 'orders' }).ok, true);
});

test('MANAGER cannot sync orders, delete records or touch customer orders', () => {
  assert.equal(authorize({ role: 'MANAGER', op: 'listRecords', entity: 'products' }).ok, true);
  assert.equal(authorize({ role: 'MANAGER', op: 'createRecord', entity: 'suppliers' }).ok, true);
  assert.equal(authorize({ role: 'MANAGER', op: 'syncProducts', entity: null }).ok, true);
  assert.deepEqual(authorize({ role: 'MANAGER', op: 'syncOrders' }), { ok: false, code: 'ACTION_FORBIDDEN', mask: [] });
  assert.deepEqual(authorize({ role: 'MANAGER', op: 'deleteRecord', entity: 'products' }), { ok: false, code: 'ACTION_FORBIDDEN', mask: [] });
  assert.deepEqual(authorize({ role: 'MANAGER', op: 'listRecords', entity: 'orders' }), { ok: false, code: 'ENTITY_FORBIDDEN', mask: [] });
});

test('GUEST can read products only and can never write', () => {
  assert.equal(authorize({ role: 'GUEST', op: 'summary' }).ok, true);
  assert.equal(authorize({ role: 'GUEST', op: 'listRecords', entity: 'products' }).ok, true);
  assert.equal(authorize({ role: 'GUEST', op: 'listRecords', entity: 'suppliers' }).ok, false);
  assert.equal(authorize({ role: 'GUEST', op: 'createRecord', entity: 'products' }).ok, false);
  assert.equal(authorize({ role: 'GUEST', op: 'syncProducts' }).ok, false);
});

test('unknown roles, actions and entities are rejected with a specific code', () => {
  assert.equal(authorize({ role: 'ROOT', op: 'summary' }).code, 'ROLE_UNKNOWN');
  assert.equal(authorize({ role: '', op: 'summary' }).code, 'ROLE_UNKNOWN');
  assert.equal(authorize({ role: 'ADMIN', op: 'dropDatabase' }).code, 'ACTION_UNKNOWN');
  assert.equal(authorize({ role: 'ADMIN', op: 'listRecords', entity: 'payments' }).code, 'ENTITY_UNKNOWN');
  assert.equal(isOperatorRole('ADMIN'), true);
  assert.equal(isOperatorRole('MANAGER'), true);
  assert.equal(isOperatorRole('GUEST'), true);
  assert.equal(isOperatorRole('OWNER'), false);
});

test('admin areas are separate from automation actions', () => {
  assert.equal(authorizeAdminArea('ADMIN', 'users').ok, true);
  assert.equal(authorizeAdminArea('ADMIN', 'sessions').ok, true);
  assert.equal(authorizeAdminArea('MANAGER', 'users').ok, false);
  assert.equal(authorizeAdminArea('GUEST', 'sessions').ok, false);
  assert.equal(authorizeAdminArea('ADMIN', 'billing').ok, false);
});

test('capabilities mirror the policy without granting extra rights', () => {
  const admin = capabilitiesFor('ADMIN');
  assert.deepEqual(admin.actions, AUTOMATION_ACTIONS.slice());
  assert.deepEqual(admin.entities.orders, ['read', 'write', 'delete']);

  const manager = capabilitiesFor('MANAGER');
  assert.equal(manager.actions.includes('syncOrders'), false);
  assert.equal(manager.actions.includes('deleteRecord'), false);
  assert.deepEqual(Object.keys(manager.entities).sort(), ['products', 'suppliers']);

  const guest = capabilitiesFor('GUEST');
  assert.deepEqual(guest.actions, ['summary', 'listRecords']);
  assert.deepEqual(guest.entities, { products: ['read'] });

  assert.equal(capabilitiesFor('NOPE').ok, false);
});

test('customer phone numbers are masked without touching other fields', () => {
  const records = [
    { 주문ID: 'A-1', 고객연락처: '010-1234-5678', 메모: '문 앞' },
    { 주문ID: 'A-2', 고객연락처: '01098765432' }
  ];
  const masked = maskRecords('orders', records, ['orders.고객연락처']);
  assert.equal(masked[0]['고객연락처'], '010-****-5678');
  assert.equal(masked[1]['고객연락처'], '010-****-5432');
  assert.equal(masked[0]['메모'], '문 앞');
  assert.equal(records[0]['고객연락처'], '010-1234-5678');
  assert.equal(maskRecords('products', records, ['orders.고객연락처']), records);
  assert.equal(maskPhone(''), '');
  assert.equal(maskPhone('123'), '12***');
});
