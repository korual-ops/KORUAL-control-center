/* 플랫폼 소스 구조 개선(2027-01-02) — 공통 토큰·partial include 조립 단계.
 *
 * 법률 3페이지(terms·refund·privacy)를 파일럿으로:
 *  1) platform/src/tokens.css 가 색·폰트·간격·radius·그림자 토큰과
 *     keep-all + overflow-wrap:anywhere 베이스 규칙을 한 곳에 갖는다.
 *  2) platform/src/pages/*.html 은 <!-- include: partials/… --> 마커로
 *     공통 head(OG·RSS)·JSON-LD·헤더·푸터를 조립하고, 페이지별 내용·링크·
 *     JSON-LD 를 그대로 유지한 완전한 단독 HTML 로 나온다.
 *  3) build.mjs 가 dist 로 조립하고 tokens.css · legal.css 를 함께 내보낸다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assembleFile,
  assembleSource,
  assemblePages,
  splitVars,
  fillVars,
  expandIncludes,
  PAGES_DIR,
  SRC_DIR,
  SITE_ORIGIN
} from '../src/assemble.mjs';

const PLATFORM = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (rel) => readFile(path.join(PLATFORM, rel), 'utf8');
const LEGAL = ['terms.html', 'refund.html', 'privacy.html'];

test('design tokens live in one file: colour, type, spacing, radius, shadow and the keep-all base rule', async () => {
  const tokens = await read('src/tokens.css');
  for (const name of ['--ink', '--ink-soft', '--ink-line', '--gold', '--gold-soft', '--line', '--paper', '--muted', '--muted-2',
    '--brand-black', '--brand-gold', '--brand-ivory', '--serif', '--sans',
    '--space-1', '--space-8', '--radius-sm', '--radius-md', '--radius-pill', '--shadow-soft']) {
    assert.match(tokens, new RegExp(name.replace(/-/g, '\\-') + '\\s*:'), 'tokens.css defines ' + name);
  }
  // 2027-01 brand reference values are recorded without repainting the current pages.
  assert.match(tokens, /--brand-black:\s*#141414/i);
  assert.match(tokens, /--brand-gold:\s*#B08A4E/i);
  assert.match(tokens, /--brand-ivory:\s*#F2EEE5/i);
  assert.match(tokens, /--ink:\s*#0B0B0C/i, 'current page ink value stays for zero visual change');
  assert.match(tokens, /@font-face\s*\{[^}]*KORUAL Serif/);
  assert.match(tokens, /body\s*\{[^}]*word-break\s*:\s*keep-all/i);
  assert.match(tokens, /body\s*\{[^}]*overflow-wrap\s*:\s*anywhere/i);
  assert.match(tokens, /pre\s*,\s*code[^{}]*\{[^}]*word-break\s*:\s*normal/i);

  // Every assembled legal page links the shared stylesheets instead of inlining them.
  for (const name of LEGAL) {
    const page = await assembleFile(path.join(PAGES_DIR, name));
    assert.match(page, /<link rel="stylesheet" href="\/tokens\.css" \/>/, name + ' links /tokens.css');
    assert.match(page, /<link rel="stylesheet" href="\/legal\.css" \/>/, name + ' links /legal.css');
    assert.equal(/:root\s*\{/.test(page), false, name + ' no longer carries its own :root palette');
    assert.equal(/@font-face/.test(page), false, name + ' no longer carries its own @font-face');
  }
  // Source pages carry no inline copy of the shared stylesheet, and privacy keeps only its
  // page-specific .request cards rule.
  for (const name of LEGAL) {
    const source = await read('src/pages/' + name);
    assert.equal(/word-break\s*:\s*keep-all/i.test(source), false, name + ' source has no duplicated keep-all rule');
    assert.equal(/<header class="top">/.test(source), false, name + ' source header comes from the partial');
    assert.equal(/<footer>/.test(source), false, name + ' source footer comes from the partial');
  }
  const privacySource = await read('src/pages/privacy.html');
  assert.match(privacySource, /\.request\s*\{/);
  assert.equal((await read('src/pages/terms.html')).includes('<style>'), false);
  assert.equal((await read('src/pages/refund.html')).includes('<style>'), false);
});

test('the include assembler expands partials and page vars into complete standalone legal pages', async () => {
  for (const name of LEGAL) {
    const source = await read('src/pages/' + name);
    assert.match(source, /<!--\s*include:\s*partials\/head\.html\s*-->/, name + ' uses the head partial');
    assert.match(source, /<!--\s*include:\s*partials\/legal-header\.html\s*-->/, name + ' uses the header partial');
    assert.match(source, /<!--\s*include:\s*partials\/legal-footer\.html\s*-->/, name + ' uses the footer partial');

    const html = await assembleFile(path.join(PAGES_DIR, name));
    assert.match(html, /^<!doctype html>\n<html lang="ko" data-theme="dark">\n<head>/, name + ' starts as a standalone document');
    assert.match(html, /<\/html>\n$/, name + ' ends with </html>');
    assert.equal(/<!--\s*(?:include|vars)\b/.test(html), false, name + ' has no unresolved directive');
    assert.equal(/\{\{\s*[A-Za-z0-9_]+\s*\}\}/.test(html), false, name + ' has no unresolved placeholder');

    // Common head meta/OG/RSS come from the partial.
    assert.match(html, /<meta name="description" content="[^"]+"\s*\/>/);
    assert.match(html, /<meta property="og:title" content="[^"]+"\s*\/>/);
    assert.match(html, /<meta property="og:url" content="https:\/\/korual-control-center\.vercel\.app\/[a-z]+"\s*\/>/);
    assert.match(html, /<meta name="twitter:card" content="summary_large_image"\s*\/>/);
    assert.match(html, /<link rel="alternate" type="application\/rss\+xml"[^>]*href="https:\/\/korual-control-center\.vercel\.app\/feed\.xml"\s*\/>/);

    // JSON-LD partial is real JSON, matches title/canonical and sits inside <head>.
    const head = html.slice(0, html.indexOf('</head>'));
    const raw = head.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(raw, name + ' has a JSON-LD block in <head>');
    const ld = JSON.parse(raw[1]);
    const title = html.match(/<title>([^<]+)<\/title>/)[1];
    const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)[1];
    assert.equal(ld['@type'], 'WebPage');
    assert.equal(ld.name, title);
    assert.equal(ld.url, canonical);
    assert.equal(ld.isPartOf.url, SITE_ORIGIN + '/');
    assert.equal(ld.inLanguage, 'ko');

    // Header/footer partials render; exactly one footer link is the current page.
    assert.match(html, /<header class="top">\s*<a class="brand" href="\/">KORUAL<\/a>/);
    assert.equal((html.match(/aria-current="page"/g) || []).length, 1, name + ' marks one current footer link');
    assert.match(html, new RegExp('href="/' + name + '" aria-current="page"'));
    for (const href of ['/', '/product.html', '/terms.html', '/refund.html', '/privacy.html', 'mailto:korual@naver.com', 'tel:050713427713']) {
      assert.ok(html.includes('href="' + href + '"') || html.includes('href="' + href + '?'), name + ' keeps link ' + href);
    }
  }
});

test('assemblePages writes the built pages and build.mjs ships them with tokens.css and legal.css', async () => {
  const out = await mkdtemp(path.join(tmpdir(), 'korual-assemble-'));
  try {
    const written = await assemblePages({ outDir: out });
    assert.deepEqual(written, [...LEGAL].sort());
    for (const name of LEGAL) {
      assert.equal(existsSync(path.join(out, name)), true, name + ' written to dist');
      assert.equal(await readFile(path.join(out, name), 'utf8'), await assembleFile(path.join(PAGES_DIR, name)));
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }

  const build = await read('build.mjs');
  assert.match(build, /import \{ assemblePages \} from '\.\/src\/assemble\.mjs'/);
  assert.match(build, /assemblePages\(\{ outDir: fileURLToPath\(dist\) \}\)/);
  assert.match(build, /'\.\/src\/tokens\.css'[^\n]*'\.\/dist\/tokens\.css'/);
  assert.match(build, /'\.\/src\/legal\.css'[^\n]*'\.\/dist\/legal\.css'/);
  // The legal pages are no longer in the plain copy list (only assembled).
  assert.equal(/^\s*'(?:terms|refund|privacy)\.html',$/m.test(build), false, 'legal pages are not plain-copied any more');
  // Root duplicates are gone: src/pages is the single source for the three legal pages.
  for (const name of LEGAL) {
    assert.equal(existsSync(path.join(PLATFORM, name)), false, 'platform/' + name + ' was removed in favour of src/pages/' + name);
    assert.equal(existsSync(path.join(PAGES_DIR, name)), true);
  }

  // Assembler guards: unknown variable, bad vars JSON and an include outside src/ all throw.
  assert.throws(() => fillVars('{{nope}}', {}), /unknown variable \{\{nope\}\}/);
  await assert.rejects(() => expandIncludes('<!-- include: ../package.json -->\n', { srcDir: SRC_DIR }), /include escapes src/);
  assert.throws(() => splitVars('<!-- vars not-json -->\n'), /invalid vars block/);
  const { vars, body } = splitVars('<!-- vars {"a": 1} -->\n<p>{{a}}</p>');
  assert.deepEqual(vars, { a: 1 });
  assert.equal(body, '<p>{{a}}</p>');
  const html = await assembleSource('<!-- vars {"title": "T"} -->\n<title>{{title}}</title>');
  assert.equal(html, '<title>T</title>');
  assert.equal((await readdir(PAGES_DIR)).filter((f) => f.endsWith('.html')).length, 3);
});
