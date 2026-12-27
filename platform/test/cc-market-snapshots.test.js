/* /cc 외부 자료·환율·공개 피드 상태 — 04 채널·마케팅의 '외부 자료 · 환율 · 피드 상태' 블록 배선.
 *
 * 1) platform/public/cc/market-model.js의 순수 변환(환율·출처 라벨, X 중복 제거 건수·
 *    검색어별 정렬, 공개 피드 상태, 빈 상태·오류 안내, 알 수 없는 출처값 차단).
 * 2) menu-model.js의 market-snapshots(partial) 상태와 channels 요약.
 * 3) dashboard.html 블록과 app.js의 /market-snapshots 호출·fail-safe 렌더.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  MARKET_UNAVAILABLE_MESSAGE,
  MARKET_EMPTY_MESSAGE,
  MARKET_FX_SOURCE_UNKNOWN,
  MARKET_QUERIES_EMPTY,
  MARKET_ROWS_LIMIT,
  MARKET_FX_SOURCE_LABELS,
  marketReasonNote,
  marketSnapshotsView
} from '../public/cc/market-model.js';
import { categoryById, categoryItemKeys } from '../public/cc/menu-model.js';

const CC = new URL('../public/cc/', import.meta.url);
const read = (name) => readFile(new URL(name, CC), 'utf8');

function todayItem(extra = {}) {
  return Object.assign({
    date: '2026-12-27',
    collected_at: '2026-12-27T00:05:12.000Z',
    fx: { cny_krw: 199.560966, source: 'open.er-api.com' },
    x: { unique_posts: 33, queries: { '호텔 타월': 8, '호텔 타올': 9, '호텔타월': 9, '호텔 수건': 7 } },
    feed: {
      checked_at: '2026-12-26T23:32:06.000Z',
      synced_at: '2026-12-25T09:25:13.000Z',
      items_count: 3,
      sold_out_count: 3
    },
    updated_at: '2026-12-27T00:10:00.000Z'
  }, extra);
}

function bodyWith(extra = {}) {
  return Object.assign({
    ok: true,
    source: 'market_snapshots',
    reason: null,
    checked_at: '2026-12-27T00:30:00.000Z',
    count: 2,
    items: [
      todayItem(),
      {
        date: '2026-12-26',
        collected_at: '2026-12-26T00:05:10.000Z',
        fx: { cny_krw: 199.84, source: 'api.frankfurter.app' },
        x: { unique_posts: 40, queries: { '호텔 타월': 10 } },
        feed: { checked_at: null, synced_at: null, items_count: null, sold_out_count: null },
        updated_at: null
      }
    ]
  }, extra);
}

test('marketSnapshotsView maps the newest snapshot: fx, x posts, feed status, stats and trend', () => {
  const view = marketSnapshotsView(bodyWith());
  assert.equal(view.available, true);
  assert.equal(view.hasData, true);
  assert.equal(view.message, '');
  assert.equal(view.note, '');
  assert.equal(view.checkedAt, '2026-12-27T00:30:00.000Z');
  assert.equal(view.latest.date, '2026-12-27');
  assert.equal(view.latest.collectedAt, '2026-12-27T00:05:12.000Z');
  assert.equal(view.latest.fxRate, 199.560966);
  assert.equal(view.latest.fxLabel, '199.56원');
  assert.equal(view.latest.fxSource, 'open.er-api.com');
  assert.equal(view.latest.fxSourceLabel, 'open.er-api.com (무료 환율 API)');
  assert.equal(view.latest.xUniquePosts, 33);
  assert.equal(view.latest.xQueriesNote, '');
  assert.deepEqual(view.latest.xQueries.map((q) => q.count), [9, 9, 8, 7]);
  assert.deepEqual([...view.latest.xQueries.map((q) => q.query)].sort(), ['호텔 수건', '호텔 타올', '호텔 타월', '호텔타월'].sort());
  assert.equal(view.latest.feedCheckedAt, '2026-12-26T23:32:06.000Z');
  assert.equal(view.latest.feedSyncedAt, '2026-12-25T09:25:13.000Z');
  assert.equal(view.latest.feedItemsCount, 3);
  assert.equal(view.latest.feedSoldOutCount, 3);
  assert.deepEqual(view.stats, { days: 2, firstDate: '2026-12-26', lastDate: '2026-12-27' });
  assert.equal(view.trend.length, 2);
  assert.equal(view.trend[1].fxLabel, '199.84원');
  assert.equal(view.trend[1].fxSourceLabel, 'api.frankfurter.app (ECB 기준)');
  assert.equal(view.trend[1].xUniquePosts, 40);
  assert.equal(view.trend[1].feedCheckedAt, '');
  assert.equal(view.trend[1].feedSoldOutCount, null);
  assert.equal(MARKET_ROWS_LIMIT, 7);
  assert.equal(MARKET_FX_SOURCE_LABELS['api.frankfurter.app'], 'api.frankfurter.app (ECB 기준)');
});

test('marketSnapshotsView: a real zero is kept, missing or absurd values stay null', () => {
  const zero = marketSnapshotsView(bodyWith({
    items: [todayItem({
      fx: { cny_krw: 0, source: 'open.er-api.com' },
      x: { unique_posts: 0, queries: {} },
      feed: { checked_at: '2026-12-26T23:32:06.000Z', synced_at: null, items_count: 0, sold_out_count: 0 }
    })]
  }));
  assert.equal(zero.hasData, true);
  assert.equal(zero.latest.fxRate, null, 'rate 0 is not a rate');
  assert.equal(zero.latest.fxLabel, '');
  assert.equal(zero.latest.xUniquePosts, 0, 'a real zero is kept');
  assert.equal(zero.latest.feedItemsCount, 0);
  assert.equal(zero.latest.feedSoldOutCount, 0);
  assert.deepEqual(zero.latest.xQueries, []);
  assert.equal(zero.latest.xQueriesNote, MARKET_QUERIES_EMPTY);

  const absurd = marketSnapshotsView(bodyWith({
    items: [todayItem({
      fx: { cny_krw: 100000, source: 'unknown-bank.example' },
      x: { unique_posts: -3, queries: 'nope' },
      feed: { checked_at: 'garbage', synced_at: 12345, items_count: 1.5, sold_out_count: '3' }
    })]
  }));
  assert.equal(absurd.latest.fxRate, null);
  assert.equal(absurd.latest.fxSource, '', 'unknown source is not echoed');
  assert.equal(absurd.latest.fxSourceLabel, MARKET_FX_SOURCE_UNKNOWN);
  assert.equal(absurd.latest.xUniquePosts, null);
  assert.deepEqual(absurd.latest.xQueries, []);
  assert.equal(absurd.latest.feedCheckedAt, '');
  assert.equal(absurd.latest.feedSyncedAt, '');
  assert.equal(absurd.latest.feedItemsCount, null);
  assert.equal(absurd.latest.feedSoldOutCount, null);
  assert.equal(JSON.stringify(absurd).includes('unknown-bank.example'), false);

  // 출처가 아예 없으면 라벨도 빈 문자열이다.
  const noSource = marketSnapshotsView(bodyWith({ items: [todayItem({ fx: { cny_krw: 199.5 } })] }));
  assert.equal(noSource.latest.fxSource, '');
  assert.equal(noSource.latest.fxSourceLabel, '');
  assert.equal(noSource.latest.fxLabel, '199.50원');

  // 누락된 중첩 객체는 빈 객체로 본다.
  const bare = marketSnapshotsView({ ok: true, items: [{ date: '2026-12-27' }] });
  assert.equal(bare.hasData, true);
  assert.equal(bare.latest.date, '2026-12-27');
  assert.equal(bare.latest.fxRate, null);
  assert.equal(bare.latest.collectedAt, '');
  assert.equal(bare.latest.xUniquePosts, null);
  assert.equal(bare.latest.feedSoldOutCount, null);
});

test('marketSnapshotsView: queries are sorted, accept arrays, drop bad entries and stop at 20', () => {
  const queries = {};
  for (let i = 0; i < 25; i += 1) queries['q' + String(i).padStart(2, '0')] = i;
  queries['음수'] = -1;
  queries['문자'] = 'many';
  queries[''] = 5;
  const fromObject = marketSnapshotsView(bodyWith({ items: [todayItem({ x: { unique_posts: 1, queries: queries } })] }));
  assert.equal(fromObject.latest.xQueries.length, 20);
  assert.equal(fromObject.latest.xQueries[0].query, 'q24');
  assert.equal(fromObject.latest.xQueries[19].query, 'q05');
  assert.equal(JSON.stringify(fromObject.latest.xQueries).includes('음수'), false);

  const fromArray = marketSnapshotsView(bodyWith({
    items: [todayItem({
      x: {
        unique_posts: 2,
        queries: [
          { query: '호텔 수건', count: 1 }, { query: '호텔 타월', count: 5 }, { query: '호텔 타월', count: 5 },
          null, 'row', { query: '', count: 3 }, { query: 'x', count: -1 }
        ]
      }
    })]
  }));
  assert.deepEqual(fromArray.latest.xQueries, [
    { query: '호텔 타월', count: 5 }, { query: '호텔 타월', count: 5 }, { query: '호텔 수건', count: 1 }
  ]);

  // 아주 긴 검색어·출처 문자열은 정해진 길이로 자른다.
  const longKey = '긴검색어'.repeat(30);
  const longSource = 'https://long-source.example/' + 'x'.repeat(100);
  const truncated = marketSnapshotsView(bodyWith({
    items: [todayItem({ fx: { cny_krw: 199.5, source: longSource }, x: { unique_posts: 1, queries: { [longKey]: 3 } } })]
  }));
  assert.equal(truncated.latest.xQueries[0].query.length, 60);
  assert.equal(truncated.latest.fxSource, '');
  assert.equal(truncated.latest.fxSourceLabel, MARKET_FX_SOURCE_UNKNOWN);
});

test('marketSnapshotsView skips malformed rows, caps at 7 days, and keeps the newest first', () => {
  const items = [
    null, 'row', [], {}, { date: 'nope' }, { date: '2026-02-31' },
    todayItem({ date: '2026-12-27' }),
    todayItem({ date: '2026-12-26' }),
    todayItem({ date: '2026-12-25' }),
    todayItem({ date: '2026-12-24' }),
    todayItem({ date: '2026-12-23' }),
    todayItem({ date: '2026-12-22' }),
    todayItem({ date: '2026-12-21' }),
    todayItem({ date: '2026-12-20' })
  ];
  const view = marketSnapshotsView({ ok: true, items: items, checked_at: '2026-12-27T00:30:00.000Z' });
  assert.equal(view.trend.length, 7);
  assert.equal(view.latest.date, '2026-12-27');
  assert.deepEqual(view.stats, { days: 7, firstDate: '2026-12-21', lastDate: '2026-12-27' });
});

test('marketSnapshotsView: empty and unavailable answers are distinguished with honest messages', () => {
  const empty = marketSnapshotsView({ ok: true, source: 'market_snapshots', reason: 'MARKET_SNAPSHOTS_EMPTY', checked_at: '2026-12-27T00:30:00.000Z', count: 0, items: [] });
  assert.equal(empty.available, true);
  assert.equal(empty.hasData, false);
  assert.equal(empty.message, MARKET_EMPTY_MESSAGE);
  assert.equal(empty.note, '아직 동기화된 외부 자료 스냅샷이 없습니다.');
  assert.equal(empty.checkedAt, '2026-12-27T00:30:00.000Z');
  assert.equal(empty.latest, null);
  assert.deepEqual(empty.trend, []);
  assert.equal(empty.stats, null);

  const missingTable = marketSnapshotsView({ ok: true, source: 'unavailable', reason: 'MARKET_SNAPSHOTS_TABLE_MISSING', checked_at: '2026-12-27T00:30:00.000Z', count: 0, items: [] });
  assert.equal(missingTable.available, true);
  assert.equal(missingTable.hasData, false);
  assert.equal(missingTable.message, MARKET_EMPTY_MESSAGE);
  assert.match(missingTable.note, /market_snapshots 테이블이 아직 없습니다/);

  // 행이 왔지만 전부 못 쓰는 모양이면 빈 상태 + 기본 메모.
  const allBad = marketSnapshotsView({ ok: true, items: [{ date: 'nope' }], checked_at: null });
  assert.equal(allBad.hasData, false);
  assert.equal(allBad.note, MARKET_EMPTY_MESSAGE);
  assert.equal(allBad.checkedAt, '');

  for (const body of [undefined, null, {}, [], 'nope', { ok: false, error: 'HTTP_500' }, { ok: 'yes' }, { ok: true }]) {
    const view = marketSnapshotsView(body);
    assert.equal(view.available, false, JSON.stringify(body));
    assert.equal(view.hasData, false);
    assert.equal(view.message, MARKET_UNAVAILABLE_MESSAGE);
    assert.equal(view.note, '');
    assert.equal(view.checkedAt, '');
    assert.equal(view.latest, null);
    assert.deepEqual(view.trend, []);
    assert.equal(view.stats, null);
  }
  assert.match(marketSnapshotsView({ ok: false, reason: 'MARKET_SNAPSHOTS_TIMEOUT' }).note, /응답이 늦어/);
  assert.match(marketSnapshotsView({ ok: false, reason: 'MARKET_SNAPSHOTS_UNAVAILABLE' }).note, /연결하지 못해/);

  assert.match(marketReasonNote('MARKET_SNAPSHOTS_TABLE_MISSING'), /테이블이 아직 없습니다/);
  assert.match(marketReasonNote('MARKET_SNAPSHOTS_NOT_CONFIGURED'), /환경변수/);
  assert.match(marketReasonNote('MARKET_SNAPSHOTS_TIMEOUT'), /응답이 늦어/);
  assert.match(marketReasonNote('MARKET_SNAPSHOTS_UNAVAILABLE'), /연결하지 못해/);
  assert.match(marketReasonNote('MARKET_SNAPSHOTS_INVALID'), /해석하지 못했습니다/);
  assert.match(marketReasonNote('MARKET_SNAPSHOTS_EMPTY'), /아직 동기화된/);
  assert.equal(marketReasonNote('ROLE_FORBIDDEN'), '');
  assert.equal(marketReasonNote(null), '');
  assert.equal(marketReasonNote(undefined), '');
});

test('menu-model: channels lists market-snapshots as partial with the exact source and summary phrase', () => {
  const channels = categoryById('channels');
  const item = channels.items.find((entry) => entry.key === 'market-snapshots');
  assert.ok(item, 'market-snapshots item exists');
  assert.equal(item.label, '외부 자료·환율·피드 상태');
  assert.equal(item.state, 'partial');
  assert.match(item.source, /collect_external\.py/);
  assert.match(item.source, /Supabase market_snapshots/);
  assert.match(item.source, /GET \/api\/operator\/market-snapshots/);
  assert.match(item.source, /최근 7일/);
  assert.match(item.source, /CNY→KRW 환율/);
  assert.match(item.source, /X 공개 반응 중복 제거 건수/);
  assert.match(item.source, /공개 피드 확인 시각·품절 수/);
  assert.match(item.source, /마이그레이션 적용·동기화 후 표시/);
  assert.equal(item.source.includes('라이브 확인'), false, 'not yet verified live in production');
  assert.equal(categoryItemKeys('channels').includes('market-snapshots'), true);
  assert.match(channels.summary, /외부 자료·환율·피드 상태/);
});

test('dashboard carries the market-snapshots block inside 04 채널·마케팅 with unique ids and no planned pill', async () => {
  const dashboard = await read('dashboard.html');
  const channelsStart = dashboard.indexOf('data-category-panel="channels"');
  const at = dashboard.indexOf('data-item="market-snapshots"');
  const docsStart = dashboard.indexOf('data-category-panel="docs"');
  assert.ok(channelsStart !== -1 && at > channelsStart && at < docsStart, 'market block sits in 04 채널·마케팅');
  const block = dashboard.slice(at, dashboard.indexOf('</section>', at));

  assert.match(block, /<h2>외부 자료 · 환율 · 피드 상태<\/h2>/);
  for (const id of [
    'kpiMarketFx', 'kpiMarketXPosts', 'kpiMarketFeedSoldOut',
    'marketFxSource', 'marketCollectedAt', 'marketFeedChecked', 'marketFeedSynced',
    'marketXQueries', 'marketTrendRows', 'marketNote'
  ]) {
    assert.ok(block.includes('id="' + id + '"'), 'missing id in block: ' + id);
  }
  assert.match(block, /<dt>CNY→KRW 환율<\/dt>/);
  assert.match(block, /<dt>X 공개 반응\(중복 제거\)<\/dt>/);
  assert.match(block, /<dt>공개 피드 품절<\/dt>/);
  assert.match(block, /<th>수집일<\/th><th>CNY→KRW<\/th><th>X 중복 제거<\/th><th>공개 피드 품절<\/th><th>피드 확인<\/th>/);
  assert.equal(/준비 중/.test(block), false, 'the block is not a planned placeholder');
  assert.match(block, /외부 자료·환율·피드 상태를 불러오는 중입니다\./);
  assert.match(dashboard, /<p class="cat-desc">[^<]*외부 자료·환율·피드 상태[^<]*<\/p>/);

  const ids = [...dashboard.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'element ids are unique');
});

test('app.js loads /market-snapshots through the operator BFF fail-safe and renders the market block', async () => {
  const app = await read('app.js');
  assert.match(app, /import \{ marketSnapshotsView \} from '\.\/market-model\.js'/);
  assert.ok(app.includes('marketSnapshotsView(body)'));
  assert.match(app, /request\("\/market-snapshots"\)/);
  assert.match(app, /function renderMarketSnapshots\(body\)/);
  assert.match(app, /function loadMarketSnapshots\(\)/);
  assert.match(app, /renderTable\("#marketTrendRows"/);
  assert.match(app, /setText\("#marketNote"/);
  for (const sel of [
    '#kpiMarketFx', '#kpiMarketXPosts', '#kpiMarketFeedSoldOut',
    '#marketFxSource', '#marketCollectedAt', '#marketFeedChecked', '#marketFeedSynced',
    '#marketXQueries', '#marketTrendRows', '#marketNote'
  ]) {
    assert.ok(app.includes('"' + sel + '"'), 'app.js binds ' + sel);
  }
  assert.match(app, /외부 자료·환율·피드 상태를 불러오지 못했습니다/);

  // refresh는 요약·파일럿·Shopify·활동 로그·Cafe24와 함께 외부 자료를 부르고,
  // 연결 배지 조건에 시장 스냅샷을 넣는다.
  const refresh = app.slice(app.indexOf('function refresh()'), app.indexOf('/* 헤더 커밋 배지'));
  assert.match(refresh, /Promise\.all\(\[loadSummary\(\), loadPilotBoard\(\), loadShopifyStatus\(\), loadAuditLog\(\), loadCafe24Catalog\(\), loadMarketSnapshots\(\), loadRestockWaitlist\(\)\]\)/);
  assert.match(refresh, /var market = all\[5\]/);
  assert.match(refresh, /if \(summary\.auth \|\| pilot\.auth \|\| shopify\.auth \|\| audit\.auth \|\| market\.auth \|\| restock\.auth\) return backToLogin\(\);/);
  assert.match(refresh, /if \(result\.ok && summary\.ok && pilot\.ok && shopify\.ok && audit\.ok && market\.ok && restock\.ok\) \{/);
  assert.match(refresh, /if \(!market\.ok\)/);
  assert.match(refresh, /market\.code \|\| "UNKNOWN"/);

  // 렌더 함수는 HTML 문자열을 넣지 않는다(textContent·createElement만).
  const renderFn = app.slice(app.indexOf('function renderMarketSnapshots(body)'), app.indexOf('function loadMarketSnapshots()'));
  assert.equal(renderFn.includes('innerHTML'), false);
  assert.equal(renderFn.includes('insertAdjacentHTML'), false);
  assert.equal(renderFn.includes('document.write'), false);
});

test('market-model.js stays pure and ships no personal data', async () => {
  const model = await read('market-model.js');
  for (const banned of ['document.', 'window.', 'fetch(', 'localStorage', 'sessionStorage', 'innerHTML']) {
    assert.equal(model.includes(banned), false, 'market-model.js must stay pure: ' + banned);
  }
  assert.equal(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(model), false);
  assert.equal(/01[016789]-?\d{3,4}-?\d{4}/.test(model), false);
});
