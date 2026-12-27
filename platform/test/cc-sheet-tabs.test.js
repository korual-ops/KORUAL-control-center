/* 운영시트 탭 3개(Briefing · Automations · Decisions)와 Content(Threads)를
 * /cc 요약(/automation/summary)에 연결한 변경(2026-12-25-v12)의 검증.
 *
 * 1) platform/apps-script/Code.gs를 VM에서 실제로 실행해 새 요약 추출 로직을 검증한다
 *    (apps-script-crud.test.js와 같은 방식의 인메모리 시트).
 * 2) platform/public/cc/summary-model.js의 순수 변환 함수를 직접 검증한다.
 * 3) dashboard.html · app.js · menu-model.js · code.gs.txt 배선을 고정한다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import {
  DEPLOY_NOTE,
  DASH,
  deadlinesView,
  threadsView,
  automationsView,
  briefingSheetView,
  decisionsView
} from '../public/cc/summary-model.js';
import { CATEGORIES } from '../public/cc/menu-model.js';

const SECRET = 'test-secret';
const CC = new URL('../public/cc/', import.meta.url);
const read = (name) => readFile(new URL(name, CC), 'utf8');

function toCell(value) {
  return { v: value === undefined || value === null ? '' : value };
}

function createSheet(name, headers, rows) {
  const grid = [headers.map(toCell)];
  (rows || []).forEach(function (row) {
    grid.push(headers.map(function (_header, index) { return toCell(row[index]); }));
  });
  // Trailing empty cells (a short row) are normalized to '' above.
  function slice(startRow, startCol, numRows, numCols) {
    const out = [];
    for (let r = 0; r < numRows; r += 1) {
      const line = [];
      for (let c = 0; c < numCols; c += 1) {
        const row = grid[startRow - 1 + r] || [];
        line.push(row[startCol - 1 + c] || { v: '' });
      }
      out.push(line);
    }
    return out;
  }
  return {
    name,
    getLastRow() {
      let last = 0;
      grid.forEach(function (row, index) {
        if (row.some(function (cell) { return cell && String(cell.v) !== ''; })) last = index + 1;
      });
      return last;
    },
    getLastColumn() { return headers.length; },
    getRange(startRow, startCol, numRows, numCols) {
      const rows = numRows === undefined ? 1 : numRows;
      const cols = numCols === undefined ? 1 : numCols;
      return {
        getDisplayValues() {
          return slice(startRow, startCol, rows, cols).map(function (line) {
            return line.map(function (cell) { return cell.v === null || cell.v === undefined ? '' : String(cell.v); });
          });
        },
        getValues() {
          return slice(startRow, startCol, rows, cols).map(function (line) {
            return line.map(function (cell) { return cell.v; });
          });
        }
      };
    }
  };
}

function createGrid(name, grid) {
  // Briefing처럼 머리글 없이 표시값만 있는 탭. rows는 2차원 배열을 그대로 쓴다.
  const width = Math.max.apply(null, grid.map(function (row) { return row.length; }));
  const padded = grid.map(function (row) {
    const out = row.slice();
    while (out.length < width) out.push('');
    return out;
  });
  const headers = padded[0];
  return createSheet(name, headers, padded.slice(1));
}

async function createRuntime(options) {
  const sheets = (options && options.sheets) || options || {};
  const sheetList = Object.keys(sheets).map(function (name) { return sheets[name]; });
  const context = vm.createContext({
    console: { log() {}, error() {} },
    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty(key) {
            if (key === 'KORUAL_SPREADSHEET_ID') return 'sheet-id';
            if (key === 'KORUAL_GAS_SECRET') return SECRET;
            return null;
          }
        };
      }
    },
    SpreadsheetApp: {
      openById() {
        return {
          getSheetByName(name) {
            return sheetList.find(function (sheet) { return sheet.name === name; }) || null;
          }
        };
      }
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput(text) {
        return {
          text,
          setMimeType() { return this; },
          getContent() { return this.text; }
        };
      }
    },
    Utilities: { getUuid() { return 'test-uuid'; } }
  });
  for (const file of ['Code.gs', 'CRUD.gs', 'Macros.gs']) {
    const source = await readFile(new URL('../apps-script/' + file, import.meta.url), 'utf8');
    vm.runInContext(source, context, { filename: file });
  }
  function call(action, payload) {
    const response = context.doPost({
      postData: { contents: JSON.stringify({ secret: SECRET, action, payload: payload || {} }) }
    });
    return JSON.parse(response.getContent());
  }
  return { context, call };
}

const AUTOMATIONS_HEADERS = ['자동화', '주기', '하는 일', '쓰는 곳', '상태', '다음 실행', '마지막 실행'];
const DECISIONS_HEADERS = ['등록일', '항목', '금액·규모', '기다리는 것', '준비된 것', '묵은 일'];
const CONTENT_HEADERS = [
  '날짜', '채널', '카테고리', '상품명', '가격(원)', '단축URL', '상태', '게시URL', '비고',
  '좋아요', '댓글', '리포스트', '조회수', '프로필방문', '수집시각'
];

function ordersFixture() {
  const kst = new Date(Date.now() + 9 * 3600 * 1000);
  const today = kst.toISOString().slice(0, 10);
  return createSheet('Orders', ['주문일', '채널', '주문번호', 'SKU', '수량', '결제금액', '공헌이익'], [
    [today, 'Cafe24', '20261225-0001', 'P000000N', '1', '42000', '30000'],
    [today, 'Cafe24', 'TEST-1', 'P000000N', '1', '99999', '99999']
  ]);
}

function contentFixture() {
  return createSheet('Content', CONTENT_HEADERS, [
    ['2026-12-12 18:15', 'Threads', '액체세제', '액츠 퍼펙트', '13280', '', '게시완료', '', ''],
    ['2026-12-23 9:06', 'Threads', '자사-축 D', '숙소 타월 팁', '', '', '게시완료', 'https://threads.example/p1', '비고', '0', '1', '0', '25', '0', '2026-12-24 21:07'],
    ['2026-12-23 13:07', 'Threads', '파트너스', '정가 99,000원 상품', '68000', '', '게시완료', 'https://threads.example/p2', '비고', '1,000', '2', '1', '1,234', '0', '2026-12-24 21:08'],
    ['2026-12-23 14:00', 'Instagram', '자사', '인스타 글', '', '', '게시완료', '', ''],
    ['2026-12-24 13:10', 'threads', '파트너스', '스팀청소기', '65450', '', '게시완료', 'https://threads.example/p3', '비고', '3', '2', '1', '100', '0', '2026-12-24 21:07'],
    ['2026-12-24 21:40', 'Threads', '파트너스', '곰솥냄비', '41470', '', '게시완료', 'https://threads.example/p4', '비고', '4', '5', '2', '300', '0', '2026-12-24 21:07']
  ]);
}

const BRIEFING_NO_DEADLINES = [
  ['KORUAL 데일리 브리핑', '', '', ''],
  ['생성 시각', '2026-12-25 3:14:08', '기준일', '2026-12-25'],
  [],
  ['1. 오늘 핵심 KPI', '', '', ''],
  ['항목', '값', '비고', ''],
  ['주문', '0건', '', ''],
  ['매출', '0원', '이번 달 0원', ''],
  ['공헌이익', '0원', '', ''],
  ['품절 SKU', '3개', 'P000000N, P000000N-2, P000000N-4', ''],
  ['미회신 견적', '0건', '전체 0건', ''],
  ['결정 대기', '11건', '', ''],
  [],
  ['2. 오늘의 결정 대기 (상위 6건)', '', '', ''],
  ['등록일', '항목', '기다리는 것', '묵은 일'],
  ['2026-12-10', '영종도 B2B 호텔 10곳 제안서·메일 발송', '외부 발송 승인', 'D+15'],
  ['2026-12-15', '키스템프 포지션제안 회신', '12/19 18:00 전 관심 여부', 'D+10'],
  [],
  ['3. 재고 현황', '', '', ''],
  ['SKU', '상품명', '재고', '상태'],
  ['P000000N', 'KORUAL BATH TOWEL 1장', '0', '품절'],
  [],
  ['4. 최근 콘텐츠 (최신 5건)', '', '', ''],
  ['날짜', '채널', '카테고리', '상품명'],
  ['2026-12-24 18:08', 'Threads', '자사', '이사와 입주청소, 같은 날 잡는 순서'],
  [],
  ['6. 자동화 현황', '', '', ''],
  ['가동 자동화', '21개', '', ''],
  ['다음 실행', '🗃️-빅데이터-자동-수집 · 2026-12-24 18:14', '', ''],
  [],
  ['7. 변경 감지', '', '', ''],
  ['변동 없음', '', '', '']
];

test('summary adds automations, decisions, briefing, deadlines and threads from the sheet tabs', async () => {
  const automations = createSheet('Automations', AUTOMATIONS_HEADERS, [
    ['📊 코루알 통합 사업 운영 점검', '2시간 간격', '점검', 'Quotes · Orders', '가동', '12-25 1:56', '12-24 23:56'],
    ['🔔 주문·견적 알림', '5분 간격', '알림', 'Orders', '가동', '12-25 2:00', '12-25 1:55'],
    ['📊 쓰레드 파트너스 7일 실적 점검', '12-25 22:40 1회', '점검', '—', '예약', '12-25 22:42', '—'],
    ['', '', '일시정지·종료된 예약 작업 14개는 표시하지 않음', '', '', '', '']
  ]);
  const decisions = createSheet('Decisions', DECISIONS_HEADERS, [
    ['2026-12-10', '영종도 B2B 호텔 10곳 제안서·메일 발송', '4곳 이메일 즉시', '외부 발송 승인', '제안서 PDF', 'D+15'],
    ['2026-12-13', '텔레그램 봇 토큰 교체', '보안', '@BotFather /revoke 실행', '기록', 'D+12'],
    ['2026-12-15', '견적 엔진 데모 시드 B안', 'DB 8행', '승인 버튼', '계획서', 'D+10'],
    ['2026-12-15', '송월샵 50세트 단가·입금', '305,000원', '메일 회신', '상태 문서', 'D+10'],
    ['2026-12-15', '우븐 라벨 A/B/C 선택', '—', '대표 선택', '비교표', 'D+10'],
    ['2026-12-15', '포장재 발주 + 4장 세트 케이스', '156,380원', '발주 승인', '비교 문서', 'D+10'],
    ['2026-12-16', 'Cafe24 PRO 무료 프로모션 안내', '수수료 2%', '조건 확인', '카드 12/16', 'D+9'],
    ['', '', '', '', '', '']
  ]);
  const briefing = createGrid('Briefing', BRIEFING_NO_DEADLINES);
  const inventory = createSheet('Inventory', ['SKU', '상품명', '재고', '상태'], [
    ['P000000N', 'KORUAL BATH TOWEL 1장', '0', '품절']
  ]);
  const runtime = await createRuntime({
    sheets: {
      Orders: ordersFixture(),
      Inventory: inventory,
      Content: contentFixture(),
      Automations: automations,
      Decisions: decisions,
      Briefing: briefing
    }
  });

  const result = runtime.call('summary', {});
  assert.equal(result.ok, true);
  // 기존 필드는 그대로다.
  assert.equal(result.today.orders, 1);
  assert.equal(result.today.sales, 42000);
  assert.equal(result.soldOut.count, 1);
  assert.equal(result.recentOrders.length, 1);
  assert.equal(result.recentContent.length, 5);
  assert.equal(result.recentContent[0]['상품명'], '곰솥냄비');

  // Automations — 상태 '가동'만 활성, '예약'은 따로, 비활성은 안내 행에서.
  assert.equal(result.automations.active, 2);
  assert.equal(result.automations.scheduled, 1);
  assert.equal(result.automations.inactive, 14);
  assert.equal(result.automations.total, 3);
  assert.deepEqual(result.automations.items[0], {
    name: '📊 코루알 통합 사업 운영 점검',
    schedule: '2시간 간격',
    next: '12-25 1:56',
    last: '12-24 23:56',
    state: '가동'
  });
  assert.equal(result.automations.items[2].state, '예약');
  assert.equal(result.automations.items.some((it) => it.name === ''), false, '안내 행은 목록에 넣지 않는다');

  // Decisions — 항목이 있는 행만 세고 상위 6건.
  assert.equal(result.decisions.count, 7);
  assert.equal(result.decisions.items.length, 6);
  assert.deepEqual(result.decisions.items[0], {
    date: '2026-12-10',
    item: '영종도 B2B 호텔 10곳 제안서·메일 발송',
    waiting: '외부 발송 승인',
    age: 'D+15'
  });

  // Briefing — 생성 시각·기준일과 핵심 KPI 표. 마감 행은 없으므로 빈 배열.
  assert.equal(result.briefing.generatedAt, '2026-12-25 3:14:08');
  assert.equal(result.briefing.baseDate, '2026-12-25');
  assert.deepEqual(result.briefing.kpi[0], { label: '주문', value: '0건', note: '' });
  assert.deepEqual(result.briefing.kpi[1], { label: '매출', value: '0원', note: '이번 달 0원' });
  assert.equal(result.briefing.kpi.length, 6);
  assert.equal(result.briefing.kpi.some((row) => row.label === '항목'), false, 'KPI 머리글 행은 빼고');
  assert.deepEqual(result.deadlines, [], '날짜·D+ 표기만 있는 결정 대기 행을 마감으로 만들지 않는다');

  // Threads — 채널 대소문자 무시, 다른 채널 제외, 숫자 안전 변환, 평균은 수집된 행 기준.
  assert.equal(result.threads.posts, 5);
  assert.equal(result.threads.measured, 4);
  assert.equal(result.threads.views, 25 + 1234 + 100 + 300);
  assert.equal(result.threads.likes, 0 + 1000 + 3 + 4);
  assert.equal(result.threads.comments, 1 + 2 + 2 + 5);
  assert.equal(result.threads.reposts, 0 + 1 + 1 + 2);
  assert.equal(result.threads.avgViews, Math.round((25 + 1234 + 100 + 300) / 4));
  assert.equal(result.threads.recent.length, 3);
  assert.equal(result.threads.recent[0].title, '곰솥냄비');
  assert.equal(result.threads.recent[1].title, '스팀청소기');
  assert.equal(result.threads.recent[2].title, '정가 99,000원 상품');
  assert.equal(result.threads.recent[0].url, 'https://threads.example/p4');
});

test('briefing deadlines are extracted only from D-day or 마감 rows and never invented', async () => {
  const grid = BRIEFING_NO_DEADLINES.slice(0, 22).concat([
    ['2. 마감 일정', '', '', ''],
    ['항목', '마감', '메모', ''],
    ['와디즈 오픈 예약', '2027-01-01 00:00', '12/31 이전 클릭 금지', ''],
    ['키스템프 회신', 'D-3', '12/19 18:00', ''],
    [],
    ['6. 기타', '', '', ''],
    ['에어코리아 재심 청구', 'D-7', '', ''],
    ['변동 없음', '', '', '']
  ]);
  const runtime = await createRuntime({ sheets: { Briefing: createGrid('Briefing', grid) } });
  const result = runtime.call('summary', {});
  assert.equal(result.ok, true);
  assert.equal(result.deadlines.length, 3);
  assert.equal(result.deadlines[0].label, '와디즈 오픈 예약');
  assert.equal(result.deadlines[0].due, '2027-01-01');
  assert.match(result.deadlines[0].note, /2027-01-01 00:00/);
  assert.equal(result.deadlines[1].label, '키스템프 회신');
  assert.equal(result.deadlines[1].due, 'D-3');
  assert.equal(result.deadlines[1].note, '12/19 18:00');
  assert.equal(result.deadlines[2].label, '에어코리아 재심 청구');
  assert.equal(result.deadlines[2].due, 'D-7');
  // 결정 대기 표의 등록일 날짜와 D+15는 여전히 마감이 아니다.
  assert.equal(result.deadlines.some((d) => /영종도/.test(d.label)), false);
});

test('summary returns empty extra blocks when the new tabs are absent and keeps existing fields', async () => {
  const runtime = await createRuntime({
    sheets: {
      Orders: ordersFixture(),
      Inventory: createSheet('Inventory', ['SKU', '상품명', '재고', '상태'], [])
    }
  });
  const result = runtime.call('summary', {});
  assert.equal(result.ok, true);
  assert.equal(result.today.orders, 1);
  assert.deepEqual(result.automations, { active: 0, scheduled: 0, inactive: null, total: 0, items: [] });
  assert.deepEqual(result.decisions, { count: 0, items: [] });
  assert.deepEqual(result.briefing, { generatedAt: '', baseDate: '', kpi: [] });
  assert.deepEqual(result.deadlines, []);
  assert.deepEqual(result.threads, {
    posts: 0, measured: 0, views: 0, likes: 0, comments: 0, reposts: 0, avgViews: 0, recent: []
  });
});

test('automations list is capped at 20 and inactive is null without the note row', async () => {
  const rows = [];
  for (let i = 1; i <= 22; i += 1) {
    rows.push(['자동화 ' + i, '매일 0' + (i % 10) + ':00', '일', '—', '가동', '12-25 ' + i + ':00', '12-24 ' + i + ':00']);
  }
  const runtime = await createRuntime({ sheets: { Automations: createSheet('Automations', AUTOMATIONS_HEADERS, rows) } });
  const result = runtime.call('summary', {});
  assert.equal(result.ok, true);
  assert.equal(result.automations.active, 22);
  assert.equal(result.automations.total, 22);
  assert.equal(result.automations.items.length, 20);
  assert.equal(result.automations.inactive, null, '안내 행이 없으면 비활성 수를 모른다(null)');
});

test('a failing new-tab read is isolated and does not break the existing summary', async () => {
  const brokenAutomations = {
    name: 'Automations',
    getLastRow() { return 3; },
    getLastColumn() { return 7; },
    getRange() { throw new Error('sheet_read_failed'); }
  };
  const decisions = createSheet('Decisions', DECISIONS_HEADERS, [
    ['2026-12-10', '영종도 B2B 호텔 10곳 제안서·메일 발송', '', '외부 발송 승인', '', 'D+15']
  ]);
  const runtime = await createRuntime({
    sheets: { Orders: ordersFixture(), Automations: brokenAutomations, Decisions: decisions }
  });
  const result = runtime.call('summary', {});
  assert.equal(result.ok, true);
  assert.equal(result.today.sales, 42000, '기존 요약 필드는 살아 있다');
  assert.deepEqual(result.automations, { active: 0, scheduled: 0, inactive: null, total: 0, items: [] });
  assert.equal(result.decisions.count, 1, '다른 새 블록은 정상으로 온다');
});

test('ping and doGet report the current API version', async () => {
  const runtime = await createRuntime({});
  assert.equal(runtime.call('ping', {}).version, '2026-12-27-v13');
  const get = JSON.parse(runtime.context.doGet().getContent());
  assert.equal(get.version, '2026-12-27-v13');
});

/* ── summary-model.js 순수 변환 ─────────────────────────────────────────── */

test('data-less or old-server payloads become unavailable views instead of zeros', () => {
  for (const body of [undefined, null, {}, { ok: true }]) {
    assert.deepEqual(deadlinesView(body), { available: false, items: [], message: DEPLOY_NOTE });
    assert.deepEqual(threadsView(body), { available: false, hasData: false, message: DEPLOY_NOTE, stats: null, recent: [] });
    assert.deepEqual(automationsView(body), { available: false, hasData: false, message: DEPLOY_NOTE, stats: null, items: [] });
    assert.deepEqual(briefingSheetView(body), { available: false, hasData: false, message: DEPLOY_NOTE, meta: '', kpi: [] });
    assert.deepEqual(decisionsView(body), { available: false, message: DEPLOY_NOTE, count: null, rows: [] });
  }
  assert.match(DEPLOY_NOTE, /Apps Script 새 버전 배포 후 표시됩니다/);
  assert.equal(DASH, '—');
});

test('deadlinesView keeps an empty array empty and maps rows safely', () => {
  const empty = deadlinesView({ deadlines: [] });
  assert.equal(empty.available, true);
  assert.deepEqual(empty.items, []);
  assert.match(empty.message, /없는 행이 없습니다|행이 없습니다/);

  const many = Array.from({ length: 12 }, (_, i) => ({ label: '마감 ' + i, due: 'D-' + i, note: '메모' }));
  const view = deadlinesView({ deadlines: [{ label: '', due: null }, ...many] });
  assert.equal(view.available, true);
  assert.equal(view.items.length, 10, '최대 10건');
  assert.equal(view.items[0].label, '(제목 없음)');
  assert.equal(view.items[0].due, '');
  assert.equal(view.items[1].label, '마감 0');
});

test('threadsView distinguishes no-data from zero and computes stats only when posts exist', () => {
  const noData = threadsView({ threads: { posts: 0, measured: 0, views: 0, likes: 0, comments: 0, reposts: 0, avgViews: 0, recent: [] } });
  assert.equal(noData.available, true);
  assert.equal(noData.hasData, false);
  assert.equal(noData.stats, null);
  assert.match(noData.message, /Threads 게시 행이 없습니다/);

  const view = threadsView({
    threads: {
      posts: 4, measured: 3, views: 1659, likes: 1007, comments: 10, reposts: 4, avgViews: 553,
      recent: [
        { date: 'd1', category: 'c1', title: 't1', views: 300, likes: 4, comments: 5, reposts: 2 },
        { date: 'd2', category: 'c2', title: 't2', views: 'bad', likes: -3, comments: null, reposts: 1 },
        { date: 'd3', category: 'c3', title: 't3', views: 25, likes: 0, comments: 1, reposts: 0 },
        { date: 'd4', category: 'c4', title: 't4', views: 1, likes: 0, comments: 0, reposts: 0 }
      ]
    }
  });
  assert.equal(view.available, true);
  assert.equal(view.hasData, true);
  assert.deepEqual(view.stats, { posts: 4, measured: 3, views: 1659, avgViews: 553, likes: 1007, comments: 10, reposts: 4 });
  assert.equal(view.recent.length, 3, '최근 3건만');
  assert.equal(view.recent[1].views, 0, '숫자가 아닌 값은 0');
  assert.equal(view.recent[1].likes, 0, '음수는 0');
  assert.equal(view.recent[1].comments, 0);

  const noAverage = threadsView({
    threads: { posts: 1, measured: 0, views: 0, likes: 0, comments: 0, reposts: 0, avgViews: 0, recent: [] }
  });
  assert.equal(noAverage.stats.avgViews, null, '조회수 수집 행이 없으면 평균은 —');
});

test('automationsView keeps inactive null when unknown and caps items at 20', () => {
  const items = Array.from({ length: 25 }, (_, i) => ({
    name: '자동화 ' + i, schedule: '매일', next: '12-25', last: '12-24', state: i < 20 ? '가동' : '예약'
  }));
  const view = automationsView({
    automations: { active: 20, scheduled: 5, inactive: 14, total: 25, items: [{ name: '', state: '가동' }, ...items] }
  });
  assert.equal(view.available, true);
  assert.equal(view.hasData, true);
  assert.deepEqual(view.stats, { active: 20, scheduled: 5, inactive: 14, total: 25 });
  assert.equal(view.items.length, 20, '최대 20개, 이름 없는 행은 제외');
  assert.equal(view.items[0].name, '자동화 0');
  assert.equal(view.items[0].state, '가동');

  const unknownInactive = automationsView({
    automations: { active: 1, scheduled: 0, inactive: null, total: 1, items: [{ name: 'A', state: '가동' }] }
  });
  assert.equal(unknownInactive.stats.inactive, null);

  const empty = automationsView({ automations: { active: 0, scheduled: 0, inactive: null, total: 0, items: [] } });
  assert.equal(empty.available, true);
  assert.equal(empty.hasData, false);
  assert.match(empty.message, /자동화 행이 없습니다/);
});

test('briefingSheetView and decisionsView map rows and show a dash for missing values', () => {
  const empty = briefingSheetView({ briefing: { generatedAt: '', baseDate: '', kpi: [] } });
  assert.equal(empty.available, true);
  assert.equal(empty.hasData, false);
  assert.equal(empty.meta, '기준일 — · 생성 —');
  assert.match(empty.message, /핵심 KPI 행이 없습니다/);

  const view = briefingSheetView({
    briefing: {
      generatedAt: '2026-12-25 3:14:08', baseDate: '2026-12-25',
      kpi: [{ label: '주문', value: '0건', note: '' }, { label: '매출', value: '', note: '이번 달 0원' }, { label: '' }]
    }
  });
  assert.equal(view.available, true);
  assert.equal(view.hasData, true);
  assert.equal(view.meta, '기준일 2026-12-25 · 생성 2026-12-25 3:14:08');
  assert.equal(view.kpi.length, 2, '라벨 없는 행은 제외');
  assert.equal(view.kpi[1].value, '—', '빈 값은 0이 아니라 —');

  const decisions = decisionsView({
    decisions: {
      count: 11,
      items: Array.from({ length: 8 }, (_, i) => ({ date: '2026-12-10', item: '항목 ' + i, waiting: '승인', age: 'D+' + i }))
    }
  });
  assert.equal(decisions.available, true);
  assert.equal(decisions.count, 11);
  assert.equal(decisions.rows.length, 6);
  assert.deepEqual(decisions.rows[0], { date: '2026-12-10', item: '항목 0', waiting: '승인', age: 'D+0' });

  const none = decisionsView({ decisions: { count: 0, items: [] } });
  assert.equal(none.available, true);
  assert.equal(none.count, 0);
  assert.deepEqual(none.rows, []);
  assert.match(none.message, /결정 대기 항목이 없습니다/);
});

test('summary-model.js stays pure', async () => {
  const model = await read('summary-model.js');
  for (const banned of ['document.', 'window.', 'fetch(', 'localStorage', 'sessionStorage']) {
    assert.equal(model.includes(banned), false, 'summary-model.js must stay pure: ' + banned);
  }
});

/* ── 메뉴 모델 · 화면 · 참고본 배선 ─────────────────────────────────────── */

test('the three menu items carry their 2026-12-26 live-check state with honest sources', () => {
  const byKey = Object.fromEntries(CATEGORIES.flatMap((c) => c.items.map((item) => [item.key, item])));
  // 2026-12-26 운영자 로그인 /cc 실측: Briefing·Content Threads·Automations 값이 실제로 표시된다.
  for (const [key, tab] of [['deadlines', 'Briefing'], ['threads-partners', 'Content'], ['automation-schedule', 'Automations']]) {
    assert.match(byKey[key].source, new RegExp(tab));
    assert.match(byKey[key].source, /\/automation\/summary/);
    assert.match(byKey[key].source, /2026-12-26 라이브 확인/);
    assert.equal(/Apps Script 새 버전 배포 후/.test(byKey[key].source), false, key + ' source must not wait for a deploy');
  }
  assert.equal(byKey.deadlines.state, 'live', 'deadlines are live since the v12 live check');
  assert.equal(byKey['automation-schedule'].state, 'live', 'automations are live since the v12 live check');
  assert.equal(byKey['threads-partners'].state, 'partial', 'threads-partners stays partial: 쿠팡파트너스 수익 미연결');
  assert.match(byKey['threads-partners'].source, /쿠팡파트너스 수익은 연결 전/);
  assert.match(byKey.briefing.source, /Briefing 탭 핵심 KPI/);
  assert.match(byKey.decisions.source, /Decisions 탭 결정 대기/);
  assert.match(byKey.decisions.source, /주문 처리 할 일/);
  assert.equal(/Apps Script 새 버전 배포 후/.test(byKey.briefing.source), false);
  assert.equal(/Apps Script 새 버전 배포 후/.test(byKey.decisions.source), false);
  assert.equal(byKey.briefing.state, 'live');
  assert.equal(byKey.decisions.state, 'live');
});

test('dashboard renders the new blocks and no longer marks them 준비 중', async () => {
  const dashboard = await read('dashboard.html');
  for (const key of ['deadlines', 'threads-partners', 'automation-schedule']) {
    const at = dashboard.indexOf('data-item="' + key + '"');
    assert.notEqual(at, -1, key + ' block exists');
    const end = dashboard.indexOf('</section>', at);
    const block = dashboard.slice(at, end);
    assert.equal(block.includes('준비 중'), false, key + ' must not say 준비 중');
    assert.equal(block.includes('tone-muted">준비 중'), false);
  }
  const ids = new Set([...dashboard.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  for (const id of [
    'deadlineList', 'deadlineNote',
    'kpiThreadsPosts', 'kpiThreadsViews', 'kpiThreadsAvgViews', 'kpiThreadsReactions', 'threadsRecent', 'threadsNote',
    'kpiAutoActive', 'kpiAutoScheduled', 'kpiAutoInactive', 'autoScheduleRows', 'autoScheduleNote',
    'briefingSheetKpi', 'briefingSheetNote', 'sheetDecisions', 'sheetDecisionsNote'
  ]) {
    assert.ok(ids.has(id), 'missing id: ' + id);
  }
});

test('app.js wires the summary view functions and resets the new blocks on failure', async () => {
  const app = await read('app.js');
  assert.match(app, /from '\.\/summary-model\.js'/);
  for (const fn of ['deadlinesView', 'threadsView', 'automationsView', 'briefingSheetView', 'decisionsView']) {
    assert.ok(app.includes(fn + '('), fn + ' is called');
  }
  const render = app.slice(app.indexOf('function renderSummary(body)'), app.indexOf('function loadSummary()'));
  for (const call of ['renderDeadlines(body)', 'renderThreads(body)', 'renderAutomations(body)', 'renderBriefingSheet(body)', 'renderDecisionsSheet(body)']) {
    assert.ok(render.includes(call), 'renderSummary calls ' + call);
  }
  const unavailable = app.slice(app.indexOf('function markSummaryUnavailable(note)'), app.indexOf('function renderSummary(body)'));
  assert.ok(unavailable.includes('resetExtraBlocks('), 'markSummaryUnavailable resets the new blocks');
  // 새 블록의 값이 없을 때를 0으로 메우지 않고 안내 문구를 쓴다.
  assert.match(app, /Apps Script 새 버전 배포 후 표시됩니다|DEPLOY_NOTE/);
  assert.match(app, /slotMessage\("#deadlineList"/);
});

test('code.gs.txt stays a reference copy with the three tabs added', async () => {
  const reference = await read('code.gs.txt');
  assert.match(reference, /\[참고본\]/);
  assert.match(reference, /platform\/apps-script\/Code\.gs/);
  const tabs = reference.match(/const TABS = \[([^\]]+)\]/);
  assert.ok(tabs, 'TABS exists');
  for (const tab of ['Briefing', 'Automations', 'Decisions']) {
    assert.ok(tabs[1].includes("'" + tab + "'"), 'TABS includes ' + tab);
  }
  // 기존 탭은 그대로.
  for (const tab of ['Dashboard', 'Products', 'Channels', 'Orders', 'Inventory', 'Quotes', 'Content', 'Settings']) {
    assert.ok(tabs[1].includes("'" + tab + "'"), 'TABS keeps ' + tab);
  }
});
