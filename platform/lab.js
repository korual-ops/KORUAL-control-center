/**
 * KORUAL — 첫 주문 연습실 화면 (/lab.html)
 *
 * Every click runs the state machine in ./lab-engine.js and repaints the same
 * frame: no navigation, no fetch, nothing stored. A button that cannot act
 * still answers — with the reason written under it — instead of pretending.
 */

import {
  createLabState,
  placeOrder,
  shipOrder,
  confirmPayout,
  refundOrder,
  resetLab,
  settlement,
  pipeline,
  requestAccommodationQuote,
  formatWon,
  LAB_MAX_QTY,
} from './lab-engine.js';

const el = (id) => document.getElementById(id);

let state = createLabState();
let qty = 1;
const log = [];

function stamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

function say(text, tone = 'idle') {
  const box = el('labReason');
  el('labReasonText').textContent = text;
  box.dataset.tone = tone;
  box.classList.remove('is-fresh');
  void box.offsetWidth;
  box.classList.add('is-fresh');
}

function addLog(text, ok) {
  log.unshift({ time: stamp(), text, ok });
  if (log.length > 12) log.length = 12;
}

function renderLog() {
  const list = el('labLog');
  list.textContent = '';
  for (const entry of log) {
    const li = document.createElement('li');
    li.className = entry.ok ? 'is-ok' : 'is-warn';
    const time = document.createElement('time');
    time.textContent = entry.time;
    const text = document.createElement('span');
    text.textContent = entry.text;
    li.append(time, text);
    list.append(li);
  }
}

function renderPipeline() {
  for (const step of pipeline(state)) {
    const item = document.querySelector(`[data-step="${step.key}"]`);
    if (!item) continue;
    item.className = `is-${step.state}`;
    if (step.state === 'current') item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  }
}

function renderSettlement() {
  const total = settlement(state);
  el('settleCharged').textContent = formatWon(total.charged);
  el('settleFee').textContent = total.fee ? `−${formatWon(total.fee)}` : formatWon(0);
  el('settlePayout').textContent = formatWon(total.payout);
  el('settleRefundRow').hidden = !(total.refunded > 0);
  el('settleRefund').textContent = total.refunded ? `−${formatWon(total.refunded)}` : formatWon(0);
  el('settleNet').textContent = formatWon(total.netPaid);
  el('settleRevenue').textContent = formatWon(total.revenue);

  const badge = el('settlePayoutState');
  badge.textContent = total.payoutStatus;
  badge.dataset.state =
    total.payoutStatus === '확인'
      ? 'ok'
      : total.payoutStatus === '미확인'
        ? 'pending'
        : total.status === 'refunded'
          ? 'void'
          : 'none';
}

function lock(button, locked, hint) {
  button.setAttribute('aria-disabled', locked ? 'true' : 'false');
  if (hint) button.title = hint;
  else button.removeAttribute('title');
}

function renderControls() {
  const status = state.order ? state.order.status : 'none';

  el('labStock').textContent = String(state.stock);
  el('labQty').textContent = String(qty);
  lock(el('labQtyMinus'), qty <= 1, '수량은 1세트부터입니다.');
  lock(el('labQtyPlus'), qty >= LAB_MAX_QTY, `이 연습실에서는 최대 ${LAB_MAX_QTY}세트까지입니다.`);

  const active = status === 'reserved' || status === 'shipped' || status === 'settled';
  lock(el('labOrderBtn'), active, active ? '진행 중인 주문을 먼저 정리해야 새 주문을 시작할 수 있습니다.' : '');

  lock(
    el('labShipBtn'),
    status !== 'reserved',
    status === 'reserved' ? '재고 예약이 끝난 주문을 출고합니다.' : '재고 예약이 있는 주문만 출고할 수 있습니다.',
  );
  lock(
    el('labConfirmBtn'),
    status !== 'shipped',
    status === 'shipped' ? '입금이 확인되었는지 표시합니다.' : '출고가 끝난 주문만 입금을 확인할 수 있습니다.',
  );
  lock(
    el('labRefundBtn'),
    status !== 'reserved',
    status === 'reserved' ? '출고 전이면 예약을 풀고 결제를 취소합니다.' : '출고 전 예약 상태에서만 환불할 수 있습니다.',
  );
}

function renderQuotes() {
  el('quoteCount').textContent = String(state.quotes.length);
  const list = el('quoteList');
  list.textContent = '';
  for (const quote of state.quotes) {
    const li = document.createElement('li');
    const left = document.createElement('b');
    left.textContent = `${quote.id} · ${quote.cases}케이스`;
    const right = document.createElement('span');
    right.textContent = `${quote.status} · 매출 집계 제외`;
    li.append(left, right);
    list.append(li);
  }
}

function render() {
  renderPipeline();
  renderSettlement();
  renderControls();
  renderQuotes();
  renderLog();
}

function act(run, { element, quiet = false } = {}) {
  const outcome = run();
  state = outcome.state;
  if (!quiet) say(outcome.message, outcome.ok ? 'ok' : 'warn');
  addLog(outcome.message, outcome.ok);
  render();
  if (element) element.blur();
  return outcome;
}

el('labQtyMinus').addEventListener('click', () => {
  if (qty <= 1) {
    say('수량은 1세트부터입니다.', 'warn');
    return;
  }
  qty -= 1;
  render();
});

el('labQtyPlus').addEventListener('click', () => {
  if (qty >= LAB_MAX_QTY) {
    say(`이 연습실에서는 최대 ${LAB_MAX_QTY}세트까지 주문할 수 있습니다.`, 'warn');
    return;
  }
  qty += 1;
  render();
});

el('labOrderBtn').addEventListener('click', (event) => {
  act(() => placeOrder(state, qty), { element: event.currentTarget });
});

el('labShipBtn').addEventListener('click', (event) => {
  act(() => shipOrder(state), { element: event.currentTarget });
});

el('labConfirmBtn').addEventListener('click', (event) => {
  act(() => confirmPayout(state), { element: event.currentTarget });
});

el('labRefundBtn').addEventListener('click', (event) => {
  act(() => refundOrder(state), { element: event.currentTarget });
});

el('labResetBtn').addEventListener('click', () => {
  state = resetLab(state);
  qty = 1;
  log.length = 0;
  say('연습실을 초기화했습니다. 재고와 정산이 처음 상태로 돌아갔습니다.', 'idle');
  render();
});

/* 숙소 납품 경로 — 견적만 접수하고 재고·매출은 건드리지 않는다. */
el('quoteSubmit').addEventListener('click', () => {
  const cases = Number.parseInt(el('quoteCases').value, 10);
  const outcome = requestAccommodationQuote(state, cases);
  state = outcome.state;
  const box = el('quoteReason');
  el('quoteReasonText').textContent = outcome.message;
  box.dataset.tone = outcome.ok ? 'ok' : 'warn';
  render();
});

/* 경로 탭 */
const tabs = Array.from(document.querySelectorAll('[data-path]'));
const panels = Array.from(document.querySelectorAll('[data-panel]'));

function selectPath(path, focus = false) {
  for (const tab of tabs) {
    const selected = tab.dataset.path === path;
    tab.setAttribute('aria-selected', selected ? 'true' : 'false');
    tab.tabIndex = selected ? 0 : -1;
    if (selected && focus) tab.focus();
  }
  for (const panel of panels) {
    panel.hidden = panel.dataset.panel !== path;
  }
}

for (const tab of tabs) {
  tab.addEventListener('click', () => selectPath(tab.dataset.path));
  tab.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const index = tabs.indexOf(tab);
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : (index - 1 + tabs.length) % tabs.length;
    selectPath(tabs[next].dataset.path, true);
  });
}

render();
console.info('[KORUAL] 첫 주문 연습실 — 모의 데이터, 외부 연결 없음');
