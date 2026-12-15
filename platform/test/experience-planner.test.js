import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../experience-planner.js', import.meta.url), 'utf8');
const context = vm.createContext({});
vm.runInContext(source, context, { filename: 'experience-planner.js' });
const { scenes, summarize } = context.KorualExperience;
const today = { today: '2026-12-15' };
const plain = value => JSON.parse(JSON.stringify(value));
const complete = { request: '집 청소', region: '인천 중구' };

test('scenes use existing imagery and offer actionable local guidance', () => {
  assert.deepEqual(plain(scenes.map(scene => scene.id)), ['life', 'travel', 'wellness']);
  for (const scene of scenes) {
    assert.equal(scene.category, scene.id);
    assert.ok(existsSync(new URL('..' + scene.image, import.meta.url)), scene.image);
    for (const key of ['title', 'titleEn', 'label', 'labelEn', 'prompt', 'description', 'descriptionEn', 'availability', 'availabilityEn']) {
      assert.equal(typeof scene[key], 'string');
      assert.ok(scene[key].trim());
    }
    assert.equal(scene.steps.length, 3);
    for (const step of scene.steps) {
      for (const key of ['title', 'detail', 'titleEn', 'detailEn']) assert.ok(step[key]);
    }
  }
  for (const id of ['travel', 'wellness']) assert.match(scenes.find(scene => scene.id === id).availability, /예약은 준비 중/);
});

test('only a request and region are required, while optional fields remain unspecified', () => {
  const empty = summarize({}, today);
  assert.equal(empty.requiredReady, 0);
  assert.deepEqual(plain(empty.missing), ['request', 'region']);
  assert.equal(summarize({ request: '청소' }, today).requiredReady, 1);
  const ready = summarize(complete, today);
  assert.equal(ready.ready, true);
  assert.equal(ready.canSubmit, true);
  assert.equal(ready.requiredReady, 2);
  assert.equal(ready.requiredTotal, 2);
  assert.deepEqual(plain(ready.missing), []);
  assert.equal(ready.fields.date, '일정 미지정');
  assert.equal(ready.fields.budget, '제한 없음');
  assert.equal(ready.values.date, null);
  assert.equal(ready.values.budget, null);
});

test('blank input is missing and the free-text request is never returned', () => {
  const blank = summarize({ request: ' \n\t ', region: '　\n' }, today);
  assert.equal(blank.ready, false);
  assert.equal(blank.requiredReady, 0);
  const privateText = '사용자 입력 원문은 요약에 다시 표시하지 않습니다';
  const result = summarize({ request: privateText, region: '  인천\n 중구  ', date: '   ', budget: '  ' }, today);
  assert.equal(result.fields.request, '입력 완료');
  assert.equal(result.fields.region, '인천 중구');
  assert.equal(JSON.stringify(result).includes(privateText), false);
  assert.equal(result.hasInvalidOptional, false);
  assert.equal(summarize(null, null).requiredReady, 0);
  assert.equal(summarize({ request: {}, region: 123 }, today).requiredReady, 0);
});

test('date range includes today and day 366 and rejects rollover dates', () => {
  for (const date of ['2026-12-15', '2027-12-16']) {
    const summary = summarize({ ...complete, date }, today);
    assert.equal(summary.errors.date, null, date);
    assert.equal(summary.values.date, date);
    assert.equal(summary.canSubmit, true);
  }
  for (const date of ['2026-12-14', '2027-12-17', '2027-02-29', '2027-04-31', '2027-13-01', '2027-00-01', '2027-01-00', '2027-1-02', '2027-01-02T00:00:00Z', {}, true]) {
    const summary = summarize({ ...complete, date }, today);
    assert.ok(summary.errors.date, JSON.stringify(date));
    assert.equal(summary.values.date, null);
    assert.equal(summary.ready, true, 'invalid optional input does not change required readiness');
    assert.equal(summary.canSubmit, false);
  }
  assert.equal(summarize({ ...complete, date: '2028-02-29' }, { today: '2028-02-01' }).values.date, '2028-02-29');
});

test('budget accepts bounded integer amounts and never turns invalid data into a zero estimate', () => {
  for (const budget of [1, 100000000, '250000', ' 250000 ']) {
    const result = summarize({ ...complete, budget }, today);
    assert.equal(result.values.budget, Number(budget));
    assert.equal(result.errors.budget, null);
    assert.equal(result.canSubmit, true);
  }
  assert.equal(summarize({ ...complete, budget: '250000' }, today).fields.budget, '250,000원');
  for (const budget of [0, -1, 100000001, 1.5, NaN, Infinity, -Infinity, 'abc', '100,000', '0x10', '1e5', '1.5', {}, true]) {
    const result = summarize({ ...complete, budget }, today);
    assert.ok(result.errors.budget, String(budget));
    assert.equal(result.values.budget, null);
    assert.equal(result.fields.budget, '예산 확인 필요');
    assert.equal(result.canSubmit, false);
  }
});

test('scope is normalized and deduplicated without mutating the input or persisting content', () => {
  const scope = [' 주방 청소 ', '욕실\n청소', '주방 청소', '', null, {}];
  const result = summarize({ ...complete, scope }, today);
  assert.deepEqual(plain(result.fields.scope), ['주방 청소', '욕실 청소']);
  assert.deepEqual(plain(result.values.scope), ['주방 청소', '욕실 청소']);
  result.values.scope.push('추가');
  assert.equal(result.fields.scope.length, 2, 'returned views do not alias each other');
  assert.equal(scope.length, 6);
  assert.equal(scope[0], ' 주방 청소 ');
  assert.deepEqual(plain(summarize({ ...complete, scope: '주방 청소' }, today).values.scope), []);
  assert.equal(summarize({ ...complete, scope: Array.from({ length: 20 }, (_, index) => '항목' + index) }, today).values.scope.length, 8);
  assert.equal(summarize(complete, today).fields.scope.length, 0, 'a new summary retains no previous scope');
});

test('the same helper works as a classic browser script and a CommonJS module', () => {
  const browser = vm.createContext({ window: {} });
  vm.runInContext(source, browser);
  assert.equal(browser.window.KorualExperience.scenes.length, 3);
  const common = vm.createContext({ module: { exports: {} } });
  vm.runInContext(source, common);
  assert.equal(typeof common.module.exports.summarize, 'function');
  assert.equal(common.module.exports, common.KorualExperience);
});
