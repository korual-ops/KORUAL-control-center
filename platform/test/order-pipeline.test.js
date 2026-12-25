/* /cc 4단계 주문 파이프라인 보드 — 모델과 배선.
 *
 * 여기서 고정하는 것은 두 가지다.
 *  1) 시트 상태 → 단계 판정과 채널별 집계가 흔들리지 않는다.
 *  2) 자료가 없을 때 0을 그리지 않는다(없는 주문이 있는 것처럼 보이면 안 된다).
 * 그리고 화면이 그 모델을 실제로 쓰는지, 송장 등록이 기존 BFF 경로
 * (`/api/operator/automation/updateRecord`)로만 나가는지도 함께 고정한다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  STAGES,
  CHANNELS,
  buildPipeline,
  classifyState,
  normalizeOrder,
  stageOf,
  toDay,
  toNumber,
  channelKey
} from '../public/cc/pipeline-model.js';

const page = readFileSync(new URL('../public/cc/dashboard.html', import.meta.url), 'utf8');
const script = readFileSync(new URL('../public/cc/pipeline.js', import.meta.url), 'utf8');
const model = readFileSync(new URL('../public/cc/pipeline-model.js', import.meta.url), 'utf8');

function row(overrides) {
  return Object.assign({
    '주문ID': 'ORD-20261215-000001',
    '주문일': '2026-12-15',
    '채널': '자사몰',
    'SKU': 'P000000N',
    '상품명': 'KORUAL BATH TOWEL 1장',
    '수량': '1',
    '결제금액': '42000',
    '배송상태': '결제완료',
    '송장번호': '',
    '고객연락처': '010-9460-7712',
    '메모': ''
  }, overrides || {});
}

function summaryOf(items) {
  return {
    ok: true,
    today: { orders: 0, sales: 0, margin: 0 },
    month: { sales: 0 },
    soldOut: { count: (items || []).length, items: items || [] },
    recentOrders: [],
    recentContent: []
  };
}

function channelRow(pipeline, stageKey, channelKeyValue) {
  const stage = pipeline.stages.filter((entry) => entry.key === stageKey)[0];
  assert.ok(stage, 'stage exists: ' + stageKey);
  const found = stage.rows.filter((entry) => entry.key === channelKeyValue)[0];
  assert.ok(found, 'row exists: ' + stageKey + ' / ' + channelKeyValue);
  return found;
}

test('the board has the four steps in order', () => {
  assert.deepEqual(STAGES.map((stage) => stage.step), [1, 2, 3, 4]);
  assert.deepEqual(STAGES.map((stage) => stage.label), [
    '주문 수집', '재고 확인 · 발주 넘김', '송장 출력 · 등록', '판매처 배송 상태'
  ]);
  // 매출이 나올 수 있는 채널은 보드에 자리를 갖는다(자료가 없으면 미연동).
  assert.deepEqual(CHANNELS.map((channel) => channel.key), [
    '자사몰', '스마트스토어', '그립', 'G마켓', '옥션', '쿠팡', '11번가', '판판대로', 'B2B'
  ]);
});

test('a sheet state maps to the stage where the work actually stops', () => {
  assert.deepEqual(classifyState('결제완료'), { key: 'paid', label: '결제완료' });
  assert.deepEqual(classifyState('출고준비'), { key: 'ready', label: '출고준비' });
  assert.deepEqual(classifyState('배송중'), { key: 'shipping', label: '배송중' });
  assert.deepEqual(classifyState(' 배송완료 '), { key: 'delivered', label: '배송완료' });
  assert.deepEqual(classifyState('취소'), { key: 'canceled', label: '취소' });
  assert.deepEqual(classifyState('견적'), { key: 'quote', label: '견적' });
  assert.equal(classifyState('배송 지연').key, 'delayed');
  // 시트가 모르는 값은 추측하지 않고 확인 대상으로 남긴다.
  assert.deepEqual(classifyState('보류'), { key: 'other', label: '보류' });
  assert.deepEqual(classifyState(''), { key: 'other', label: '' });

  const paid = { state: classifyState('결제완료'), tracking: '' };
  assert.equal(stageOf(paid), 'stock');
  assert.equal(stageOf({ state: classifyState('출고준비'), tracking: '' }), 'invoice');
  assert.equal(stageOf({ state: classifyState('배송중'), tracking: '5123-4401' }), 'delivery');
  assert.equal(stageOf({ state: classifyState('배송완료'), tracking: '' }), 'delivery');
  assert.equal(stageOf({ state: classifyState('취소'), tracking: '' }), 'excluded');
  assert.equal(stageOf({ state: classifyState('견적'), tracking: '' }), 'excluded');
  // 송장번호가 있으면 3단계는 끝난 것으로 보고 배송 추적 단계로 넘긴다.
  assert.equal(stageOf({ state: classifyState('출고준비'), tracking: '5123-4401' }), 'delivery');
  assert.equal(stageOf({ state: classifyState('보류'), tracking: '' }), 'stock');
});

test('an order row becomes only the fields the board needs — never the phone number', () => {
  const order = normalizeOrder(row({ '주문번호': undefined, '고객연락처': '010-9460-7712' }));
  assert.equal(order.id, 'ORD-20261215-000001');
  assert.equal(order.channel, '자사몰');
  assert.equal(order.amount, 42000);
  assert.equal(order.quantity, 1);
  assert.equal(order.day, '2026-12-15');
  assert.equal(order.tracking, '');
  assert.equal(JSON.stringify(order).includes('9460'), false, '고객연락처는 모델로 오지 않는다');
  assert.equal(JSON.stringify(order).includes('고객연락처'), false);

  // 주문ID가 없으면 주문번호를 쓴다. 둘 다 없으면 행이 아니다.
  const legacy = normalizeOrder({ '주문번호': 'Cafe24-1', '채널': 'Cafe24', '결제금액': '42,000원', '주문일': '2026/12/15' });
  assert.equal(legacy.id, 'Cafe24-1');
  assert.equal(legacy.channel, '자사몰');
  assert.equal(legacy.amount, 42000);
  assert.equal(legacy.day, '2026-12-15');
  assert.equal(normalizeOrder({ '채널': '자사몰' }), null);
  assert.equal(normalizeOrder(null), null);

  // 빈 금액은 0이 아니라 null이다.
  assert.equal(toNumber(''), null);
  assert.equal(toNumber('-'), null);
  assert.equal(toNumber('0'), 0);
  assert.equal(toDay(''), '');
  assert.equal(channelKey('11st'), '11번가');
});

test('four steps light up per channel, from the sheet records only', () => {
  const orders = [
    row({ '주문ID': 'A-1', '채널': '쿠팡', '배송상태': '결제완료' }),
    row({ '주문ID': 'A-2', '채널': '쿠팡', '배송상태': '출고준비' }),
    row({ '주문ID': 'A-3', '채널': '쿠팡', '배송상태': '배송중', '송장번호': '5123-4401' }),
    row({ '주문ID': 'A-4', '채널': '자사몰', '배송상태': '배송완료', '송장번호': '5123-4499' }),
    row({ '주문ID': 'A-5', '채널': '자사몰', '배송상태': '취소' }),
    row({ '주문ID': 'A-6', '채널': '스마트스토어', '배송상태': '견적' })
  ];
  const pipeline = buildPipeline({ orders, summary: summaryOf([]), scope: 'all', role: 'ADMIN' });

  assert.equal(pipeline.available, true);
  assert.equal(pipeline.totals.orders, 4, '취소·견적은 파이프라인 밖으로 센다');
  assert.equal(pipeline.totals.excluded, 2);
  assert.equal(pipeline.totals.stock, 1);
  assert.equal(pipeline.totals.invoice, 1);
  assert.equal(pipeline.totals.delivery, 2);
  // 제외한 행은 화면에 이유와 함께 적는다(조용히 사라지지 않는다).
  assert.ok(pipeline.notes.some((note) => note.indexOf('취소·반품·견적 2건') !== -1));
  assert.equal(pipeline.totals.inTransit, 1);
  assert.equal(pipeline.totals.delivered, 1);

  assert.deepEqual(channelRow(pipeline, 'collect', '쿠팡').badge, { text: '3건', tone: 'info' });
  assert.equal(channelRow(pipeline, 'collect', '쿠팡').detail, '최근 2026-12-15');
  assert.deepEqual(channelRow(pipeline, 'stock', '쿠팡').badge, { text: '대기 1건', tone: 'info' });
  assert.deepEqual(channelRow(pipeline, 'invoice', '쿠팡').badge, { text: '미등록 1건', tone: 'warn' });
  assert.deepEqual(channelRow(pipeline, 'delivery', '쿠팡').badge, { text: '배송중 1 · 완료 0', tone: 'info' });
  assert.deepEqual(channelRow(pipeline, 'delivery', '자사몰').badge, { text: '배송중 0 · 완료 1', tone: 'info' });
  assert.deepEqual(channelRow(pipeline, 'stock', '자사몰').badge, { text: '대기 없음', tone: 'ok' });

  // 주문이 한 건도 없는 채널은 숫자를 만들지 않고 미연동으로 둔다.
  const gmarket = channelRow(pipeline, 'collect', 'G마켓');
  assert.deepEqual(gmarket.badge, { text: '미연동', tone: 'muted' });
  assert.equal(gmarket.detail, '시트 기록 없음');
  assert.deepEqual(channelRow(pipeline, 'stock', 'G마켓').badge, { text: '미연동', tone: 'muted' });

  // 보드가 모르는 채널 이름도 기록을 숨기지 않고 한 줄 추가한다.
  const extra = buildPipeline({ orders: [row({ '채널': '당근마켓' })], summary: summaryOf([]), scope: 'all' });
  assert.deepEqual(channelRow(extra, 'collect', '당근마켓').badge, { text: '1건', tone: 'info' });
  assert.equal(channelRow(extra, 'collect', '당근마켓').known, false);

  // 단계 머리 배지
  assert.equal(pipeline.stages[0].header.text, '4건');
  assert.equal(pipeline.stages[1].header.text, '1건 대기');
  assert.equal(pipeline.stages[2].header.text, '1건 미등록');
  assert.equal(pipeline.stages[3].header.text, '배송중 1 · 완료 1');
});

test('inventory shortage comes only from the sheet, and never guesses "in stock"', () => {
  const orders = [row({ '주문ID': 'B-1', 'SKU': 'P000000N', '배송상태': '결제완료' })];
  const short = buildPipeline({
    orders,
    summary: summaryOf([{ 'SKU': 'P000000N', '상품명': '코루알 호텔 타월', '재고': 0, '상태': '품절' }]),
    scope: 'all'
  });
  assert.equal(short.inventory.linked, true);
  assert.equal(short.totals.short, 1);
  assert.deepEqual(channelRow(short, 'stock', '자사몰').badge, { text: '대기 1건', tone: 'warn' });
  assert.equal(channelRow(short, 'stock', '자사몰').detail, '재고 부족 1건');
  assert.equal(short.todo.items[0].key, 'stock_short');
  assert.equal(short.todo.items[0].count, 1);

  const fine = buildPipeline({ orders, summary: summaryOf([]), scope: 'all' });
  assert.equal(fine.totals.short, 0);
  assert.equal(channelRow(fine, 'stock', '자사몰').badge.tone, 'info');
  assert.equal(channelRow(fine, 'stock', '자사몰').detail, '');

  // 요약을 못 받으면 '재고 있음'도 '재고 없음'도 아니다.
  const unknown = buildPipeline({ orders, summary: null, scope: 'all' });
  assert.equal(unknown.inventory.linked, false);
  assert.equal(unknown.totals.short, 0);
  assert.equal(channelRow(unknown, 'stock', '자사몰').detail, '재고 확인 불가 1건');
  assert.ok(unknown.notes.some((note) => note.indexOf('재고를 확인하지 못했습니다') !== -1));
});

test('the invoice queue is exactly the orders that are 출고준비 without a number', () => {
  const orders = [
    row({ '주문ID': 'C-2', '주문일': '2026-12-14', '채널': '그립', '배송상태': '출고준비', '송장번호': '' }),
    row({ '주문ID': 'C-1', '주문일': '2026-12-13', '채널': '쿠팡', '배송상태': '출고준비', '송장번호': '   ' }),
    row({ '주문ID': 'C-3', '주문일': '2026-12-12', '채널': '쿠팡', '배송상태': '출고준비', '송장번호': '5123-4401' }),
    row({ '주문ID': 'C-4', '채널': '자사몰', '배송상태': '결제완료' })
  ];
  const pipeline = buildPipeline({ orders, summary: summaryOf([]), scope: 'all' });
  assert.equal(pipeline.totals.unsigned, 2);
  assert.deepEqual(pipeline.invoiceQueue.map((item) => item.orderId), ['C-1', 'C-2'], '오래된 주문부터');
  const first = pipeline.invoiceQueue[0];
  assert.deepEqual(Object.keys(first).sort(), [
    'channel', 'channelLabel', 'day', 'delayed', 'name', 'orderId', 'quantity', 'sku', 'state'
  ]);
  assert.equal(first.channelLabel, '쿠팡');
  assert.equal(JSON.stringify(pipeline.invoiceQueue).includes('9460'), false);
});

test('대표님이 할 일 counts only real, named work', () => {
  const orders = [
    row({ '주문ID': 'D-1', '배송상태': '결제완료', 'SKU': 'P000000N' }),
    row({ '주문ID': 'D-2', '배송상태': '출고준비' }),
    row({ '주문ID': 'D-3', '배송상태': '보류', 'SKU': 'P000000N-2' }),
    row({ '주문ID': 'D-4', '배송상태': '배송 지연' }),
    row({ '주문ID': 'D-5', '배송상태': '취소' })
  ];
  const pipeline = buildPipeline({
    orders,
    summary: summaryOf([{ 'SKU': 'P000000N', '재고': 0, '상태': '품절' }]),
    scope: 'all'
  });
  const byKey = {};
  pipeline.todo.items.forEach((item) => { byKey[item.key] = item.count; });
  assert.equal(byKey.stock_short, 1);
  assert.equal(byKey.invoice_unsigned, 2, '출고준비 + 번호 없음과 지연 주문이 모두 송장 대기다');
  assert.equal(byKey.state_review, 1, '시트가 모르는 상태(보류)는 확인 대상');
  assert.equal(byKey.delayed, 1);
  assert.equal(pipeline.totals.delayed, 1);
  assert.equal(pipeline.todo.count, pipeline.todo.items.reduce((sum, item) => sum + item.count, 0));
  assert.equal(pipeline.todo.count, 5);
});

test('with no data the board shows dashes, not zeros', () => {
  const none = buildPipeline({ orders: [], summary: null, scope: 'none' });
  assert.equal(none.available, false);
  assert.equal(none.todo.count, 0);
  assert.deepEqual(none.invoiceQueue, []);
  for (const stage of none.stages) {
    assert.deepEqual(stage.header, { text: '—', tone: 'muted' });
    for (const entry of stage.rows) assert.deepEqual(entry.badge, { text: '—', tone: 'muted' });
  }
  assert.ok(none.notes.some((note) => note.indexOf('0건이 아니라') !== -1));

  // 주문은 없지만 요약은 받은 경우 — 미연동으로 두고 "주문 행이 없다"고 적는다.
  const empty = buildPipeline({ orders: [], summary: summaryOf([]), scope: 'all' });
  assert.equal(empty.available, true);
  assert.equal(empty.totals.orders, 0);
  assert.deepEqual(channelRow(empty, 'collect', '쿠팡').badge, { text: '미연동', tone: 'muted' });
  assert.ok(empty.notes.some((note) => note.indexOf('아직 주문 행이 없습니다') !== -1));

  // 권한 때문에 최근 10건만 받은 경우, 그 사실을 화면에 적는다.
  const recent = buildPipeline({ orders: [row({ '채널': '쿠팡' })], summary: summaryOf([]), scope: 'recent' });
  assert.ok(recent.notes.some((note) => note.indexOf('최근 주문 10건만') !== -1));

  // 입력이 없어도 터지지 않는다.
  const blank = buildPipeline();
  assert.equal(blank.available, false);
  assert.equal(blank.stages.length, 4);
});

test('the dashboard page loads the model and renders the four stages', () => {
  assert.match(page, /id="pipelineBoard"/);
  assert.match(page, /id="pipelineTodo"/);
  assert.match(page, /id="invoiceRows"/);
  assert.match(page, /<script type="module" src="\/cc\/pipeline\.js">/);
  assert.match(page, /<link rel="stylesheet" href="\/cc\/pipeline\.css">/);
  assert.match(script, /from '\.\/pipeline-model\.js'/);
  assert.match(script, /buildPipeline\(/);
  // 단계 이름은 모델에서 온다 — 페이지에 두 번 적지 않는다.
  assert.equal(page.includes('재고 확인 · 발주 넘김'), false);
});

test('the home todo panel names its order-processing scope instead of claiming no 대표 work at all', () => {
  // 홈의 Briefing KPI·Decisions 표가 "결정 대기 11건"을 말해도 이 목록은 주문 파이프라인 할 일만 센다.
  assert.match(page, /<div class="pipe-todo-head">주문 처리 할 일<b id="pipelineTodoCount">—<\/b><\/div>/);
  assert.match(page, /운영시트 Decisions 탭의 결정 대기는 아래 표에 있습니다/);
  assert.match(script, /주문 처리에서 대표님이 직접 할 일은 없습니다\./);
  assert.match(script, /주문 자료를 불러오지 못해 주문 처리 할 일을 셀 수 없습니다\./);
  assert.equal(script.includes('지금 대표님이 직접 할 일은 없습니다'), false);
  assert.equal(script.includes("'대표님이 할 일'"), false);
});

test('registering a tracking number goes through the existing BFF gateway path', () => {
  // CSRF 쿠키를 읽어 x-korual-csrf로 보내고, 같은 출처 BFF만 호출한다.
  assert.match(script, /request\('\/automation\/updateRecord'/);
  assert.match(script, /cfg\.apiBase \+ path/);
  assert.match(script, /x-korual-csrf/);
  assert.match(script, /credentials: 'include'/);
  assert.match(script, /entity: 'orders'/);
  assert.match(script, /'송장번호'/);
  // 송장번호 말고 다른 칸을 함께 쓰지 않는다.
  assert.equal(/record:\s*\{[^}]*배송상태/.test(script), false);
  // 브라우저 저장소에 아무것도 남기지 않는다.
  assert.equal(script.includes('localStorage'), false);
  assert.equal(script.includes('sessionStorage'), false);
  // 모델에는 통신·DOM이 없다.
  assert.equal(model.includes('fetch('), false);
  assert.equal(model.includes('document.'), false);
});
