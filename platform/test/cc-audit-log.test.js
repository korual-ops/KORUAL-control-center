/* /cc 활동 로그 — 06 시스템·보안의 '활동 로그' 블록 배선.
 *
 * 1) platform/public/cc/audit-model.js의 순수 변환(빈 상태·이유 코드·20건 상한·
 *    허용된 결과만·대상 표기).
 * 2) menu-model.js의 system 카테고리 항목과 dashboard.html 블록.
 * 3) app.js가 /audit-log를 부르고 표와 메모를 그리는지, 민감 열을 그리지 않는지.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  AUDIT_LIMIT,
  AUDIT_EMPTY_MESSAGE,
  AUDIT_EMPTY_NOTE,
  AUDIT_UNAVAILABLE_MESSAGE,
  AUDIT_OUTCOME_LABELS,
  auditReasonNote,
  auditLogView
} from '../public/cc/audit-model.js';
import { CATEGORIES, categoryById, categoryItemKeys, menuSummary } from '../public/cc/menu-model.js';

const CC = new URL('../public/cc/', import.meta.url);
const read = (name) => readFile(new URL(name, CC), 'utf8');

const R1 = {
  id: 101, occurred_at: '2026-12-26T06:10:00.000Z', actor_role: 'ADMIN', action: 'updateB2BQuote',
  entity: 'b2b_quote_requests', record_id: 'BQ-20261211-AAAAAA', outcome: 'allowed', status_code: 200,
  changed_keys: ['status', 'memo'], latency_ms: 42, upstream_status: 200
};
const R2 = {
  id: 100, occurred_at: '2026-12-26T06:05:00.000Z', actor_role: 'GUEST', action: 'deleteRecord',
  entity: 'orders', record_id: null, outcome: 'denied', status_code: 403, changed_keys: [],
  latency_ms: null, upstream_status: null
};
const R3 = {
  id: 99, occurred_at: '2026-12-26T06:00:00.000Z', actor_role: 'MANAGER', action: 'listRecords',
  entity: null, record_id: 'REC-9', outcome: 'upstream_error', status_code: 502, changed_keys: [],
  latency_ms: 800, upstream_status: 500
};

function bodyWith(items, extra = {}) {
  return Object.assign({
    ok: true, source: 'operator_audit_log', reason: items.length ? null : 'AUDIT_LOG_EMPTY',
    checked_at: '2026-12-26T06:30:00.000Z', count: items.length, items: items
  }, extra);
}

test('auditLogView: no record shows an honest empty state, never fake zeros', () => {
  assert.equal(AUDIT_LIMIT, 20);
  assert.match(AUDIT_EMPTY_MESSAGE, /활동 기록 없음/);
  assert.deepEqual(AUDIT_OUTCOME_LABELS, {
    allowed: '허용', denied: '거부', invalid: '잘못된 요청', upstream_error: '업스트림 오류'
  });

  const view = auditLogView(bodyWith([]));
  assert.equal(view.available, true);
  assert.equal(view.hasData, false);
  assert.equal(view.message, AUDIT_EMPTY_MESSAGE);
  assert.equal(view.checkedAt, '2026-12-26T06:30:00.000Z');
  assert.equal(view.stats, null);
  assert.deepEqual(view.items, []);
  assert.equal(view.note, AUDIT_EMPTY_NOTE);

  // 테이블이 아직 없을 때도 같은 빈 문구에, 이유는 메모로 따로 말한다.
  const missing = auditLogView(bodyWith([], { source: 'unavailable', reason: 'AUDIT_LOG_TABLE_MISSING', count: 0 }));
  assert.equal(missing.message, AUDIT_EMPTY_MESSAGE);
  assert.match(missing.note, /operator_audit_log 테이블이 아직 없습니다/);
  assert.match(missing.note, /마이그레이션 SQL 적용/);

  const unavailable = auditLogView(bodyWith([], { source: 'unavailable', reason: 'AUDIT_LOG_TIMEOUT', count: 0 }));
  assert.equal(unavailable.message, AUDIT_EMPTY_MESSAGE);
  assert.match(unavailable.note, /Supabase 응답이 늦어/);
});

test('auditLogView: API failure is distinguished from an empty log', () => {
  for (const body of [undefined, null, {}, { ok: false, error: 'HTTP_500' }, { ok: true, items: 'nope' }]) {
    const view = auditLogView(body);
    assert.equal(view.available, false, JSON.stringify(body));
    assert.equal(view.hasData, false);
    assert.equal(view.message, AUDIT_UNAVAILABLE_MESSAGE);
    assert.equal(view.checkedAt, '');
    assert.equal(view.stats, null);
    assert.deepEqual(view.items, []);
  }
  const failed = auditLogView({ ok: false, error: 'AUDIT_LOG_UNAVAILABLE', reason: 'AUDIT_LOG_UNAVAILABLE' });
  assert.match(failed.note, /Supabase에 연결하지 못해/);

  assert.match(auditReasonNote('AUDIT_LOG_NOT_CONFIGURED'), /환경변수/);
  assert.match(auditReasonNote('AUDIT_LOG_INVALID'), /해석하지 못했습니다/);
  assert.equal(auditReasonNote('AUDIT_LOG_EMPTY'), AUDIT_EMPTY_NOTE);
  assert.equal(auditReasonNote('ROLE_FORBIDDEN'), '');
  assert.equal(auditReasonNote(null), '');
});

test('auditLogView: maps role, action, target, outcome label, status and latency, and counts non-allowed rows', () => {
  const view = auditLogView(bodyWith([R1, R2, R3]));
  assert.equal(view.available, true);
  assert.equal(view.hasData, true);
  assert.equal(view.message, '');
  assert.equal(view.note, '');
  assert.equal(view.items.length, 3);
  assert.deepEqual(view.items[0], {
    id: 101, at: R1.occurred_at, role: 'ADMIN', action: 'updateB2BQuote',
    entity: 'b2b_quote_requests', recordId: 'BQ-20261211-AAAAAA',
    target: 'b2b_quote_requests · BQ-20261211-AAAAAA',
    outcome: 'allowed', outcomeLabel: '허용', statusCode: 200,
    changedKeys: ['status', 'memo'], latencyMs: 42, upstreamStatus: 200
  });
  assert.equal(view.items[1].target, 'orders');
  assert.equal(view.items[1].outcomeLabel, '거부');
  assert.equal(view.items[2].target, 'REC-9');
  assert.equal(view.items[2].outcomeLabel, '업스트림 오류');
  assert.deepEqual(view.stats, { total: 3, denied: 2, lastAt: R1.occurred_at });
});

test('auditLogView: drops malformed rows and unknown outcomes, and caps at 20', () => {
  const junk = [
    null, 'x', [], {},
    { occurred_at: '', action: 'a', outcome: 'allowed' },
    { occurred_at: '2026-12-26T06:00:00Z', action: '', outcome: 'allowed' },
    { occurred_at: '2026-12-26T06:00:00Z', action: 'x', outcome: 'something-else' },
    { occurred_at: '2026-12-26T06:00:00Z', action: 'x' }
  ];
  const view = auditLogView(bodyWith(junk.concat([R1])));
  assert.equal(view.items.length, 1);
  assert.equal(view.items[0].action, 'updateB2BQuote');

  // 숫자 아닌 상태코드·지연시간은 null로 두고 0으로 채우지 않는다.
  const odd = auditLogView(bodyWith([{
    occurred_at: '2026-12-26T06:00:00Z', actor_role: 'admin', action: 'listRecords',
    outcome: 'invalid', status_code: '200', latency_ms: 1.5, id: 'x'
  }]));
  assert.equal(odd.items[0].statusCode, null);
  assert.equal(odd.items[0].latencyMs, null);
  assert.equal(odd.items[0].id, null);
  assert.equal(odd.items[0].role, 'ADMIN');
  assert.equal(odd.items[0].outcomeLabel, '잘못된 요청');
  assert.equal(odd.items[0].target, '');

  // changed_keys는 문자열만 남기고 40개에서 자른다.
  const keys = auditLogView(bodyWith([{
    occurred_at: '2026-12-26T06:00:00Z', action: 'x', outcome: 'allowed',
    changed_keys: ['a', '', null, 'b'.repeat(60)].concat(Array.from({ length: 60 }, (_, i) => 'k' + i))
  }]));
  assert.equal(keys.items[0].changedKeys.length, 40);
  assert.equal(keys.items[0].changedKeys[0], 'a');
  assert.equal(keys.items[0].changedKeys[1].length, 40);
  const nonArray = auditLogView(bodyWith([{
    occurred_at: '2026-12-26T06:00:00Z', action: 'x', outcome: 'allowed', changed_keys: 'nope'
  }]));
  assert.deepEqual(nonArray.items[0].changedKeys, []);

  const many = Array.from({ length: 24 }, (_, i) => ({
    id: i + 1, occurred_at: new Date(Date.UTC(2026, 11, 26, 6, 0, i)).toISOString(),
    actor_role: 'ADMIN', action: 'listRecords', outcome: 'allowed', status_code: 200, latency_ms: 5
  }));
  const capped = auditLogView(bodyWith(many));
  assert.equal(capped.items.length, 20);
  assert.equal(capped.stats.total, 20);
  assert.equal(capped.stats.denied, 0);
  assert.equal(capped.stats.lastAt, many[0].occurred_at);
});

test('audit-model.js stays pure and carries no personal contact data', async () => {
  const model = await read('audit-model.js');
  for (const banned of ['document.', 'window.', 'fetch(', 'localStorage', 'sessionStorage']) {
    assert.equal(model.includes(banned), false, 'audit-model.js must stay pure: ' + banned);
  }
  assert.equal(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(model), false, 'no email in audit-model.js');
  assert.equal(/01[016789]-?\d{3,4}-?\d{4}/.test(model), false, 'no phone in audit-model.js');
});

test('system category lists audit-log as live with the exact source, and the menu totals move to 15/5/10', () => {
  const system = categoryById('system');
  assert.deepEqual(categoryItemKeys('system'), [
    'automation-schedule', 'pilot-board', 'secrets', 'audit-log', 'sheet-db'
  ]);
  const item = system.items.find((entry) => entry.key === 'audit-log');
  assert.equal(item.label, '활동 로그');
  assert.equal(item.state, 'live');
  assert.equal(
    item.source,
    'Supabase operator_audit_log → GET /api/operator/audit-log (최근 20건, IP·UA·세션해시·user_id 미노출)'
  );
  assert.equal(CATEGORIES.find((category) => category.id === 'system').items.some((entry) => entry.key === 'audit-log'), true);

  const summary = menuSummary();
  assert.deepEqual(summary, { total: 30, live: 15, partial: 5, planned: 10 });
});

test('dashboard renders the audit-log table inside 06 시스템·보안 with the seven columns', async () => {
  const dashboard = await read('dashboard.html');
  const systemAt = dashboard.indexOf('data-category-panel="system"');
  assert.notEqual(systemAt, -1);
  const at = dashboard.indexOf('data-item="audit-log"');
  assert.ok(at > systemAt, 'audit-log lives in the system panel');
  const end = dashboard.indexOf('</section>', at);
  const block = dashboard.slice(at, end);
  assert.match(block, /<h2>활동 로그<\/h2>/);
  for (const header of ['시각', '역할', '동작', '대상', '결과', '상태코드', '지연시간']) {
    assert.ok(block.includes('<th>' + header + '</th>'), 'table header: ' + header);
  }
  assert.ok(block.includes('id="auditLogRows"'));
  assert.ok(block.includes('id="auditLogNote"'));
  assert.equal(block.includes('준비 중'), false, 'the planned placeholder is gone');
  assert.equal(/class="kpi"/.test(block), false, 'no invented KPI number');

  // 06 패널 안에서 파일럿 보드 다음, 운영시트·DB 연동 앞에 붙는다.
  const pilotAt = dashboard.indexOf('data-item="pilot-board"');
  const sheetAt = dashboard.indexOf('data-item="sheet-db"');
  assert.ok(pilotAt < at && at < sheetAt);
});

test('app.js loads /audit-log through the operator BFF, renders the model and never prints sensitive columns', async () => {
  const app = await read('app.js');
  assert.match(app, /import \{ auditLogView \} from '\.\/audit-model\.js'/);
  assert.ok(app.includes('auditLogView(body)'));
  assert.match(app, /request\("\/audit-log"\)/);
  assert.match(app, /function renderAuditLog\(body\)/);
  assert.match(app, /function loadAuditLog\(\)/);
  assert.match(app, /renderTable\("#auditLogRows"/);
  assert.match(app, /setText\("#auditLogNote"/);
  assert.match(app, /"역할": it\.role \|\| dash/);
  assert.match(app, /"동작": it\.action/);
  assert.match(app, /"대상": it\.target \|\| dash/);
  assert.match(app, /"결과": it\.outcomeLabel/);
  assert.match(app, /"상태코드": it\.statusCode == null \? dash : String\(it\.statusCode\)/);
  assert.match(app, /"지연시간": it\.latencyMs == null \? dash : num\(it\.latencyMs\) \+ "ms"/);
  assert.match(app, /IP·UA·세션해시·user_id 미노출/);
  // 민감 열을 그리는 코드가 없다 — 모델도 그 열을 읽지 않는다.
  for (const column of ['actor_user_id', 'session_hash', 'user_agent', '.ip', 'payload_hash', 'request_id']) {
    assert.equal(app.includes(column), false, 'app.js must not render ' + column);
  }

  // refresh는 요약·파일럿·Shopify와 함께 활동 로그를 부르고, 실패해도 요약을 지우지 않는다.
  const refresh = app.slice(app.indexOf('function refresh()'), app.indexOf('/* 헤더 커밋 배지'));
  assert.match(refresh, /loadSummary\(\), loadPilotBoard\(\), loadShopifyStatus\(\), loadAuditLog\(\)/);
  assert.match(refresh, /var audit = all\[3\]/);
  assert.match(refresh, /if \(!audit\.ok\)/);
  assert.match(refresh, /활동 로그를 불러오지 못했습니다/);
});
