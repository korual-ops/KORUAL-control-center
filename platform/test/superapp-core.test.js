import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

async function load() {
  const ctx = { window: {} };
  vm.runInNewContext(await readFile(new URL('../meta.js', import.meta.url), 'utf8'), ctx);
  vm.runInNewContext(await readFile(new URL('../superapp-core.js', import.meta.url), 'utf8'), ctx);
  return { meta: ctx.window.KORUAL_META, core: ctx.window.KORUAL_SUPERAPP_CORE };
}

test('core module parses natural language without DOM', async () => {
  const { meta, core } = await load();
  const p = core.parseQuery('영종도에서 토요일 오전에 가능한 10만원 이하 에어컨 청소 찾아줘', meta, 'ko');
  assert.equal(p.category, 'life');
  assert.equal(p.serviceId, 'aircon');
  assert.equal(p.location, '인천 영종도');
  assert.equal(p.maxBudget, 100000);
  assert.equal(p.intent, 'compare');
  assert.match(p.date, /^\d{4}-\d{2}-\d{2}$/);
});

test('core module filters, scores and sorts offers', async () => {
  const { meta, core } = await load();
  const parsed = core.parseQuery('영종도 에어컨 청소', meta, 'ko');
  const list = core.filterOffers(meta.sampleOffers, { parsed, meta, filters: {}, sort: 'recommended' });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'offer-aircon');
  assert.ok(list[0]._score.score >= 0 && list[0]._score.score <= 100);
  const unknown = meta.sampleOffers.find(o => o.id === 'offer-moving');
  assert.equal(core.totalOf(unknown), null);
  const sorted = core.filterOffers(meta.sampleOffers, { meta, filters: {}, sort: 'rating' });
  assert.equal(sorted[0].rating >= sorted[1].rating, true);
});
