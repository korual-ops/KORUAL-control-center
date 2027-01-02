/* KORUAL brand page (/brand) — brand DNA 2027-01-02 rendered as a public page.
 *
 * The page is a standalone static document (brand.html) routed by vercel.json
 * like the legal pages. What this file pins:
 *  1. the head: title, description, canonical, OG/Twitter, ko/en/ja locales;
 *  2. JSON-LD: WebPage, Organization (both official channels) and BreadcrumbList
 *     all parse, and the WebPage repeats the title and description verbatim;
 *  3. the brand DNA copy is on the page: one-line definition, Promise 3 with
 *     specs (180g · 32S/2 · 40×80cm), STAY/SUITE/HOTEL SUPPLY, the gift-set
 *     contents table, the three housekeeping care lines, and B2B (100장·로고 자수);
 *  4. the copy rules hold: no unsupported claims (항균·탈취·국내생산·최고·1위·완벽·
 *     프리미엄), no price, no buy button, no in-stock claim, no airport career;
 *  5. only the two allowed calls to action: restock notice → /product and
 *     B2B quote → /product#quoteForm (no purchase button);
 *  6. palette (#141414 · #B08A4E · #F2EEE5), keep-all Korean wrapping, one h1,
 *     ordered headings, alt text, skip link;
 *  7. the page is wired into the build: build.mjs, postbuild-verify, vercel.json
 *     rewrite (/brand + /brand/), sitemap.xml and llms.txt.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (name) => readFile(new URL('../' + name, import.meta.url), 'utf8');
const brand = await read('brand.html');
const build = await read('build.mjs');
const sitemap = await read('sitemap.xml');
const llms = await read('llms.txt');
const postbuild = await readFile(new URL('../../scripts/postbuild-verify.mjs', import.meta.url), 'utf8');
const vercel = JSON.parse(await read('vercel.json'));

const HOST = 'https://korual-control-center.vercel.app';
const TITLE = 'KORUAL 브랜드 — 호텔 타월을, 매일 쓰는 집으로.';
const DESCRIPTION = '코루알(KORUAL)은 호텔 타월을 매일 쓰는 집으로 가져오는 브랜드입니다. 180g 코마사 32S/2, 40×80cm 타월과 KORUAL STAY·SUITE·HOTEL SUPPLY 라인, 선물세트 구성, 하우스키핑 케어 3줄을 안내합니다.';

function headOf(html) {
  const end = html.indexOf('</head>');
  assert.ok(end > 0, 'page has a </head>');
  return html.slice(0, end);
}

function metaContent(html, attr, name) {
  const pattern = new RegExp('<meta\\s+' + attr + '="' + name.replace(/[:.]/g, '\\$&') + '"\\s+content="([^"]*)"\\s*/?>', 'g');
  return [...html.matchAll(pattern)].map((match) => match[1]);
}

function jsonLdBlocks(html) {
  return [...html.matchAll(/<script\s+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
}

function visibleText(html) {
  return html
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ');
}

const head = headOf(brand);
const text = visibleText(brand);

test('brand page: Korean document with completed title, description, canonical and link-preview tags', () => {
  assert.match(brand, /^<!doctype html>\n<html lang="ko">/);
  assert.match(brand, /<meta name="viewport"/);
  assert.match(brand, /<meta name="robots" content="index,follow"\s*\/?>/);
  assert.equal(brand.match(/<title>([^<]+)<\/title>/)[1], TITLE);
  assert.deepEqual(metaContent(head, 'name', 'description'), [DESCRIPTION]);
  assert.match(head, /<link rel="canonical" href="https:\/\/korual-control-center\.vercel\.app\/brand"\s*\/?>/);

  assert.deepEqual(metaContent(head, 'property', 'og:type'), ['website']);
  assert.deepEqual(metaContent(head, 'property', 'og:site_name'), ['KORUAL']);
  assert.deepEqual(metaContent(head, 'property', 'og:title'), [TITLE]);
  assert.deepEqual(metaContent(head, 'property', 'og:description'), [DESCRIPTION]);
  assert.deepEqual(metaContent(head, 'property', 'og:url'), [HOST + '/brand']);
  assert.deepEqual(metaContent(head, 'property', 'og:image'), [HOST + '/assets/product-13-bath-towel.jpg']);
  assert.deepEqual(metaContent(head, 'property', 'og:locale'), ['ko_KR']);
  assert.deepEqual(metaContent(head, 'property', 'og:locale:alternate'), ['en_US', 'ja_JP']);

  assert.deepEqual(metaContent(head, 'name', 'twitter:card'), ['summary_large_image']);
  assert.deepEqual(metaContent(head, 'name', 'twitter:title'), [TITLE]);
  assert.deepEqual(metaContent(head, 'name', 'twitter:description'), [DESCRIPTION]);
  assert.deepEqual(metaContent(head, 'name', 'twitter:image'), [HOST + '/assets/product-13-bath-towel.jpg']);
});

test('brand page: WebPage, Organization and BreadcrumbList JSON-LD parse and match the page', () => {
  const raw = jsonLdBlocks(brand);
  assert.equal(raw.length, 3, 'three JSON-LD blocks (WebPage, Organization, BreadcrumbList)');
  const blocks = raw.map((block) => JSON.parse(block));
  assert.ok(head.includes('application/ld+json'), 'JSON-LD lives in <head> where crawlers read it');

  const web = blocks.find((block) => block['@type'] === 'WebPage');
  assert.ok(web, 'WebPage JSON-LD exists');
  assert.equal(web['@context'], 'https://schema.org');
  assert.equal(web.url, HOST + '/brand');
  assert.equal(web.name, TITLE);
  assert.equal(web.description, DESCRIPTION);
  assert.equal(web.inLanguage, 'ko');
  assert.equal(web.isPartOf['@type'], 'WebSite');
  assert.equal(web.isPartOf.name, 'KORUAL');
  assert.equal(web.isPartOf.url, HOST + '/');
  assert.equal(web.about['@type'], 'Brand');
  assert.equal(web.about.name, 'KORUAL');
  assert.equal(web.breadcrumb['@id'], HOST + '/brand#breadcrumb');

  const org = blocks.find((block) => block['@type'] === 'Organization');
  assert.ok(org, 'Organization JSON-LD exists');
  assert.equal(org['@context'], 'https://schema.org');
  assert.equal(org.name, 'KORUAL');
  assert.equal(org.alternateName, '코루알');
  assert.equal(org.url, HOST + '/');
  assert.equal(org.email, 'korual@naver.com');
  assert.ok(Array.isArray(org.sameAs), 'Organization.sameAs is an array');
  assert.ok(org.sameAs.includes('https://www.youtube.com/@korual_official'));
  assert.ok(org.sameAs.includes('https://www.threads.com/@korual.shop'));

  const crumbs = blocks.find((block) => block['@type'] === 'BreadcrumbList');
  assert.ok(crumbs, 'BreadcrumbList JSON-LD exists');
  assert.equal(crumbs['@context'], 'https://schema.org');
  assert.equal(crumbs['@id'], HOST + '/brand#breadcrumb');
  assert.equal(crumbs.itemListElement.length, 2);
  assert.deepEqual(crumbs.itemListElement.map((item) => [item.position, item.item]), [
    [1, HOST + '/'],
    [2, HOST + '/brand']
  ]);
  assert.equal(crumbs.itemListElement[0].name, '홈');
  assert.equal(crumbs.itemListElement[1].name, '브랜드');
});

test('brand page: the brand DNA copy is present — definition, Promise 3, line-up, gift set, care, B2B', () => {
  for (const phrase of [
    'Daily Hotel',
    '호텔 타월을,',
    '매일 쓰는 집으로.',
    '도톰한 180g 코마사',
    '32S/2',
    '40×80cm',
    '매일 써도 부담 없는 가격',
    '선물로 줘도 되는 포장',
    'KORUAL STAY',
    'KORUAL SUITE',
    'KORUAL HOTEL SUPPLY',
    '크림 1장, 차콜 1장',
    '크림 2장, 차콜 2장',
    '100장부터',
    '로고 자수',
    '자석 경질박스',
    '금박 KORUAL 워드마크',
    '골드 프레임 라인',
    '골드 리본 탭',
    '키카드 슬롯',
    '아이보리 종이 트레이',
    '도비 밴드',
    '모서리 골드 자수 10cm',
    '블랙 종이 밴드',
    '85.6×54mm',
    '하우스키핑 3줄',
    'QR',
    '원형 씰',
    '행택',
    '아이보리 쇼핑백',
    '골드 로프'
  ]) {
    assert.ok(text.includes(phrase), 'brand copy is missing: ' + phrase);
  }
  // Housekeeping three lines, in order, as printed on the care card.
  const care = ['찬물에 단독으로', '유연제는 조금만', '저온으로 건조하세요.'];
  let cursor = -1;
  for (const line of care) {
    const at = text.indexOf(line);
    assert.ok(at > cursor, 'care line missing or out of order: ' + line);
    cursor = at;
  }
});

test('brand page: no unsupported claims, no price, no purchase button, no airport career', () => {
  const everything = brand;
  for (const banned of ['항균', '탈취', '국내생산', '최고', '1위', '완벽', '프리미엄', '인천공항', '지상직']) {
    assert.equal(everything.includes(banned), false, 'forbidden claim found: ' + banned);
  }
  for (const claim of ['구매하기', '구매 가능', '재고 있음', '판매 중', '바로 구매', 'InStock', 'OutOfStock']) {
    assert.equal(everything.includes(claim), false, 'forbidden shopping claim found: ' + claim);
  }
  // No price or currency literal: pricing is not settled yet.
  assert.equal(/\d{1,3}(,\d{3})+\s*원/.test(everything), false, 'page must not display a price');
  assert.equal(/KRW|₩/.test(everything), false, 'page must not display a currency code');
  // No purchase button of any kind.
  assert.equal(/<button\b/i.test(brand), false, 'brand page has no purchase button');
  assert.equal(/<form\b/i.test(brand), false, 'brand page has no form');
});

test('brand page: only the two allowed calls to action — restock → /product, B2B quote → /product#quoteForm', () => {
  const anchors = [...brand.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({ href: m[1], label: visibleText(m[2]).trim() }));
  const hrefs = anchors.map((a) => a.href);
  assert.ok(hrefs.includes('/product'), 'restock link to /product');
  assert.ok(hrefs.includes('/product#quoteForm'), 'B2B quote link to /product#quoteForm');
  assert.ok(hrefs.includes('/'), 'internal link to home');
  const restock = anchors.find((a) => a.href === '/product');
  assert.ok(restock.label.includes('재입고 알림'), 'restock anchor names 재입고 알림');
  const quote = anchors.find((a) => a.href === '/product#quoteForm');
  assert.ok(quote.label.includes('B2B 견적'), 'quote anchor names B2B 견적');
  // This page is the only one linking to both targets.
  assert.equal(anchors.some((a) => /구매|장바구니|결제/.test(a.label)), false, 'no purchase/cart/checkout anchor');
  for (const href of hrefs) {
    assert.match(href, /^(\/|#|mailto:|tel:)/, 'anchor stays local or contact only: ' + href);
  }
});

test('brand page: matte black · gold · ivory palette, serif wordmark, no new symbol, Korean keep-all wrap', () => {
  const style = (brand.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
  assert.ok(style, 'page carries its inline <style>');
  for (const hex of ['#141414', '#B08A4E', '#F2EEE5']) {
    assert.ok(style.includes(hex), 'brand palette colour missing: ' + hex);
  }
  assert.match(style, /word-break\s*:\s*keep-all/);
  assert.match(style, /overflow-wrap\s*:\s*anywhere/);
  assert.match(style, /pre\s*,\s*code[^{}]*\{[^}]*word-break\s*:\s*normal/);
  assert.equal(/word-break\s*:\s*break-(word|all)/i.test(style), false, 'no character-level breaking');
  // The mark is the serif KORUAL wordmark in text only: no drawn symbol, no emoji.
  assert.equal(/<svg\b/i.test(brand), false, 'no new symbol/SVG mark');
  assert.equal(/\p{Extended_Pictographic}/u.test(brand), false, 'no emoji or pictographic symbol');
  assert.match(brand, /<a class="brand" href="\/" aria-label="KORUAL 홈">KORUAL<\/a>/);
  assert.match(style, /\.brand\s*\{[^}]*font-family:\s*var\(--serif\)/);
});

test('brand page: accessible structure — one h1, ordered headings, alt text, skip link, table headers', () => {
  const headings = [...brand.matchAll(/<h([1-6])\b[^>]*>/g)].map((m) => Number(m[1]));
  assert.ok(headings.length >= 8, 'page has its section headings');
  assert.equal(headings.filter((level) => level === 1).length, 1, 'exactly one h1');
  assert.equal(headings[0], 1, 'h1 comes first');
  for (let i = 1; i < headings.length; i += 1) {
    assert.ok(headings[i] <= headings[i - 1] + 1, 'heading level jumps from h' + headings[i - 1] + ' to h' + headings[i]);
  }
  assert.match(brand, /<a class="skip" href="#main">본문 바로가기<\/a>/);
  assert.match(brand, /<main id="main">/);
  const imgs = [...brand.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  assert.ok(imgs.length >= 1, 'hero product photo exists');
  for (const img of imgs) {
    const alt = img.match(/\balt="([^"]*)"/);
    assert.ok(alt && alt[1].trim().length > 0, 'every img has descriptive alt text');
  }
  assert.match(brand, /<table>[\s\S]*?<caption>[^<]+<\/caption>/);
  assert.match(brand, /<th scope="col">구성품<\/th>/);
  assert.match(brand, /<th scope="row">박스<\/th>/);
  assert.match(brand, /:focus-visible\s*\{[^}]*outline:/);
});

test('brand page is wired into the build, routing, sitemap and llms.txt', () => {
  assert.match(build, /^\s*'brand\.html',$/m, 'build.mjs ships brand.html');
  assert.equal(postbuild.includes("'brand.html'"), true, 'postbuild verifies dist/brand.html');
  const map = new Map((vercel.rewrites || []).map((rule) => [rule.source, rule.destination]));
  assert.equal(map.get('/brand'), '/brand.html', '/brand rewrite');
  assert.equal(map.get('/brand/'), '/brand.html', '/brand/ rewrite');
  assert.equal(vercel.rewrites.some((rule) => rule.source === '/(.*)'), false, 'no catch-all rewrite');
  assert.ok(sitemap.includes('<loc>' + HOST + '/brand</loc>'), 'sitemap lists /brand');
  const brandEntry = sitemap.match(/<url>\s*<loc>[^<]*\/brand<\/loc>\s*<lastmod>([^<]+)<\/lastmod>/);
  assert.ok(brandEntry, 'sitemap has a /brand entry with lastmod');
  assert.equal(brandEntry[1], '2027-01-02');
  assert.ok(llms.includes('](' + HOST + '/brand)'), 'llms.txt links /brand');
});
