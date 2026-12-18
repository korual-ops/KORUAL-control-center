import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

test('superapp boots and renders without runtime errors with minimal DOM and no fetch', async () => {
  const metaSrc = await readFile(new URL('../meta.js', import.meta.url), 'utf8');
  const schemaSrc = await readFile(new URL('../schema.js', import.meta.url), 'utf8');
  const appSrc = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  const root = { innerHTML: '', querySelectorAll: () => [] };
  const errors = [];
  const document = {
    getElementById: (id) => (id === 'ksSuperapp' ? root : null),
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener: () => {},
    documentElement: {},
    activeElement: null,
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
  assert.ok(ctx.KORUAL_META && ctx.KORUAL_SCHEMA);
  vm.runInContext(appSrc, ctx);
  assert.equal(errors.length, 0, errors.map(e => e.message).join(' | '));
  assert.match(root.innerHTML, /KORUAL/);
  assert.match(root.innerHTML, /생활서비스/);
  assert.match(root.innerHTML, /프리미엄 서비스/);
  assert.match(root.innerHTML, /ks-cat-summary/);
  assert.equal((root.innerHTML.match(/ks-cat-card/g) || []).length, 7);
  assert.equal((root.innerHTML.match(/data-ks="service"/g) || []).length > 20, true);
});
