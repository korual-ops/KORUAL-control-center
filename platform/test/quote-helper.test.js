/* AI 견적 도우미 — 대화에서 B2B 견적 의도·수량을 읽어 기존 견적 폼으로 잇는다.
 *
 * 지켜야 할 것:
 *  1. 견적 제안은 B2B 견적 의도가 분명할 때만 뜬다(일반 가격·구성 질문에는 뜨지 않는다).
 *  2. 수량은 단가표 선택지(10·30·50·100장)에 있는 값만 고르고, 모자라면 요청 이하 최대값.
 *  3. 링크로 옮기는 메모는 허용 목록 낱말뿐 — 이메일·전화번호·임의의 대화 내용은 URL에 없다.
 *  4. 상품 페이지는 같은 허용 목록으로 다시 검증하고, 미리 채우기만 한다(자동 제출 없음).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { publicCatalog } from '../lib/catalog.mjs';

const source = await readFile(new URL('../quote-helper.js', import.meta.url), 'utf8');
const storefrontSource = await readFile(new URL('../storefront.js', import.meta.url), 'utf8');
const aiSource = await readFile(new URL('../ai.js', import.meta.url), 'utf8');
const productHtml = await readFile(new URL('../product.html', import.meta.url), 'utf8');
const aiHtml = await readFile(new URL('../ai.html', import.meta.url), 'utf8');
const aiCss = await readFile(new URL('../ai.css', import.meta.url), 'utf8');
const build = await readFile(new URL('../build.mjs', import.meta.url), 'utf8');

const CATALOG = publicCatalog();
const QUANTITIES = CATALOG.b2b.tiers.map((tier) => tier.quantity);

const context = vm.createContext({ URLSearchParams, Event });
vm.runInContext(source, context, { filename: 'quote-helper.js' });
const helper = context.KorualQuoteHelper;

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

/** /ai와 /product 두 스크립트를 함께 올린 브라우저와 같은 순서의 컨텍스트. */
function storefrontContext() {
  const ctx = vm.createContext({ URLSearchParams, Event });
  vm.runInContext(source, ctx, { filename: 'quote-helper.js' });
  vm.runInContext(storefrontSource, ctx, { filename: 'storefront.js' });
  return ctx.KorualStorefront;
}

/* ---- 수량·수량 선택지 --------------------------------------------------- */

test('허용 수량은 단가표(B2B_TIERS)와 같고, product.html의 선택지도 그 값이다', () => {
  assert.deepEqual(plain(helper.QUOTE_QUANTITIES), QUANTITIES);
  assert.deepEqual(plain(helper.QUOTE_QUANTITIES), [10, 30, 50, 100]);
  assert.match(productHtml, /<select name="quantity" id="quoteQuantity" required>/);
  assert.match(productHtml, /<option value="10">10장 견적<\/option>/);
  // 메모 입력칸은 300자 제한 — storefront.js가 자르는 값과 같다.
  assert.match(productHtml, /<textarea name="memo" maxlength="300"/);
  assert.equal(helper.MEMO_MAX_LENGTH, 300);
});

test('수량 표기: 숫자·한글 수사·pcs를 읽고, 수량이 아니면 null', () => {
  const cases = [
    ['100장', 100, '100장'],
    ['500 장', 500, '500장'],
    ['1,000장', 1000, '1,000장'],
    ['1000pcs', 1000, '1000pcs'],
    ['1000 PCS 주세요', 1000, '1000pcs'],
    ['30pc', 30, '30pc'],
    ['천장', 1000, '천장'],
    ['백 장', 100, '백장'],
    ['오백장', 500, '오백장'],
    ['이백장', 200, '이백장'],
    ['100장 견적', 100, '100장'],
    ['30장 말고 100장', 100, '100장']
  ];
  for (const [text, number, raw] of cases) {
    assert.deepEqual(plain(helper.parseQuantity(text)), { number, raw }, text);
  }
  for (const text of ['', '안녕하세요', '100', '가격이 궁금해요', '2027-01-02', '100pieces', '0장', null, undefined, 42]) {
    assert.equal(helper.parseQuantity(text), null, String(text));
  }
});

test('요청 수량은 단가표에서 요청 이하 가장 큰 값으로, 10장 미만이면 선택 없음', () => {
  assert.equal(helper.mapQuantity(100), 100);
  assert.equal(helper.mapQuantity(30), 30);
  assert.equal(helper.mapQuantity(75), 50);
  assert.equal(helper.mapQuantity(49), 30);
  assert.equal(helper.mapQuantity(10), 10);
  assert.equal(helper.mapQuantity(9), null);
  assert.equal(helper.mapQuantity(5), null);
  assert.equal(helper.mapQuantity(1000), 100);
  assert.equal(helper.mapQuantity(300), 100);
  assert.equal(helper.mapQuantity('abc'), null);
  assert.equal(helper.mapQuantity(NaN), null);
});

/* ---- 견적 의도 판단 ----------------------------------------------------- */

test('견적 의도는 B2B·견적·납품·도매·대량 말이 있거나, 숙박 맥락에 수량이 있을 때만', () => {
  for (const text of ['호텔 100장 견적', 'B2B 100장 단가는 얼마야?', '호텔·숙소에 납품하려면 어떻게 해?', '도매 문의', '대량 구매', '호텔 100장', '모텔인데 30장 필요해요', 'wholesale price', 'bulk order']) {
    assert.equal(helper.hasQuoteIntent(text), true, text);
  }
  for (const text of ['호텔 타월 가격과 구성 알려줘', 'KORUAL 타월은 어떤 소재인가요?', '100장 사고 싶어요', '재입고 알림은 어떻게 신청해?', '배송과 출고 기간은 얼마나 걸려?', '100장', '', null]) {
    assert.equal(helper.hasQuoteIntent(text), false, String(text));
  }
});

test('요청 메모는 대화에 실제로 있는 허용 낱말만, 먼저 나온 순서로 최대 3개', () => {
  assert.equal(helper.memoHint('호텔 100장 견적'), '호텔');
  assert.equal(helper.memoHint('호텔·숙소에 납품하려면 어떻게 해?'), '호텔·숙소 납품');
  assert.equal(helper.memoHint('모텔 로비용 50장 견적'), '모텔·로비');
  assert.equal(helper.memoHint('객실용 흰색 30장'), '객실·흰색');
  assert.equal(helper.memoHint('호텔 숙소 모텔 펜션 100장 견적'), '호텔·숙소·모텔');
  assert.equal(helper.memoHint('B2B 100장 단가는 얼마야?'), null);
  assert.equal(helper.memoHint('납품만 말했어요'), null);
  assert.equal(helper.memoHint(null), null);
  // 대화에 없는 낱말은 메모에 들어가지 않는다.
  assert.equal(helper.memoHint('리조트 100장 견적').includes('호텔'), false);
});

test('sanitizeMemo: 허용 목록 밖의 글자·개인정보가 섞이면 통째로 버린다', () => {
  assert.equal(helper.sanitizeMemo('호텔·숙소 납품'), '호텔·숙소 납품');
  assert.equal(helper.sanitizeMemo('호텔'), '호텔');
  assert.equal(helper.sanitizeMemo('  모텔·모텔  '), '모텔');
  assert.equal(helper.sanitizeMemo('객실 흰색 납품'), '객실·흰색 납품');
  assert.equal(helper.sanitizeMemo('호텔·숙소·모텔·펜션'), null);
  assert.equal(helper.sanitizeMemo('납품'), null);
  assert.equal(helper.sanitizeMemo('호텔 100장 견적'), null);
  assert.equal(helper.sanitizeMemo('홍길동 010-1234-5678'), null);
  assert.equal(helper.sanitizeMemo('test@example.com'), null);
  assert.equal(helper.sanitizeMemo('<script>alert(1)</script>'), null);
  assert.equal(helper.sanitizeMemo(''), null);
  assert.equal(helper.sanitizeMemo('   '), null);
  assert.equal(helper.sanitizeMemo('가'.repeat(81)), null);
  assert.equal(helper.sanitizeMemo(null), null);
  assert.equal(helper.sanitizeMemo(undefined), null);
  assert.equal(helper.sanitizeMemo(100), null);
});

/* ---- 링크 만들기 -------------------------------------------------------- */

test('견적 링크는 상대 경로이고 단가표 수량·허용 메모만 싣는다', () => {
  assert.equal(helper.buildQuoteUrl({ quantity: 100 }), '/product?quantity=100#quoteForm');
  assert.equal(helper.buildQuoteUrl({ quantity: 30, memo: '호텔' }), '/product?quantity=30&memo=' + encodeURIComponent('호텔') + '#quoteForm');
  assert.equal(helper.buildQuoteUrl({ memo: '호텔·숙소 납품' }), '/product?memo=' + encodeURIComponent('호텔·숙소 납품') + '#quoteForm');
  assert.equal(helper.buildQuoteUrl({}), '/product#quoteForm');
  assert.equal(helper.buildQuoteUrl(), '/product#quoteForm');
  // 단가표에 없는 수량·허용 밖 메모는 링크에 들어가지 않는다.
  assert.equal(helper.buildQuoteUrl({ quantity: 25, memo: '홍길동 010-1234-5678' }), '/product#quoteForm');
  assert.equal(helper.buildQuoteUrl({ quantity: '100' }), '/product?quantity=100#quoteForm');
  for (const url of [helper.buildQuoteUrl({ quantity: 100, memo: '호텔' }), helper.buildQuoteUrl({})]) {
    assert.equal(url.startsWith('/product'), true);
    assert.equal(url.includes('//'), false);
    assert.equal(url.includes('#quoteForm'), true);
  }
});

test('받는 쪽 parseQuotePrefill: 정확한 수량만, 허용 메모만 통과시킨다', () => {
  assert.deepEqual(plain(helper.parseQuotePrefill('?quantity=100&memo=' + encodeURIComponent('호텔 납품'))), { quantity: 100, memo: '호텔 납품' });
  assert.deepEqual(plain(helper.parseQuotePrefill('?quantity=30')), { quantity: 30, memo: null });
  assert.deepEqual(plain(helper.parseQuotePrefill('?memo=' + encodeURIComponent('호텔·로비'))), { quantity: null, memo: '호텔·로비' });
  assert.deepEqual(plain(helper.parseQuotePrefill('?quantity=100#quoteForm')), { quantity: 100, memo: null });
  assert.deepEqual(plain(helper.parseQuotePrefill('')), { quantity: null, memo: null });
  assert.deepEqual(plain(helper.parseQuotePrefill(undefined)), { quantity: null, memo: null });
  assert.deepEqual(plain(helper.parseQuotePrefill(null)), { quantity: null, memo: null });
  for (const search of ['?quantity=25', '?quantity=5', '?quantity=100abc', '?quantity=-30', '?quantity=', '?quantity=1e2', '?quantity=010000']) {
    assert.equal(helper.parseQuotePrefill(search).quantity, null, search);
  }
  for (const memo of ['홍길동 010-1234-5678', 'test@example.com', '<b>호텔</b>', '호텔 100장', '자유롭게 쓴 문장']) {
    assert.equal(helper.parseQuotePrefill('?memo=' + encodeURIComponent(memo)).memo, null, memo);
  }
});

/* ---- 대화 → 제안 -------------------------------------------------------- */

test('대화에서 견적 의도·수량·메모를 읽어 링크를 만든다', () => {
  const offer = plain(helper.detectQuoteOpportunity(['호텔 100장 견적']));
  assert.deepEqual(Object.keys(offer).sort(), ['memo_hint', 'quantity', 'quantity_raw', 'url']);
  assert.equal(offer.quantity, 100);
  assert.equal(offer.quantity_raw, '100장');
  assert.equal(offer.memo_hint, '호텔');
  assert.equal(offer.url, '/product?quantity=100&memo=' + encodeURIComponent('호텔') + '#quoteForm');

  const alone = plain(helper.detectQuoteOpportunity(['B2B 100장 단가는 얼마야?']));
  assert.equal(alone.quantity, 100);
  assert.equal(alone.memo_hint, null);
  assert.equal(alone.url, '/product?quantity=100#quoteForm');

  const noQty = plain(helper.detectQuoteOpportunity(['호텔·숙소에 납품하려면 어떻게 해?']));
  assert.equal(noQty.quantity, null);
  assert.equal(noQty.quantity_raw, null);
  assert.equal(noQty.memo_hint, '호텔·숙소 납품');
  assert.equal(noQty.url, '/product?memo=' + encodeURIComponent('호텔·숙소 납품') + '#quoteForm');

  const korean = plain(helper.detectQuoteOpportunity(['천장 견적 주세요']));
  assert.equal(korean.quantity, 100);
  assert.equal(korean.quantity_raw, '천장');
  assert.equal(korean.url, '/product?quantity=100#quoteForm');

  const pcs = plain(helper.detectQuoteOpportunity(['1000pcs 견적']));
  assert.equal(pcs.quantity, 100);
  assert.equal(pcs.quantity_raw, '1000pcs');
  assert.equal(pcs.url, '/product?quantity=100#quoteForm');

  const tooSmall = plain(helper.detectQuoteOpportunity(['5장 견적']));
  assert.equal(tooSmall.quantity, null);
  assert.equal(tooSmall.quantity_raw, '5장');
  assert.equal(tooSmall.url, '/product#quoteForm');

  const stayOnly = plain(helper.detectQuoteOpportunity(['호텔인데 50장 필요해요']));
  assert.equal(stayOnly.quantity, 50);
  assert.equal(stayOnly.memo_hint, '호텔');
});

test('대화 전체를 본다: 앞 메시지의 의도·수량, 뒤 메시지의 정정 수량', () => {
  const corrected = plain(helper.detectQuoteOpportunity(['호텔 100장 견적', '아니 50장으로 할게요']));
  assert.equal(corrected.quantity, 50);
  assert.equal(corrected.quantity_raw, '50장');
  assert.equal(corrected.memo_hint, '호텔');

  const split = plain(helper.detectQuoteOpportunity(['호텔입니다', '견적 부탁드려요']));
  assert.equal(split.quantity, null);
  assert.equal(split.memo_hint, '호텔');
  assert.equal(split.url, '/product?memo=' + encodeURIComponent('호텔') + '#quoteForm');

  const lateQty = plain(helper.detectQuoteOpportunity(['숙소 30장 견적 문의', '연락 기다릴게요']));
  assert.equal(lateQty.quantity, 30);
  assert.equal(lateQty.memo_hint, '숙소');
});

test('견적 의도가 없으면 제안하지 않는다', () => {
  for (const messages of [
    [],
    [''],
    ['호텔 타월 가격과 구성 알려줘'],
    ['재입고 알림은 어떻게 신청해?'],
    ['100장 사고 싶어요'],
    [null, undefined, 42, ''],
    '호텔 100장 견적',
    null,
    undefined
  ]) {
    assert.equal(helper.detectQuoteOpportunity(messages), null, JSON.stringify(messages));
  }
});

test('개인정보는 메모·링크로 옮겨지지 않는다', () => {
  const offer = plain(helper.detectQuoteOpportunity([
    '호텔 100장 견적 부탁드려요. 담당자 김지배 010-1234-5678, test@example.com, 인천 중구 운서동 1234'
  ]));
  assert.equal(offer.quantity, 100);
  assert.equal(offer.memo_hint, '호텔');
  assert.equal(offer.url, '/product?quantity=100&memo=' + encodeURIComponent('호텔') + '#quoteForm');
  for (const leaked of ['010', '1234', '@', 'test', '김지배', '운서동', '%EA%B9%80']) {
    assert.equal(offer.url.includes(leaked), false, leaked + ' must not appear in ' + offer.url);
  }
  // 대화에 메모 낱말이 없으면 이메일·전화만 남은 대화라도 링크에는 수량만.
  const onlyPii = plain(helper.detectQuoteOpportunity(['B2B 견적 30장, 연락은 010-9876-5432로']));
  assert.equal(onlyPii.memo_hint, null);
  assert.equal(onlyPii.url, '/product?quantity=30#quoteForm');
});

/* ---- 상품 페이지: 미리 채우기 -------------------------------------------- */

function fakeSelect(values, initial) {
  const changed = [];
  const select = {
    options: values.map((value) => ({ value: String(value) })),
    value: String(initial),
    dispatchEvent(event) { changed.push(event.type); return true; }
  };
  return { select, changed };
}

test('상품 페이지: 수량 선택·메모를 채우고 change를 보내 요약을 갱신한다(제출은 안 함)', () => {
  const store = storefrontContext();
  const { select, changed } = fakeSelect([10, 30, 50, 100], 10);
  const memoField = { value: '' };
  const scrolls = [];
  const formNode = { scrollIntoView(options) { scrolls.push({ behavior: options.behavior, block: options.block }); } };
  const search = '?quantity=100&memo=' + encodeURIComponent('호텔 납품');
  const result = plain(store.applyQuotePrefill(search, select, memoField, formNode));
  assert.deepEqual(result, { applied: true, quantity: 100, memo: '호텔 납품' });
  assert.equal(select.value, '100');
  assert.deepEqual(changed, ['change']);
  assert.equal(memoField.value, '호텔 납품');
  assert.deepEqual(scrolls, [{ behavior: 'smooth', block: 'start' }]);

  // 미리 채우기 함수 안에는 제출(fetch/submit)이 없다.
  const fnBody = storefrontSource.slice(storefrontSource.indexOf('function applyQuotePrefill'), storefrontSource.indexOf('function readForm'));
  assert.equal(fnBody.includes('fetch('), false);
  assert.equal(fnBody.includes('submit('), false);
  assert.equal(fnBody.includes('requestSubmit'), false);
});

test('상품 페이지: 이미 쓴 메모는 덮지 않고, 없는 선택지·허용 밖 값은 무시한다', () => {
  const store = storefrontContext();

  // 사용자가 이미 메모를 써 두었으면 수량만 채운다.
  const a = fakeSelect([10, 30, 50, 100], 10);
  const typedMemo = { value: '기존에 쓴 메모' };
  const scrolls = [];
  const partly = plain(store.applyQuotePrefill('?quantity=30&memo=' + encodeURIComponent('호텔'), a.select, typedMemo, { scrollIntoView(o) { scrolls.push(o); } }));
  assert.deepEqual(partly, { applied: true, quantity: 30, memo: null });
  assert.equal(a.select.value, '30');
  assert.equal(typedMemo.value, '기존에 쓴 메모');
  assert.equal(scrolls.length, 1);

  // 선택지에 없는 수량은 값도 change도 없다.
  const b = fakeSelect([10], 10);
  const memoB = { value: '' };
  const scrollB = [];
  const noOption = plain(store.applyQuotePrefill('?quantity=100', b.select, memoB, { scrollIntoView(o) { scrollB.push(o); } }));
  assert.deepEqual(noOption, { applied: false, quantity: null, memo: null });
  assert.equal(b.select.value, '10');
  assert.deepEqual(b.changed, []);
  assert.equal(scrollB.length, 0);

  // 허용 밖 메모·단가표 밖 수량은 아무것도 채우지 않는다.
  const c = fakeSelect([10, 30, 50, 100], 10);
  const memoC = { value: '' };
  const scrollC = [];
  const rejected = plain(store.applyQuotePrefill('?quantity=25&memo=' + encodeURIComponent('홍길동 010-1234-5678'), c.select, memoC, { scrollIntoView(o) { scrollC.push(o); } }));
  assert.deepEqual(rejected, { applied: false, quantity: null, memo: null });
  assert.equal(memoC.value, '');
  assert.equal(scrollC.length, 0);

  // 메모만 있는 링크: 수량은 그대로, 메모만 채운다.
  const d = fakeSelect([10, 30, 50, 100], 10);
  const memoD = { value: '' };
  const memoOnly = plain(store.applyQuotePrefill('?memo=' + encodeURIComponent('모텔·로비'), d.select, memoD, null));
  assert.deepEqual(memoOnly, { applied: true, quantity: null, memo: '모텔·로비' });
  assert.equal(d.select.value, '10');
  assert.equal(memoD.value, '모텔·로비');
  assert.deepEqual(d.changed, []);

  // 아무 파라미터도 없으면 아무 일도 없다.
  const e = fakeSelect([10, 30, 50, 100], 10);
  assert.deepEqual(plain(store.applyQuotePrefill('', e.select, { value: '' }, null)), { applied: false, quantity: null, memo: null });
});

test('상품 페이지: 메모 입력칸이 없거나 견적 도우미 스크립트가 없어도 페이지는 그대로 동작한다', () => {
  const store = storefrontContext();
  const a = fakeSelect([10, 30, 50, 100], 10);
  const noField = plain(store.applyQuotePrefill('?quantity=50&memo=' + encodeURIComponent('호텔'), a.select, null, null));
  assert.deepEqual(noField, { applied: true, quantity: 50, memo: null });
  assert.equal(a.select.value, '50');

  // quote-helper.js가 로드되지 않은 경우(캐시된 옛 배포 등)에는 조용히 넘어간다.
  const bare = vm.createContext({ URLSearchParams, Event });
  vm.runInContext(storefrontSource, bare, { filename: 'storefront.js' });
  const b = fakeSelect([10, 30, 50, 100], 10);
  const memo = { value: '' };
  const none = plain(bare.KorualStorefront.applyQuotePrefill('?quantity=100&memo=' + encodeURIComponent('호텔'), b.select, memo, null));
  assert.deepEqual(none, { applied: false, quantity: null, memo: null });
  assert.equal(b.select.value, '10');
  assert.equal(memo.value, '');
});

/* ---- /ai 화면: 견적 도우미 카드 ------------------------------------------ */

test('/ai 페이지와 상품 페이지가 견적 도우미를 싣는 순서·요소·스타일', () => {
  // quote-helper.js가 두 화면 모두에서 주 스크립트보다 먼저 온다.
  const aiHelper = aiHtml.indexOf('src="/quote-helper.js"');
  const aiMain = aiHtml.indexOf('src="/ai.js"');
  assert.ok(aiHelper !== -1 && aiMain !== -1 && aiHelper < aiMain, 'ai.html: quote-helper.js must load before ai.js');
  const productHelper = productHtml.indexOf('src="/quote-helper.js"');
  const productMain = productHtml.indexOf('src="/storefront.js"');
  assert.ok(productHelper !== -1 && productMain !== -1 && productHelper < productMain, 'product.html: quote-helper.js must load before storefront.js');

  assert.match(aiHtml, /<div id="aiQuoteCta" class="ai-quote-cta" role="region" aria-label="AI 견적 도우미" hidden><\/div>/);
  assert.match(build, /'quote-helper\.js'/);
  assert.match(aiCss, /\.ai-quote-cta\{/);
  assert.match(aiCss, /\.ai-quote-cta\[hidden\]\{display:none\}/);
  assert.match(aiCss, /\.ai-quote-link\{/);

  // ai.js는 견적 도우미를 실제로 부르고, 링크는 상대 경로 href + textContent로만 만든다.
  assert.match(aiSource, /globalThis\.KorualQuoteHelper/);
  assert.match(aiSource, /detectQuoteOpportunity\(texts\)/);
  assert.match(aiSource, /getElementById\('aiQuoteCta'\)/);
  assert.match(aiSource, /'B2B 견적 폼 열기'/);
  assert.match(aiSource, /link\.href = offer\.url/);
  assert.equal(aiSource.includes('innerHTML'), false, 'ai.js writes text through textContent only');
  assert.equal(/target\s*=\s*'_blank'|\.target\s*=/.test(aiSource), false, 'the quote link opens in the same tab');
  assert.equal(aiSource.includes('fetch(offer'), false, 'the helper card never sends anything');
  assert.match(aiSource, /renderQuoteCta\(\);/);
});

/* ai.js를 작은 DOM 스텁 위에서 실제로 돌려 카드가 언제·무엇으로 그려지는지 본다. */
class StubNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attrs = {};
    this.className = '';
    this._text = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.style = {};
    this.listeners = {};
    this.scrollHeight = 20;
    this.scrollTop = 0;
  }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map((child) => child.textContent).join(''); }
  get firstChild() { return this.children[0] || null; }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  removeChild(child) { const at = this.children.indexOf(child); if (at !== -1) this.children.splice(at, 1); return child; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, event) { (this.listeners[type] || []).slice().forEach((fn) => fn(event || { preventDefault() {} })); }
  focus() {}
  querySelectorAll() { return []; }
}

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 5));
};

const AI_IDS = ['aiMessages', 'aiSessionList', 'aiSend', 'aiInput', 'aiStatus', 'aiCount', 'aiNewChat', 'aiForm', 'aiClear', 'aiQuoteCta', 'aiSuggest', 'aiCats'];

async function openAiPage({ stored = null } = {}) {
  const nodes = new Map(AI_IDS.map((id) => [id, new StubNode('div')]));
  const store = new Map();
  if (stored !== null) store.set('korual_ai_messages_v1', JSON.stringify(stored));
  let docReady = null;
  const sandbox = {
    console,
    URLSearchParams,
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)); }
    },
    document: {
      addEventListener(type, fn) { if (type === 'DOMContentLoaded') docReady = fn; },
      getElementById: (id) => nodes.get(id) || null,
      createElement: (tag) => new StubNode(tag),
      createTextNode: (text) => ({ textContent: String(text) }),
      querySelectorAll: () => []
    },
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ ok: true, reply: 'B2B 100장 단가는 800,000원(VAT 별도)입니다.', provider: 'fake' })
    }),
    setTimeout,
    clearTimeout
  };
  vm.createContext(sandbox);
  sandbox.window = sandbox; // ai.js는 window.AbortController로 스트림 타이머를 켠다(스텁에는 없다 → 타이머 없음).
  vm.runInContext(source, sandbox, { filename: 'quote-helper.js' });
  vm.runInContext(aiSource, sandbox, { filename: 'ai.js' });
  docReady();
  const cta = nodes.get('aiQuoteCta');
  return {
    cta,
    nodes,
    async send(text) {
      const input = nodes.get('aiInput');
      input.value = text;
      nodes.get('aiForm').fire('submit', { preventDefault() {} });
      await flush();
    }
  };
}

test('AI 견적 도우미 카드: 견적 의도가 생기면 수량·메모가 채워진 견적 폼 링크를 그린다', async () => {
  const page = await openAiPage();
  assert.equal(page.cta.hidden, true);
  assert.equal(page.cta.children.length, 0);

  await page.send('호텔 100장 견적');
  assert.equal(page.cta.hidden, false);
  const link = page.cta.children[0];
  assert.equal(link.tagName, 'A');
  assert.equal(link.className, 'ai-quote-link');
  assert.equal(link.textContent, 'B2B 견적 폼 열기 — 100장 선택됨');
  assert.equal(link.href, '/product?quantity=100&memo=' + encodeURIComponent('호텔') + '#quoteForm');
  assert.equal(link.target, undefined, 'same tab: a plain relative link');
  const note = page.cta.children[1];
  assert.equal(note.className, 'ai-quote-note');
  assert.match(note.textContent, /100장/);
  assert.match(note.textContent, /메모 '호텔'/);
  assert.match(note.textContent, /직접 제출해 주세요/);
  // 답변이 도착해 다시 그린 뒤에도 카드는 그대로다.
  assert.equal(page.cta.hidden, false);
  assert.equal(page.cta.children[0].href, link.href);
});

test('AI 견적 도우미 카드: 수량 없는 상담·단가표 밖 수량·일반 질문의 표시가 다르다', async () => {
  // 수량 없는 견적 상담
  const consult = await openAiPage();
  await consult.send('호텔·숙소에 납품하려면 어떻게 해?');
  assert.equal(consult.cta.hidden, false);
  assert.equal(consult.cta.children[0].textContent, 'B2B 견적 폼 열기');
  assert.equal(consult.cta.children[0].href, '/product?memo=' + encodeURIComponent('호텔·숙소 납품') + '#quoteForm');
  assert.match(consult.cta.children[1].textContent, /메모 '호텔·숙소 납품'/);

  // 10장 미만: 수량 선택 없이 폼만 연다.
  const small = await openAiPage();
  await small.send('5장 견적');
  assert.equal(small.cta.children[0].textContent, 'B2B 견적 폼 열기');
  assert.equal(small.cta.children[0].href, '/product#quoteForm');
  assert.match(small.cta.children[1].textContent, /5장/);
  assert.match(small.cta.children[1].textContent, /단가표\(10장부터\)/);

  // 단가표보다 많은 수량은 가장 큰 옵션으로 선택되고 그 사실을 알린다.
  const big = await openAiPage();
  await big.send('1000pcs 견적');
  assert.equal(big.cta.children[0].textContent, 'B2B 견적 폼 열기 — 100장 선택됨');
  assert.equal(big.cta.children[0].href, '/product?quantity=100#quoteForm');
  assert.match(big.cta.children[1].textContent, /1000pcs/);
  assert.match(big.cta.children[1].textContent, /100장 옵션으로 선택/);
  assert.doesNotMatch(big.cta.children[1].textContent, /메모/);

  // 일반 질문: 카드는 숨김이다.
  const plainAsk = await openAiPage();
  await plainAsk.send('호텔 타월 가격과 구성 알려줘');
  assert.equal(plainAsk.cta.hidden, true);
  assert.equal(plainAsk.cta.children.length, 0);
});

test('AI 견적 도우미 카드: 저장된 대화를 다시 열 때도 같은 규칙으로 보인다', async () => {
  const reopened = await openAiPage({ stored: [{ role: 'user', content: '모텔 30장 견적 부탁해요' }, { role: 'assistant', content: '30장은 249,000원입니다.' }] });
  assert.equal(reopened.cta.hidden, false);
  assert.equal(reopened.cta.children[0].textContent, 'B2B 견적 폼 열기 — 30장 선택됨');
  assert.equal(reopened.cta.children[0].href, '/product?quantity=30&memo=' + encodeURIComponent('모텔') + '#quoteForm');

  const notQuote = await openAiPage({ stored: [{ role: 'user', content: '배송과 출고 기간은 얼마나 걸려?' }] });
  assert.equal(notQuote.cta.hidden, true);
});
