/**
 * KORUAL — 첫 주문 연습실 상태 기계 (practice room state machine)
 *
 * The page /lab.html walks one practice order through
 *   주문 → 재고 예약 → 출고 → 정산
 * and the two failures the operator asked to see:
 *   케이스 부족 (no reservation, no stock movement) and
 *   출고 전 환불 (reservation released, net payment ₩0).
 *
 * Rules this file keeps:
 * - No network, no DOM, no storage. Every call returns a new state.
 * - No real order, payment, stock or settlement system is read or written.
 *   The only amounts are the practice constants below, shown on the page as
 *   모의 데이터.
 * - 개인 선물 구매(개인 고객 결제) and 숙소 납품(견적) are separate paths.
 *   A quote never raises 재고 movement nor 매출 집계.
 */

/** Practice amounts. These are NOT the live product prices. */
export const LAB_UNIT_PRICE = 44500;
export const LAB_FEE_RATE = 0.03;
export const LAB_DEFAULT_STOCK = 1;
export const LAB_MAX_QTY = 3;
export const LAB_MAX_CASES = 200;

export const LAB_PATHS = Object.freeze({
  gift: '개인 선물 구매',
  stay: '숙소 납품 (견적 전용)',
});

export const LAB_STEP_LABELS = Object.freeze([
  { key: 'order', label: '주문' },
  { key: 'reserve', label: '재고 예약' },
  { key: 'ship', label: '출고' },
  { key: 'settle', label: '정산' },
]);

/** ₩44,500 — grouped, no locale dependency so tests and browsers agree. */
export function formatWon(value) {
  const rounded = Math.round(Number(value) || 0);
  return `₩${String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

function money(value) {
  return Math.round(Number(value) || 0);
}

function result(state, ok, code, message) {
  return { ok, code, message, state };
}

export function createLabState(options = {}) {
  const stock = options.stock === undefined ? LAB_DEFAULT_STOCK : options.stock;
  const unitPrice = options.unitPrice === undefined ? LAB_UNIT_PRICE : options.unitPrice;
  const feeRate = options.feeRate === undefined ? LAB_FEE_RATE : options.feeRate;

  if (!Number.isInteger(stock) || stock < 0) {
    throw new TypeError('stock must be a non-negative integer');
  }
  if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
    throw new TypeError('unitPrice must be a positive number');
  }
  if (!Number.isFinite(feeRate) || feeRate < 0 || feeRate >= 1) {
    throw new TypeError('feeRate must be within [0, 1)');
  }

  return {
    stock,
    initialStock: stock,
    unitPrice,
    feeRate,
    order: null,
    orderSeq: 1,
    quotes: [],
    quoteSeq: 1,
  };
}

export function resetLab(state) {
  return createLabState({
    stock: state.initialStock,
    unitPrice: state.unitPrice,
    feeRate: state.feeRate,
  });
}

/**
 * 개인 선물 구매 경로의 주문. Success reserves stock and fixes the practice
 * amounts; a short case leaves the stock untouched and records why.
 */
export function placeOrder(state, qty = 1) {
  if (!Number.isInteger(qty) || qty < 1 || qty > LAB_MAX_QTY) {
    return result(state, false, 'INVALID_QTY', `수량은 1~${LAB_MAX_QTY}세트 사이에서 선택하세요.`);
  }

  const order = state.order;
  if (order && (order.status === 'reserved' || order.status === 'shipped' || order.status === 'settled')) {
    return result(
      state,
      false,
      'ORDER_IN_PROGRESS',
      '이미 진행 중인 주문이 있습니다. 출고·정산을 마치거나 출고 전 환불로 정리한 뒤 새 주문을 시작하세요.',
    );
  }

  const id = `LAB-${String(state.orderSeq).padStart(2, '0')}`;
  const next = { ...state, orderSeq: state.orderSeq + 1 };

  if (qty > state.stock) {
    const blocked = {
      id,
      qty,
      status: 'blocked',
      reason: 'STOCK_SHORT',
      unitPrice: state.unitPrice,
      amount: 0,
      fee: 0,
      payout: 0,
      charged: 0,
      refunded: 0,
      payoutConfirmed: false,
    };
    return result(
      { ...next, order: blocked },
      false,
      'STOCK_SHORT',
      `케이스 부족 — 재고 ${state.stock}세트인데 ${qty}세트를 주문했습니다. 예약이 생기지 않았고 재고도 줄지 않았으며 결제도 일어나지 않았습니다.`,
    );
  }

  const amount = money(state.unitPrice * qty);
  const fee = money(amount * state.feeRate);
  const reserved = {
    id,
    qty,
    status: 'reserved',
    reason: null,
    unitPrice: state.unitPrice,
    amount,
    fee,
    payout: amount - fee,
    charged: amount,
    refunded: 0,
    payoutConfirmed: false,
  };

  return result(
    { ...next, stock: state.stock - qty, order: reserved },
    true,
    'RESERVED',
    `${qty}세트 재고 예약 완료 — 재고 ${state.stock} → ${state.stock - qty}. 결제 ${formatWon(amount)}(모의)는 출고 뒤 정산에서 다룹니다.`,
  );
}

export function shipOrder(state) {
  const order = state.order;
  if (!order) {
    return result(state, false, 'NO_ORDER', '아직 주문이 없습니다. 먼저 주문을 만들어야 출고할 수 있습니다.');
  }
  if (order.status === 'blocked') {
    return result(state, false, 'NOT_RESERVED', '케이스 부족으로 예약이 없어 출고할 수 없습니다. 수량을 줄여 다시 주문하세요.');
  }
  if (order.status === 'refunded') {
    return result(state, false, 'NOT_RESERVED', '환불로 예약이 풀린 주문입니다. 출고할 재고 예약이 없습니다.');
  }
  if (order.status === 'shipped' || order.status === 'settled') {
    return result(state, false, 'ALREADY_SHIPPED', '이미 출고된 주문입니다. 다음 단계는 입금 확인입니다.');
  }

  const shipped = { ...order, status: 'shipped' };
  return result(
    { ...state, order: shipped },
    true,
    'SHIPPED',
    `출고 완료 — 매출 집계에 ${formatWon(order.charged)}(모의)이 잡힙니다. 입금은 아직 '미확인'입니다.`,
  );
}

export function confirmPayout(state) {
  const order = state.order;
  if (!order) {
    return result(state, false, 'NO_ORDER', '확인할 정산이 없습니다. 먼저 주문과 출고를 진행하세요.');
  }
  if (order.status === 'settled') {
    return result(state, false, 'ALREADY_CONFIRMED', '이미 입금 확인이 끝난 주문입니다.');
  }
  if (order.status === 'blocked') {
    return result(state, false, 'NOT_SETTLEABLE', '케이스 부족으로 예약·결제가 없어 입금 확인할 금액이 없습니다.');
  }
  if (order.status === 'refunded') {
    return result(state, false, 'NOT_SETTLEABLE', '환불된 주문이라 입금이 없습니다.');
  }
  if (order.status !== 'shipped') {
    return result(state, false, 'NOT_SHIPPED', '출고 전에는 입금 확인을 할 수 없습니다. 출고를 먼저 처리하세요.');
  }

  const settled = { ...order, status: 'settled', payoutConfirmed: true };
  return result(
    { ...state, order: settled },
    true,
    'SETTLED',
    `입금 확인 완료 — ${formatWon(order.payout)}(모의, 수수료 ${formatWon(order.fee)} 차감 후)이 확인되었습니다. 처음부터 다시 연습하려면 연습실 초기화를 누르세요.`,
  );
}

/** 출고 전 환불만 이 연습실에서 다룬다. 예약이 풀리고 순결제액은 0이 된다. */
export function refundOrder(state) {
  const order = state.order;
  if (!order) {
    return result(state, false, 'NO_ORDER', '환불할 결제가 없습니다. 아직 주문이 없습니다.');
  }
  if (order.status === 'blocked') {
    return result(state, false, 'NO_CHARGE', '예약이 없었으니 결제도 없었습니다. 환불할 금액이 없습니다.');
  }
  if (order.status === 'refunded') {
    return result(state, false, 'ALREADY_REFUNDED', '이미 환불된 주문입니다.');
  }
  if (order.status === 'shipped' || order.status === 'settled') {
    return result(
      state,
      false,
      'SHIPPED_REFUND',
      '출고 뒤에는 이 연습실에서 환불할 수 없습니다. 반품·교환은 별도 절차입니다.',
    );
  }

  const refunded = {
    ...order,
    status: 'refunded',
    refunded: order.charged,
    payoutConfirmed: false,
  };
  return result(
    { ...state, stock: state.stock + order.qty, order: refunded },
    true,
    'REFUNDED',
    `출고 전 환불 완료 — 예약 ${order.qty}세트가 풀려 재고가 ${state.stock} → ${state.stock + order.qty}로 돌아왔고, 순결제액은 ₩0입니다.`,
  );
}

/**
 * 정산 요약. `charged`(예시 결제)와 `payout`(예시 입금)은 끝까지 분리해서
 * 돌려준다 — 화면도 두 값을 따로 보여야 한다.
 */
export function settlement(state) {
  const order = state.order;
  const empty = {
    status: order ? order.status : 'none',
    charged: 0,
    fee: 0,
    payout: 0,
    refunded: 0,
    netPaid: 0,
    revenue: 0,
    payoutConfirmed: false,
    payoutStatus: '해당 없음',
  };
  if (!order || order.status === 'blocked') return empty;

  if (order.status === 'refunded') {
    return {
      status: 'refunded',
      charged: order.charged,
      fee: 0,
      payout: 0,
      refunded: order.refunded,
      netPaid: 0,
      revenue: 0,
      payoutConfirmed: false,
      payoutStatus: '해당 없음',
    };
  }

  const netPaid = money(order.charged - order.refunded);
  return {
    status: order.status,
    charged: order.charged,
    fee: order.fee,
    payout: order.payout,
    refunded: order.refunded,
    netPaid,
    // 매출은 출고가 끝난 뒤에만 잡는다. 예약 단계에서는 아직 0.
    revenue: order.status === 'shipped' || order.status === 'settled' ? netPaid : 0,
    payoutConfirmed: order.payoutConfirmed === true,
    payoutStatus: order.payoutConfirmed === true ? '확인' : '미확인',
  };
}

/** 단계 표시용. state ∈ done | current | pending | blocked | void */
export function pipeline(state) {
  const status = state.order ? state.order.status : 'none';
  const step = { order: 'current', reserve: 'pending', ship: 'pending', settle: 'pending' };

  if (status === 'blocked') {
    // 주문은 시도됐지만 예약에서 막혔다. 출고·정산은 도달하지 않은 단계다.
    const blocked = { order: 'done', reserve: 'blocked', ship: 'pending', settle: 'pending' };
    return LAB_STEP_LABELS.map(({ key, label }) => ({ key, label, state: blocked[key] }));
  }

  if (status === 'reserved') {
    Object.assign(step, { order: 'done', reserve: 'done', ship: 'current', settle: 'pending' });
  } else if (status === 'shipped') {
    Object.assign(step, { order: 'done', reserve: 'done', ship: 'done', settle: 'current' });
  } else if (status === 'settled') {
    Object.assign(step, { order: 'done', reserve: 'done', ship: 'done', settle: 'done' });
  } else if (status === 'refunded') {
    Object.assign(step, { order: 'done', reserve: 'void', ship: 'void', settle: 'void' });
  }

  return LAB_STEP_LABELS.map(({ key, label }) => ({ key, label, state: step[key] }));
}

/**
 * 숙소 납품 경로. 견적 요청만 접수하고 재고·매출은 건드리지 않는다.
 * (B2B 견적을 매출로 집계하지 않는다는 운영 규칙의 연습실판)
 */
export function requestAccommodationQuote(state, cases) {
  if (!Number.isInteger(cases) || cases < 1 || cases > LAB_MAX_CASES) {
    return result(state, false, 'INVALID_CASES', `케이스 수는 1~${LAB_MAX_CASES} 사이의 정수로 입력하세요.`);
  }

  const id = `LAB-B2B-${String(state.quoteSeq).padStart(2, '0')}`;
  const quote = { id, cases, status: '견적 요청 접수', path: '숙소 납품' };
  return result(
    { ...state, quoteSeq: state.quoteSeq + 1, quotes: [...state.quotes, quote] },
    true,
    'QUOTE_LOGGED',
    `${id} 접수(모의) — ${cases}케이스 숙소 납품 견적 요청. 견적·주문 금액은 매출 집계와 재고 집계에 포함되지 않습니다.`,
  );
}
