import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/* #28 acceptance: neither the GAS secret nor the internal gateway token may be
 * reachable from anything a browser downloads, and no operator token may live
 * in localStorage. The needles are assembled at runtime so this file does not
 * match itself.
 *
 * Paths are resolved from the repository root (not process.cwd()) so the same
 * checks run from the root `npm test` and from the platform coverage gate,
 * whose working directory is platform/.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const at = (rel) => path.join(ROOT, rel);
const rel = (full) => './' + path.relative(ROOT, full).split(path.sep).join('/');

const TOKEN_NAMES = [
  ['KORUAL', 'INTERNAL', 'API', 'TOKEN'].join('_'),
  ['KORUAL', 'GAS', 'SECRET'].join('_'),
  ['SUPABASE', 'SERVICE', 'ROLE', 'KEY'].join('_')
];
const GAS_EXEC = 'script.google.com/macros';
const BROWSER_EXT = /\.(html|js|jsx|css)$/;

// Directories whose contents are never served to a browser.
const SERVER_DIRS = ['node_modules', 'dist', 'api', 'test', 'apps-script', 'supabase', 'db', '.git'];
// Root-level files that run on the server even though they are .js.
const SERVER_ROOT_FILES = ['server.js', 'route.js', 'next.config.js'];

async function walk(dir, out, extensions) {
  const pattern = extensions || BROWSER_EXT;
  if (!existsSync(dir)) return out;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SERVER_DIRS.includes(entry.name) || entry.name.startsWith('.')) continue;
      if (path.resolve(dir) === path.resolve(ROOT) && SERVER_ROOT_FILES.includes(entry.name)) continue;
      await walk(full, out, extensions);
    } else if (pattern.test(entry.name) || entry.name === 'meta.app') {
      out.push(full);
    }
  }
  return out;
}

async function browserFiles() {
  const files = [];
  for (const file of ['index.html', 'admin.html', 'dashboard.html', 'app.js', 'auth.js', 'board.js', 'csv.js',
    'filters.js', 'modal.js', 'notifications.js', 'table.js', 'analytics.js', 'whoami.js', 'page.jsx']) {
    const full = at(file);
    if (existsSync(full)) files.push(full);
  }
  await walk(at('public'), files);
  await walk(at('platform'), files);
  await walk(at('platform/dist'), files);
  return [...new Set(files)].sort();
}

test('browser-facing code carries no gateway secret or internal token name', async () => {
  const files = await browserFiles();
  assert.ok(files.length > 20, 'expected browser files to scan');
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    for (const needle of TOKEN_NAMES) {
      assert.equal(source.includes(needle), false, `${rel(file)} exposes ${needle}`);
    }
    assert.equal(source.includes(GAS_EXEC), false, `${rel(file)} calls Apps Script directly`);
  }
});

test('the internal token is read only by the server-side gateway modules', async () => {
  // Property access (…KORUAL_INTERNAL_API_TOKEN), not a mention in a comment.
  const needle = '.' + ['KORUAL', 'INTERNAL', 'API', 'TOKEN'].join('_');
  const candidates = ['.', 'lib', 'platform', 'platform/api', 'platform/src', 'public'];
  const readers = [];
  for (const candidate of candidates) {
    for (const file of await walk(at(candidate), [], /\.(js|mjs|ts|jsx)$/)) {
      const source = await readFile(file, 'utf8');
      if (source.includes(needle)) readers.push(rel(file));
    }
  }
  assert.deepEqual([...new Set(readers)].sort(), ['./platform/api/health.js', './platform/api/korual.js', './platform/lib/operator/operator-gateway.mjs']);
});

test('no browser storage keeps an operator token', async () => {
  for (const file of await browserFiles()) {
    const source = await readFile(file, 'utf8');
    assert.equal(/localStorage\.setItem\(\s*['"]korual_token['"]/.test(source), false, `${rel(file)} stores korual_token`);
  }
  const legacy = await readFile(at('auth.js'), 'utf8');
  assert.equal(legacy.includes('localStorage.setItem'), false);
  assert.equal(legacy.includes('isLoggedIn'), true);
});

test('the browser clients never call the authenticated gateway directly', async () => {
  const site = await readFile(at('platform/site.js'), 'utf8');
  assert.equal(site.includes('/api/korual'), false);
  const adminClient = await readFile(at('platform/src/lib/korualApi.js'), 'utf8');
  assert.equal(adminClient.includes("'/api/korual'"), false);
  assert.match(adminClient, /\/api\/operator/);
  assert.match(adminClient, /credentials: 'include'/);
  assert.match(adminClient, /x-korual-csrf/);
});
