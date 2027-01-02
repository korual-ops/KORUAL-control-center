#!/usr/bin/env node
/* KORUAL static CI gate — runs inside existing CI steps without workflow edits.
 * Checks: syntax of platform JS/Apps Script, hardcoded secret patterns, tracked .env files,
 * and required platform entry files. Exits non-zero on any issue.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const stats = { filesChecked: 0, syntaxChecked: 0, secretsChecked: 0 };

function gitFiles(args) {
  const r = spawnSync('git', ['-C', ROOT, 'ls-files', '-z', ...args], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  return r.stdout.split('\0').filter(Boolean);
}

let tracked = gitFiles([]);
if (!tracked) {
  // Non-git fallback is limited; CI always checks out git.
  tracked = [];
  problems.push('git ls-files failed: cannot enumerate tracked files');
}
stats.filesChecked = tracked.length;

// 1) Tracked environment files must never be committed.
for (const f of tracked) {
  const base = path.basename(f);
  if ((base === '.env' || base.startsWith('.env.') || base.endsWith('.env')) && !base.endsWith('.env.example')) {
    problems.push(`tracked env file: ${f}`);
  }
}

// 2) Syntax check platform JS/MJS and Apps Script .gs.
const codeFiles = tracked
  .filter((f) => f.startsWith('platform/'))
  .filter((f) => !f.startsWith('platform/dist/') && !f.startsWith('platform/node_modules/'))
  .filter((f) => /\.(js|mjs|cjs|gs)$/.test(f));

function checkOne(f) {
  const full = path.join(ROOT, f);
  if (!existsSync(full)) return { f, err: 'missing file' };
  let r;
  if (f.endsWith('.gs')) {
    const source = readFileSync(full, 'utf8');
    r = spawnSync(process.execPath, ['--check', '--input-type=commonjs', '-'], { encoding: 'utf8', input: source });
  } else {
    r = spawnSync(process.execPath, ['--check', full], { encoding: 'utf8' });
  }
  if (r.status !== 0) {
    const msg = (r.stderr || r.stdout || '').split('\n').filter(Boolean).slice(0, 2).join(' | ');
    return { f, err: msg.slice(0, 200) };
  }
  return null;
}

// Bounded parallelism keeps this under a second on the current tree.
const queue = codeFiles.slice();
const failures = [];
const workers = Array.from({ length: 8 }, async () => {
  while (queue.length) {
    const f = queue.shift();
    const problem = checkOne(f);
    stats.syntaxChecked += 1;
    if (problem) failures.push(problem);
  }
});
await Promise.all(workers);
for (const x of failures) problems.push(`syntax: ${x.f}: ${x.err}`);

// 3) High-confidence secret patterns in shipping code (tests/docs excluded).
const secretPatterns = [
  ['telegram_bot_token', /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/],
  ['google_api_key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['github_token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['openai_key', /\bsk-[A-Za-z0-9]{20,}\b/],
  ['private_key_block', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/]
];
const scanFiles = tracked
  .filter((f) => !f.startsWith('platform/test/') && !f.startsWith('test/'))
  .filter((f) => !f.startsWith('platform/dist/') && !f.startsWith('platform/node_modules/'))
  .filter((f) => /\.(js|mjs|cjs|gs|json)$/.test(f))
  .filter((f) => !f.endsWith('package-lock.json'));

for (const f of scanFiles) {
  const full = path.join(ROOT, f);
  if (!existsSync(full)) continue;
  const text = readFileSync(full, 'utf8');
  stats.secretsChecked += 1;
  for (const [name, re] of secretPatterns) {
    if (re.test(text)) problems.push(`secret pattern ${name} in ${f}`);
  }
}

// 4) Required entry files must exist in the source tree.
const required = [
  'platform/index.html',
  'platform/product.html',
  'platform/operator.html',
  'platform/simulator.html',
  'platform/lab.html',
  'platform/robots.txt',
  'platform/sitemap.xml',
  'platform/llms.txt',
  'platform/product.md',
  'platform/public/feed.xml',
  'platform/build.mjs',
  'platform/apps-script/Code.gs',
  'platform/apps-script/Macros.gs',
  'platform/api/quote.js',
  'platform/api/b2b-quote.js',
  'platform/api/korual.js',
  'platform/api/telegram.js'
];
for (const f of required) {
  if (!existsSync(path.join(ROOT, f))) problems.push(`required file missing: ${f}`);
}

console.log(`CI gate: ${stats.filesChecked} tracked, ${stats.syntaxChecked} syntax, ${stats.secretsChecked} secret-scanned`);
if (problems.length) {
  console.error('CI gate FAILED:');
  for (const p of problems) console.error(' - ' + p);
  process.exit(1);
}
console.log('CI gate PASSED');
