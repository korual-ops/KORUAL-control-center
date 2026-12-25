/* /cc 자동화 파일럿 보드 — 06 시스템·보안의 '자동화 파일럿 보드' 배선.
 *
 * 1) platform/public/cc/pilot-model.js의 순수 변환(없는 기록·이유 코드·20건 상한).
 * 2) menu-model.js의 system 카테고리 항목과 dashboard.html 블록.
 * 3) app.js가 /pilot-log를 부르고 카드와 메모를 그리는지.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  PILOT_LIMIT,
  PILOT_EMPTY_MESSAGE,
  PILOT_UNAVAILABLE_MESSAGE,
  pilotReasonNote,
  pilotBoardView
} from '../public/cc/pilot-model.js';
import { CATEGORIES, categoryById, categoryItemKeys } from '../public/cc/menu-model.js';

const CC = new URL('../public/cc/', import.meta.url);
const read = (name) => readFile(new URL(name, CC), 'utf8');

const P1 = {
  at: '2026-12-25T10:19:16.000Z', script: 'sync_automations_sheet.py',
  dry_run: true, summary: 'dry-run 자동화 active 25 · inactive 14', ok: true
};
const P2 = {
  at: '2026-12-25T09:25:46.000Z', script: 'vercel_promote.py',
  dry_run: false, summary: '1dbd68f promote→반영 확인 region=icn1', ok: true
};
const P3 = {
  at: '2026-12-25T08:32:58.000Z', script: 'vercel_promote.py',
  dry_run: false, summary: 'deadbee READY 배포 없음', ok: false
};

function bodyWith(items, extra = {}) {
  return Object.assign({
    ok: true, source: 'pilot_log', reason: items.length ? null : 'PILOT_LOG_EMPTY',
    checked_at: '2026-12-25T10:20:00.000Z', count: items.length, items: items
  }, extra);
}

test('pilotBoardView: no record shows the waiting-for-step-0-6 message, never fake zeros', () => {
  assert.equal(PILOT_EMPTY_MESSAGE, '기록 없음 — 통합 점검 0-6 단계를 기다리는 중');
  assert.equal(PILOT_LIMIT, 20);

  const view = pilotBoardView(bodyWith([]));
  assert.equal(view.available, true);
  assert.equal(view.hasData, false);
  assert.equal(view.message, PILOT_EMPTY_MESSAGE);
  assert.equal(view.checkedAt, '2026-12-25T10:20:00.000Z');
  assert.equal(view.stats, null);
  assert.deepEqual(view.items, []);
  assert.match(view.note, /아직 동기화된 파일럿 기록이 없습니다/);

  // 테이블이 아직 없을 때도 같은 빈 문구에, 이유는 메모로 따로 말한다.
  const missing = pilotBoardView(bodyWith([], {
    source: 'unavailable', reason: 'PILOT_LOG_TABLE_MISSING', count: 0
  }));
  assert.equal(missing.message, PILOT_EMPTY_MESSAGE);
  assert.match(missing.note, /pilot_log 테이블이 아직 없습니다/);
  assert.match(missing.note, /마이그레이션 SQL 적용/);

  const unavailable = pilotBoardView(bodyWith([], {
    source: 'unavailable', reason: 'PILOT_LOG_TIMEOUT', count: 0
  }));
  assert.equal(unavailable.message, PILOT_EMPTY_MESSAGE);
  assert.match(unavailable.note, /Supabase 응답이 늦어/);
});

test('pilotBoardView: API failure is distinguished from an empty log', () => {
  for (const body of [undefined, null, {}, { ok: false, error: 'HTTP_500' }, { ok: true, items: 'nope' }]) {
    const view = pilotBoardView(body);
    assert.equal(view.available, false, JSON.stringify(body));
    assert.equal(view.hasData, false);
    assert.equal(view.message, PILOT_UNAVAILABLE_MESSAGE);
    assert.equal(view.checkedAt, '');
    assert.equal(view.stats, null);
    assert.deepEqual(view.items, []);
  }
  // 서버가 ok:false와 이유 코드를 함께 줬다면 메모에 남긴다.
  const failed = pilotBoardView({ ok: false, error: 'PILOT_LOG_UNAVAILABLE', reason: 'PILOT_LOG_UNAVAILABLE' });
  assert.match(failed.note, /Supabase에 연결하지 못해/);

  assert.match(pilotReasonNote('PILOT_LOG_NOT_CONFIGURED'), /환경변수/);
  assert.match(pilotReasonNote('PILOT_LOG_INVALID'), /해석하지 못했습니다/);
  assert.equal(pilotReasonNote('SOMETHING_ELSE'), '');
  assert.equal(pilotReasonNote(null), '');
});

test('pilotBoardView: maps time, script, dry_run, summary and ok, and computes honest counts', () => {
  const view = pilotBoardView(bodyWith([P1, P2, P3]));
  assert.equal(view.available, true);
  assert.equal(view.hasData, true);
  assert.equal(view.message, '');
  assert.equal(view.note, '');
  assert.equal(view.items.length, 3);
  assert.deepEqual(view.items[0], {
    at: P1.at, script: 'sync_automations_sheet.py', dryRun: true,
    summary: 'dry-run 자동화 active 25 · inactive 14', ok: true
  });
  assert.deepEqual(view.items[2], {
    at: P3.at, script: 'vercel_promote.py', dryRun: false,
    summary: 'deadbee READY 배포 없음', ok: false
  });
  assert.deepEqual(view.stats, {
    total: 3, ok: 2, failed: 1, dryRun: 1, real: 2, lastAt: P1.at
  });
});

test('pilotBoardView: drops malformed rows and caps at 20', () => {
  const junk = [
    null, 'x', [], {},
    { at: '', script: 'a.py', dry_run: true, summary: 's', ok: true },
    { at: '2026-12-25T10:00:00Z', script: '', dry_run: true, summary: 's', ok: true },
    { at: '2026-12-25T10:00:00Z', script: 'b.py', dry_run: 'true', summary: 's', ok: 1 }
  ];
  const view = pilotBoardView(bodyWith(junk.concat([P1])));
  assert.equal(view.items.length, 2);
  assert.equal(view.items[0].script, 'b.py');
  assert.equal(view.items[0].dryRun, false, 'a string "true" is not a dry-run flag');
  assert.equal(view.items[0].ok, false, '1 is not a success flag');
  assert.equal(view.items[1].script, 'sync_automations_sheet.py');

  const many = Array.from({ length: 24 }, (_, i) => ({
    at: new Date(Date.UTC(2026, 11, 25, 10, 0, i)).toISOString(),
    script: 's' + i + '.py', dry_run: true, summary: 'row ' + i, ok: true
  }));
  const capped = pilotBoardView(bodyWith(many));
  assert.equal(capped.items.length, 20);
  assert.equal(capped.stats.total, 20);
  assert.equal(capped.stats.ok, 20);
  assert.equal(capped.stats.lastAt, many[0].at);
});

test('pilot-model.js stays pure', async () => {
  const model = await read('pilot-model.js');
  for (const banned of ['document.', 'window.', 'fetch(', 'localStorage', 'sessionStorage']) {
    assert.equal(model.includes(banned), false, 'pilot-model.js must stay pure: ' + banned);
  }
});

test('system category lists the pilot board next to the automation schedule', () => {
  const system = categoryById('system');
  assert.deepEqual(categoryItemKeys('system'), [
    'automation-schedule', 'pilot-board', 'secrets', 'audit-log', 'sheet-db'
  ]);
  const item = system.items.find((entry) => entry.key === 'pilot-board');
  assert.equal(item.label, '자동화 파일럿 보드');
  assert.equal(item.state, 'partial', 'honest until the pilot_log table is applied and synced');
  assert.match(item.source, /\/api\/operator\/pilot-log/);
  assert.match(item.source, /최근 20건/);
  assert.match(item.source, /SQL 적용·동기화 전에는 기록 없음/);
  assert.equal(CATEGORIES.find((category) => category.id === 'system').items.some((entry) => entry.key === 'pilot-board'), true);
});

test('dashboard renders the pilot-board block inside 06 시스템·보안', async () => {
  const dashboard = await read('dashboard.html');
  const systemAt = dashboard.indexOf('data-category-panel="system"');
  assert.notEqual(systemAt, -1);
  const at = dashboard.indexOf('data-item="pilot-board"');
  assert.ok(at > systemAt, 'pilot-board lives in the system panel');
  const end = dashboard.indexOf('</section>', at);
  const block = dashboard.slice(at, end);
  assert.match(block, /<h2>자동화 파일럿 보드<\/h2>/);
  for (const header of ['시각', '스크립트', 'dry_run', '결과', '요약']) {
    assert.ok(block.includes('<th>' + header + '</th>'), 'table header: ' + header);
  }
  assert.ok(block.includes('id="pilotBoardRows"'));
  assert.ok(block.includes('id="pilotBoardNote"'));

  // 06 패널 안에서 자동실행 스케줄 바로 다음에 붙는다.
  const scheduleAt = dashboard.indexOf('data-item="automation-schedule"');
  assert.ok(scheduleAt > systemAt && scheduleAt < at);
  assert.ok(dashboard.indexOf('data-item="secrets"') > at);
});

test('app.js loads /pilot-log through the operator BFF and renders the board model', async () => {
  const app = await read('app.js');
  assert.match(app, /import \{ pilotBoardView \} from '\.\/pilot-model\.js'/);
  assert.ok(app.includes('pilotBoardView(body)'));
  assert.match(app, /request\("\/pilot-log"\)/);
  assert.match(app, /function renderPilotBoard\(body\)/);
  assert.match(app, /function loadPilotBoard\(\)/);
  assert.match(app, /renderTable\("#pilotBoardRows"/);
  assert.match(app, /setText\("#pilotBoardNote"/);
  assert.match(app, /"시각": formatPilotTime\(it\.at\)/);
  assert.match(app, /it\.dryRun \? "true \(미리보기\)" : "false \(실행\)"/);
  assert.match(app, /it\.ok \? "성공" : "실패"/);
  assert.match(app, /마지막 확인/);
  assert.match(app, /최근 기록/);
  assert.match(app, /기록 없음 — 통합 점검 0-6 단계를 기다리는 중/);

  // refresh는 요약과 함께 파일럿 보드를 부르고, 파일럿 실패만으로 요약을 지우지 않는다.
  const refresh = app.slice(app.indexOf('function refresh()'), app.indexOf('/* 헤더 커밋 배지'));
  assert.match(refresh, /loadSummary\(\), loadPilotBoard\(\)/);
  assert.match(refresh, /var pilot = all\[1\]/);
  assert.match(refresh, /if \(!pilot\.ok\)/);
});
