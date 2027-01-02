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
const i18nSrc = await readFile(new URL('../i18n.js', import.meta.url), 'utf8');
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

function loadI18nCopy() {
  const window = { addEventListener: () => {}, dispatchEvent: () => true };
  const body = { nodeType: 1, children: [], textContent: '', dataset: {} };
  const document = {
    readyState: 'complete', body, documentElement: { lang: '' },
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    createTreeWalker: () => ({ nextNode: () => null })
  };
  const context = vm.createContext({
    window, document, location: { hash: '' }, navigator: { language: 'ko' },
    localStorage: { getItem: () => 'ko', setItem: () => {}, removeItem: () => {} },
    NodeFilter: { SHOW_ELEMENT: 1 }, MutationObserver: class { observe() {} },
    CustomEvent: class { constructor(type) { this.type = type; } }, console
  });
  context.globalThis = context;
  vm.runInContext(i18nSrc, context, { filename: 'i18n.js' });
  return {
    tr(language, key) {
      window.KORUAL_I18N.setLanguage(language);
      return window.KORUAL_I18N.translate(key);
    }
  };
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

test('the five categories share one naming, kicker and brief shape', () => {
  const catalog = loadCatalog();
  const cats = Array.from(catalog.categoriesByOrder());
  assert.deepEqual(cats.map((c) => c.id), ['life', 'travel', 'wellness', 'charter', 'business']);
  assert.deepEqual(cats.map((c) => c.ko), ['생활', '여행', '웰니스', '전세기', '비즈니스']);
  assert.equal(catalog.domains.length, 3);
  for (const c of cats) {
    assert.equal(c.kicker, '0' + c.order + ' · ' + c.kicker.split(' · ')[1], c.id + ' kicker order');
    assert.match(c.kicker, /^0[1-5] · [A-Z][A-Z ]+$/, c.id + ' kicker');
    assert.ok(c.symbol && c.symbol.trim(), c.id + ' has a symbol');
    assert.ok(c.brief.includes(' · '), c.id + ' brief uses ·');
    for (const part of c.brief.split(' · ')) {
      assert.ok(part.trim().length > 0 && part.trim().length <= 12, c.id + ' brief part length: ' + part);
    }
    assert.equal(c.chip.ko, c.ko, c.id + ' chip name matches category name');
  }
  // A service may not carry the exact same name as its category.
  const categoryNames = new Set(cats.map((c) => c.ko));
  for (const row of catalog.servicesOf()) {
    assert.equal(categoryNames.has(row.ko), false, row.id + ' service name must differ from a category name');
  }
  const charter = catalog.category('charter');
  assert.equal(charter.status, 'preparing');
  assert.equal(charter.statusLabel, '예약 준비 중');
  const html = catalog.html.categoryCards();
  assert.match(html.slice(html.indexOf('data-open-category="charter"')).slice(0, 600), /<span class="new-category-symbol">✧<\/span>/);
  const business = html.slice(html.indexOf('data-open-category="business"'));
  assert.match(business.slice(0, 600), /<span class="new-category-symbol">◈<\/span>/);
  assert.equal((html.match(/class="new-category-symbol"/g) || []).length, 5, 'all five cards carry a symbol');
});

test('the thirteen service rows use uppercase kickers and scope phrases, with preparing rows last', () => {
  const catalog = loadCatalog();
  const rows = Array.from(catalog.servicesOf());
  assert.equal(rows.length, 13);
  const categoryOrder = ['life', 'travel', 'wellness', 'charter', 'business'];
  const grouped = rows.map((r) => r.category).filter((c, i, all) => i === 0 || all[i - 1] !== c);
  assert.deepEqual(grouped, categoryOrder, 'rows are grouped in category order 01~05');

  for (const row of rows) {
    assert.match(row.kicker, /^[A-Z][A-Z ]{4,}$/, row.id + ' kicker is uppercase words: ' + row.kicker);
    assert.ok(row.scope.includes(' · '), row.id + ' scope uses ·');
    assert.equal(/준비 중/.test(row.scope), false, row.id + ' scope must not carry the status text');
    assert.ok(row.scope.split(' · ').every((part) => part.trim().length > 0), row.id + ' scope parts');
  }
  for (const id of categoryOrder) {
    const list = Array.from(catalog.servicesOf(id));
    const firstPreparing = list.findIndex((row) => row.status === 'preparing');
    if (firstPreparing !== -1) {
      assert.ok(list.slice(firstPreparing).every((row) => row.status === 'preparing'), id + ' preparing rows come last');
    }
  }
  assert.deepEqual(rows.filter((r) => r.status === 'preparing').map((r) => r.id), ['repair', 'stay', 'airport-transfer', 'charter']);
  assert.equal(catalog.service('wellness').ko, '웰니스 케어');
  assert.equal(catalog.service('charter').ko, '전세기 전용기');

  // The structure contract: ids, 3 domains / 5 categories / 13 services and the data-* counts stay the same.
  assert.deepEqual(Array.from(catalog.filters), ['all', 'life', 'travel', 'wellness', 'charter', 'business']);
  assert.deepEqual(catalog.html.filterChips().match(/data-service-category="[a-z]+"/g), [
    'data-service-category="all"', 'data-service-category="life"', 'data-service-category="travel"',
    'data-service-category="wellness"', 'data-service-category="charter"', 'data-service-category="business"'
  ]);
  const html = catalog.html.serviceRows();
  assert.equal((html.match(/class="service-status">준비 중</g) || []).length, 4, 'only preparing rows carry the status tag');
  assert.equal((html.match(/data-category="/g) || []).length, 13);
  assert.equal((html.match(/data-service="/g) || []).length, 9);
  assert.equal((html.match(/data-preparing="/g) || []).length, 3);
  assert.equal((html.match(/id="openCharter"/g) || []).length, 1);
  assert.equal((catalog.html.categoryCards().match(/data-open-category="/g) || []).length, 5);
  assert.equal((catalog.html.categoryCards().match(/data-domain="/g) || []).length, 3);
});

test('category and service copy stays in sync with the i18n dictionary (drift guard)', () => {
  const catalog = loadCatalog();
  const copy = loadI18nCopy();
  const languages = ['ko', 'en', 'ja', 'zh', 'vi'];
  const CATEGORY_COPY = {
    life: ['lifeTitle', 'lifeBrief'], travel: ['travelTitle', 'travelDesc'], wellness: ['catWellness', 'wellnessBrief'],
    charter: ['catCharter', 'charterCategory'], business: ['businessCard', 'businessCardDesc']
  };
  for (const category of catalog.categoriesByOrder()) {
    const [titleKey, briefKey] = CATEGORY_COPY[category.id];
    assert.equal(copy.tr('ko', titleKey), category.ko, category.id + ' title drift');
    assert.equal(copy.tr('ko', briefKey), category.brief, category.id + ' brief drift');
    for (const language of languages) {
      const title = copy.tr(language, titleKey);
      const brief = copy.tr(language, briefKey);
      assert.ok(title && title !== titleKey, category.id + ' ' + language + ' title missing');
      assert.ok(brief && brief !== briefKey, category.id + ' ' + language + ' brief missing');
    }
  }
  assert.equal(copy.tr('ko', 'catCharter'), catalog.category('charter').chip.ko);
  assert.equal(copy.tr('ko', 'charterStatus'), catalog.category('charter').statusLabel);
  for (const [id, key] of [['living', 'domainLiving'], ['journey', 'domainJourney'], ['commerce', 'domainBusiness']]) {
    assert.equal(copy.tr('ko', key), catalog.domain(id).ko, id + ' domain label drift');
  }

  // nameKey null = a brand name that is the same in every language (KORUAL Travel / Commerce / AI).
  const SERVICE_COPY = {
    moving: ['moving', 'moveScope'], cleaning: ['cleaning', 'cleanScope'], internet: ['internetInstall', 'installScope'],
    interior: ['interiorTitle', 'interiorScope'], aircon: ['acCategory', 'acDesc'], repair: ['repairCategory', 'repairDesc'],
    travel: [null, 'travelDesc'], stay: ['hotelCategory', 'hotelDesc'], 'airport-transfer': ['airportCategory', 'airportDesc'],
    wellness: ['serviceWellness', 'recoveryDesc'], charter: ['charterService', 'charterServiceDesc'],
    commerce: [null, 'commerceDesc'], ai: [null, 'aiDesc']
  };
  for (const row of catalog.servicesOf()) {
    const [nameKey, scopeKey] = SERVICE_COPY[row.id];
    assert.ok(nameKey !== undefined && scopeKey, row.id + ' has copy keys in the guard');
    assert.equal(copy.tr('ko', scopeKey), row.scope, row.id + ' scope drift');
    if (nameKey) assert.equal(copy.tr('ko', nameKey), row.ko, row.id + ' name drift');
    for (const language of languages) {
      const scope = copy.tr(language, scopeKey);
      assert.ok(scope && scope !== scopeKey, row.id + ' ' + language + ' scope missing');
      if (nameKey) {
        const name = copy.tr(language, nameKey);
        assert.ok(name && name !== nameKey, row.id + ' ' + language + ' name missing');
      }
    }
  }
  assert.equal(copy.tr('ko', 'servicePreparing'), '준비 중', 'the preparing tag on service rows is translated');
  for (const language of ['en', 'ja', 'zh', 'vi']) {
    assert.notEqual(copy.tr(language, 'servicePreparing'), '준비 중', language + ' preparing tag translated');
  }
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
