import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { normalizeAction } from '../api/korual.js';

test('only explicit automation actions are allowed', () => {
  assert.equal(normalizeAction('syncOrders'), 'syncOrders');
  assert.equal(normalizeAction('createRecord'), 'createRecord');
  assert.equal(normalizeAction('deleteRecord'), 'deleteRecord');
  assert.equal(normalizeAction('deleteAll'), null);
  assert.equal(normalizeAction(''), null);
});

test('browser source contains no Apps Script URL or secret lookup', async () => {
  const source = await readFile(new URL('../src/lib/korualApi.js', import.meta.url), 'utf8');
  assert.equal(source.includes('script.google.com'), false);
  assert.equal(source.includes('KORUAL_GAS_SECRET'), false);
});

test('versioned Apps Script source uses Script Properties and filters blank IDs', async () => {
  const code = await readFile(new URL('../apps-script/Code.gs', import.meta.url), 'utf8');
  const crud = await readFile(new URL('../apps-script/CRUD.gs', import.meta.url), 'utf8');
  assert.equal(code.includes('getScriptProperties'), true);
  assert.equal(code.includes('secret: \'9722'), false);
  assert.match(crud, /String\(row\[idIndex\]\s*\|\|\s*''\)\.trim\(\)/, 'the list must drop rows with a blank id');
});
