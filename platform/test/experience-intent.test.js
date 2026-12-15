import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../site.js', import.meta.url), 'utf8');
const clock = Date.parse('2026-12-14T16:00:00Z'); // December 15 in Seoul.
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return clock; }
}
const context = vm.createContext({ Date: FixedDate });
const start = source.indexOf('  function addSeoulDays(');
const end = source.indexOf("  const matchForm=", start);
const localDateStart = source.indexOf('  function localDateString(');
const localDateEnd = source.indexOf('  function formatKstTime(', localDateStart);
assert.ok(start > 0 && end > start && localDateEnd > localDateStart);
vm.runInContext(source.slice(localDateStart, localDateEnd) + source.slice(start, end), context);
vm.runInContext(readFileSync(new URL('../experience-i18n.js', import.meta.url), 'utf8'), context);

// These are the production presets, not copies of them: a translation change
// must still arrive at the same service for comparison in every UI language.
const expected = { life: '청소', travel: '여행', wellness: '웰니스' };
for (const [language, copy] of Object.entries(context.KorualExperienceText)) {
  for (const [scene, service] of Object.entries(expected)) {
    test(`${language} ${scene} preset reaches the canonical service without inventing conditions`, () => {
      const result = context.inferRequest(copy.scenes[scene].prompt);
      assert.equal(result.service, service);
      assert.deepEqual(Array.from(result.bundle), [service]);
      assert.equal(result.budgetCap, null);
      assert.equal(result.desiredDate, null);
      assert.equal(result.priorityMode, 'balanced');
      assert.equal(result.raw, copy.scenes[scene].prompt);
    });
  }
}

test('existing Korean bundles keep their order and do not duplicate move-in cleaning', () => {
  const result = context.inferRequest('이사와 입주 청소, 인터넷 설치를 비교해줘');
  assert.deepEqual(Array.from(result.bundle), ['입주청소', '이사', '인터넷 설치']);
  assert.equal(result.service, '입주청소');
  const repeated = context.inferRequest('입주청소와 cleaning, 清掃를 비교해줘');
  assert.deepEqual(Array.from(repeated.bundle), ['입주청소']);
});

test('the scene keywords can join a mixed request without duplicating a service', () => {
  const result = context.inferRequest('Travel 여행 · wellness 웰니스 · cleaning 청소');
  assert.deepEqual(Array.from(result.bundle), ['여행', '웰니스', '청소']);
});

test('other categories, budgets and priority rules keep their existing meaning', () => {
  for (const [prompt, service] of [
    ['에어컨 세척', '에어컨'], ['인테리어 리모델링', '인테리어'],
    ['커튼 시공', '수리·시공'], ['상품 주문 배송', '커머스 운영'],
    ['wifi 설치', '인터넷 설치'], ['생활 서비스', '생활 서비스']
  ]) assert.equal(context.inferRequest(prompt).service, service, prompt);

  const result = context.inferRequest('청소, 예산 15만원, 신뢰 우선');
  assert.equal(result.budgetCap, 150000);
  assert.equal(result.priorityMode, 'trust');
  assert.equal(result.preferenceExplicit, true);
  assert.equal(context.inferRequest('청소 예산 150000원').budgetCap, 150000);
  assert.equal(context.inferRequest('청소 예산 20000만원').budgetCap, null);
});

test('date inference keeps Seoul dates, relative days and invalid-date rejection', () => {
  assert.equal(context.inferRequest('오늘 청소').desiredDate, '2026-12-15');
  assert.equal(context.inferRequest('내일 청소').desiredDate, '2026-12-16');
  assert.equal(context.inferRequest('모레 청소').desiredDate, '2026-12-17');
  assert.equal(context.inferRequest('2026-12-31 청소').desiredDate, '2026-12-31');
  assert.equal(context.inferRequest('2027-02-30 청소').desiredDate, null);
  assert.equal(context.inferRequest('2026-12-14 청소').desiredDate, null);
});

test('unknown requests remain general rather than being matched by partial English words', () => {
  for (const prompt of ['일반 상담', 'travelogue writing', 'wellnesses', 'cleaningness']) {
    assert.equal(context.inferRequest(prompt).service, '일반 서비스', prompt);
  }
});
