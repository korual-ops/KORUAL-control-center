/* KORUAL Automation API — 운영시트 v2 요약·동기화 (게이트웨이 /api/korual의 업스트림)
 *
 * 비밀값과 스프레드시트 ID는 **스크립트 속성**에서 읽는다(KORUAL_GAS_SECRET,
 * KORUAL_SPREADSHEET_ID). 코드에 값을 적어 두지 않는다 — 소스를 볼 수 있는
 * 사람에게 시크릿이 그대로 넘어가기 때문이다. 속성이 비어 있으면 요청은
 * 401 unauthorized로 끝나고, 게이트웨이는 그 사실을 502로 감싸 돌려준다.
 *
 * 이 파일이 **유일한 doPost**다. Apps Script는 같은 이름의 함수가 여러 파일에
 * 있으면 파일 순서상 마지막 정의를 쓰기 때문에, 2026-12-15 이전에는 CRUD.gs와
 * ZZZ_API.gs에도 doPost가 있어 어느 것이 실행되는지 파일 순서에 달려 있었다.
 * 지금은 라우팅 표 하나(doPost)에 시트 쓰기 함수(CRUD.gs의 crud*)를 연결한다.
 *
 * summary는 대시보드 KPI(오늘 주문·매출·공헌이익, 이번 달 매출, 품절/부족 SKU,
 * 최근 주문, 최근 업로드)를 한 번에 돌려준다. 값이 없는 칸은 0이 아니라 빈
 * 배열/0으로 두고, 화면이 "—"로 판단한다.
 *
 * 2026-12-25-v12: /cc 메뉴가 읽지 않던 운영시트 탭 세 개(Briefing·Automations·
 * Decisions)와 Content의 Threads 실적을 summary에 추가했다(automations·decisions·
 * briefing·deadlines·threads). 새 블록은 탭이 없거나 비어도 예외 없이 빈 값으로
 * 돌려주고, 탭 읽기 실패는 각각 try/catch로 막아 기존 요약 필드가 깨지지 않는다.
 *
 * 2026-12-27-v13: summary_가 이미 읽고 있는 Orders 탭 같은 루프에서 최근 6개월
 * 월별 손익 monthly: [{ month, orders, sales, margin }]을 함께 집계해 돌려준다
 * (KST YYYY-MM, 최신 월 먼저). 주문일이 비었거나 형식이 맞지 않는 행은 월별
 * 집계에서만 빼고, 기존 today·month·soldOut·recentOrders 등 필드는 그대로다.
 * 새 탭·새 DB 없이 끝난다.
 */

const API_VERSION = '2026-12-27-v13';
const PROPS = PropertiesService.getScriptProperties();
const CONFIG = {
  spreadsheetId: PROPS.getProperty('KORUAL_SPREADSHEET_ID'),
  secret: PROPS.getProperty('KORUAL_GAS_SECRET')
};

/* 시크릿 비교는 길이·문자 차이를 매칭 카운트에 모아 끝까지 돌린다. */
function sameSecret_(given, expected) {
  const left = String(given || '');
  const right = String(expected || '');
  let diff = left.length ^ right.length;
  const max = Math.max(left.length, right.length);
  for (let i = 0; i < max; i += 1) {
    diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function json_(data, status) {
  return ContentService.createTextOutput(JSON.stringify(Object.assign({ status: status || 200 }, data)))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return json_({ ok: true, service: 'KORUAL Automation API', version: API_VERSION, timestamp: new Date().toISOString() });
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (parseErr) {
    return json_({ ok: false, error: 'invalid_json' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json_({ ok: false, error: 'invalid_body' }, 400);
  }
  try {
    if (!CONFIG.secret || !sameSecret_(body.secret, CONFIG.secret)) return json_({ ok: false, error: 'unauthorized' }, 401);
    const action = typeof body.action === 'string' ? body.action : '';
    const actions = {
      ping: function () { return { ok: true, message: 'KORUAL API online', version: API_VERSION }; },
      summary: summary_,
      syncProducts: function () { return syncSheet_('Products'); },
      syncOrders: function () { return syncSheet_('Orders'); },
      syncShipping: shipping_,
      dailyReport: dailyReport_,
      listMacros: listMacros_,
      runMacro: function () { return runMacro_(body.payload || {}); },
      listRecords: function () { return crudList_(body.payload); },
      createRecord: function () { return crudCreate_(body.payload); },
      updateRecord: function () { return crudUpdate_(body.payload); },
      deleteRecord: function () { return crudDelete_(body.payload); }
    };
    /* Object.prototype의 toString·constructor 같은 키가 action으로 들어와
       함수가 실행되지 않도록 own-property만 허용한다. */
    if (!Object.prototype.hasOwnProperty.call(actions, action)) {
      return json_({ ok: false, error: 'unsupported_action' }, 400);
    }
    if (body.payload !== undefined && body.payload !== null && (typeof body.payload !== 'object' || Array.isArray(body.payload))) {
      return json_({ ok: false, error: 'invalid_payload' }, 400);
    }
    return json_(actions[action]());
  } catch (err) {
    const message = String((err && err.message) || err);
    const known = {
      unsupported_entity: 400,
      missing_id: 400,
      delete_column_missing: 400,
      unknown_macro: 400,
      invalid_note: 400,
      daily_sheet_missing: 500,
      daily_headers_missing: 500,
      duplicate_id: 409,
      record_not_found: 404,
      spreadsheet_not_configured: 500
    };
    return json_({ ok: false, error: message }, known[message] || 500);
  }
}

function book_() {
  if (!CONFIG.spreadsheetId) throw new Error('spreadsheet_not_configured');
  return SpreadsheetApp.openById(CONFIG.spreadsheetId);
}

function sheetCount_(name) {
  const sh = book_().getSheetByName(name);
  return sh ? Math.max(0, sh.getLastRow() - 1) : 0;
}

function summary_() {
  const today = kstDate_(new Date());
  const month = today.slice(0, 7);

  const orders = readTab_('Orders');
  let todayOrders = 0;
  let todaySales = 0;
  let todayMargin = 0;
  let monthSales = 0;
  const monthlyBuckets = Object.create(null);
  const recent = [];
  orders.rows.forEach(function (row) {
    const id = String(pick_(orders.headers, row, '주문번호') || pick_(orders.headers, row, '주문ID') || '').trim();
    if (!id || /^TEST-/i.test(id)) return;
    const date = kstDate_(pick_(orders.headers, row, '주문일'));
    const amount = number_(pick_(orders.headers, row, '결제금액'));
    const margin = number_(pick_(orders.headers, row, '공헌이익'));
    recent.push({
      '주문일': date,
      '채널': String(pick_(orders.headers, row, '채널') || ''),
      '주문번호': id,
      'SKU': String(pick_(orders.headers, row, 'SKU') || ''),
      '수량': number_(pick_(orders.headers, row, '수량')),
      '결제금액': amount,
      '배송상태': String(pick_(orders.headers, row, '배송상태') || '')
    });
    if (date === today) {
      todayOrders += 1;
      todaySales += amount;
      todayMargin += margin;
    }
    if (date.slice(0, 7) === month) monthSales += amount;
    /* v13: 같은 루프에서 월별 손익을 모은다. 날짜가 비었거나 월(YYYY-MM)이 되지
       않는 행은 월별 집계에서만 건너뛴다(위 recent·today 동작은 그대로). */
    const monthKey = date.slice(0, 7);
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
      const bucket = monthlyBuckets[monthKey]
        || (monthlyBuckets[monthKey] = { month: monthKey, orders: 0, sales: 0, margin: 0 });
      bucket.orders += 1;
      bucket.sales += amount;
      bucket.margin += margin;
    }
  });
  /* 최신 월 먼저, 최대 6개월. 주문이 한 건도 없으면 빈 배열이다. */
  const monthly = Object.keys(monthlyBuckets)
    .sort()
    .reverse()
    .slice(0, 6)
    .map(function (key) {
      const bucket = monthlyBuckets[key];
      return { month: bucket.month, orders: bucket.orders, sales: bucket.sales, margin: bucket.margin };
    });

  const inventory = readTab_('Inventory');
  const soldOut = [];
  inventory.rows.forEach(function (row) {
    const status = String(pick_(inventory.headers, row, '상태') || '').trim();
    const sku = String(pick_(inventory.headers, row, 'SKU') || '').trim();
    if (!sku || (status !== '품절' && status !== '부족')) return;
    soldOut.push({
      'SKU': sku,
      '상품명': String(pick_(inventory.headers, row, '상품명') || ''),
      '재고': number_(pick_(inventory.headers, row, '재고')),
      '상태': status
    });
  });

  const uploads = [];
  /* v12: Content는 표시값으로 읽어 업로드 목록과 Threads 집계에 같이 쓴다. */
  const contentTab = readDisplayTab_('Content');
  if (contentTab.rows.length) {
    contentTab.rows.forEach(function (row) {
      const date = String(pick_(contentTab.headers, row, '날짜') || '').slice(0, 10);
      const name = String(pick_(contentTab.headers, row, '상품명') || '').trim();
      if (!date && !name) return;
      uploads.push({
        '날짜': date,
        '카테고리': String(pick_(contentTab.headers, row, '카테고리') || pick_(contentTab.headers, row, '채널') || ''),
        '상품명': name,
        '상태': String(pick_(contentTab.headers, row, '상태') || '')
      });
    });
  } else {
    const products = readTab_('Products');
    products.rows.forEach(function (row) {
      const sku = String(pick_(products.headers, row, 'SKU') || '').trim();
      if (!sku) return;
      uploads.push({
        '날짜': kstDate_(pick_(products.headers, row, '수정일')),
        '카테고리': String(pick_(products.headers, row, '카테고리') || pick_(products.headers, row, '채널') || ''),
        '상품명': String(pick_(products.headers, row, '상품명') || ''),
        '상태': String(pick_(products.headers, row, '상태') || '')
      });
    });
  }

  /* 2026-12-25-v12 — Briefing·Automations·Decisions·Content(Threads) 연결.
     새 블록은 각각 try/catch로 따로 감싸, 한 탭을 못 읽어도 기존 요약은 그대로 돌아간다.
     탭이 없거나 비어 있으면 빈 값(0/[]/빈 문자열, inactive는 null)이고 화면이 그 사실을
     '—'·안내로 보여 준다. 없는 마감을 만들어내지 않는다(deadlines는 빈 배열). */
  const extras = {
    automations: emptyAutomationsSummary_(),
    decisions: emptyDecisionsSummary_(),
    briefing: emptyBriefingSummary_(),
    deadlines: [],
    threads: emptyThreadsSummary_()
  };
  try { extras.automations = automationsSummary_(); } catch (err) { /* 기존 요약 유지 */ }
  try { extras.decisions = decisionsSummary_(); } catch (err) { /* 기존 요약 유지 */ }
  try {
    const brief = briefingSummary_();
    extras.briefing = brief.briefing;
    extras.deadlines = brief.deadlines;
  } catch (err) { /* 기존 요약 유지 */ }
  try { extras.threads = threadsSummary_(contentTab); } catch (err) { /* 기존 요약 유지 */ }

  return {
    ok: true,
    today: { orders: todayOrders, sales: todaySales, margin: todayMargin },
    month: { sales: monthSales },
    monthly: monthly,
    soldOut: { count: soldOut.length, items: soldOut.slice(0, 5) },
    recentOrders: recent.slice(-10).reverse(),
    recentContent: uploads.reverse().slice(0, 5),
    counts: { orders: recent.length },
    checkedAt: new Date().toISOString(),
    automations: extras.automations,
    decisions: extras.decisions,
    briefing: extras.briefing,
    deadlines: extras.deadlines,
    threads: extras.threads
  };
}

/* ===== v12 확장 블록 (Briefing·Automations·Decisions·Content Threads) ===== */

function emptyAutomationsSummary_() {
  return { active: 0, scheduled: 0, inactive: null, total: 0, items: [] };
}

function emptyDecisionsSummary_() {
  return { count: 0, items: [] };
}

function emptyBriefingSummary_() {
  return { generatedAt: '', baseDate: '', kpi: [] };
}

function emptyThreadsSummary_() {
  return { posts: 0, measured: 0, views: 0, likes: 0, comments: 0, reposts: 0, avgViews: 0, recent: [] };
}

/* 머리글과 값을 표시 형식 그대로 읽는다. Briefing은 표가 아닌 보고서형 레이아웃이라
 * 첫 행을 머리글로 쓰지 않고, Briefing·Automations·Decisions와 Content의 Threads 집계는
 * 이 표시값 기준으로 읽는다. 탭이 없으면 빈 배열. */
function readGrid_(name) {
  const sheet = book_().getSheetByName(name);
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return [];
  return sheet.getRange(1, 1, lastRow, lastCol).getDisplayValues().map(function (row) {
    return row.map(function (cell) { return String(cell === undefined || cell === null ? '' : cell).trim(); });
  });
}

function readDisplayTab_(name) {
  const grid = readGrid_(name);
  if (!grid.length) return { headers: [], rows: [] };
  return {
    headers: grid[0],
    rows: grid.slice(1).filter(function (row) {
      return row.some(function (cell) { return cell !== ''; });
    })
  };
}

/* Automations 탭: 상태가 '가동'인 행을 활성으로, '예약'(1회 예약 포함)을 따로 센다.
 * 일시정지·종료 개수는 시트가 마지막에 남기는 안내 행("일시정지·종료된 예약 작업 N개…")에서
 * 읽고, 그 행이 없으면 null(모름)로 둔다. 목록은 상위 20개. */
function automationsSummary_() {
  const out = emptyAutomationsSummary_();
  const tab = readDisplayTab_('Automations');
  if (!tab.headers.length) return out;
  tab.rows.forEach(function (row) {
    const name = String(pick_(tab.headers, row, '자동화') || '').trim();
    const state = String(pick_(tab.headers, row, '상태') || '').trim();
    if (!name) {
      const note = String(pick_(tab.headers, row, '하는 일') || '');
      const m = note.match(/일시정지·종료된\s*예약\s*작업\s*(\d+)\s*개/);
      if (m) out.inactive = number_(m[1]);
      return;
    }
    out.total += 1;
    if (state === '가동') out.active += 1;
    else if (state === '예약') out.scheduled += 1;
    if (out.items.length < 20) {
      out.items.push({
        name: name,
        schedule: String(pick_(tab.headers, row, '주기') || '').trim(),
        next: String(pick_(tab.headers, row, '다음 실행') || '').trim(),
        last: String(pick_(tab.headers, row, '마지막 실행') || '').trim(),
        state: state
      });
    }
  });
  return out;
}

/* Decisions 탭: 항목이 있는 행만 센다. 상위 6건은 시트 순서(등록일 오래된 순) 그대로. */
function decisionsSummary_() {
  const out = emptyDecisionsSummary_();
  const tab = readDisplayTab_('Decisions');
  if (!tab.headers.length) return out;
  tab.rows.forEach(function (row) {
    const item = String(pick_(tab.headers, row, '항목') || '').trim();
    if (!item) return;
    out.count += 1;
    if (out.items.length < 6) {
      out.items.push({
        date: kstDate_(pick_(tab.headers, row, '등록일')),
        item: item,
        waiting: String(pick_(tab.headers, row, '기다리는 것') || '').trim(),
        age: String(pick_(tab.headers, row, '묵은 일') || '').trim()
      });
    }
  });
  return out;
}

/* Briefing 탭: 1행 제목, 2행 "생성 시각 | 값 | 기준일 | 값", 이후 "1. 오늘 핵심 KPI" 같은
 * 섹션과 표. 핵심 KPI 행을 {label, value, note}로 뽑고, 마감으로 볼 수 있는 행만
 * deadlines로 돌려준다. 마감 판정은 (a) 텍스트에 D-숫자나 '마감', 또는 (b) 제목에 '마감'이
 * 있는 섹션 안에서 날짜가 있는 행이다. 결정 대기 표의 등록일·묵은 일(D+15)처럼 날짜만
 * 있는 행은 마감으로 만들지 않는다. 마감 행이 없으면 빈 배열. */
function briefingSummary_() {
  const out = { briefing: emptyBriefingSummary_(), deadlines: [] };
  const grid = readGrid_('Briefing');
  if (!grid.length) return out;

  grid.forEach(function (row) {
    for (let i = 0; i < row.length - 1; i += 1) {
      if (row[i] === '생성 시각' && !out.briefing.generatedAt) out.briefing.generatedAt = row[i + 1];
      if (row[i] === '기준일' && !out.briefing.baseDate) out.briefing.baseDate = row[i + 1];
    }
  });

  let section = '';
  let inKpi = false;
  let kpiHeaderSeen = false;
  grid.forEach(function (row) {
    const joined = row.join(' ').trim();
    if (!joined) {
      inKpi = false;
      return;
    }
    const first = row[0] || '';
    const heading = first.match(/^(\d+)[.)]\s*(.+)$/);
    if (heading) {
      section = heading[2].trim();
      inKpi = /핵심\s*KPI/i.test(section);
      kpiHeaderSeen = false;
      return;
    }
    if (inKpi) {
      /* 섹션 첫 행은 '항목 | 값 | 비고' 머리글이다. */
      if (!kpiHeaderSeen) {
        kpiHeaderSeen = true;
        return;
      }
      out.briefing.kpi.push({
        label: first,
        value: row[1] || '',
        note: row[2] || ''
      });
      return;
    }
    const dday = joined.match(/D\s*-\s*\d+/);
    const dateText = joined.match(/\d{4}[.\/-]\s*\d{1,2}[.\/-]\s*\d{1,2}|\d{1,2}\s*\/\s*\d{1,2}/);
    /* 표 머리글("항목 | 마감 | 메모"처럼 '마감'이 열 이름인 행)은 마감 항목이 아니다. */
    const headerLike = first === '항목' || first === '구분' || first === '날짜' || first === '라벨' || first === '이름'
      || (first === '' && !dday && !dateText);
    if (headerLike) return;
    const dueSection = /마감|데드라인|deadline/i.test(section);
    if (!dday && !/마감/.test(joined) && !(dueSection && dateText)) return;
    const deadline = deadlineRow_(row, dday, dateText);
    if (deadline) out.deadlines.push(deadline);
  });

  return out;
}

function deadlineRow_(row, ddayMatch, dateMatch) {
  const cells = row.filter(function (cell) { return String(cell || '').trim() !== ''; });
  if (!cells.length) return null;
  const dueToken = ddayMatch ? ddayMatch[0].replace(/\s+/g, '')
    : (dateMatch ? dateMatch[0].replace(/\s+/g, '') : '');
  const isPureDate = function (cell) {
    return /^\d{4}[.\/-]\s*\d{1,2}[.\/-]\s*\d{1,2}$|^\d{1,2}\s*\/\s*\d{1,2}$/.test(cell);
  };
  const dueCell = cells.find(function (cell) {
    return ddayMatch ? /D\s*-\s*\d+/.test(cell) : isPureDate(cell);
  }) || '';
  const dueCellTextOnly = dueCell.replace(/D\s*-\s*\d+|\d{4}[.\/-]\s*\d{1,2}[.\/-]\s*\d{1,2}|\d{1,2}\s*\/\s*\d{1,2}/g, '')
    .replace(/[\s()·\-]/g, '') === '';
  const labelCell = cells.find(function (cell) { return cell !== dueCell && !isPureDate(cell); })
    || (dueCell && !dueCellTextOnly ? dueCell : '')
    || cells.find(function (cell) { return cell !== dueCell; })
    || cells[0];
  const rest = cells.filter(function (cell) { return cell !== labelCell && cell !== dueCell; });
  return {
    label: labelCell.slice(0, 160),
    due: dueToken,
    note: rest.join(' · ').slice(0, 200)
  };
}

/* Content 탭에서 채널이 Threads인 행만 모아 게시 수·조회수 합·반응 합·평균 조회·
 * 최근 3건을 돌려준다. 숫자 칸은 number_로 안전 변환하고, 조회수 칸이 빈 행은
 * 게시 수에는 넣되 평균 조회의 모수(measured)에서는 뺀다. */
function threadsSummary_(contentTab) {
  const out = emptyThreadsSummary_();
  const tab = contentTab || readDisplayTab_('Content');
  if (!tab.headers.length || !tab.rows.length) return out;
  const items = [];
  tab.rows.forEach(function (row) {
    const channel = String(pick_(tab.headers, row, '채널') || '').trim().toLowerCase();
    if (channel !== 'threads') return;
    out.posts += 1;
    const rawViews = String(pick_(tab.headers, row, '조회수') === undefined || pick_(tab.headers, row, '조회수') === null ? '' : pick_(tab.headers, row, '조회수')).trim();
    const views = number_(pick_(tab.headers, row, '조회수'));
    const likes = number_(pick_(tab.headers, row, '좋아요'));
    const comments = number_(pick_(tab.headers, row, '댓글'));
    const reposts = number_(pick_(tab.headers, row, '리포스트'));
    if (rawViews !== '') out.measured += 1;
    out.views += views;
    out.likes += likes;
    out.comments += comments;
    out.reposts += reposts;
    items.push({
      date: String(pick_(tab.headers, row, '날짜') || '').trim(),
      category: String(pick_(tab.headers, row, '카테고리') || '').trim(),
      title: String(pick_(tab.headers, row, '상품명') || '').trim(),
      url: String(pick_(tab.headers, row, '게시URL') || '').trim(),
      views: views,
      likes: likes,
      comments: comments,
      reposts: reposts
    });
  });
  out.avgViews = out.measured ? Math.round(out.views / out.measured) : 0;
  out.recent = items.slice(-3).reverse();
  return out;
}

/* 한 탭의 머리글과 데이터 값을 그대로 읽는다(수식은 계산된 값). */
function readTab_(name) {
  const sheet = book_().getSheetByName(name);
  if (!sheet) return { headers: [], rows: [] };
  const width = Math.max(sheet.getLastColumn(), 1);
  return {
    headers: sheet.getRange(1, 1, 1, width).getDisplayValues()[0].map(String),
    rows: sheet.getLastRow() < 2 ? [] : sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getValues()
  };
}

function pick_(headers, row, name) {
  const index = headers.indexOf(name);
  return index < 0 ? '' : row[index];
}

/* 시트의 날짜 셀은 Date이거나 문자열이다. 표시 형식에 기대지 않고 KST 기준
 * yyyy-MM-dd로 맞춘다. */
function kstDate_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    const kst = new Date(value.getTime() + 9 * 3600 * 1000);
    const pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return kst.getUTCFullYear() + '-' + pad(kst.getUTCMonth() + 1) + '-' + pad(kst.getUTCDate());
  }
  const raw = String(value === undefined || value === null ? '' : value).trim();
  /* '2026. 12. 18', '2026/12/18', '2026-12-18T...' 같은 표기를 모두 yyyy-MM-dd로 맞춘다. */
  const m = raw.match(/^(\d{4})[.\/-]\s*(\d{1,2})[.\/-]\s*(\d{1,2})/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  return raw.slice(0, 10).replace(/[./]/g, '-');
}

function number_(value) {
  const n = Number(String(value === undefined || value === null ? '' : value).replace(/[^0-9.-]/g, ''));
  return isFinite(n) ? n : 0;
}

function syncSheet_(name) {
  const sh = book_().getSheetByName(name);
  if (!sh) throw new Error(name + ' sheet not found');
  const rows = Math.max(0, sh.getLastRow() - 1);
  log_('sync' + name, 'success', rows + ' rows checked');
  return { ok: true, action: 'sync' + name, rows: rows, checkedAt: new Date().toISOString() };
}

function shipping_() {
  const sh = book_().getSheetByName('Orders');
  if (!sh || sh.getLastRow() < 2) return { ok: true, delayed: 0, rows: 0 };
  const values = sh.getDataRange().getDisplayValues();
  const headers = values.shift().map(function (v) { return String(v).trim().toLowerCase(); });
  const idx = headers.findIndex(function (h) { return /status|상태|배송/.test(h); });
  const idIdx = headers.findIndex(function (h) { return /주문번호|주문id|order\s*id/i.test(h); });
  const rows = values.filter(function (r) {
    if (!r.some(function (cell) { return String(cell || '').trim(); })) return false;
    const id = idIdx < 0 ? '' : String(r[idIdx] || '').trim();
    return !/^TEST-/i.test(id);
  });
  const statusOf = function (r) { return idx < 0 ? '' : String(r[idx] || '').trim(); };
  const valid = rows.filter(function (r) { return !/취소|cancel/i.test(statusOf(r)); });
  const delayed = valid.filter(function (r) { return /지연|delay/i.test(statusOf(r)); }).length;
  log_('syncShipping', 'success', delayed + ' delayed orders');
  return { ok: true, delayed: delayed, rows: valid.length, checkedAt: new Date().toISOString() };
}

function dailyReport_() {
  const report = summary_();
  const dashboard = book_().getSheetByName('Dashboard');
  if (dashboard) dashboard.getRange('A1').setNote('Last automated report: ' + new Date().toISOString());
  log_('dailyReport', 'success', JSON.stringify({ today: report.today, month: report.month }));
  report.action = 'dailyReport';
  return report;
}

function log_(action, status, detail) {
  const ss = book_();
  let sh = ss.getSheetByName('Automation Log');
  if (!sh) {
    sh = ss.insertSheet('Automation Log');
    sh.appendRow(['Timestamp', 'Action', 'Status', 'Detail']);
    sh.setFrozenRows(1);
  }
  sh.appendRow([new Date(), action, status, detail]);
}
