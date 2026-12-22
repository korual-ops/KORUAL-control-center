import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

async function boot() {
  const metaSrc = await readFile(new URL('../meta.js', import.meta.url), 'utf8');
  const schemaSrc = await readFile(new URL('../schema.js', import.meta.url), 'utf8');
  const coreSrc = await readFile(new URL('../superapp-core.js', import.meta.url), 'utf8');
  const appSrc = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  const root = { innerHTML: '', querySelectorAll: () => [] };
  const errors = [];
  const document = {
    getElementById: (id) => (id === 'ksSuperapp' ? root : null),
    querySelectorAll: () => [], querySelector: () => null, addEventListener: () => {},
    documentElement: {}, activeElement: null,
    body: { appendChild: () => {}, contains: () => true },
    createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {} }),
  };
  const storage = { _d: {}, getItem(k) { return this._d[k] ?? null; }, setItem(k, v) { this._d[k] = String(v); } };
  const ctx = {
    window: null, document, localStorage: storage,
    setTimeout: (fn) => { try { fn(); } catch (e) { errors.push(e); } return 1; }, clearTimeout: () => {},
    console: { error: (...a) => errors.push(new Error(a.join(' '))) }, Intl, Date, Math, JSON, Number, String, Array, Object, RegExp, Error,
    location: { href: '' }, Event: function () {},
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(metaSrc, ctx);
  vm.runInContext(schemaSrc, ctx);
  vm.runInContext(coreSrc, ctx);
  vm.runInContext(appSrc, ctx);
  return { ctx, root, errors };
}

test('superapp boots and renders without runtime errors with minimal DOM and no fetch', async () => {
  const { root, errors } = await boot();
  assert.equal(errors.length, 0, errors.map(e => e.message).join(' | '));
  assert.match(root.innerHTML, /KORUAL/);
  assert.match(root.innerHTML, /생활서비스/);
  assert.match(root.innerHTML, /프리미엄 서비스/);
  assert.match(root.innerHTML, /ks-cat-summary/);
  assert.equal((root.innerHTML.match(/ks-cat-card/g) || []).length, 7);
  assert.equal((root.innerHTML.match(/data-ks="service"/g) || []).length > 20, true);
});

test('rule-based parser extracts category, location, date, time and budget', async () => {
  const { ctx } = await boot();
  const p = ctx.KORUAL_SUPERAPP_CORE.parseQuery('영종도에서 토요일 오전에 가능한 10만원 이하 에어컨 청소 찾아줘');
  assert.equal(p.category, 'life');
  assert.equal(p.serviceId, 'aircon');
  assert.equal(p.location, '인천 영종도');
  assert.equal(p.time, '오전');
  assert.equal(p.maxBudget, 100000);
  assert.equal(p.intent, 'compare');
  assert.match(p.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(JSON.parse(JSON.stringify(p.missing)), []);
  const md = ctx.KORUAL_SUPERAPP_CORE.parseQuery('12월 25일 저녁에 호텔 타월');
  assert.match(md.date, /^\d{4}-12-25$/);
  assert.equal(md.time, '저녁');
  assert.equal(md.category, 'shopping');
  const empty = ctx.KORUAL_SUPERAPP_CORE.parseQuery('이거 찾아줘');
  assert.ok(Array.from(empty.missing).includes('category'));
  assert.ok(Array.from(empty.missing).includes('location'));
});

test('scoring keeps unknown extraFee as needs-check and draft dedupe prevents duplicates', async () => {
  const { ctx } = await boot();
  const core = ctx.KORUAL_SUPERAPP_CORE;
  const offer = ctx.KORUAL_META.sampleOffers.find(o => o.id === 'offer-moving');
  assert.equal(core.totalOf(offer), null);
  const scored = core.scoreOffer(offer, { category: 'housing' });
  assert.equal(typeof scored.score, 'number');
  assert.ok(scored.score >= 0 && scored.score <= 100);
  core.saveDraft('같은 요청 제목');
  core.saveDraft('같은 요청 제목');
  const raw = JSON.parse(ctx.localStorage.getItem('ks_requests'));
  assert.equal(raw.filter(d => d.title === '같은 요청 제목').length, 1);
});

test('month-day parser rejects impossible calendar dates', async () => {
  const { ctx } = await boot();
  const p = ctx.KORUAL_SUPERAPP_CORE.parseQuery('2월 30일 에어컨 청소');
  assert.equal(p.date, null);
});
