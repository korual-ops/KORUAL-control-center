/* Category navigation guard (2026-12-25).
 *
 * The home category grid used to render five flat cards, three of which were
 * visible: the home layout hides `.new-category:nth-child(n+4)`, so 전세기 예약
 * and 비즈니스 서비스 quietly dropped out and the three domains (living /
 * journey / commerce) never appeared anywhere. The superapp layer repeated the
 * category chips twice (a top row and the offer filter row) with no pressed
 * state. These tests pin the structure that replaced that.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const catalogSrc = await readFile(new URL('../categories.js', import.meta.url), 'utf8');
const experienceCss = await readFile(new URL('../experience.css', import.meta.url), 'utf8');
const metaSrc = await readFile(new URL('../meta.js', import.meta.url), 'utf8');
const schemaSrc = await readFile(new URL('../schema.js', import.meta.url), 'utf8');
const coreSrc = await readFile(new URL('../superapp-core.js', import.meta.url), 'utf8');
const appSrc = await readFile(new URL('../app.js', import.meta.url), 'utf8');

function loadCatalog() {
  const window = {};
  const document = { readyState: 'loading', addEventListener: () => {} };
  const context = vm.createContext({ window, document });
  vm.runInContext(catalogSrc, context, { filename: 'categories.js' });
  return window.KorualCatalog;
}

function bootSuperapp() {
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
  return { root, errors };
}

function domainBlocks(html) {
  const blocks = {};
  const re = /<div class="new-category-domain" data-domain="([a-z]+)">([\s\S]*?)<\/div><\/div>/g;
  let m;
  while ((m = re.exec(html))) blocks[m[1]] = m[2];
  return blocks;
}

test('the home category grid renders all five categories under the three domains', () => {
  const catalog = loadCatalog();
  const html = catalog.html.categoryCards();
  const blocks = domainBlocks(html);
  assert.deepEqual(Object.keys(blocks), ['living', 'journey', 'commerce']);
  const cats = (block) => [...block.matchAll(/data-open-category="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(cats(blocks.living), ['life', 'wellness']);
  assert.deepEqual(cats(blocks.journey), ['travel', 'charter']);
  assert.deepEqual(cats(blocks.commerce), ['business']);
  assert.equal((html.match(/data-open-category="/g) || []).length, 5);
  assert.equal((html.match(/class="new-category-domain-label"/g) || []).length, 3);
});

test('each domain list holds at most two cards, so the home nth-child(n+4) hide rule cannot drop one', () => {
  const catalog = loadCatalog();
  const html = catalog.html.categoryCards();
  const blocks = domainBlocks(html);
  for (const block of Object.values(blocks)) {
    assert.ok((block.match(/class="new-category new-category-/g) || []).length <= 3);
  }
  // The home layer still carries the legacy flat-grid hide rule; keep the contract explicit.
  assert.match(experienceCss, /\.new-category-grid \.new-category:nth-child\(n\+4\)\{display:none!important\}/);
});

test('a preparing category shows its status on the card', () => {
  const catalog = loadCatalog();
  const html = catalog.html.categoryCards();
  const charter = html.slice(html.indexOf('data-open-category="charter"'));
  assert.match(charter.slice(0, 600), /<i class="new-category-status">예약 준비 중<\/i>/);
  assert.equal((html.match(/class="new-category-status"/g) || []).length, 1, 'only the preparing category carries the tag');
});

test('the superapp has one category chip row, and it exposes the pressed state', () => {
  const { root, errors } = bootSuperapp();
  assert.equal(errors.length, 0, errors.map((e) => e.message).join(' | '));
  assert.equal(documentHasQuickCats(root.innerHTML), false, 'the duplicated top chip row is gone');
  const chips = [...root.innerHTML.matchAll(/<button[^>]*class="ks-chip[^"]*"[^>]*data-ks="domain"[^>]*>/g)].map((m) => m[0]);
  assert.equal(chips.length, 8, 'all + seven categories once');
  const all = chips.find((c) => c.includes('data-domain="all"'));
  assert.match(all, /aria-pressed="true"/);
  assert.ok(chips.filter((c) => !c.includes('data-domain="all"')).every((c) => c.includes('aria-pressed="false"')));
  assert.match(root.innerHTML, /class="ks-filter-chips" role="group" aria-label="/);
});

function documentHasQuickCats(html) {
  return /ks-quick-cats/.test(html);
}

test('the site has one language choice: the superapp follows the page language layer', () => {
  assert.match(appSrc, /KORUAL_I18N\.getLanguage/);
  assert.match(appSrc, /KORUAL_I18N\.setLanguage/);
  assert.match(appSrc, /addEventListener\('korual:language-changed'/);
  // the superapp's own language select hands the choice to the page layer
  assert.match(appSrc, /lang\.addEventListener\('change', function \(\) \{ state\.lang = lang\.value;[^}]*KORUAL_I18N\.setLanguage\(state\.lang\)/);
});

test('mobile gets a 서비스 tab and the domain labels have translations in all five languages', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const tabbar = html.slice(html.indexOf('<nav class="tabbar"'), html.indexOf('</nav>', html.indexOf('<nav class="tabbar"')));
  assert.deepEqual([...tabbar.matchAll(/data-tab="([a-z]+)"/g)].map((m) => m[1]), ['home', 'match', 'services', 'quotes', 'bookings', 'profile']);
  const i18n = await readFile(new URL('../i18n.js', import.meta.url), 'utf8');
  for (const key of ['domainLiving', 'domainJourney', 'domainBusiness']) {
    const m = i18n.match(new RegExp(`"${key}": \\[([^\\]]*)\\]`));
    assert.ok(m, `${key} must exist`);
    assert.equal(m[1].split('", "').length, 5, `${key} needs five languages`);
  }
  assert.match(i18n, /\['\.tab\[data-tab="services"\] small','service'\]/);
});
