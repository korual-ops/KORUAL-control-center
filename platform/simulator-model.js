/* KORUAL 운영 시뮬레이터 계산 모델.
 *
 * 화면(simulator.js)과 테스트(test/simulator.test.js)가 같은 함수를 쓰도록
 * 순수 계산만 이 파일에 둔다. DOM을 만지지 않으므로 Node에서 그대로 검증한다.
 *
 * 규칙: 각 단계의 건수는 반올림한다(기대값에 가장 가까운 정수).
 *   완료 = 예약·구매 × (100 − 취소율) / 100 을 반올림한다.
 *   취소 건수만 따로 내림하면 예약이 적을 때 취소율이 조용히 사라진다
 *   (예: 예약 8건·취소 10% → 취소 0건). 그래서 완료 건수에서 한 번만 반올림한다.
 */

export const presets = {
  life: { leads: 1000, match: 80, convert: 25, cancel: 10, price: 300000, fee: 10, cost: 5000, fixed: 1000000 },
  travel: { leads: 2000, match: 70, convert: 15, cancel: 8, price: 650000, fee: 5, cost: 4000, fixed: 1500000 },
  commerce: { leads: 1500, match: 90, convert: 20, cancel: 5, price: 35000, fee: 100, cost: 20000, fixed: 500000 },
};

// [키, 라벨, 최소, 최대, 간격, 단위]
export const fields = [
  ['leads', '월 요청 수', 0, 10000, 100, '건'],
  ['match', '매칭 성공률', 0, 100, 1, '%'],
  ['convert', '매칭 후 예약·구매 전환율', 0, 100, 1, '%'],
  ['cancel', '예약·구매 취소율', 0, 100, 1, '%'],
  ['price', '거래당 결제금액', 0, 2000000, 5000, '원'],
  ['fee', '플랫폼 매출 인식 비율', 0, 100, 1, '%'],
  ['cost', '완료 거래당 변동비', 0, 100000, 1000, '원'],
  ['fixed', '월 고정비', 0, 10000000, 50000, '원'],
];

export function calculate(v) {
  const matched = Math.round((v.leads * v.match) / 100);
  const booked = Math.round((matched * v.convert) / 100);
  const completed = Math.round((booked * (100 - v.cancel)) / 100);
  const gmv = completed * v.price;
  const revenue = Math.round((gmv * v.fee) / 100);
  const variable = completed * v.cost;
  const profit = revenue - variable - v.fixed;
  // 완료 거래 1건이 남기는 기여이익(매출 인식분 − 변동비). 이 값이 0 이하면 고정비를 회수할 수 없다.
  const perDeal = Math.round(((v.price * v.fee) / 100 - v.cost) * 100) / 100;
  const bep = perDeal > 0 ? Math.ceil(v.fixed / perDeal) : null;
  return { matched, booked, completed, gmv, revenue, variable, profit, perDeal, bep };
}
