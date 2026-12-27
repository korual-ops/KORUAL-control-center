/* /cc B2B 견적서 인쇄 뷰 — DOM 렌더·모달·인쇄 (네트워크·저장소 없음)
 *
 * 대기 견적 표의 행에 붙은 「견적서 출력」 버튼(app.js)이 buildQuoteSheet()의 값을
 * openQuoteSheet()로 넘기면, 이 모듈이 #quoteSheet(article)에 견적서를 그리고
 * 모달을 연다. 툴바의 「인쇄 / PDF 저장」은 window.print() 한 번을 부른다 —
 * 브라우저 인쇄 대화상자에서 인쇄하거나 PDF로 저장한다(외부 라이브러리 없음).
 *
 * XSS 방지: 모든 값은 createElement + textContent로만 넣는다.
 * innerHTML·insertAdjacentHTML·outerHTML·document.write를 쓰지 않는다.
 * 닫을 때 #quoteSheet 내용을 비워 다음 사람의 화면에 이전 견적이 남지 않게 한다.
 */

const MODAL_ID = 'quoteSheetModal';
const SHEET_ID = 'quoteSheet';
const PRINT_ID = 'quoteSheetPrint';
const CLOSE_ID = 'quoteSheetClose';
const STATUS_ID = 'quoteSheetStatus';
const BODY_CLASS = 'quote-sheet-open';

function make(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function kvList(doc, items) {
  const dl = make(doc, 'dl', 'qs-kv');
  (items || []).forEach(function (item) {
    const row = make(doc, 'div', 'qs-kv-row');
    row.appendChild(make(doc, 'dt', '', item && item.label ? item.label : ''));
    row.appendChild(make(doc, 'dd', '', item && item.value !== undefined && item.value !== null ? item.value : ''));
    dl.appendChild(row);
  });
  return dl;
}

/**
 * 견적서 값을 #quoteSheet(article) 안에 그린다. 이전 내용은 지운다.
 * @returns {object|null} 그린 컨테이너, 값이 없으면 null
 */
export function renderQuoteSheet(doc, container, sheet) {
  if (!doc || !container) return null;
  container.textContent = '';
  if (!sheet) return null;

  // 1) 머리글 — 브랜드 · 문서 이름
  const head = make(doc, 'header', 'qs-head');
  const brand = make(doc, 'div', 'qs-brand', 'KORUAL');
  brand.appendChild(make(doc, 'small', '', 'B2B BATH TOWEL QUOTATION'));
  head.appendChild(brand);
  const title = make(doc, 'div', 'qs-doc-title');
  title.appendChild(make(doc, 'h3', '', sheet.title || '견적서'));
  title.appendChild(make(doc, 'p', '', sheet.subtitle || 'QUOTATION'));
  head.appendChild(title);
  container.appendChild(head);

  // 2) 견적번호 · 발행일 · 유효기간 · 상태
  const meta = make(doc, 'dl', 'qs-meta');
  (sheet.meta || []).forEach(function (item) {
    const row = make(doc, 'div', 'qs-meta-row');
    row.appendChild(make(doc, 'dt', '', item && item.label ? item.label : ''));
    row.appendChild(make(doc, 'dd', '', item && item.value !== undefined && item.value !== null ? item.value : ''));
    meta.appendChild(row);
  });
  container.appendChild(meta);

  // 3) 공급자 · 공급받는 곳
  const issuer = sheet.issuer || {};
  const parties = make(doc, 'div', 'qs-parties');
  const issuerCard = make(doc, 'section', 'qs-card');
  issuerCard.appendChild(make(doc, 'h4', '', '공급자 — 코루알'));
  issuerCard.appendChild(kvList(doc, [
    { label: '상호', value: issuer.name },
    { label: '대표자', value: issuer.representative },
    { label: '사업자등록번호', value: issuer.business_number },
    { label: '통신판매업 신고', value: issuer.mail_order_number },
    { label: '사업장 주소', value: issuer.address },
    { label: '연락처', value: issuer.contact },
    { label: '이메일', value: issuer.email }
  ]));
  parties.appendChild(issuerCard);
  const recipientCard = make(doc, 'section', 'qs-card');
  recipientCard.appendChild(make(doc, 'h4', '', '공급받는 곳'));
  recipientCard.appendChild(kvList(doc, sheet.recipient || []));
  parties.appendChild(recipientCard);
  container.appendChild(parties);

  // 4) 품목 표
  const item = sheet.item || {};
  const table = make(doc, 'table', 'qs-table');
  const thead = make(doc, 'thead');
  const headRow = make(doc, 'tr');
  [['품목', ''], ['규격', ''], ['SKU', ''], ['수량', 'num'], ['단가', 'num'], ['금액', 'num']].forEach(function (col) {
    headRow.appendChild(make(doc, 'th', col[1], col[0]));
  });
  thead.appendChild(headRow);
  table.appendChild(thead);
  const tbody = make(doc, 'tbody');
  const itemRow = make(doc, 'tr');
  itemRow.appendChild(make(doc, 'td', '', item.name || ''));
  itemRow.appendChild(make(doc, 'td', '', item.spec || ''));
  itemRow.appendChild(make(doc, 'td', '', item.sku || ''));
  itemRow.appendChild(make(doc, 'td', 'num', item.quantityText || ''));
  itemRow.appendChild(make(doc, 'td', 'num', item.unitPriceText || ''));
  itemRow.appendChild(make(doc, 'td', 'num', item.amountText || ''));
  tbody.appendChild(itemRow);
  table.appendChild(tbody);
  container.appendChild(table);

  // 5) 합계 — 공급가액 · 부가세 · 합계
  const totals = make(doc, 'table', 'qs-totals');
  const totalsBody = make(doc, 'tbody');
  (sheet.totals || []).forEach(function (line) {
    const tr = make(doc, 'tr', line && line.strong ? 'strong' : '');
    tr.appendChild(make(doc, 'td', '', line && line.label ? line.label : ''));
    tr.appendChild(make(doc, 'td', '', line && line.value ? line.value : ''));
    totalsBody.appendChild(tr);
  });
  totals.appendChild(totalsBody);
  container.appendChild(totals);

  // 6) 납기 · 메모
  const delivery = make(doc, 'section', 'qs-card qs-delivery');
  delivery.appendChild(make(doc, 'h4', '', '납기 · 요청 사항'));
  delivery.appendChild(kvList(doc, sheet.delivery || []));
  container.appendChild(delivery);

  // 7) 입금 · 계약 조건
  const terms = make(doc, 'section', 'qs-terms');
  terms.appendChild(make(doc, 'h4', '', '입금 · 계약 조건'));
  const termList = make(doc, 'ul');
  (sheet.terms || []).forEach(function (line) {
    termList.appendChild(make(doc, 'li', '', line));
  });
  terms.appendChild(termList);
  container.appendChild(terms);

  // 8) 안내문 · 꼬리
  container.appendChild(make(doc, 'p', 'qs-note', sheet.note || ''));
  const foot = make(doc, 'footer', 'qs-foot');
  foot.appendChild(make(doc, 'span', '', 'KORUAL · 코루알'));
  foot.appendChild(make(doc, 'span', '', sheet.code ? '견적번호 ' + sheet.code : ''));
  container.appendChild(foot);

  return container;
}

function getById(doc, id) {
  return doc && typeof doc.getElementById === 'function' ? doc.getElementById(id) : null;
}

function toggleBodyClass(doc, method) {
  const body = doc && doc.body;
  if (!body || !body.classList || typeof body.classList[method] !== 'function') return;
  body.classList[method](BODY_CLASS);
}

/** 견적서를 그려 모달을 연다. 모달·시트 요소가 없으면 false. */
export function openQuoteSheet(doc, win, sheet) {
  if (!doc || !sheet) return false;
  const modal = getById(doc, MODAL_ID);
  const container = getById(doc, SHEET_ID);
  if (!modal || !container) return false;
  renderQuoteSheet(doc, container, sheet);
  modal.hidden = false;
  toggleBodyClass(doc, 'add');
  const status = getById(doc, STATUS_ID);
  if (status) {
    status.textContent = sheet.code
      ? '견적번호 ' + sheet.code + ' — 「인쇄 / PDF 저장」을 누르면 인쇄 대화상자가 열리고, 거기서 PDF로 저장할 수도 있습니다.'
      : '';
  }
  const printButton = getById(doc, PRINT_ID);
  if (printButton && typeof printButton.focus === 'function') printButton.focus();
  return true;
}

/** 모달을 닫고 시트 내용을 비운다. */
export function closeQuoteSheet(doc) {
  if (!doc) return false;
  const modal = getById(doc, MODAL_ID);
  if (modal) modal.hidden = true;
  toggleBodyClass(doc, 'remove');
  const container = getById(doc, SHEET_ID);
  if (container) container.textContent = '';
  return true;
}

/**
 * 모달의 닫기·바깥 클릭·Esc와 「인쇄 / PDF 저장」 → window.print()를 연결한다.
 * @returns {{open:function(object):boolean, close:function():boolean}|null}
 */
export function bindQuoteSheet(doc, win) {
  const modal = getById(doc, MODAL_ID);
  if (!doc || !modal) return null;
  const printButton = getById(doc, PRINT_ID);
  const closeButton = getById(doc, CLOSE_ID);
  if (printButton && typeof printButton.addEventListener === 'function') {
    printButton.addEventListener('click', function () {
      if (win && typeof win.print === 'function') win.print();
    });
  }
  if (closeButton && typeof closeButton.addEventListener === 'function') {
    closeButton.addEventListener('click', function () { closeQuoteSheet(doc); });
  }
  if (typeof modal.addEventListener === 'function') {
    // 어두운 바깥 영역은 모달 자신이다 — 프레임 안을 누를 때는 닫지 않는다.
    modal.addEventListener('click', function (event) {
      if (event && event.target === modal) closeQuoteSheet(doc);
    });
  }
  if (typeof doc.addEventListener === 'function') {
    doc.addEventListener('keydown', function (event) {
      if (!event || modal.hidden === true) return;
      if (event.key === 'Escape' || event.key === 'Esc') closeQuoteSheet(doc);
    });
  }
  return {
    open: function (sheet) { return openQuoteSheet(doc, win, sheet); },
    close: function () { return closeQuoteSheet(doc); }
  };
}
