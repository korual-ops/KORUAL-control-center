/* /api/quote — 요청한 서비스와 업체의 서비스 범위를 맞춘다 (진단 D13).
 *
 * 예전에는 조회가 active·verified·지역만 봤고 request.service는 응답 어디에도 쓰이지
 * 않았다. 업체가 등록되는 순간 "입주청소" 요청에 이사 업체나 타월 B2B 업체가 비교
 * 후보로 나올 수 있었고, 지역만 맞으면 어떤 서비스든 같은 업체가 나왔다.
 *
 * 두 층을 고정한다.
 *   1) 규칙(platform/lib/service-matching.mjs) — 정규화·별칭·구체성·오탐 차단
 *   2) 배선(platform/api/quote.js) — 카테고리를 정하고, 그 카테고리를 맡는 업체만 조회
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuoteHandler } from '../api/quote.js';
import {
  normalizeServiceText,
  providerOffersCategory,
  resolveServiceCategory,
  serviceCategoryFilter,
} from '../lib/service-matching.mjs';

/** 운영 DB(2026-12-17 확인)의 활성 카테고리 6건과 같은 값. */
const CATEGORIES = [
  { id: 'eefed753-1b4e-4137-a341-5d8052f05506', slug: 'move-in-cleaning', name: '입주청소', active: true },
  { id: '15ff8e50-afc2-4d0c-a8bd-0c7c8610c2b1', slug: 'moving', name: '이사', active: true },
  { id: '550fd106-7ed5-4a64-98de-b6d4f47c9d0e', slug: 'water-purifier', name: '정수기 렌탈', active: true },
  { id: '5918e2c9-9a9b-4f98-91b3-b3a02f009d10', slug: 'aircon-cleaning', name: '에어컨 청소', active: true },
  { id: '8713066f-89d2-4b24-8dfb-db6805c2ea88', slug: 'internet-tv', name: '인터넷/TV', active: true },
  { id: '8f1148c5-7adc-4b51-b8c1-597752ff1d3c', slug: 'grout-coating', name: '줄눈/코팅', active: true },
];

const CLEANING = CATEGORIES[0].id;
const MOVING = CATEGORIES[1].id;
const AIRCON = CATEGORIES[3].id;

const silentLog = { warn() {}, error() {}, info() {} };

/** PostgREST를 테이블 이름으로 흉내 낸다. service_categories 기본값과 provider_id in.(...) 필터를 따른다. */
function stubFetch(tables, calls) {
  return async (url) => {
    calls.push(String(url));
    const href = String(url);
    const table = href.split('/rest/v1/')[1].split('?')[0];
    let rows = table === 'service_categories' ? CATEGORIES : tables[table] || [];
    if (table === 'provider_quotes') {
      const filter = /^in\.\((.*)\)$/.exec(new URL(href).searchParams.get('provider_id') || '');
      if (filter) {
        const asked = new Set(filter[1].split(','));
        rows = rows.filter((row) => asked.has(row.provider_id));
      }
    }
    return { ok: true, status: 200, json: async () => rows };
  };
}

async function call(body, tables, calls) {
  const handler = createQuoteHandler({
    env: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'test-key' },
    fetchImpl: stubFetch(tables || {}, calls || []),
    log: silentLog,
  });
  const res = {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
  await handler.handle({ method: 'POST', body, query: {}, headers: {} }, res);
  return res;
}

function quote(providerId, amount) {
  return {
    id: 'q-' + providerId,
    provider_id: providerId,
    status: 'SUBMITTED',
    total_amount: amount,
    currency: 'KRW',
    quote_expires_at: '2099-01-01T00:00:00.000Z',
    quality_score: 70,
  };
}

/* ---- 규칙 ----------------------------------------------------------------- */

test('normalisation puts spacing and punctuation in one place', () => {
  assert.equal(normalizeServiceText('  입주 청소 '), '입주청소');
  assert.equal(normalizeServiceText('인터넷/TV'), '인터넷tv');
  assert.equal(normalizeServiceText('줄눈·코팅'), '줄눈코팅');
  assert.equal(normalizeServiceText('AIRCON Cleaning!'), 'airconcleaning');
  assert.equal(normalizeServiceText(null), '');
});

test('the category name, its slug and its synonyms all resolve to it', () => {
  const cases = [
    ['입주청소', 'move-in-cleaning'],
    ['move-in-cleaning', 'move-in-cleaning'],
    ['입주 청소', 'move-in-cleaning'],
    ['이사청소', 'move-in-cleaning'],
    ['포장이사', 'moving'],
    ['원룸이사', 'moving'],
    ['이사', 'moving'],
    ['정수기', 'water-purifier'],
    ['정수기렌탈', 'water-purifier'],
    ['에어컨 청소', 'aircon-cleaning'],
    ['에어컨', 'aircon-cleaning'],
    ['인터넷TV', 'internet-tv'],
    ['IPTV', 'internet-tv'],
    ['줄눈코팅', 'grout-coating'],
    ['줄눈', 'grout-coating'],
  ];
  for (const [text, slug] of cases) {
    const found = resolveServiceCategory(text, CATEGORIES);
    assert.equal(found?.slug, slug, `"${text}" → ${found?.slug || 'null'} (기대: ${slug})`);
  }
});

test('a free sentence finds the service it talks about', () => {
  assert.equal(resolveServiceCategory('20평 아파트 입주청소 견적 문의', CATEGORIES)?.slug, 'move-in-cleaning');
  assert.equal(resolveServiceCategory('다음 주에 에어컨 청소 좀 받고 싶어요', CATEGORIES)?.slug, 'aircon-cleaning');
  assert.equal(resolveServiceCategory('원룸 이사 견적 주세요', CATEGORIES)?.slug, 'moving');
});

test('a specific service is not swallowed by a generic word', () => {
  // '청소'는 입주청소의 weak 별칭이지만 '에어컨청소'가 더 길고 세다.
  assert.equal(resolveServiceCategory('에어컨청소', CATEGORIES)?.slug, 'aircon-cleaning');
  // '이사'는 이사의 별칭이지만 '이사청소'는 입주청소다.
  assert.equal(resolveServiceCategory('이사청소', CATEGORIES)?.slug, 'move-in-cleaning');
  // 일반어만 있는 문장은 일반어가 가리키는 쪽으로 간다.
  assert.equal(resolveServiceCategory('아파트 청소 견적', CATEGORIES)?.slug, 'move-in-cleaning');
});

test('another subject with the same letters is not a service request', () => {
  // '청소기'(가전) 수리는 청소 서비스가 아니다.
  assert.equal(resolveServiceCategory('청소기 수리', CATEGORIES), null);
  assert.equal(resolveServiceCategory('공기청정기 렌탈', CATEGORIES), null);
  assert.equal(resolveServiceCategory('자동차 코팅', CATEGORIES), null);
  assert.equal(resolveServiceCategory('이사회 준비', CATEGORIES), null);
});

test('a short Latin alias counts only as a whole word, so TV installation is found but iptv-like words are not', () => {
  assert.equal(resolveServiceCategory('TV 설치', CATEGORIES)?.slug, 'internet-tv');
  assert.equal(resolveServiceCategory('TV 교체', CATEGORIES)?.slug, 'internet-tv');
  assert.equal(resolveServiceCategory('TV설치', CATEGORIES)?.slug, 'internet-tv');
  assert.equal(resolveServiceCategory('거실 tv 설치 문의', CATEGORIES)?.slug, 'internet-tv');
  // A TV inside another Latin word is not a word of its own.
  assert.equal(resolveServiceCategory('iptv', CATEGORIES)?.slug, 'internet-tv', 'has its own alias');
  assert.equal(resolveServiceCategory('iptv 셋톱박스', CATEGORIES)?.slug, 'internet-tv', 'has its own alias');
  assert.equal(resolveServiceCategory('atv 헬멧', CATEGORIES), null);
});

test('a service the marketplace does not have resolves to nothing', () => {
  assert.equal(resolveServiceCategory('펫시터', CATEGORIES), null);
  assert.equal(resolveServiceCategory('', CATEGORIES), null);
  assert.equal(resolveServiceCategory('인터넷 강의', CATEGORIES)?.slug, 'internet-tv', '인터넷은 걸리지만 다른 카테고리보다 세지 않다');
  assert.equal(resolveServiceCategory('입주청소', []), null, '카테고리가 없으면 아무것도 고르지 않는다');
  assert.equal(
    resolveServiceCategory('입주청소', [{ ...CATEGORIES[0], active: false }]),
    null,
    '비활성 카테고리는 고르지 않는다'
  );
});

test('a provider offers a category only when the id is in its list', () => {
  assert.equal(providerOffersCategory({ service_category_ids: [CLEANING, AIRCON] }, CLEANING), true);
  assert.equal(providerOffersCategory({ service_category_ids: [AIRCON] }, CLEANING), false);
  assert.equal(providerOffersCategory({ service_category_ids: [] }, CLEANING), false, '빈 목록은 서비스 없음');
  assert.equal(providerOffersCategory({}, CLEANING), false);
  assert.equal(providerOffersCategory(null, CLEANING), false);
  assert.equal(serviceCategoryFilter(CLEANING), `cs.{${CLEANING}}`);
});

/* ---- 배선 ----------------------------------------------------------------- */

test('a provider that does not offer the requested service is not a candidate', async () => {
  const calls = [];
  const res = await call(
    { action: 'quotes', request: { service: '입주청소', region: '인천 영종도' } },
    {
      providers: [
        { id: 'p-clean', business_name: '클린하우스', region: '인천 영종도', service_category_ids: [CLEANING] },
        { id: 'p-aircon', business_name: '에어컨박사', region: '인천 영종도', service_category_ids: [AIRCON] },
        { id: 'p-none', business_name: '타월 B2B', region: '인천 영종도', service_category_ids: [] },
      ],
      provider_quotes: [quote('p-clean', 180000), quote('p-aircon', 90000), quote('p-none', 5000)],
    },
    calls
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.quotes.length, 1, '서비스가 맞는 업체의 견적만 남는다');
  assert.equal(res.body.quotes[0].provider_name, '클린하우스');
  assert.equal(res.body.quotes[0].total_amount, 180000);
});

test('the service filter is on the query, and the result is checked once more', async () => {
  const calls = [];
  const res = await call(
    { action: 'quotes', request: { service: '에어컨 청소', region: '인천' } },
    {
      // 서버 필터가 먹지 않아 무관 업체가 함께 와도 응답에 새지 않아야 한다.
      providers: [
        { id: 'p-clean', business_name: '클린하우스', service_category_ids: [CLEANING] },
        { id: 'p-aircon', business_name: '에어컨박사', service_category_ids: [AIRCON] },
      ],
      provider_quotes: [quote('p-clean', 180000), quote('p-aircon', 90000)],
    },
    calls
  );

  const providerCall = new URL(calls.find((url) => url.includes('/providers')));
  assert.equal(providerCall.searchParams.get('service_category_ids'), `cs.{${AIRCON}}`);
  assert.equal(providerCall.searchParams.get('active'), 'eq.true');
  assert.equal(providerCall.searchParams.get('verified'), 'eq.true');
  assert.match(providerCall.searchParams.get('or'), /region\.ilike\.\*인천\*/, '지역 조건은 그대로 남는다');
  assert.deepEqual(res.body.quotes.map((q) => q.provider_name), ['에어컨박사']);
});

test('a request with only a free sentence still matches the service', async () => {
  const calls = [];
  const res = await call(
    { action: 'quotes', request: { raw: '20평 아파트 입주청소 견적 문의', region: '인천 영종도' } },
    {
      providers: [{ id: 'p-clean', business_name: '클린하우스', service_category_ids: [CLEANING] }],
      provider_quotes: [quote('p-clean', 180000)],
    },
    calls
  );
  assert.equal(res.body.quotes.length, 1);
  const providerCall = new URL(calls.find((url) => url.includes('/providers')));
  assert.equal(providerCall.searchParams.get('service_category_ids'), `cs.{${CLEANING}}`);
});

test('an unsupported service is said plainly, and no provider is queried', async () => {
  const calls = [];
  const res = await call({ action: 'quotes', request: { service: '펫시터', region: '인천' } }, {}, calls);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.quotes, []);
  assert.equal(res.body.notice, 'SERVICE_NOT_COVERED');
  assert.equal(res.body.intent_quality, 'needs_info');
  assert.deepEqual(res.body.supported_services, ['입주청소', '이사', '정수기 렌탈', '에어컨 청소', '인터넷/TV', '줄눈/코팅']);
  assert.equal(calls.some((url) => url.includes('/providers')), false, '무관 업체를 지역으로 긁어오지 않는다');
});

test('region-only matching still returns nothing when the region has no partner', async () => {
  const calls = [];
  const res = await call(
    { action: 'quotes', request: { service: '입주청소', region: '제주' } },
    { providers: [], provider_quotes: [] },
    calls
  );
  assert.deepEqual(res.body.quotes, []);
  assert.equal(res.body.notice, 'NO_ELIGIBLE_PROVIDER');
});
