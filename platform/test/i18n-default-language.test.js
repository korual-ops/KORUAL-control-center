/* The home recommendation card came out in English on a Korean page.
 *
 * What went wrong in production (2026-12-15): with no language chosen yet,
 * i18n.js took the browser's locale. Most of the page (and every string the
 * app writes itself) is Korean and is not in the dictionary, so only the few
 * sentences that are in it switched language — the home recommendation card's
 * "아직 요청이 없어요 / 필요한 서비스를 입력해보세요." became
 * "No request yet / Tell us what service you need." under Korean copy.
 *
 * These tests run the real file with an English browser and assert that the
 * page stays Korean until the visitor picks a language in the sheet.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../i18n.js', import.meta.url), 'utf8');

/** The three sentences the home recommendation card shows before a request. */
const CARD = ['아직 요청이 없어요', '필요한 서비스를 입력해보세요.', '최근 요청을 기반으로 다음 행동을 여기에 추천합니다.'];

/**
 * Mount i18n.js over a body holding the card's three leaves.
 * `saved` is the language sheet's stored choice (null: none yet).
 */
function mount({ navigatorLanguage = 'en-US', saved = null } = {}) {
  const leaves = CARD.map((text) => ({ nodeType: 1, children: [], textContent: text, dataset: {} }));
  const body = { nodeType: 1, children: leaves, textContent: '', dataset: {} };
  const document = {
    readyState: 'complete',
    body,
    documentElement: { lang: '' },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createTreeWalker: () => {
      let index = 0;
      return { nextNode: () => leaves[index++] || null };
    }
  };
  const window = { addEventListener: () => {}, dispatchEvent: () => true };
  const store = new Map();
  if (saved !== null) store.set('korual-language-v1', saved);
  const context = vm.createContext({
    window,
    document,
    location: { hash: '' },
    navigator: { language: navigatorLanguage },
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, value),
      removeItem: (key) => store.delete(key)
    },
    NodeFilter: { SHOW_ELEMENT: 1 },
    MutationObserver: class { observe() {} },
    CustomEvent: class { constructor(type) { this.type = type; } },
    console
  });
  context.globalThis = context;
  vm.runInContext(source, context, { filename: 'i18n.js' });
  return { leaves, lang: document.documentElement.lang, context };
}

test('an English browser locale does not translate the Korean page by itself', () => {
  const page = mount({ navigatorLanguage: 'en-US' });
  assert.deepEqual(page.leaves.map((leaf) => leaf.textContent), CARD);
  assert.equal(page.leaves[0].textContent, '아직 요청이 없어요', 'the recommendation card stays Korean');
  assert.equal(page.lang, 'ko', 'the document language is Korean, as the page is');
});

test('the language sheet still switches the page once a language is chosen', () => {
  const page = mount({ navigatorLanguage: 'ko-KR', saved: 'en' });
  assert.equal(page.leaves[0].textContent, 'No request yet', 'a saved choice wins over the Korean default');
  assert.equal(page.lang, 'en');

  page.context.window.KORUAL_I18N.setLanguage('ko');
  assert.equal(page.leaves[0].textContent, '아직 요청이 없어요', 'switching back to Korean is immediate');
});
