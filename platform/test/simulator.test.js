/* KORUAL 운영 시뮬레이터 (PR #55) 계산 검증.
 *
 * 지시서가 요구한 대로 "손으로 먼저 계산한 기대값"을 고정한다. 화면이 아니라
 * 화면이 쓰는 모델(simulator-model.js)을 직접 검증하므로, 계산이 틀어지면
 * 이 테스트가 먼저 깨진다.
 *
 *   요청 × 매칭률 → 매칭 건수 (반올림)
 *   매칭 × 전환율 → 예약·구매 건수 (반올림)
 *   예약·구매 × (100 − 취소율) → 완료 건수 (반올림)
 *   완료 × 결제금액 = GMV,  GMV × 매출인식비율 = 매출
 *   매출 − 완료×변동비 − 고정비 = 영업기여액
 *   손익분기 완료 건수 = ceil(고정비 ÷ (결제금액×매출인식비율 − 변동비))
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { calculate, presets, fields } from '../simulator-model.js';

const html = await readFile(new URL('../simulator.html', import.meta.url), 'utf8');
const script = await readFile(new URL('../simulator.js', import.meta.url), 'utf8');
const model = await readFile(new URL('../simulator-model.js', import.meta.url), 'utf8');

test('지시서 예시 손검산: 요청 100·매칭 70%·전환 50%·취소 10%·객단가 50,000원', () => {
  const r = calculate({ leads: 100, match: 70, convert: 50, cancel: 10, price: 50000, fee: 10, cost: 5000, fixed: 1000000 });
  // 매칭 70 → 예약 35 → 취소 10% 제외 31.5 → 반올림 32
  assert.equal(r.matched, 70);
  assert.equal(r.booked, 35);
  assert.equal(r.completed, 32);
  assert.equal(r.gmv, 32 * 50000); // 1,600,000
  assert.equal(r.revenue, 160000); // GMV 10%
  assert.equal(r.variable, 32 * 5000); // 160,000
  assert.equal(r.profit, 160000 - 160000 - 1000000); // −1,000,000
  assert.equal(r.perDeal, 0); // 50,000×10% − 5,000
  assert.equal(r.bep, null, '기여이익 0원이면 고정비를 회수할 수 없다');
});

test('취소율이 예약 건수보다 크게 낮아도 조용히 무시되지 않는다 (PR 이전 결함)', () => {
  // 반올림 전 코드: completed = 8 − floor(8×10%) = 8 (취소 0건, 취소율 10%가 사라짐)
  const r = calculate({ leads: 1000, match: 80, convert: 1, cancel: 10, price: 300000, fee: 10, cost: 5000, fixed: 1000000 });
  assert.equal(r.booked, 8);
  assert.equal(r.completed, 7, '예약 8건·취소 10% → 기대 7.2건 → 7건');
  const none = calculate({ leads: 1000, match: 80, convert: 1, cancel: 0, price: 300000, fee: 10, cost: 5000, fixed: 1000000 });
  assert.equal(none.completed, 8);
  assert.ok(r.completed < none.completed, '취소율 입력이 완료 건수를 실제로 줄여야 한다');
});

test('세 시나리오 프리셋의 손검산 값', () => {
  const life = calculate(presets.life);
  assert.deepEqual(
    { matched: life.matched, booked: life.booked, completed: life.completed },
    { matched: 800, booked: 200, completed: 180 },
  );
  assert.equal(life.gmv, 54000000);
  assert.equal(life.revenue, 5400000);
  assert.equal(life.variable, 900000);
  assert.equal(life.profit, 3500000);
  assert.equal(life.bep, 40); // ceil(1,000,000 ÷ (300,000×10% − 5,000)) = ceil(40)

  const travel = calculate(presets.travel);
  assert.equal(travel.matched, 1400); // 2,000×70%
  assert.equal(travel.booked, 210); // 1,400×15%
  assert.equal(travel.completed, 193); // 210×92% = 193.2
  assert.equal(travel.gmv, 193 * 650000);
  assert.equal(travel.bep, 53); // ceil(1,500,000 ÷ (650,000×5% − 4,000)) = ceil(52.63) = 53

  const commerce = calculate(presets.commerce);
  assert.equal(commerce.matched, 1350); // 1,500×90%
  assert.equal(commerce.booked, 270); // 1,350×20%
  assert.equal(commerce.completed, 257); // 270×95% = 256.5
  assert.equal(commerce.revenue, commerce.gmv, '커머스는 매출인식 100%');
  assert.equal(commerce.profit, commerce.gmv - 257 * 20000 - 500000);
  assert.equal(commerce.bep, 34); // ceil(500,000 ÷ (35,000×100% − 20,000)) = ceil(33.3) = 34
});

test('경계값: 요청 0건·전량 취소·고정비 0원', () => {
  const zero = calculate({ leads: 0, match: 80, convert: 25, cancel: 10, price: 300000, fee: 10, cost: 5000, fixed: 1000000 });
  assert.deepEqual(
    [zero.matched, zero.booked, zero.completed, zero.gmv, zero.revenue, zero.variable, zero.profit],
    [0, 0, 0, 0, 0, 0, -1000000],
  );

  const canceled = calculate({ leads: 1000, match: 80, convert: 25, cancel: 100, price: 300000, fee: 10, cost: 5000, fixed: 1000000 });
  assert.equal(canceled.booked, 200);
  assert.equal(canceled.completed, 0);
  assert.equal(canceled.profit, -1000000, '전량 취소면 매출만 사라지고 고정비는 남는다');

  const noFixed = calculate({ leads: 1000, match: 80, convert: 25, cancel: 10, price: 300000, fee: 10, cost: 5000, fixed: 0 });
  assert.equal(noFixed.bep, 0);
  assert.equal(noFixed.profit, noFixed.revenue - noFixed.variable);

  const half = calculate({ leads: 1000, match: 80, convert: 25, cancel: 50, price: 300000, fee: 10, cost: 5000, fixed: 0 });
  assert.equal(half.completed, 100); // 200×50%
});

test('반올림 경계: 0.5는 위로, 0.49는 아래로 (완료 건수)', () => {
  // booked = 1, 취소 50% → 0.5 → 1
  const up = calculate({ leads: 100, match: 100, convert: 1, cancel: 50, price: 1000, fee: 10, cost: 0, fixed: 0 });
  assert.equal(up.booked, 1);
  assert.equal(up.completed, 1);
  // booked = 2, 취소 25% → 1.5 → 2
  const up2 = calculate({ leads: 200, match: 100, convert: 1, cancel: 25, price: 1000, fee: 10, cost: 0, fixed: 0 });
  assert.equal(up2.completed, 2);
  // booked = 100, 취소 49% → 51
  const down = calculate({ leads: 100, match: 100, convert: 100, cancel: 49, price: 1000, fee: 10, cost: 0, fixed: 0 });
  assert.equal(down.booked, 100);
  assert.equal(down.completed, 51);
});

test('입력이 커져도 결과가 줄지 않는다(단조성)', () => {
  const base = { ...presets.life };
  const moreLeads = calculate({ ...base, leads: base.leads + 1000 });
  const moreConvert = calculate({ ...base, convert: base.convert + 5 });
  const higherPrice = calculate({ ...base, price: base.price + 50000 });
  const moreCancel = calculate({ ...base, cancel: base.cancel + 5 });
  assert.ok(moreLeads.completed >= calculate(base).completed);
  assert.ok(moreConvert.completed >= calculate(base).completed);
  assert.ok(higherPrice.revenue > calculate(base).revenue);
  assert.ok(moreCancel.completed <= calculate(base).completed);
});

test('프리셋 값은 슬라이더 범위·간격 안에 있다', () => {
  const spec = Object.fromEntries(fields.map(([key, , min, max, step]) => [key, { min, max, step }]));
  assert.deepEqual(Object.keys(presets).sort(), ['commerce', 'life', 'travel']);
  for (const [name, preset] of Object.entries(presets)) {
    for (const [key, value] of Object.entries(preset)) {
      const f = spec[key];
      assert.ok(f, `${name}.${key} has no slider field`);
      assert.ok(value >= f.min && value <= f.max, `${name}.${key}=${value} outside ${f.min}..${f.max}`);
      assert.equal((value - f.min) % f.step, 0, `${name}.${key}=${value} off step ${f.step}`);
    }
  }
});

test('화면이 참조하는 id는 모두 simulator.html에 있다(죽은 컨트롤 방지)', () => {
  assert.match(html, /<script type="module" src="\/simulator\.js">/, '시뮬레이터 스크립트가 모듈로 로드된다');
  const ids = new Set([...script.matchAll(/\$\('([a-zA-Z0-9_-]+)'\)/g)].map((m) => m[1]));
  for (const id of ids) {
    assert.ok(html.includes(`id="${id}"`), `simulator.html has no id="${id}"`);
  }
  assert.ok(!html.includes('disabled id="next"'), '다음 단계 버튼은 HTML에서 비활성으로 굳어 있지 않다');
});

test('슬라이더 마크업이 모델 정의와 같다(HTML·모델 이중 정의 어긋남 방지)', () => {
  for (const [key, label, min, max, step] of fields) {
    const m = html.match(new RegExp(`<input id="input-${key}" type="range" min="(\\d+)" max="(\\d+)" step="(\\d+)" value="(\\d+)"`));
    assert.ok(m, `${key} 슬라이더가 HTML에 없다`);
    assert.deepEqual(m.slice(1, 4).map(Number), [min, max, step], `${key} 범위·간격`);
    assert.equal(Number(m[4]), presets.life[key], `${key} 기본값은 life 프리셋`);
    assert.ok(
      html.includes(`<label for="input-${key}">${label}<output id="output-${key}" for="input-${key}">`),
      `${key} 레이블·출력이 짝을 이룬다`,
    );
  }
  // 화면이 로드 뒤에 슬라이더를 새로 만들면 첫 페인트 뒤 레이아웃이 밀린다(CLS).
  assert.doesNotMatch(script, /createElement\('input'\)/, '슬라이더는 HTML에 있고 JS는 값만 동기화한다');
  assert.match(script, /function syncFields\(\)/);
});

test('모델은 화면 없이도 돈다(DOM 의존 없음)', () => {
  assert.doesNotMatch(model, /document\.|window\.|getElementById/);
  assert.match(model, /export function calculate/);
});
