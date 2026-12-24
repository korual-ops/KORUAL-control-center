/* /cc 헤더 커밋 배지 — `/api/version` 응답 파싱(순수 함수)과 화면 배선.
 *
 * 배포된 커밋이 화면에 보여야 배포가 main과 같은지 대표가 눈으로 확인할 수 있다.
 * 문구 조합은 menu-model.js의 versionLabel이 맡고, app.js는 응답을 받아 배지에
 * 넣기만 한다. 실패해도 기존 오류 표시 로직은 건드리지 않는다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { versionLabel } from '../public/cc/menu-model.js';

const CC = new URL('../public/cc/', import.meta.url);
const read = (name) => readFile(new URL(name, CC), 'utf8');

const dashboard = await read('dashboard.html');
const appJs = await read('app.js');
const menuModel = await read('menu-model.js');

test('versionLabel turns a live /api/version payload into ref + short commit', () => {
  assert.equal(versionLabel({ ok: true, commit: 'b61cb32', ref: 'main', environment: 'production' }), 'main b61cb32');
  // 긴 SHA도 앞 7자리만 보여 준다.
  assert.equal(versionLabel({ ok: true, commit: '4ddcad2e80b6a746dfc5a042e75fcbc907a89401', ref: 'main' }), 'main 4ddcad2');
  // ref가 없거나 비정상이면 커밋만 남긴다.
  assert.equal(versionLabel({ ok: true, commit: 'B61CB32', ref: null }), 'b61cb32');
  assert.equal(versionLabel({ ok: true, commit: 'b61cb32', ref: '  ' }), 'b61cb32');
  assert.equal(versionLabel({ ok: true, commit: 'b61cb32', ref: 'main<script>' }), 'b61cb32');
  assert.equal(versionLabel({ ok: true, commit: 'b61cb32', ref: 'feat/cc-drift-fixes-1224' }), 'feat/cc-drift-fixes-1224 b61cb32');
});

test('versionLabel is empty for ok:false, missing input and an invalid commit', () => {
  assert.equal(versionLabel({ ok: false, commit: 'b61cb32', ref: 'main' }), '');
  assert.equal(versionLabel({ commit: 'b61cb32', ref: 'main' }), '');
  assert.equal(versionLabel(null), '');
  assert.equal(versionLabel(undefined), '');
  assert.equal(versionLabel(''), '');
  assert.equal(versionLabel({}), '');
  assert.equal(versionLabel([]), '');
  // 커밋 자리 값이 hex 7자리가 아니면 배포 정체성으로 쓰지 않는다.
  assert.equal(versionLabel({ ok: true, commit: 'unknown', ref: 'main' }), '');
  assert.equal(versionLabel({ ok: true, commit: '', ref: 'main' }), '');
  assert.equal(versionLabel({ ok: true, commit: 'b61cb3', ref: 'main' }), '');
  assert.equal(versionLabel({ ok: true, commit: 'zzzzzzz', ref: 'main' }), '');
  assert.equal(versionLabel({ ok: true, commit: null, ref: 'main' }), '');
});

test('the header carries a version badge and app.js fills it from /api/version', () => {
  const header = dashboard.match(/<header class="top">[\s\S]*?<\/header>/);
  assert.ok(header, 'header exists');
  assert.match(header[0], /<span class="badge" id="versionBadge" title="배포된 커밋">/);
  // 기존 연결 배지는 그대로 있다.
  assert.match(header[0], /id="syncState"/);

  // app.js는 순수 함수 menu-model.js를 모듈로 불러 쓴다.
  assert.match(dashboard, /<script type="module" src="\/cc\/app\.js"><\/script>/);
  assert.match(appJs, /import \{ versionLabel \} from '\.\/menu-model\.js'/);
  assert.match(appJs, /fetch\("\/api\/version"/);
  assert.match(appJs, /\$\("#versionBadge"\)/);
  assert.match(appJs, /versionLabel\(body\)/);
  assert.match(appJs, /버전 확인 불가/);
  assert.match(appJs, /\.catch\(unavailable\)/);
  // 배지 실패는 오류 상자·연결 배지 로직과 분리되어 있다.
  const loader = appJs.slice(appJs.indexOf('function loadVersion()'), appJs.indexOf('loadVersion();'));
  assert.ok(loader.length > 0, 'loadVersion defined');
  for (const untouched of ['fail(', 'badge(', 'errorBox', 'syncState']) {
    assert.equal(loader.includes(untouched), false, 'loadVersion must not touch ' + untouched);
  }
  // 순수 함수는 여전히 DOM·네트워크를 모른다.
  for (const banned of ['fetch(', 'document.', 'window.']) {
    assert.equal(menuModel.includes(banned), false, 'menu-model.js stays pure: ' + banned);
  }
});
