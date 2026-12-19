#!/usr/bin/env node
/* Run platform tests with coverage floors, and summarize both overall and
 * median per-file coverage into platform/coverage-summary.json for CI reports.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLATFORM = path.join(ROOT, 'platform');
const testFiles = readdirSync(path.join(PLATFORM, 'test'))
  .filter((f) => f.endsWith('.test.js'))
  .sort()
  .map((f) => `test/${f}`);

// Node 24 defaults the test reporter to `spec` (ℹ/✔ lines) instead of TAP.
// Pin TAP so the per-file coverage table below parses the same on Node 22 and 24.
const args = [
  '--test',
  '--test-reporter=tap',
  '--experimental-test-coverage',
  '--test-coverage-lines=90',
  '--test-coverage-branches=75',
  '--test-coverage-functions=85',
  ...testFiles
];

const r = spawnSync(process.execPath, args, { cwd: PLATFORM, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
if (r.stdout) process.stdout.write(r.stdout);
if (r.stderr) process.stderr.write(r.stderr);

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Number(((s[mid - 1] + s[mid]) / 2).toFixed(2));
}

const rows = [];
let overall = null;
for (const line of (r.stdout || '').split('\n')) {
  if (!line.startsWith('#')) continue;
  const body = line.slice(1).trim();
  if (!body.includes('|')) continue;
  const [namePart, ...cols] = body.split('|').map((s) => s.trim());
  const vals = cols.slice(0, 3).map((s) => s === '' ? null : Number(s));
  if (vals.length < 3 || vals.some((v) => v === null || Number.isNaN(v))) continue;
  if (/^all files$/i.test(namePart)) {
    overall = { line: vals[0], branch: vals[1], functions: vals[2] };
  } else if (namePart && !/\s{2,}$/.test(namePart)) {
    // Only leaf file rows have numbers in all three columns and a file-like name.
    if (/\.[a-z0-9]+$/i.test(namePart)) rows.push({ file: namePart, line: vals[0], branch: vals[1], functions: vals[2] });
  }
}

const summary = {
  generatedAt: new Date().toISOString(),
  testFiles: testFiles.length,
  exitCode: r.status,
  overall,
  median: {
    line: median(rows.map((x) => x.line)),
    branch: median(rows.map((x) => x.branch)),
    functions: median(rows.map((x) => x.functions))
  },
  medianFloors: { line: 95, branch: 80, functions: 90 },
  fileCount: rows.length
};
const medianOk = summary.median.line >= 95 && summary.median.branch >= 80 && summary.median.functions >= 90;
summary.medianOk = medianOk;
mkdirSync(path.join(PLATFORM, 'coverage'), { recursive: true });
writeFileSync(path.join(PLATFORM, 'coverage', 'coverage-summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(`coverage summary: files=${rows.length} median line=${summary.median.line}% branch=${summary.median.branch}% functions=${summary.median.functions}%`);
if (r.status === 0 && !medianOk) {
  console.error('median coverage floor failed: need line>=95 branch>=80 functions>=90');
  process.exit(1);
}
process.exit(r.status ?? 1);
