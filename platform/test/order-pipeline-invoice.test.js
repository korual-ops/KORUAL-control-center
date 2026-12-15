/* 3단계 '송장 등록'이 나가는 길.
 *
 * 보드의 입력칸은 새 API를 만들지 않는다. 운영자 BFF의 기존 쓰기 경로
 * (`POST /api/operator/automation/updateRecord`)로만 시트를 고치고, 그 앞에는
 * 세션·CSRF·권한·감사·멱등성·게이트웨이가 그대로 있다. 여기서 확인하는 것은
 * 그 경계이지 Apps Script의 동작이 아니다(게이트웨이는 가짜다).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from '../../test/helpers/operator-harness.mjs';

const ORDER_ID = 'ORD-20261215-000001';
const INVOICE = '5123-4401';

function body() {
  return { payload: { entity: 'orders', id: ORDER_ID, record: { '송장번호': INVOICE } } };
}

test('ADMIN이 송장번호를 등록하면 게이트웨이에 그 한 칸만 도착한다', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie, jar } = await app.login('admin@korual.test');

  const response = await app.request('/operator/api/automation/updateRecord', {
    method: 'POST', cookie, csrf: jar.korual_csrf_dev,
    headers: { 'idempotency-key': 'cc-invoice-' + ORDER_ID + '-' + INVOICE },
    body: body()
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].action, 'updateRecord');
  assert.deepEqual(app.calls[0].payload, {
    entity: 'orders',
    id: ORDER_ID,
    record: { '송장번호': INVOICE }
  });

  const audit = app.db.rows('operator_audit_log');
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'updateRecord');
  assert.equal(audit[0].entity, 'orders');
  assert.equal(audit[0].record_id, ORDER_ID);
  assert.equal(audit[0].outcome, 'allowed');
});

test('같은 키로 다시 눌러도 시트를 두 번 고치지 않는다', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie, jar } = await app.login('admin@korual.test');
  const send = () => app.request('/operator/api/automation/updateRecord', {
    method: 'POST', cookie, csrf: jar.korual_csrf_dev,
    headers: { 'idempotency-key': 'cc-invoice-' + ORDER_ID + '-' + INVOICE },
    body: body()
  });

  const first = await send();
  const second = await send();
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('idempotency-control'), 'replay');
  assert.equal(app.calls.length, 1, '게이트웨이는 한 번만 호출된다');
});

test('MANAGER·GUEST는 주문 행을 고칠 수 없다', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  for (const email of ['manager@korual.test', 'guest@korual.test']) {
    const { cookie, jar } = await app.login(email);
    const response = await app.request('/operator/api/automation/updateRecord', {
      method: 'POST', cookie, csrf: jar.korual_csrf_dev,
      headers: { 'idempotency-key': 'cc-invoice-' + ORDER_ID + '-' + INVOICE },
      body: body()
    });
    assert.equal(response.status, 403, email);
    // MANAGER는 쓰기 권한은 있지만 주문 엔티티가 없고, GUEST는 쓰기 자체가 없다.
    assert.ok(['ENTITY_FORBIDDEN', 'ACTION_FORBIDDEN'].includes(response.body.error), email + ': ' + response.body.error);
  }
  assert.equal(app.calls.length, 0);
});

test('CSRF 토큰 없이는 송장번호가 나가지 않는다', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { cookie } = await app.login('admin@korual.test');
  const response = await app.request('/operator/api/automation/updateRecord', {
    method: 'POST', cookie,
    headers: { 'idempotency-key': 'cc-invoice-' + ORDER_ID + '-' + INVOICE },
    body: body()
  });
  assert.equal(response.status, 403);
  assert.equal(response.body.error, 'CSRF_INVALID');
  assert.equal(app.calls.length, 0);
});
