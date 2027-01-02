/* 한글 텍스트 줄바꿈·깨짐 방지 (2027-01-02).
 *
 * 한국어는 단어 사이에 띄어쓰기가 있어 word-break: keep-all 로 단어를 통째로
 * 유지할 수 있다. 기본값(normal)은 한글을 글자 단위로 쪼개 "단어가 깨지는"
 * 현상을 만든다. 대신 keep-all 만 두면 화면보다 긴 토큰(URL·이메일·SKU)이
 * 넘칠 수 있어 overflow-wrap: anywhere 를 함께 둔다. 코드/모노스페이스 값은
 * 줄바꿈 규칙을 그대로 쓴다.
 *
 * 여기서 고정하는 것:
 *  1) /, /ai, /lab, /product, /terms, /refund, /privacy, /404, /operator,
 *     /simulator, /cc(로그인·대시보드) — 모든 페이지의 CSS 체인(외부 <link> +
 *     인라인 <style>)에 keep-all + overflow-wrap:anywhere + 예외 규칙이 있다.
 *  2) 링크된 로컬 CSS 파일이 실제로 존재한다(체인을 읽을 수 있어야 한다).
 *  3) 예전에 단어를 글자 단위로 쪼개던 word-break: break-word 규칙이 남아
 *     있지 않다(.ai-bubble · .kua-msg · .qs-meta dd · .qs-kv dd).
 *  4) index의 비한국어 언어(en·vi·ja·zh-CN) override는 그대로 word-break:normal
 *     이라 중국어·일본어(띄어쓰기 없음)가 keep-all에 묶이지 않는다.
 *  5) 운영자 콘솔의 #saleKeyLine(값이 아니라 무작위 키 표시)만 의도적으로
 *     break-all을 유지한다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleFile } from '../src/assemble.mjs';

const PLATFORM = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ROOT_HTML = PLATFORM;
const SRC_DIR = path.join(PLATFORM, 'src');
const SRC_PAGES = path.join(SRC_DIR, 'pages');
const CC_DIR = path.join(PLATFORM, 'public', 'cc');
// Shared stylesheets live in platform/src and are copied to dist/ as /tokens.css, /legal.css.
const SRC_ASSETS = {
  '/tokens.css': path.join(SRC_DIR, 'tokens.css'),
  '/legal.css': path.join(SRC_DIR, 'legal.css')
};

const KEEP_ALL = /word-break\s*:\s*keep-all/i;
const OVERFLOW_ANYWHERE = /overflow-wrap\s*:\s*anywhere/i;
const CODE_EXCEPTION = /pre\s*,\s*code[^{}]*\{[^}]*word-break\s*:\s*normal/i;

function hrefToFile(href) {
  const clean = href.split(/[?#]/)[0].trim();
  if (!clean.startsWith('/')) return null; // external or relative — only local root paths are shipped
  if (SRC_ASSETS[clean]) return SRC_ASSETS[clean];
  if (clean.startsWith('/cc/')) return path.join(CC_DIR, clean.slice('/cc/'.length));
  return path.join(PLATFORM, clean.slice(1));
}

function isSrcPage(file) {
  return file.startsWith(SRC_PAGES + path.sep);
}

async function pageList() {
  const root = (await readdir(ROOT_HTML)).filter((f) => f.endsWith('.html')).sort();
  // Assembled pages (src/pages/*.html + partials) replace the old copied legal files.
  const src = (await readdir(SRC_PAGES)).filter((f) => f.endsWith('.html')).sort();
  const cc = (await readdir(CC_DIR)).filter((f) => f.endsWith('.html')).sort();
  return [
    ...root.map((f) => path.join(ROOT_HTML, f)),
    ...src.map((f) => path.join(SRC_PAGES, f)),
    ...cc.map((f) => path.join(CC_DIR, f))
  ];
}

async function cssChain(htmlFile) {
  // Source pages carry include markers; read what the build actually emits.
  const html = isSrcPage(htmlFile) ? await assembleFile(htmlFile) : await readFile(htmlFile, 'utf8');
  const files = [];
  let chain = '';
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    if (!/rel\s*=\s*["']stylesheet["']/i.test(tag)) continue;
    const href = (tag.match(/href\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (!href) continue;
    const file = hrefToFile(href);
    if (!file) continue;
    files.push(file);
    chain += '\n' + (await readFile(file, 'utf8'));
  }
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) chain += '\n' + m[1];
  return { html, files, chain };
}

const pages = await pageList();

test('every platform page is listed (12 shipped HTML documents)', () => {
  // platform/*.html 7개 + platform/src/pages/*.html 3개(조립 페이지) + public/cc/*.html 2개.
  // 새 페이지가 생기면 이 테스트가 먼저 알려 준다.
  assert.equal(pages.length, 12, 'expected 12 HTML pages, found: ' + pages.map((p) => path.relative(PLATFORM, p)).join(', '));
});

test('every page CSS chain keeps Korean words whole, breaks long tokens, and exempts code-like text', async () => {
  for (const page of pages) {
    const name = path.relative(PLATFORM, page);
    const { chain, files } = await cssChain(page);
    assert.ok(files.length > 0 || chain.trim().length > 0, name + ' has no CSS chain');
    for (const f of files) assert.equal(existsSync(f), true, name + ' links a missing stylesheet: ' + f);
    assert.match(chain, KEEP_ALL, name + ' chain is missing word-break:keep-all');
    assert.match(chain, OVERFLOW_ANYWHERE, name + ' chain is missing overflow-wrap:anywhere');
    assert.match(chain, CODE_EXCEPTION, name + ' chain is missing the pre/code word-break:normal exception');
  }
});

test('shared base stylesheets carry the Korean-wrap base rule (index site.css + premium.css, ai.css, cc/style.css)', async () => {
  const base = {
    'site.css': 'site.css',
    'premium.css': 'premium.css',
    'ai.css': 'ai.css',
    'public/cc/style.css': path.join('public', 'cc', 'style.css')
  };
  for (const [label, rel] of Object.entries(base)) {
    const css = await readFile(path.join(PLATFORM, rel), 'utf8');
    assert.match(css, /body\{[^}]*word-break\s*:\s*keep-all/i, label + ' body rule must set word-break:keep-all');
    assert.match(css, /body\{[^}]*overflow-wrap\s*:\s*anywhere/i, label + ' body rule must set overflow-wrap:anywhere');
    assert.match(css, CODE_EXCEPTION, label + ' must exempt code-like text from keep-all');
  }
});

test('chat bubbles and quote-sheet values no longer reset Korean to character-level breaking', async () => {
  const aiCss = await readFile(path.join(PLATFORM, 'ai.css'), 'utf8');
  const bubble = (aiCss.match(/\.ai-bubble\{[^}]*\}/) || [])[0] || '';
  assert.ok(bubble, '.ai-bubble rule exists');
  assert.equal(/word-break\s*:\s*break-(word|all)/i.test(bubble), false, '.ai-bubble must not use break-word/break-all');
  assert.match(bubble, /overflow-wrap\s*:\s*anywhere/i, '.ai-bubble must keep overflow-wrap:anywhere');

  const korualAi = await readFile(path.join(PLATFORM, 'korual-ai.js'), 'utf8');
  const kua = (korualAi.match(/\.kua-msg\{[^}]*\}/) || [])[0] || '';
  assert.ok(kua, '.kua-msg rule exists in the injected widget style');
  assert.match(kua, /word-break\s*:\s*keep-all/i);
  assert.match(kua, /overflow-wrap\s*:\s*anywhere/i);
  assert.equal(/word-break\s*:\s*break-(word|all)/i.test(kua), false, '.kua-msg must not use break-word/break-all');

  const quoteCss = await readFile(path.join(CC_DIR, 'quote-print.css'), 'utf8');
  const sheet = (quoteCss.match(/\.quote-sheet\s*\{[^}]*\}/) || [])[0] || '';
  assert.ok(sheet, '.quote-sheet rule exists');
  assert.match(sheet, /word-break\s*:\s*keep-all/i);
  assert.match(sheet, /overflow-wrap\s*:\s*anywhere/i);
  for (const sel of ['.qs-meta dd', '.qs-kv dd']) {
    const rule = (quoteCss.match(new RegExp('\\' + sel.replace(' ', '\\s+') + '\\s*\\{[^}]*\\}')) || [])[0] || '';
    assert.ok(rule, sel + ' rule exists');
    assert.equal(/word-break\s*:\s*break-(word|all)/i.test(rule), false, sel + ' must not use break-word/break-all');
    assert.match(rule, /overflow-wrap\s*:\s*anywhere/i, sel + ' must keep overflow-wrap:anywhere');
  }
});

test('index language overrides keep word-break:normal for en·vi·ja·zh-CN', async () => {
  const site = await readFile(path.join(PLATFORM, 'site.css'), 'utf8');
  assert.match(site, /html\[lang="en"\] body,\s*html\[lang="vi"\] body\s*\{\s*word-break\s*:\s*normal\s*\}/);
  assert.match(site, /html\[lang="ja"\] body,\s*html\[lang="zh-CN"\] body\s*\{\s*word-break\s*:\s*normal\s*\}/);
});

test('no character-level break-word/break-all remains except the deliberate saleKeyLine', async () => {
  const cssFiles = [
    ...(await readdir(PLATFORM)).filter((f) => f.endsWith('.css')).map((f) => path.join(PLATFORM, f)),
    ...(await readdir(SRC_DIR)).filter((f) => f.endsWith('.css')).map((f) => path.join(SRC_DIR, f)),
    ...(await readdir(CC_DIR)).filter((f) => f.endsWith('.css')).map((f) => path.join(CC_DIR, f))
  ];
  for (const file of cssFiles) {
    const text = await readFile(file, 'utf8');
    assert.equal(/word-break\s*:\s*break-(word|all)/i.test(text), false, path.relative(PLATFORM, file) + ' still uses break-word/break-all');
  }
  for (const page of pages) {
    const { html } = await cssChain(page);
    const inline = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n');
    const withoutSaleKey = inline.replace(/#saleKeyLine[^{}]*\{[^}]*\}/g, '');
    assert.equal(/word-break\s*:\s*break-(word|all)/i.test(withoutSaleKey), false, path.relative(PLATFORM, page) + ' inline style still uses break-word/break-all');
  }
  const operator = await readFile(path.join(PLATFORM, 'operator.html'), 'utf8');
  assert.match(operator, /#saleKeyLine\s*\{[^}]*word-break\s*:\s*break-all/);
});
