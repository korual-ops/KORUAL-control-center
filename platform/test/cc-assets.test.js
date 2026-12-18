import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const CC = new URL('../public/cc/', import.meta.url);
const read = (name) => readFile(new URL(name, CC), 'utf8');

test('dashboard html ids referenced by app.js all exist', async () => {
  const [app, html] = await Promise.all([read('app.js'), read('dashboard.html')]);
  const referenced = new Set();
  for (const m of app.matchAll(/\$\("#([A-Za-z0-9_-]+)"\)/g)) referenced.add(m[1]);
  for (const m of app.matchAll(/getElementById\("([A-Za-z0-9_-]+)"\)/g)) referenced.add(m[1]);
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  const missing = [...referenced].filter((id) => !ids.has(id));
  assert.deepEqual(missing, []);
});

test('dashboard loads its css, config, app, and pipeline assets and links the ops sheet', async () => {
  const [html, css, config] = await Promise.all([read('dashboard.html'), read('style.css'), read('config.js')]);
  assert.match(html, /href="\/cc\/style\.css"/);
  assert.match(html, /href="\/cc\/pipeline\.css"/);
  assert.match(html, /src="\/cc\/config\.js"/);
  assert.match(html, /src="\/cc\/app\.js"/);
  assert.match(html, /src="\/cc\/pipeline\.js"/);
  assert.match(html, /id="sheetSource"/);
  assert.match(html, /id="sheetLink"/);
  assert.match(css, /\.link-ghost/);
  assert.match(config, /apiBase:\s*'\/api\/operator'/);
  assert.match(config, /1EjzFJIlkbOZ2fW0QLebrLXL-jekYV2KukEBV6H9Te5s/);
});

test('app.js marks Apps Script summary source and calls the summary gateway route', async () => {
  const app = await read('app.js');
  assert.match(app, /setSheetSource\(true/);
  assert.match(app, /setSheetSource\(false/);
  assert.match(app, /\/automation\/summary/);
  assert.match(app, /checkedAt/);
});
