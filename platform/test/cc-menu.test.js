/* /cc 필수 6개 카테고리 메뉴 — 모델과 화면 배치.
 *
 * 대표가 정한 6개 카테고리가 메뉴 순서이자 화면 구조다. 여기서 고정하는 것:
 *  1) 카테고리 6개의 이름·순서·항목이 menu-model.js 한 곳에 있다.
 *  2) dashboard.html의 탭·패널·항목(data-item)이 모델과 정확히 같다.
 *  3) 기존 패널 id(대기 견적·파이프라인·KPI 등)를 지우거나 이름을 바꾸지 않았다.
 *  4) 데이터가 없는 항목은 연결됐다고 적지 않는다(준비 중·일부 연결).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  CATEGORIES,
  STATE_LABELS,
  DEFAULT_CATEGORY,
  categoryById,
  resolveRoute,
  categoryItemKeys,
  menuSummary
} from '../public/cc/menu-model.js';

const CC = new URL('../public/cc/', import.meta.url);
const read = (name) => readFile(new URL(name, CC), 'utf8');

const dashboard = await read('dashboard.html');
const menuJs = await read('menu.js');
const menuCss = await read('menu.css');
const menuModel = await read('menu-model.js');
const pipelineJs = await read('pipeline.js');
const appJs = await read('app.js');
const pipelineCss = await read('pipeline.css');

test('the six essential categories are in the brief order with the brief names', () => {
  assert.deepEqual(CATEGORIES.map((c) => c.id), ['home', 'orders', 'finance', 'channels', 'docs', 'system']);
  assert.deepEqual(CATEGORIES.map((c) => c.no), ['01', '02', '03', '04', '05', '06']);
  assert.deepEqual(CATEGORIES.map((c) => c.label), [
    '홈 · 오늘',
    '주문 · 물류 · 재고',
    '매출 · 결산 · 경비',
    '채널 · 마케팅',
    '자료 · 서류함',
    '시스템 · 보안'
  ]);
  // 카테고리 설명은 대표가 준 항목을 그대로 담는다.
  assert.match(CATEGORIES[0].summary, /오늘 브리핑/);
  assert.match(CATEGORIES[0].summary, /결정대기/);
  assert.match(CATEGORIES[0].summary, /마감 알림/);
  assert.match(CATEGORIES[0].summary, /정기 자동화 상태/);
  assert.match(CATEGORIES[1].summary, /채널별 주문·출고/);
  assert.match(CATEGORIES[1].summary, /SKU 재고·품절/);
  assert.match(CATEGORIES[1].summary, /송월샵·포장재 발주/);
  assert.match(CATEGORIES[1].summary, /B2B 견적·정산/);
  assert.match(CATEGORIES[2].summary, /일일 매출·매입/);
  assert.match(CATEGORIES[2].summary, /월별 손익/);
  assert.match(CATEGORIES[2].summary, /고정지출/);
  assert.match(CATEGORIES[2].summary, /사업용 카드·부가세 매입 증빙/);
  assert.match(CATEGORIES[3].summary, /자사몰·스마트스토어·그립 상품 상태/);
  assert.match(CATEGORIES[3].summary, /쓰레드·쿠팡파트너스 실적/);
  assert.match(CATEGORIES[4].summary, /사업자 서류함/);
  assert.match(CATEGORIES[4].summary, /거래처 연락처/);
  assert.match(CATEGORIES[4].summary, /B2B 제안서·견적 양식/);
  assert.match(CATEGORIES[5].summary, /자동실행 스케줄/);
  assert.match(CATEGORIES[5].summary, /토큰·비밀번호 보관/);
  assert.match(CATEGORIES[5].summary, /활동 로그/);
  assert.match(CATEGORIES[5].summary, /운영시트·DB 연동/);
});

test('each item has one of three states and never claims a source it does not have', () => {
  const keys = [];
  for (const category of CATEGORIES) {
    assert.equal(typeof category.summary, 'string');
    assert.ok(category.items.length > 0, category.id + ' has items');
    for (const item of category.items) {
      keys.push(item.key);
      assert.ok(Object.prototype.hasOwnProperty.call(STATE_LABELS, item.state), item.key + ' state');
      assert.equal(typeof item.label, 'string');
      assert.equal(typeof item.source, 'string');
      if (item.state === 'planned') {
        // 준비 중 항목은 원칙적으로 연결원(source)이 없다.
        // 예외: wadiz-funding은 화면의 준비 메모를 모델에도 같은 요약으로 둔다(상태는 planned 그대로).
        if (item.key === 'wadiz-funding') {
          assert.match(item.source, /실행킷 v3/);
          assert.match(item.source, /API 연결 전/);
        } else {
          assert.equal(item.source, '', 'planned item must not name a live source: ' + item.key);
        }
      } else {
        assert.ok(item.source.length > 0, 'connected item needs a source: ' + item.key);
      }
    }
  }
  assert.equal(new Set(keys).size, keys.length, 'item keys are unique across the menu');
  assert.deepEqual(STATE_LABELS, { live: '연결됨', partial: '일부 연결', planned: '준비 중' });

  const summary = menuSummary();
  assert.equal(summary.total, keys.length);
  assert.equal(summary.live + summary.partial + summary.planned, summary.total);
  // 2026-12-27 PR #110: restock-waitlist(재입고 알림 대기) 항목을 orders에 추가했다
  // (2027-01-01 운영 적용·플래그 켜짐 확인, 상태 변경·알림 발송·180일 파기는 아직 연결 전이라 partial).
  // 2026-12-27 PR #109: monthly-pnl(월별 손익)을 planned → partial로 올렸다
  // (Apps Script 2026-12-27-v13 배포 전까지 live가 아니다).
  assert.equal(summary.live, 14);
  assert.equal(summary.partial, 10);
  assert.equal(summary.planned, 8);
  assert.equal(summary.total, 32);
  assert.ok(summary.planned > 0);

  // 2026-12-26 운영자 로그인 /cc 라이브 실측으로 연결이 확인된 6개.
  const byKey = Object.fromEntries(CATEGORIES.flatMap((c) => c.items.map((item) => [item.key, item])));
  for (const key of ['automation-status', 'deadlines', 'automation-schedule', 'pilot-board', 'sheet-db']) {
    assert.equal(byKey[key].state, 'live', key + ' is live after the 2026-12-26 live check');
    assert.match(byKey[key].source, /2026-12-26 라이브 확인/);
    assert.equal(/Apps Script 새 버전 배포 후/.test(byKey[key].source), false, key + ' source must not wait for a deploy');
  }
  // Shopify 스토어(fedwyb-x1)는 2026-12-27 00:01 KST 체험 취소·폐쇄되고 5분 동기화도
  // 00:54 KST 일시정지되어, 이제 '지금 실제 값이 오는' 항목(live)이 아니라
  // 폐쇄 직전 마지막 스냅샷만 보여 주는 partial이다.
  assert.equal(byKey['shopify-store'].state, 'partial', 'shopify-store is partial after the store closure');
  assert.match(byKey['shopify-store'].source, /2026-12-27 00:01 KST 체험 취소·폐쇄/);
  // 활동 로그는 이번 변경으로 live가 됐지만, 이 화면은 PR 머지·배포 뒤에 실측하므로
  // '라이브 확인' 문구를 아직 붙이지 않는다.
  assert.equal(byKey['audit-log'].state, 'live', 'audit-log is live after the operator audit log route');
  assert.match(byKey['audit-log'].source, /operator_audit_log/);
  assert.match(byKey['audit-log'].source, /\/api\/operator\/audit-log/);
  assert.match(byKey['audit-log'].source, /최근 20건/);
  assert.match(byKey['audit-log'].source, /IP·UA·세션해시·user_id 미노출/);
  assert.equal(/2026-12-26 라이브 확인/.test(byKey['audit-log'].source), false, 'not yet verified live in production');
  for (const key of ['daily-sales', 'monthly-pnl', 'channel-products', 'threads-partners', 'cafe24-store', 'korual-cloud', 'secrets', 'shopify-store', 'market-snapshots', 'restock-waitlist']) {
    assert.equal(byKey[key].state, 'partial', key + ' stays partial');
  }
  // 월별 손익: 응답 monthly 블록은 준비됐지만 라이브 Apps Script(v12) 배포 전이라 partial.
  assert.equal(byKey['monthly-pnl'].label, '월별 손익');
  assert.match(byKey['monthly-pnl'].source, /summary\.monthly/);
  assert.match(byKey['monthly-pnl'].source, /2026-12-27-v13/);
  assert.match(byKey['monthly-pnl'].source, /현재 라이브는 v12/);
});

test('the model answers lookups and hash routes without touching the browser', () => {
  assert.equal(DEFAULT_CATEGORY, 'home');
  assert.equal(categoryById('orders').label, '주문 · 물류 · 재고');
  assert.equal(categoryById(' ORDERS ').id, 'orders');
  assert.equal(categoryById('nope'), null);
  assert.equal(categoryById(''), null);
  assert.equal(categoryById(null), null);
  assert.equal(categoryById(undefined), null);

  assert.deepEqual(resolveRoute(''), { category: 'home', anchor: '' });
  assert.deepEqual(resolveRoute('#'), { category: 'home', anchor: '' });
  assert.deepEqual(resolveRoute(null), { category: 'home', anchor: '' });
  assert.deepEqual(resolveRoute('#finance'), { category: 'finance', anchor: '' });
  assert.deepEqual(resolveRoute('docs'), { category: 'docs', anchor: '' });
  // An inner element id is not a category: the page resolves it to its panel.
  assert.deepEqual(resolveRoute('#pipeline'), { category: '', anchor: 'pipeline' });
  assert.deepEqual(resolveRoute('#unknown-anchor'), { category: '', anchor: 'unknown-anchor' });

  assert.deepEqual(categoryItemKeys('orders'), ['pipeline', 'invoice', 'quotes', 'inventory', 'recent-orders', 'restock-waitlist', 'supplier-orders']);
  assert.deepEqual(categoryItemKeys('nope'), []);
  assert.deepEqual(categoryItemKeys(null), []);

  // The model is pure: no DOM, no network, no storage.
  for (const banned of ['document.', 'window.', 'fetch(', 'localStorage', 'sessionStorage']) {
    assert.equal(menuModel.includes(banned), false, 'menu-model.js must stay pure: ' + banned);
  }
});

test('the dashboard tab list renders exactly the six categories in order', () => {
  const nav = dashboard.match(/<nav[^>]*id="ccMenu"[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(nav, 'ccMenu nav exists');
  assert.match(nav[0], /role="tablist"/);
  assert.match(nav[0], /aria-label="코루알 운영 카테고리"/);

  const tabs = [...nav[1].matchAll(/<button\b[^>]*data-category-tab="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g)].map((m) => ({
    id: m[1],
    html: m[0],
    text: m[2].replace(/<[^>]+>/g, '').trim()
  }));
  assert.deepEqual(tabs.map((t) => t.id), CATEGORIES.map((c) => c.id));
  tabs.forEach((tab, index) => {
    const category = CATEGORIES[index];
    assert.match(tab.html, /role="tab"/);
    assert.match(tab.html, new RegExp('id="tab-' + category.id + '"'));
    assert.match(tab.html, new RegExp('aria-controls="panel-' + category.id + '"'));
    assert.match(tab.html, new RegExp('type="button"'));
    assert.equal(tab.text.replace(/\s+/g, ' ').trim(), category.no + category.label);
  });
  // First tab is selected, the rest are not, and roving tabindex lets tab key skip the rail.
  assert.match(nav[1], /id="tab-home"[^>]*aria-selected="true"/);
  assert.equal((dashboard.match(/aria-selected="false"/g) || []).length, CATEGORIES.length - 1);
  assert.equal((dashboard.match(/tabindex="-1"/g) || []).length, CATEGORIES.length - 1);
});

test('each category has its own panel holding exactly that category\u2019s items', () => {
  const panels = [...dashboard.matchAll(/<section class="cc-panel" id="panel-([^"]+)"[^>]*data-category-panel="([^"]+)"[^>]*>/g)].map((m) => ({
    id: m[1],
    category: m[2],
    tag: m[0],
    index: m.index
  }));
  assert.deepEqual(panels.map((p) => p.id), CATEGORIES.map((c) => c.id));
  assert.deepEqual(panels.map((p) => p.category), CATEGORIES.map((c) => c.id));

  const chunks = dashboard.split('<section class="cc-panel"').slice(1);
  assert.equal(chunks.length, CATEGORIES.length);
  chunks.forEach((chunk, index) => {
    const category = CATEGORIES[index];
    assert.match(chunk, new RegExp('^ id="panel-' + category.id + '"'));
    const header = chunk.match(/^[^>]*>/)[0];
    assert.match(header, /role="tabpanel"/);
    assert.match(header, new RegExp('aria-labelledby="tab-' + category.id + '"'));
    assert.match(header, /tabindex="0"/);
    if (category.id === DEFAULT_CATEGORY) {
      assert.equal(/\bhidden\b/.test(header), false, 'the default panel is visible');
    } else {
      assert.match(header, /\bhidden\b/, category.id + ' panel starts hidden');
    }
    // Category heading shows number, name and the brief description.
    assert.ok(chunk.includes('<h1 class="cat-title">' + category.label + '</h1>'), category.id + ' title');
    assert.ok(chunk.includes('<p class="cat-desc">' + category.summary + '</p>'), category.id + ' desc');

    const items = [...chunk.matchAll(/data-item="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(items)].sort(), category.items.map((item) => item.key).sort(), category.id + ' items');
    assert.deepEqual(items, category.items.map((item) => item.key), category.id + ' block order follows the model');
    assert.equal(items.length, new Set(items).size, category.id + ' has no duplicate data-item');
  });

  // No data-item anywhere claims a key the model does not define.
  const knownKeys = new Set(CATEGORIES.flatMap((c) => c.items.map((item) => item.key)));
  for (const match of dashboard.matchAll(/data-item="([^"]+)"/g)) {
    assert.ok(knownKeys.has(match[1]), 'unknown data-item: ' + match[1]);
  }
});

test('items are sorted live -> partial -> planned and every block shows its state', () => {
  const rank = { live: 0, partial: 1, planned: 2 };
  for (const category of CATEGORIES) {
    const ranks = category.items.map((item) => rank[item.state]);
    assert.deepEqual(ranks, ranks.slice().sort((a, b) => a - b), category.id + ' items sorted by state');
  }
  const chunks = dashboard.split('<section class="cc-panel"').slice(1);
  chunks.forEach((chunk, index) => {
    const category = CATEGORIES[index];
    for (const item of category.items) {
      if (item.key === 'invoice') continue; // nested panel inside pipeline, already in the live group
      const tag = new RegExp('<section[^>]*class="cat-block"[^>]*data-item="' + item.key + '"[^>]*>\\s*<span class="cat-state" data-state="' + item.state + '">' + STATE_LABELS[item.state] + '</span>');
      assert.match(chunk, tag, item.key + ' shows its state');
    }
  });
  assert.equal((dashboard.match(/class="cat-state"/g) || []).length, 31, 'every top-level block carries one state label');
  // The Shopify store closed on 2026-12-27, so the menu and heading say so instead of reading as active.
  const shopify = categoryById('channels').items.find((item) => item.key === 'shopify-store');
  assert.equal(shopify.label, 'Shopify 스토어(2026-12-27 폐쇄)');
  assert.match(dashboard, /<h2>Shopify 스토어\(2026-12-27 폐쇄\)<\/h2>/);
});

test('all live dashboard bindings keep their ids after the reorganisation', () => {
  const ids = [...dashboard.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'element ids are unique');
  for (const id of [
    'sheetSource', 'syncState', 'whoami', 'sheetLink', 'btnLogout', 'errorBox',
    'todayLabel', 'kpiTodayOrders', 'kpiTodaySales', 'kpiTodayMargin',
    'autoSheetsState', 'autoBffState', 'pipelineTodoCount', 'pipelineTodo',
    'pipeline', 'pipelineBoard', 'pipelineScope', 'pipelineState',
    'invoicePanel', 'invoiceCount', 'invoiceRows', 'invoiceStatus', 'pipelineNote',
    'recentQuotes', 'quoteReplyHead', 'quoteActionStatus', 'kpiSoldOut', 'kpiOpenQuotes',
    'recentOrders', 'kpiMonthSales', 'recentContent',
    'systemSheetsState', 'systemBffState'
  ]) {
    assert.ok(ids.includes(id), 'missing id: ' + id);
  }
  // Saying which panel a live block sits in.
  const orders = dashboard.slice(dashboard.indexOf('data-category-panel="orders"'), dashboard.indexOf('data-category-panel="finance"'));
  for (const id of ['pipelineBoard', 'invoiceRows', 'recentQuotes', 'kpiSoldOut', 'kpiOpenQuotes', 'recentOrders']) {
    assert.ok(orders.includes('id="' + id + '"'), id + ' lives in 주문 · 물류 · 재고');
  }
  const home = dashboard.slice(dashboard.indexOf('data-category-panel="home"'), dashboard.indexOf('data-category-panel="orders"'));
  for (const id of ['kpiTodayOrders', 'kpiTodaySales', 'kpiTodayMargin', 'pipelineTodo']) {
    assert.ok(home.includes('id="' + id + '"'), id + ' lives in 홈 · 오늘');
  }
  const finance = dashboard.slice(dashboard.indexOf('data-category-panel="finance"'), dashboard.indexOf('data-category-panel="channels"'));
  assert.ok(finance.includes('id="kpiMonthSales"'));
  const channels = dashboard.slice(dashboard.indexOf('data-category-panel="channels"'), dashboard.indexOf('data-category-panel="docs"'));
  assert.ok(channels.includes('id="recentContent"'));
});

test('planned items are marked as not connected instead of showing invented numbers', () => {
  for (const category of CATEGORIES) {
    for (const item of category.items.filter((entry) => entry.state === 'planned')) {
      const at = dashboard.indexOf('data-item="' + item.key + '"');
      assert.notEqual(at, -1, item.key + ' is on the page');
      const block = dashboard.slice(at, at + 1200);
      assert.match(block, /class="pill tone-muted">준비 중</, item.key + ' is shown as 준비 중');
    }
  }
  // A planned block must not contain a KPI placeholder that looks like a real number.
  for (const key of ['supplier-orders', 'fixed-costs', 'card-vat', 'business-docs', 'wadiz-funding', 'contacts', 'b2b-templates', 'b2b-welcome-kit']) {
    const at = dashboard.indexOf('data-item="' + key + '"');
    const end = dashboard.indexOf('</section>', at);
    const block = dashboard.slice(at, end);
    assert.equal(/class="kpi"/.test(block), false, key + ' must not draw a KPI number');
  }
});

test('the channel hub lists Cafe24 and Wadiz honestly with the dated check notes', () => {
  const channels = categoryById('channels');
  const byKey = Object.fromEntries(channels.items.map((item) => [item.key, item]));
  assert.equal(byKey['cafe24-store'].state, 'partial');
  assert.match(byKey['cafe24-store'].source, /\/api\/catalog/);
  assert.match(byKey['cafe24-store'].source, /catalog_inventory/);
  assert.match(byKey['cafe24-store'].source, /30분 동기화/);
  assert.match(byKey['cafe24-store'].source, /상품 13/);
  assert.match(byKey['cafe24-store'].source, /주문·결제 API는 메일 파싱 우회 중/);
  assert.equal(byKey['wadiz-funding'].state, 'planned');

  const cafe24At = dashboard.indexOf('data-item="cafe24-store"');
  const cafe24Block = dashboard.slice(cafe24At, dashboard.indexOf('</section>', cafe24At));
  assert.match(cafe24Block, /<h2>Cafe24 자사몰<\/h2>/);
  for (const id of [
    'kpiCafe24OnSale', 'kpiCafe24SoldOut', 'kpiCafe24Variants',
    'cafe24Product', 'cafe24CatalogVersion', 'cafe24SyncSource', 'cafe24SyncTime',
    'cafe24Variants', 'cafe24Note', 'cafe24StoreLink', 'cafe24ReminderNote'
  ]) {
    assert.ok(cafe24Block.includes('id="' + id + '"'), 'missing id in block: ' + id);
  }
  assert.match(cafe24Block, /<th>옵션<\/th><th>SKU<\/th><th>가격<\/th><th>상태<\/th>/);
  assert.match(cafe24Block, /리마인드 Me/);
  assert.match(cafe24Block, /2027-01-20/);
  // 연동되지 않은 상태를 연결됐다고 적지 않는다(이제 공개 /api/catalog 실값).
  assert.equal(/준비 중/.test(cafe24Block), false, 'cafe24 block is no longer planned');
  assert.equal(/실시간 연동은 아직 없습니다/.test(cafe24Block), false);

  const wadizAt = dashboard.indexOf('data-item="wadiz-funding"');
  const wadizBlock = dashboard.slice(wadizAt, dashboard.indexOf('</section>', wadizAt));
  assert.match(wadizBlock, /준비중\(2027-01-01 00:00 이후 오픈 예약 · 12\/31 이전 클릭 금지\)/);
  assert.match(wadizBlock, /라이트 7%/);
  assert.match(wadizBlock, /12\/31/);
  assert.match(wadizBlock, /클릭 금지/);
  assert.match(wadizBlock, /class="pill tone-muted">준비 중</);
  // 실행킷 v3(2026-12-24): 3단 가격·CPA 게이트·새소식 10건, 알림 250명 가정은 폐기.
  assert.match(wadizBlock, /59,000 \/ 69,000 \/ 79,000원/);
  assert.match(wadizBlock, /CPA 테스트 게이트/);
  assert.match(wadizBlock, /CPA ≤ 2,000원/);
  assert.match(wadizBlock, /5~10만 원/);
  assert.match(wadizBlock, /새소식 10건 캘린더/);
  assert.match(wadizBlock, /알림 250명 가정은 실측과 어긋나 폐기/);
  assert.match(byKey['wadiz-funding'].source, /59,000 \/ 69,000 \/ 79,000원/);
  assert.match(byKey['wadiz-funding'].source, /CPA ≤ 2,000원/);
  assert.match(byKey['wadiz-funding'].source, /새소식 10건/);
  assert.match(channels.summary, /와디즈 2027 펀딩/);
  assert.match(channels.summary, /Cafe24 자사몰/);
});

test('the docs hub links KORUAL_CLOUD and states its limits without personal data', async () => {
  const docs = categoryById('docs');
  const byKey = Object.fromEntries(docs.items.map((item) => [item.key, item]));
  assert.equal(byKey['korual-cloud'].state, 'partial');
  assert.equal(byKey['b2b-welcome-kit'].state, 'planned');
  assert.match(byKey['korual-cloud'].source, /KORUAL_CLOUD/);

  const cloudId = '1rYwyIhqJWr_EHXQ0s2TieEZiwyGB2cWH';
  const cloudUrl = 'https://drive.google.com/drive/folders/' + cloudId;

  const cloudAt = dashboard.indexOf('data-item="korual-cloud"');
  const cloudBlock = dashboard.slice(cloudAt, dashboard.indexOf('</section>', cloudAt));
  assert.match(cloudBlock, /본인 2계정 전용/);
  assert.match(cloudBlock, /비민감 사업 문서 29건/);
  assert.match(cloudBlock, /29건은 2027-01-01 기준/);
  assert.equal(/17건/.test(cloudBlock), false, 'stale 17-count note removed from dashboard');
  assert.equal(/17건/.test(byKey['korual-cloud'].source), false, 'stale 17-count note removed from model');
  assert.equal(/19건|2026-12-23 기준|22건|2026-12-26 기준/.test(cloudBlock), false, 'stale counts removed from dashboard');
  assert.match(byKey['korual-cloud'].source, /비민감 사업 문서 29건\(2027-01-01 기준\)/);
  assert.match(cloudBlock, /매일 23:00 자동 동기화/);
  assert.match(cloudBlock, /실시간 건수 조회 API는 아직 연결되지 않았습니다/);
  assert.match(cloudBlock, new RegExp('data-cloud-link href="' + cloudUrl + '"'));

  const kitAt = dashboard.indexOf('data-item="b2b-welcome-kit"');
  const kitBlock = dashboard.slice(kitAt, dashboard.indexOf('</section>', kitAt));
  assert.match(kitBlock, /승인 전 미발송/);
  assert.match(kitBlock, /외부 발송·제출 기록은 없습니다/);
  assert.match(kitBlock, /class="pill tone-muted">준비 중</);

  // 헤더에 KORUAL_CLOUD 바로가기가 있고, config.js의 cloudUrl로 채운다(운영시트 sheetUrl과 같은 패턴).
  const config = await read('config.js');
  assert.match(config, new RegExp("cloudUrl:\\s*'" + cloudUrl + "'"));
  assert.match(dashboard, new RegExp('id="cloudLink" data-cloud-link href="' + cloudUrl + '"'));
  assert.match(appJs, /querySelectorAll\("\[data-cloud-link\]"\)/);
  assert.match(appJs, /\$\("#cloudLink"\)/);
  assert.match(appJs, /KORUAL_CONFIG\.cloudUrl/);
  assert.match(dashboard, /data-cloud-link[^>]*>KORUAL_CLOUD 열기</);
});

test('the cc hub ships no email address, phone number or personal case text', async () => {
  const files = await Promise.all(['menu-model.js', 'config.js', 'dashboard.html', 'app.js'].map(read));
  for (const text of files) {
    assert.equal(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(text), false, 'email address in cc files');
    assert.equal(/01[016789]-?\d{3,4}-?\d{4}/.test(text), false, 'phone number in cc files');
    assert.equal(/에어코리아|소명|대법원|인사위원회|징계/.test(text), false, 'personal case text in cc files');
  }
});

test('the menu script switches tabs, follows hashes, supports the keyboard and exposes reveal', () => {
  assert.match(menuJs, /import \{ CATEGORIES, DEFAULT_CATEGORY, resolveRoute \} from '\.\/menu-model\.js'/);
  assert.match(menuJs, /setAttribute\('aria-selected'/);
  assert.match(menuJs, /panel\.hidden = panel\.getAttribute\('data-category-panel'\) !== category/);
  assert.match(menuJs, /addEventListener\('hashchange', openFromHash\)/);
  assert.match(menuJs, /'ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'/);
  assert.match(menuJs, /window\.KorualCcMenu = Object\.freeze/);
  assert.match(menuJs, /reveal: function \(element\)/);
  assert.match(menuJs, /history\.replaceState\(null, '', next\)/);
  assert.match(menuJs, /closest\('\[data-category-panel\]'\)/);
  // 화면 스크립트는 데이터를 부르거나 저장하지 않는다.
  for (const banned of ['fetch(', 'localStorage', 'sessionStorage']) {
    assert.equal(menuJs.includes(banned), false, 'menu.js must not call ' + banned);
  }
});

test('cross-category guidance and live state hooks are wired', () => {
  // '홈 · 오늘'의 할 일을 누르면 '주문 · 물류 · 재고' 패널을 연다.
  assert.match(pipelineJs, /window\.KorualCcMenu/);
  assert.match(pipelineJs, /menu\.reveal\(card\)/);
  // Sheets·BFF 연결 상태는 헤더 배지와 두 카테고리의 상태 목록에 같이 적힌다.
  assert.match(appJs, /setStateNode\("#autoSheetsState, #systemSheetsState"/);
  assert.match(appJs, /setStateNode\("#autoBffState, #systemBffState", "연결됨", "ok"\)/);
  assert.match(appJs, /querySelectorAll\("\[data-sheet-link\]"\)/);
  assert.match(dashboard, /<script type="module" src="\/cc\/menu\.js"><\/script>/);
  assert.match(dashboard, /<link rel="stylesheet" href="\/cc\/menu\.css">/);
  // Only same-origin assets are loaded by the shell: /cc files and the operator console link.
  for (const match of dashboard.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
    assert.match(match[1], /^\/(?:cc\/|operator\.html$)/, 'local asset: ' + match[1]);
  }
});

test('menu.css keeps the quiet luxury palette and has a phone layout', () => {
  assert.match(menuCss, /\.cc-shell\s*\{[^}]*grid-template-columns:\s*232px minmax\(0, 1fr\)/);
  assert.match(menuCss, /\.cc-menu\s*\{[^}]*position:\s*sticky/);
  assert.match(menuCss, /@media \(max-width: 860px\)/);
  assert.match(menuCss, /@media \(max-width: 480px\)/);
  assert.match(menuCss, /overflow-x:\s*auto/);
  assert.match(menuCss, /var\(--gold\)/);
  assert.match(menuCss, /var\(--serif\)/);
  assert.match(menuCss, /var\(--surface\)/);
  assert.match(menuCss, /\.cc-tab\[aria-selected="true"\]/);
  assert.match(menuCss, /\.cc-panel\[hidden\]\s*\{\s*display:\s*none/);
  // Existing breakpoint of the pipeline board is untouched.
  assert.match(pipelineCss, /@media \(max-width: 900px\)/);
});
