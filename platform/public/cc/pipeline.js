/* 파이프라인 보드 (dashboard.html의 #pipeline 섹션)
 *
 * 4단계 판정과 집계는 pipeline-model.js가 하고, 이 파일은 그리기와 통신만 한다.
 * 자료는 기존 운영자 BFF(`/api/operator`)로만 가져온다. 브라우저는 세션 쿠키만
 * 들고 있고 토큰은 저장하지 않는다.
 *
 *   GET  /records/orders        운영시트 Orders 전체(ADMIN). 권한이 없으면 403.
 *   POST /automation/summary    오늘 지표 + Inventory 품절·부족 표시(모든 역할)
 *   POST /automation/updateRecord  송장번호 한 칸 쓰기(ADMIN, CSRF + Idempotency-Key)
 *
 * 못 받은 자료는 0으로 그리지 않는다. 모델이 `available: false`로 돌려주고
 * 화면은 `—`로 남긴다.
 */
import { buildPipeline } from './pipeline-model.js';

const cfg = window.KORUAL_CONFIG || {};
const $ = (selector) => document.querySelector(selector);

/* app.js와 같은 규칙: CSRF는 JS가 읽는 쿠키에서만 오고, 쓰기 요청 헤더에 붙는다. */
function readCookie(name) {
  const parts = (document.cookie || '').split(';');
  for (const part of parts) {
    const trimmed = part.replace(/^\s+/, '');
    if (trimmed.indexOf(name + '=') === 0) return decodeURIComponent(trimmed.slice(name.length + 1));
  }
  return '';
}

function csrfToken() {
  const names = cfg.csrfCookies || [];
  for (const name of names) {
    const value = readCookie(name);
    if (value) return value;
  }
  return '';
}

function request(path, options) {
  const opt = options || {};
  const headers = {};
  if (cfg.operatorHeader) headers[cfg.operatorHeader] = cfg.operatorHeaderValue || '1';
  if (opt.method && opt.method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    const csrf = csrfToken();
    if (csrf) headers['x-korual-csrf'] = csrf;
  }
  if (opt.idempotencyKey) headers['Idempotency-Key'] = opt.idempotencyKey;
  return fetch(cfg.apiBase + path, {
    method: opt.method || 'GET',
    headers: headers,
    credentials: 'include',
    body: opt.body === undefined ? undefined : JSON.stringify(opt.body)
  }).then((response) => response.json().catch(() => ({ ok: false, error: 'INVALID_RESPONSE' }))
    .then((body) => ({ status: response.status, body: body })));
}

let loading = false;

function setState(text, kind) {
  const el = $('#pipelineState');
  if (!el) return;
  el.textContent = text;
  el.className = 'badge' + (kind ? ' ' + kind : '');
}

function setNote(text) {
  const el = $('#pipelineNote');
  if (el) el.textContent = text;
}

function backToLogin() {
  location.replace('/cc/');
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function badgeNode(badge) {
  const span = el('span', 'pill tone-' + (badge.tone || 'muted'), badge.text);
  return span;
}

function renderBoard(model) {
  const board = $('#pipelineBoard');
  if (!board) return;
  board.innerHTML = '';

  model.stages.forEach((stage) => {
    const card = el('article', 'stage');
    card.dataset.stage = stage.key;

    const head = el('header', 'stage-head');
    const title = el('div', 'stage-title');
    title.appendChild(el('span', 'stage-step', stage.step + '단계'));
    title.appendChild(el('span', 'stage-name', stage.label));
    head.appendChild(title);
    head.appendChild(badgeNode(stage.header));
    card.appendChild(head);

    const list = el('ul', 'stage-rows');
    stage.rows.forEach((row) => {
      const item = el('li', 'stage-row');
      if (!row.known) item.classList.add('stage-row-extra');

      const name = el('div', 'stage-channel');
      name.appendChild(el('span', 'stage-channel-name', row.label));
      if (row.note) name.appendChild(el('span', 'stage-channel-note', row.note));
      item.appendChild(name);

      const value = el('div', 'stage-value');
      value.appendChild(badgeNode(row.badge));
      if (row.detail) value.appendChild(el('span', 'stage-detail', row.detail));
      item.appendChild(value);
      list.appendChild(item);
    });
    card.appendChild(list);
    board.appendChild(card);
  });
}

function renderTodo(model) {
  const count = $('#pipelineTodoCount');
  const list = $('#pipelineTodo');
  if (count) count.textContent = model.available ? String(model.todo.count) : '—';
  if (!list) return;
  list.innerHTML = '';
  if (!model.available) {
    list.appendChild(el('li', 'todo-empty', '주문 자료를 불러오지 못해 주문 처리 할 일을 셀 수 없습니다.'));
    return;
  }
  if (!model.todo.items.length) {
    list.appendChild(el('li', 'todo-empty', '주문 처리에서 대표님이 직접 할 일은 없습니다.'));
    return;
  }
  model.todo.items.forEach((item) => {
    const line = el('li', 'todo-item tone-' + item.tone);
    const jump = el('a', 'todo-label', item.label);
    jump.href = '#pipeline';
    jump.addEventListener('click', (event) => {
      event.preventDefault();
      const card = document.querySelector('[data-stage="' + item.stage + '"]');
      if (!card) return;
      // 할 일은 '홈 · 오늘'에, 단계 카드는 '주문 · 물류 · 재고'에 있다.
      // 카드가 숨은 패널에 있으면 그 패널을 먼저 연다.
      const menu = window.KorualCcMenu;
      const revealed = menu && typeof menu.reveal === 'function' ? menu.reveal(card) : '';
      const scroll = () => card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (revealed) requestAnimationFrame(scroll);
      else scroll();
    });
    line.appendChild(jump);
    line.appendChild(el('b', 'todo-count', item.count + '건'));
    list.appendChild(line);
  });
}

function renderNotes(model) {
  const box = $('#pipelineNote');
  if (!box) return;
  box.innerHTML = '';
  model.notes.forEach((note) => box.appendChild(el('span', 'note-line', note)));
  const scope = $('#pipelineScope');
  if (scope) {
    scope.textContent = model.scope === 'all' ? '운영시트 Orders 전체' : model.scope === 'recent' ? '최근 주문 10건' : '자료 없음';
  }
}

const INVOICE_PATTERN = /^[0-9A-Za-z-]{4,40}$/;

function renderInvoice(model, canWrite) {
  const panel = $('#invoicePanel');
  const body = $('#invoiceRows');
  const counter = $('#invoiceCount');
  if (!panel || !body) return;

  const queue = model.invoiceQueue || [];
  panel.hidden = !model.available || !queue.length;
  if (counter) counter.textContent = model.available ? String(queue.length) : '—';
  body.innerHTML = '';
  if (panel.hidden) return;

  queue.slice(0, 50).forEach((item) => {
    const tr = el('tr');
    tr.appendChild(el('td', '', item.day || '—'));
    tr.appendChild(el('td', '', item.channelLabel));
    tr.appendChild(el('td', 'mono', item.orderId));
    tr.appendChild(el('td', 'mono', item.sku || '—'));
    tr.appendChild(el('td', '', item.quantity === null ? '—' : item.quantity + '장'));
    tr.appendChild(el('td', '', item.delayed ? item.state + ' · 지연' : item.state));

    const inputCell = el('td', 'invoice-input-cell');
    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'numeric';
    input.autocomplete = 'off';
    input.maxLength = 40;
    input.placeholder = canWrite ? '송장번호' : 'ADMIN 권한 필요';
    input.disabled = !canWrite;
    input.setAttribute('aria-label', item.orderId + ' 송장번호');
    const button = el('button', 'ghost invoice-submit', '등록');
    button.type = 'button';
    button.disabled = !canWrite;
    inputCell.appendChild(input);
    inputCell.appendChild(button);
    tr.appendChild(inputCell);
    body.appendChild(tr);

    const submit = () => registerInvoice(item, input, button);
    button.addEventListener('click', submit);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submit();
      }
    });
  });

  if (queue.length > 50) {
    const tr = el('tr');
    const td = el('td', 'empty', '이번 화면에는 오래된 50건만 표시합니다. 남은 ' + (queue.length - 50) + '건은 등록 후 이어서 나옵니다.');
    td.colSpan = 7;
    tr.appendChild(td);
    body.appendChild(tr);
  }
}

function invoiceStatus(text, kind) {
  const elBox = $('#invoiceStatus');
  if (!elBox) return;
  elBox.textContent = text;
  elBox.dataset.kind = kind || '';
}

function registerInvoice(item, input, button) {
  if (button.disabled) return;
  const value = String(input.value || '').trim();
  if (!INVOICE_PATTERN.test(value)) {
    invoiceStatus('송장번호는 숫자·영문·하이픈 4~40자로 입력하세요.', 'bad');
    input.focus();
    return;
  }
  button.disabled = true;
  input.disabled = true;
  invoiceStatus(item.orderId + ' 등록 중…', '');

  request('/automation/updateRecord', {
    method: 'POST',
    idempotencyKey: 'cc-invoice-' + item.orderId + '-' + value,
    body: { payload: { entity: 'orders', id: item.orderId, record: { '송장번호': value } } }
  }).then((result) => {
    const body = result.body || {};
    if (result.status === 401) return backToLogin();
    if (result.status === 200 && body.ok) {
      invoiceStatus(item.orderId + ' 송장번호를 등록했습니다.', 'ok');
      load();
      return;
    }
    button.disabled = false;
    input.disabled = false;
    invoiceStatus('등록하지 못했습니다 (' + (body.error || 'HTTP_' + result.status) + '). 값은 그대로 두었습니다.', 'bad');
  }).catch(() => {
    button.disabled = false;
    input.disabled = false;
    invoiceStatus('서버에 연결하지 못했습니다. 잠시 뒤 다시 눌러 주세요.', 'bad');
  });
}

function canWriteOrders(session) {
  const caps = (session && session.capabilities) || {};
  const entities = caps.entities || {};
  return Array.isArray(entities.orders) && entities.orders.indexOf('write') !== -1;
}

let currentSession = null;

function load(session) {
  if (session) currentSession = session;
  const active = session || currentSession || {};
  if (loading) return;
  loading = true;
  setState('불러오는 중…', '');

  const summaryRequest = request('/automation/summary', { method: 'POST', body: { payload: {} } });
  const ordersRequest = request('/records/orders');

  Promise.all([summaryRequest, ordersRequest]).then((results) => {
    const summaryResult = results[0];
    const ordersResult = results[1];
    if (summaryResult.status === 401 || ordersResult.status === 401) return backToLogin();

    const summary = summaryResult.status === 200 && summaryResult.body && summaryResult.body.ok ? summaryResult.body : null;
    const ordersOk = ordersResult.status === 200 && ordersResult.body && ordersResult.body.ok && Array.isArray(ordersResult.body.records);

    let scope = 'none';
    let orders = [];
    if (ordersOk) {
      scope = 'all';
      orders = ordersResult.body.records;
    } else if (summary && Array.isArray(summary.recentOrders)) {
      scope = 'recent';
      orders = summary.recentOrders;
    }

    const model = buildPipeline({
      orders: orders,
      summary: summary,
      scope: scope,
      role: active.user ? active.user.role : '',
      generatedAt: new Date().toISOString()
    });
    renderBoard(model);
    renderTodo(model);
    renderNotes(model);
    renderInvoice(model, canWriteOrders(active));

    if (!model.available) {
      setState('자료 없음', 'bad');
      const reason = (summaryResult.body && summaryResult.body.error) || (ordersResult.body && ordersResult.body.error) || ('HTTP_' + ordersResult.status);
      setNote('운영자 API에서 자료를 받지 못했습니다 (' + reason + ').');
    } else if (summary) {
      setState('동기화 ' + new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }), 'ok');
    } else {
      setState('주문만 연결', 'bad');
    }
  }).catch(() => {
    setState('연결 실패', 'bad');
    const model = buildPipeline({ orders: [], summary: null, scope: 'none' });
    renderBoard(model);
    renderTodo(model);
    renderNotes(model);
    renderInvoice(model, false);
    setNote('서버에 연결하지 못했습니다. 잠시 뒤 새로고침해 주세요.');
  }).finally(() => {
    loading = false;
  });
}

export function refreshPipeline() {
  return request('/session').then((result) => {
    if (result.status !== 200 || !result.body || !result.body.ok) return backToLogin();
    load(result.body);
    return result;
  }).catch(() => {
    const model = buildPipeline({ orders: [], summary: null, scope: 'none' });
    renderBoard(model);
    renderTodo(model);
    renderNotes(model);
    setState('연결 실패', 'bad');
  });
}

/* 페이지가 열리면 한 번, 그 뒤 2분마다. 대시보드의 다른 패널과 같은 주기다. */
refreshPipeline();
setInterval(refreshPipeline, 120000);
