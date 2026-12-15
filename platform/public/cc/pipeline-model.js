/* 주문 파이프라인 보드 — 모델 (순수 함수, DOM·네트워크·저장소 없음)
 *
 * `/cc` 대시보드의 4단계 보드는 이 파일이 만든 값만 그린다.
 *
 *   1단계 주문 수집 → 2단계 재고 확인·발주 넘김 → 3단계 송장 출력·등록
 *   → 4단계 판매처 배송 상태
 *
 * 이 파일이 지키는 것
 * - **없는 값을 0으로 만들지 않는다.** 자료를 못 받으면 숫자 대신 `null`과
 *   `available: false`를 돌려주고, 화면은 `—`로 그린다.
 * - **자료의 출처를 섞지 않는다.** 주문은 운영시트 `Orders`, 재고 판정은
 *   요약 API가 주는 `Inventory`의 품절·부족 표시뿐이다. 채널 API를 직접
 *   읽지 않으므로 "자동 수집됨" 같은 표시를 만들지 않는다.
 * - **개인정보를 보드로 가져오지 않는다.** 고객연락처는 읽지도, 돌려주지도
 *   않는다(3단계 송장 등록에 필요 없다).
 *
 * 단계 판정에 쓰는 시트의 상태 값은 카탈로그가 아는 값 그대로다
 * (`platform/lib/catalog.mjs` ORDER_STATES: 견적·결제완료·출고준비·배송중·
 * 배송완료·취소). 그 밖의 값은 추측하지 않고 `other`로 두어 "확인 필요"로
 * 모은다.
 *
 * 브라우저에서는 `/cc/pipeline.js`가, 테스트에서는
 * `platform/test/order-pipeline.test.js`가 같은 파일을 읽는다(번들러 없음).
 */

/** 4단계. 순서가 곧 화면 순서다. */
export const STAGES = Object.freeze([
  Object.freeze({ key: 'collect', step: 1, label: '주문 수집' }),
  Object.freeze({ key: 'stock', step: 2, label: '재고 확인 · 발주 넘김' }),
  Object.freeze({ key: 'invoice', step: 3, label: '송장 출력 · 등록' }),
  Object.freeze({ key: 'delivery', step: 4, label: '판매처 배송 상태' })
]);

/**
 * 보드에 항상 보이는 채널. 순서도 이대로 쓴다.
 * `orders`의 `채널` 값이 여기 없으면 데이터에서 읽은 이름 그대로 한 줄 추가한다
 * (기록을 숨기지 않는다).
 */
export const CHANNELS = Object.freeze([
  Object.freeze({ key: '자사몰', label: '자사몰', note: 'Cafe24' }),
  Object.freeze({ key: '스마트스토어', label: '스마트스토어', note: '' }),
  Object.freeze({ key: '그립', label: '그립', note: '' }),
  Object.freeze({ key: 'G마켓', label: 'G마켓', note: '' }),
  Object.freeze({ key: '옥션', label: '옥션', note: '' }),
  Object.freeze({ key: '쿠팡', label: '쿠팡', note: '' }),
  Object.freeze({ key: '11번가', label: '11번가', note: '' }),
  Object.freeze({ key: '판판대로', label: '판판대로', note: '' }),
  Object.freeze({ key: 'B2B', label: 'B2B 납품', note: '' })
]);

/** 시트에 적힌 채널 이름의 표기 차이만 흡수한다. 없는 채널을 만들지 않는다. */
const CHANNEL_ALIASES = Object.freeze({
  cafe24: '자사몰',
  '자사몰(cafe24)': '자사몰',
  '쿠팡(로켓)': '쿠팡',
  g마켓: 'G마켓',
  '11st': '11번가',
  b2b: 'B2B'
});

/** 배송상태 → 단계 판정에 쓰는 표준 키. label은 시트에 적힌 그대로 둔다. */
const STATE_KEYS = Object.freeze({
  견적: 'quote',
  결제완료: 'paid',
  주문접수: 'paid',
  주문확인: 'paid',
  입금확인: 'paid',
  출고준비: 'ready',
  출고대기: 'ready',
  상품준비중: 'ready',
  준비중: 'ready',
  배송중: 'shipping',
  배송시작: 'shipping',
  집화완료: 'shipping',
  출고완료: 'shipping',
  배송완료: 'delivered',
  취소: 'canceled',
  주문취소: 'canceled',
  반품: 'canceled',
  환불: 'canceled',
  교환: 'canceled'
});

/** 단계별 배지·집계에 쓰는 사람이 읽는 이름. */
const STAGE_OF_STATE = Object.freeze({
  quote: 'excluded',
  canceled: 'excluded',
  paid: 'stock',
  ready: 'invoice',
  shipping: 'delivery',
  delivered: 'delivery'
});

function text(value) {
  return String(value === undefined || value === null ? '' : value).trim();
}

/** '42,000원' · '42000' → 42000, 빈칸·'-' → null(0이 아니다). */
export function toNumber(value) {
  const raw = text(value).replace(/[^0-9.-]/g, '');
  if (!raw || raw === '-' || raw === '.' || raw === '-.') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** '2026/12/15' · '2026.12.15' · Date 문자열 → '2026-12-15'. */
export function toDay(value) {
  const raw = text(value);
  if (!raw) return '';
  const match = raw.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})/);
  if (match) {
    const pad = function (part) { return part.length === 1 ? '0' + part : part; };
    return match[1] + '-' + pad(match[2]) + '-' + pad(match[3]);
  }
  const at = new Date(raw);
  if (!Number.isNaN(at.getTime())) return at.toISOString().slice(0, 10);
  return raw.slice(0, 10);
}

/** @returns {{key: string, label: string}} key는 판정용, label은 시트에 적힌 값. */
export function classifyState(value) {
  const raw = text(value);
  if (!raw) return { key: 'other', label: '' };
  const compact = raw.replace(/\s+/g, '');
  if (/지연/.test(compact)) return { key: 'delayed', label: raw };
  const key = STATE_KEYS[compact];
  return { key: key || 'other', label: raw };
}

export function channelKey(value) {
  const raw = text(value);
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (CHANNEL_ALIASES[lower]) return CHANNEL_ALIASES[lower];
  const known = CHANNELS.filter(function (channel) { return channel.key.toLowerCase() === lower; })[0];
  return known ? known.key : raw;
}

/**
 * 운영시트 Orders 한 행 → 보드가 쓰는 최소 정보. 읽을 수 없는 행은 null.
 * 고객연락처·메모는 일부러 읽지 않는다.
 */
export function normalizeOrder(record) {
  const row = record && typeof record === 'object' ? record : {};
  const id = text(row['주문ID']) || text(row['주문번호']);
  if (!id) return null;
  const state = classifyState(row['배송상태']);
  return {
    id: id,
    day: toDay(row['주문일']),
    channel: channelKey(row['채널']),
    sku: text(row['SKU']),
    name: text(row['상품명']),
    quantity: toNumber(row['수량']),
    amount: toNumber(row['결제금액']),
    state: state,
    tracking: text(row['송장번호'])
  };
}

/** 한 주문이 지금 걸려 있는 단계. 송장번호가 있으면 3단계는 끝난 것으로 본다. */
export function stageOf(order) {
  if (!order) return 'excluded';
  const key = order.state ? order.state.key : 'other';
  const fixed = STAGE_OF_STATE[key];
  if (fixed === 'excluded') return 'excluded';
  if (fixed === 'delivery') return 'delivery';
  if (order.tracking) return 'delivery';
  if (fixed === 'invoice') return 'invoice';
  // 지연은 송장 등록이 밀린 것이라 3단계에서 잡는다(급한 일로 표시된다).
  if (key === 'delayed') return 'invoice';
  return 'stock';
}

function badge(label, tone) {
  return { text: label, tone: tone || 'muted' };
}

function channelLabel(key) {
  const known = CHANNELS.filter(function (channel) { return channel.key === key; })[0];
  return known ? known.label : key;
}

function channelNote(key) {
  const known = CHANNELS.filter(function (channel) { return channel.key === key; })[0];
  return known ? known.note : '';
}

function soldOutIndex(summary) {
  const soldOut = summary && summary.soldOut && Array.isArray(summary.soldOut.items) ? summary.soldOut.items : null;
  if (!soldOut) return null;
  const bySku = new Map();
  soldOut.forEach(function (item) {
    const sku = text(item && item['SKU']);
    if (!sku) return;
    bySku.set(sku, { status: text(item['상태']), stock: toNumber(item['재고']) });
  });
  return bySku;
}

function stockVerdict(order, index) {
  if (!index) return { key: 'unknown', label: '재고 확인 불가' };
  if (!order.sku) return { key: 'unknown', label: 'SKU 없음' };
  const hit = index.get(order.sku);
  if (hit) {
    const status = hit.status || '부족';
    return {
      key: 'short',
      label: hit.stock === null ? '재고 ' + status : '재고 ' + status + ' · ' + hit.stock + '장'
    };
  }
  return { key: 'ok', label: '품절·부족 표시 없음' };
}

/**
 * @param {object} input
 * @param {Array<object>} [input.orders]   listRecords(orders)의 records, 또는 요약의 recentOrders
 * @param {object|null} [input.summary]    게이트웨이 summary 응답(재고 판정·오늘 지표)
 * @param {'all'|'recent'|'none'} [input.scope]  주문 자료의 범위
 * @param {string} [input.role]            로그인한 운영자 역할
 * @returns {object} 화면이 그대로 그리는 모델
 */
export function buildPipeline(input) {
  const source = input && typeof input === 'object' ? input : {};
  const scope = source.scope === 'all' || source.scope === 'recent' ? source.scope : 'none';
  const summary = source.summary && typeof source.summary === 'object' ? source.summary : null;
  const rows = Array.isArray(source.orders) ? source.orders : [];

  const orders = rows.map(normalizeOrder).filter(Boolean);
  const index = soldOutIndex(summary);
  const inventoryLinked = index !== null;
  const available = scope !== 'none';

  const perChannel = new Map();
  CHANNELS.forEach(function (channel) {
    perChannel.set(channel.key, {
      key: channel.key,
      label: channel.label,
      note: channel.note,
      orders: [],
      known: true
    });
  });

  const totals = {
    orders: 0,
    excluded: 0,
    stock: 0,
    invoice: 0,
    delivery: 0,
    delivered: 0,
    inTransit: 0,
    short: 0,
    unsigned: 0,
    review: 0,
    delayed: 0
  };
  const invoiceQueue = [];

  orders.forEach(function (order) {
    const key = order.channel || '채널 미기재';
    if (!perChannel.has(key)) {
      perChannel.set(key, { key: key, label: key, note: '보드에 없는 채널 이름', orders: [], known: false });
    }
    perChannel.get(key).orders.push(order);

    const stage = stageOf(order);
    if (stage === 'excluded') {
      totals.excluded += 1;
      return;
    }
    totals.orders += 1;
    totals[stage] += 1;

    if (stage === 'stock') {
      const verdict = stockVerdict(order, index);
      order.stock = verdict;
      if (verdict.key === 'short') totals.short += 1;
      if (order.state.key === 'other') totals.review += 1;
    }
    if (stage === 'invoice') {
      if (order.state.key === 'other') totals.review += 1;
      if (order.state.key === 'delayed') totals.delayed += 1;
      if (!order.tracking) {
        totals.unsigned += 1;
        invoiceQueue.push({
          orderId: order.id,
          day: order.day,
          channel: order.channel,
          channelLabel: channelLabel(order.channel),
          sku: order.sku,
          name: order.name,
          quantity: order.quantity,
          state: order.state.label,
          delayed: order.state.key === 'delayed'
        });
      }
    }
    if (stage === 'delivery') {
      if (order.state.key === 'delivered') totals.delivered += 1;
      else totals.inTransit += 1;
    }
  });

  invoiceQueue.sort(function (a, b) {
    if (a.day === b.day) return a.orderId < b.orderId ? -1 : 1;
    if (!a.day) return 1;
    if (!b.day) return -1;
    return a.day < b.day ? -1 : 1;
  });

  const channelRows = Array.from(perChannel.values());

  function stageRow(channel, stage) {
    const list = channel.orders;
    const inStage = list.filter(function (order) { return stageOf(order) === stage; });
    const row = {
      key: channel.key,
      label: channel.label,
      note: channel.note,
      known: channel.known,
      count: inStage.length
    };

    if (!available) {
      row.badge = badge('—', 'muted');
      row.detail = '자료 없음';
      return row;
    }
    if (!list.length) {
      row.badge = badge('미연동', 'muted');
      // 같은 문장을 네 단계에 되풀이하지 않는다. 이유는 1단계에서 한 번만 적는다.
      row.detail = stage === 'collect' ? '시트 기록 없음' : '';
      return row;
    }

    if (stage === 'collect') {
      row.badge = badge(list.length + '건', 'info');
      const last = list.slice().sort(function (a, b) { return a.day < b.day ? 1 : -1; })[0];
      row.detail = last && last.day ? '최근 ' + last.day : '';
      return row;
    }

    if (stage === 'stock') {
      if (!inStage.length) {
        row.badge = badge('대기 없음', 'ok');
        row.detail = '';
        return row;
      }
      const short = inStage.filter(function (order) { return order.stock && order.stock.key === 'short'; }).length;
      const unknownStock = inStage.filter(function (order) { return !order.stock || order.stock.key === 'unknown'; }).length;
      row.badge = badge('대기 ' + inStage.length + '건', short ? 'warn' : 'info');
      const parts = [];
      if (short) parts.push('재고 부족 ' + short + '건');
      if (unknownStock) parts.push('재고 확인 불가 ' + unknownStock + '건');
      row.detail = parts.join(' · ');
      return row;
    }

    if (stage === 'invoice') {
      const unsigned = inStage.filter(function (order) { return !order.tracking; }).length;
      if (unsigned) {
        row.badge = badge('미등록 ' + unsigned + '건', 'warn');
        row.detail = '송장번호를 넣어 등록하세요';
        return row;
      }
      // 송장번호가 있는 주문은 stageOf가 4단계로 넘긴다. 여기 남는 것은
      // 출고준비인데 번호가 비어 있는 주문뿐이다.
      row.badge = badge('대기 없음', 'muted');
      row.detail = '';
      return row;
    }

    // delivery
    const delivered = inStage.filter(function (order) { return order.state.key === 'delivered'; }).length;
    const moving = inStage.length - delivered;
    if (!inStage.length) {
      row.badge = badge('대기 중', 'muted');
      row.detail = '아직 배송 단계 주문이 없습니다';
      return row;
    }
    row.badge = badge('배송중 ' + moving + ' · 완료 ' + delivered, 'info');
    row.detail = '';
    return row;
  }

  const stages = STAGES.map(function (stage) {
    const rowsForStage = channelRows.map(function (channel) { return stageRow(channel, stage.key); });
    const header = (function () {
      if (!available) return { text: '—', tone: 'muted' };
      if (stage.key === 'collect') return { text: totals.orders + '건', tone: totals.orders ? 'info' : 'muted' };
      if (stage.key === 'stock') return { text: totals.stock + '건 대기', tone: totals.stock ? 'info' : 'ok' };
      if (stage.key === 'invoice') return { text: totals.unsigned + '건 미등록', tone: totals.unsigned ? 'warn' : 'ok' };
      return { text: '배송중 ' + totals.inTransit + ' · 완료 ' + totals.delivered, tone: totals.inTransit + totals.delivered ? 'info' : 'muted' };
    })();
    return {
      key: stage.key,
      step: stage.step,
      label: stage.label,
      header: header,
      rows: rowsForStage
    };
  });

  const todoItems = [];
  function addTodo(key, label, count, tone, stage) {
    if (!count) return;
    todoItems.push({ key: key, label: label, count: count, tone: tone, stage: stage });
  }
  if (available) {
    addTodo('stock_short', '재고 부족 — 발주 또는 입고 확인', totals.short, 'bad', 'stock');
    addTodo('invoice_unsigned', '송장번호 등록', totals.unsigned, 'warn', 'invoice');
    addTodo('state_review', '배송상태 확인 필요(시트에 없는 값)', totals.review, 'warn', 'stock');
    addTodo('delayed', '배송 지연 확인', totals.delayed, 'bad', 'invoice');
  }
  const todoCount = todoItems.reduce(function (sum, item) { return sum + item.count; }, 0);

  const notes = [];
  if (scope === 'none') {
    notes.push('운영시트 주문을 불러오지 못했습니다. 0건이 아니라 "모름"이므로 숫자를 비워 두었습니다.');
  } else if (scope === 'recent') {
    notes.push('이 역할은 전체 주문 조회 권한이 없어 요약 API의 최근 주문 10건만 집계했습니다.');
  }
  notes.push('자료 출처: 운영시트 Orders의 기록. 채널 API(쿠팡·스마트스토어 등)를 직접 읽지 않으므로 채널별 자동 수집 건수는 표시하지 않습니다.');
  if (!inventoryLinked) {
    notes.push('재고 판정: 요약 API를 받지 못해 재고를 확인하지 못했습니다(재고 0으로 보지 않습니다).');
  } else {
    notes.push('재고 판정: 운영시트 Inventory의 품절·부족 표시(요약 API, 최대 5건)만 반영합니다. 수량 전량은 아직 API에 없습니다.');
  }
  notes.push('배송 상태는 시트에 기록된 값이며 택배사 실시간 조회가 아닙니다.');
  if (scope !== 'none' && !orders.length) {
    notes.push('운영시트 Orders에 아직 주문 행이 없습니다.');
  }
  if (totals.excluded) {
    notes.push('파이프라인 제외: 취소·반품·견적 ' + totals.excluded + '건(수집 건수에 넣지 않습니다).');
  }

  return {
    scope: scope,
    role: text(source.role),
    available: available,
    inventory: { linked: inventoryLinked },
    totals: totals,
    stages: stages,
    invoiceQueue: invoiceQueue,
    todo: { count: todoCount, items: todoItems },
    notes: notes,
    generatedAt: text(source.generatedAt)
  };
}
