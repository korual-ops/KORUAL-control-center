#!/usr/bin/env node
/* Post-build verifier for platform/dist — runs at the end of platform CI build.
 * Checks required pages, local asset references in HTML, asset budgets, and writes
 * dist/ci-report.json (uploaded with the build artifact).
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'platform', 'dist');
const problems = [];

if (!existsSync(DIST)) {
  console.error('postbuild: platform/dist missing — run build first');
  process.exit(1);
}

function walk(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full, base));
    else out.push({ full, rel: path.relative(base, full).split(path.sep).join('/'), size: st.size });
  }
  return out;
}

const files = walk(DIST).filter((f) => f.rel !== 'ci-report.json');
const byRel = new Map(files.map((f) => [f.rel, f]));

const requiredDist = [
  'index.html', 'product.html', 'operator.html', 'simulator.html', 'lab.html',
  'terms.html', 'refund.html', 'privacy.html', 'brand.html', '404.html',
  'robots.txt', 'sitemap.xml', 'llms.txt', 'product.md', 'manifest.webmanifest', 'site.css', 'site.js',
  // TikTok developer app files served from the site root (2027-01-02).
  'tiktokZErLh9tfVV3EEDJpLZScv1lIWkjmGtx7.txt', 'korual-tiktok-icon-1024.png',
  // RSS feed served at /feed.xml (2027-01-02 GEO/AEO).
  'feed.xml'
];
for (const f of requiredDist) {
  if (!byRel.has(f)) problems.push(`missing dist file: ${f}`);
}

// Verify local src/href references in built HTML.
const assetExt = /\.(?:css|js|mjs|webp|png|jpg|jpeg|svg|gif|ico|json|webmanifest|txt)$/i;
let refsChecked = 0;
for (const f of files.filter((x) => x.rel.endsWith('.html'))) {
  const text = readFileSync(f.full, 'utf8');
  const re = /(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(text))) {
    const raw = m[1].trim();
    if (!raw || /^(?:https?:|mailto:|tel:|javascript:|data:|\/\/|#)/i.test(raw)) continue;
    const clean = raw.split(/[?#]/)[0];
    if (!clean || clean.endsWith('/')) continue;
    if (!assetExt.test(clean)) continue; // extensionless routes are rewrites, skip
    const target = clean.startsWith('/') ? clean.slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(f.rel), clean));
    refsChecked += 1;
    if (!byRel.has(target)) problems.push(`missing HTML asset in ${f.rel}: ${clean} -> ${target}`);
  }
}

let total = 0, js = 0, css = 0;
const rows = [];
for (const f of files) {
  total += f.size;
  if (f.rel.endsWith('.js') || f.rel.endsWith('.mjs')) js += f.size;
  if (f.rel.endsWith('.css')) css += f.size;
  rows.push(`${f.rel}:${f.size}`);
}
const manifestHash = createHash('sha256').update(rows.sort().join('\n')).digest('hex');
const largest = [...files].sort((a, b) => b.size - a.size).slice(0, 5).map((f) => ({ file: f.rel, bytes: f.size }));

// Budgets are deliberately generous headroom over the current build (5MB total / 0.5MB JS / 0.25MB CSS).
const budgets = { totalBytes: 15 * 1024 * 1024, jsBytes: 2 * 1024 * 1024, cssBytes: 1 * 1024 * 1024 };
if (total > budgets.totalBytes) problems.push(`total budget exceeded: ${total} > ${budgets.totalBytes}`);
if (js > budgets.jsBytes) problems.push(`js budget exceeded: ${js} > ${budgets.jsBytes}`);
if (css > budgets.cssBytes) problems.push(`css budget exceeded: ${css} > ${budgets.cssBytes}`);

const commit = process.env.GITHUB_SHA || process.env.VERCEL_GIT_COMMIT_SHA || null;
let coverage = null;
try {
  coverage = JSON.parse(readFileSync(path.join(ROOT, 'platform', 'coverage', 'coverage-summary.json'), 'utf8'));
} catch {
  coverage = null;
}
if (coverage) {
  if (coverage.medianOk !== true) problems.push(`median coverage gate not met: ${JSON.stringify(coverage.median)}`);
}
const report = {
  schema: 1,
  commit,
  fileCount: files.length,
  totalBytes: total,
  jsBytes: js,
  cssBytes: css,
  htmlRefsChecked: refsChecked,
  manifestHash,
  largest,
  coverage: coverage ? {
    fileCount: coverage.fileCount,
    overall: coverage.overall,
    median: coverage.median,
    medianFloors: coverage.medianFloors,
    medianOk: coverage.medianOk
  } : null,
  budgets,
  ok: problems.length === 0
};
writeFileSync(path.join(DIST, 'ci-report.json'), JSON.stringify(report, null, 2) + '\n');

console.log(`postbuild: ${files.length} files · ${total} bytes · JS ${js} · CSS ${css} · HTML refs ${refsChecked} · manifest ${manifestHash.slice(0, 12)}`);
if (problems.length) {
  console.error('postbuild FAILED:');
  for (const p of problems) console.error(' - ' + p);
  process.exit(1);
}
console.log('postbuild PASSED');
