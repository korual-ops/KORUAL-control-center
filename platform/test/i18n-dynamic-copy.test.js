/* i18n.js and the app both write into the same elements.
 *
 * What went wrong in production (2026-12-15): site.js replaced #quoteContext
 * with the answer it had just received, and the next pass of the translation
 * layer put the remembered sentence ("서버에서 검증된 베타 견적을 불러오는 중…")
 * back, so the quote screen still said "불러오는 중" under a finished request
 * and the empty-state card showed one state's title with another state's body.
 *
 * These tests run the real file in a small fake document: the browser needs no
 * DOM to make the mistake, and the fix is a rule about when a remembered
 * source may be re-applied.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../i18n.js', import.meta.url), 'utf8');

const LOADING = '서버에서 검증된 베타 견적을 불러오는 중…';
const EMPTY_MESSAGE = '서비스·지역·예산 조건을 조정해 다시 확인해주세요.';

/** The smallest document i18n.js touches: one leaf element and the events. */
function mount(text) {
  const listeners = Object.create(null);
  const leaf = { nodeType: 1, children: [], textContent: text, dataset: {} };
  const body = { nodeType: 1, children: [leaf], textContent: '', dataset: {} };
  const window = {
    addEventListener: (name, handler) => { listeners[name] = handler; },
    dispatchEvent: () => true
  };
  const document = {
    readyState: 'complete',
    body,
    documentElement: { lang: '' },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createTreeWalker: () => {
      let done = false;
      return { nextNode: () => (done ? null : ((done = true), leaf)) };
    }
  };
  const context = vm.createContext({
    window,
    document,
    location: { hash: '' },
    navigator: { language: 'ko' },
    localStorage: { getItem: () => 'ko', setItem: () => {}, removeItem: () => {} },
    NodeFilter: { SHOW_ELEMENT: 1 },
    MutationObserver: class { observe() {} },
    CustomEvent: class { constructor(type) { this.type = type; } },
    console
  });
  context.globalThis = context;
  vm.runInContext(source, context, { filename: 'i18n.js' });
  return {
    leaf,
    /** What the app or the header change does: another translation pass. */
    pass() { listeners['korual:screen-changed'](); return leaf.textContent; }
  };
}

test('a translation pass leaves the app\'s own copy alone', () => {
  const page = mount('');
  page.leaf.textContent = LOADING;
  assert.equal(page.pass(), LOADING, 'a known sentence is kept as it is');

  // The app now writes the state it actually reached.
  page.leaf.textContent = EMPTY_MESSAGE;
  assert.equal(page.pass(), EMPTY_MESSAGE, 'the later screen state is not overwritten by the old one');
  assert.equal(page.pass(), EMPTY_MESSAGE, 'and stays put on the pass after that');
  assert.equal(page.leaf.dataset.i18nSource, undefined, 'the stale source is dropped, not kept for the next pass');
});

test('the app\'s copy is still translated when it is one of the known sentences', () => {
  const page = mount('요청을 분석하면 맞춤 견적 비교가 시작됩니다.');
  assert.equal(page.pass(), '요청을 분석하면 맞춤 견적 비교가 시작됩니다.');

  // A sentence the dictionary knows: Korean in, Korean out, and remembered.
  page.leaf.textContent = '요청을 기다리는 중';
  assert.equal(page.pass(), '요청을 기다리는 중');
  assert.equal(page.leaf.dataset.i18nSource, '요청을 기다리는 중');
});
