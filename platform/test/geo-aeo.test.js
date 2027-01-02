/* GEO/AEO audit fixes (2027-01-02).
 *
 * The 2027-01-02 audit of the ten public pages scored foundational 70/100 and
 * flagged five gaps: JSON-LD only on home//product//ai, no WebSite/WebPage/
 * FAQPage types, most pages without og:title/og:description, fewer than five
 * internal links on home and /product, and no RSS feed. This file pins the
 * fixes to what the pages actually say:
 *  1. home keeps Organization and adds WebSite (name, url, inLanguage ko);
 *  2. terms/refund/privacy (+ lab/simulator) carry a WebPage JSON-LD that
 *     matches their own title, canonical URL and description;
 *  3. /product adds a FAQPage whose answers match visible page copy and carry
 *     no invented price or stock numbers;
 *  4. the legal/lab/simulator/ai pages gain the missing OG tags;
 *  5. home and /product have five or more internal links to the public pages;
 *  6. /feed.xml is a real RSS feed of the public pages, shipped by build.mjs,
 *     verified by postbuild/ci-gate and linked from every public page's head.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleFile } from '../src/assemble.mjs';

const PLATFORM = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const HOST = 'https://korual-control-center.vercel.app';

const read = (name) => readFile(new URL('../' + name, import.meta.url), 'utf8');
// The three legal pages are assembled (src/pages + src/partials) instead of copied;
// read the assembled HTML so these checks still see the shipped <head>.
const LEGAL_PAGES = ['terms.html', 'refund.html', 'privacy.html'];
const readPage = (name) => LEGAL_PAGES.includes(name) ? assembleFile(new URL('../src/pages/' + name, import.meta.url)) : read(name);
const pages = ['index.html', 'product.html', 'ai.html', 'terms.html', 'refund.html', 'privacy.html', 'lab.html', 'simulator.html'];
const html = Object.fromEntries(await Promise.all(pages.map(async (name) => [name, await readPage(name)])));
const feed = await read('public/feed.xml');
const build = await read('build.mjs');
const postbuild = await readFile(new URL('../../scripts/postbuild-verify.mjs', import.meta.url), 'utf8');
const ciGate = await readFile(new URL('../../scripts/ci-gate.mjs', import.meta.url), 'utf8');
const vercel = JSON.parse(await read('vercel.json'));

function headOf(page) {
  const end = page.indexOf('</head>');
  assert.ok(end > 0, 'page has a </head>');
  return page.slice(0, end);
}

function jsonLdBlocks(page) {
  return [...page.matchAll(/<script\s+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
}

function parsedLd(page) {
  return jsonLdBlocks(page).map((raw) => JSON.parse(raw));
}

function metaContent(page, attr, name) {
  const re = new RegExp('<meta\\s+' + attr + '="' + name.replace(/[:.]/g, '\\$&') + '"\\s+content="([^"]*)"');
  const m = page.match(re);
  return m ? m[1] : null;
}

function titleOf(page) {
  const m = page.match(/<title>([^<]+)<\/title>/);
  assert.ok(m, 'page has a <title>');
  return m[1];
}

function canonicalOf(page) {
  const m = page.match(/<link\s+rel="canonical"\s+href="([^"]+)"/);
  assert.ok(m, 'page has a canonical link');
  return m[1];
}

function visibleText(page) {
  return page
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
}

function internalPaths(page) {
  const out = new Set();
  for (const m of page.matchAll(/<a\b[^>]*href="([^"]+)"/g)) {
    const href = m[1];
    if (href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) continue;
    if (/^https?:\/\//.test(href) && !href.startsWith(HOST)) continue;
    let p = href.startsWith(HOST) ? href.slice(HOST.length) : href;
    p = p.split(/[?#]/)[0].replace(/\.html$/, '').replace(/\/$/, '') || '/';
    out.add(p);
  }
  return out;
}

test('home keeps the Organization JSON-LD and adds a WebSite block in Korean', () => {
  const blocks = parsedLd(html['index.html']);
  const org = blocks.find((b) => b['@type'] === 'Organization');
  assert.ok(org, 'Organization block is kept');
  const site = blocks.find((b) => b['@type'] === 'WebSite');
  assert.ok(site, 'home has a WebSite JSON-LD block');
  assert.equal(site['@context'], 'https://schema.org');
  assert.equal(site.name, 'KORUAL');
  assert.equal(site.url, HOST + '/');
  assert.equal(site.inLanguage, 'ko');
  assert.ok(headOf(html['index.html']).includes('"WebSite"'));
});

test('terms, refund, privacy, lab and simulator carry a WebPage JSON-LD matching their own page', () => {
  const expectations = {
    'terms.html': { url: HOST + '/terms', published: '2026-12-31' },
    'refund.html': { url: HOST + '/refund', published: '2026-12-31' },
    'privacy.html': { url: HOST + '/privacy', published: '2026-12-31' },
    'lab.html': { url: HOST + '/lab', published: '2026-12-15' },
    'simulator.html': { url: HOST + '/simulator', published: '2026-12-18' }
  };
  for (const [name, expected] of Object.entries(expectations)) {
    const page = html[name];
    const blocks = parsedLd(page);
    const web = blocks.find((b) => b['@type'] === 'WebPage');
    assert.ok(web, name + ' has a WebPage JSON-LD block');
    assert.equal(web['@context'], 'https://schema.org', name);
    assert.equal(web.name, titleOf(page), name + ' WebPage name equals <title>');
    assert.equal(web.url, expected.url, name + ' WebPage url');
    assert.equal(web.inLanguage, 'ko', name);
    assert.equal(web.description, metaContent(page, 'name', 'description'), name + ' WebPage description equals meta description');
    assert.equal(web.datePublished, expected.published, name + ' datePublished');
    assert.equal(web.dateModified, '2027-01-02', name + ' dateModified');
    assert.equal(web.isPartOf['@type'], 'WebSite', name + ' isPartOf');
    assert.equal(web.isPartOf.url, HOST + '/', name + ' isPartOf url');
    assert.ok(headOf(page).includes('application/ld+json'), name + ' JSON-LD sits in <head>');
  }
  // The legal pages' WebPage url is the same canonical URL the page declares.
  for (const name of ['terms.html', 'refund.html', 'privacy.html']) {
    const web = parsedLd(html[name]).find((b) => b['@type'] === 'WebPage');
    assert.equal(web.url, canonicalOf(html[name]), name + ' WebPage url equals canonical');
  }
});

test('every JSON-LD block on every public page is valid JSON and carries a schema.org context', async () => {
  const names = [...(await readdir(PLATFORM)).filter((f) => f.endsWith('.html')), ...LEGAL_PAGES];
  for (const name of names) {
    const page = await readPage(name);
    for (const raw of jsonLdBlocks(page)) {
      const parsed = JSON.parse(raw);
      assert.equal(parsed['@context'], 'https://schema.org', name + ' JSON-LD @context');
      assert.ok(parsed['@type'], name + ' JSON-LD @type');
    }
  }
});

test('/product adds a FAQPage whose answers match visible copy and invent no prices or stock numbers', () => {
  const page = html['product.html'];
  const blocks = parsedLd(page);
  const product = blocks.find((b) => b['@type'] === 'Product');
  const faq = blocks.find((b) => b['@type'] === 'FAQPage');
  assert.ok(product, 'Product JSON-LD stays');
  assert.ok(faq, 'FAQPage JSON-LD exists on /product');
  assert.equal(faq['@context'], 'https://schema.org');
  assert.ok(Array.isArray(faq.mainEntity), 'FAQPage.mainEntity is an array');
  assert.ok(faq.mainEntity.length >= 5, 'at least five Q&A pairs');
  const faqRaw = jsonLdBlocks(page).find((raw) => JSON.parse(raw)['@type'] === 'FAQPage');
  assert.equal(/[\d]{1,3}(,\d{3})+\s*원/.test(faqRaw), false, 'FAQ must not hard-code a price literal');
  assert.equal(faqRaw.includes('InStock'), false, 'FAQ must not claim InStock');
  assert.equal(faqRaw.includes('품절'), true, 'FAQ states the sold-out state');
  assert.match(page, /<script type="application\/ld\+json" id="productFaqJsonLd">/);

  const text = visibleText(page);
  const questions = faq.mainEntity.map((q) => q.name).join(' ');
  for (const topic of ['제품', '출고', '구매', '재입고', '결제', 'B2B 견적']) {
    assert.ok(questions.includes(topic), 'FAQ covers: ' + topic);
  }
  for (const item of faq.mainEntity) {
    assert.equal(item['@type'], 'Question');
    assert.ok(item.name && item.name.length > 3, 'question has text');
    assert.equal(item.acceptedAnswer['@type'], 'Answer');
    assert.ok(item.acceptedAnswer.text && item.acceptedAnswer.text.length > 10, 'answer has text');
  }
  // The facts quoted in the FAQ are the facts printed on the page.
  const faqText = JSON.stringify(faq.mainEntity);
  for (const phrase of ['코마 40수 무지 180g', 'KORUAL 자수', '5호 박스', '24×18×6', '3영업일', '모든 구성이 품절', '180일', 'VAT 별도', 'B2B 견적 요청']) {
    assert.ok(faqText.includes(phrase), 'FAQ fact: ' + phrase);
    assert.ok(text.includes(phrase), 'visible page copy also states: ' + phrase);
  }
});

test('the legal, lab, simulator and AI pages gain the missing Open Graph tags', () => {
  for (const name of ['terms.html', 'refund.html', 'privacy.html', 'lab.html', 'simulator.html']) {
    const page = html[name];
    assert.equal(metaContent(page, 'property', 'og:type'), 'website', name + ' og:type');
    assert.equal(metaContent(page, 'property', 'og:site_name'), 'KORUAL', name + ' og:site_name');
    assert.equal(metaContent(page, 'property', 'og:title'), titleOf(page), name + ' og:title equals <title>');
    assert.equal(metaContent(page, 'property', 'og:description'), metaContent(page, 'name', 'description'), name + ' og:description equals meta description');
    assert.match(metaContent(page, 'property', 'og:url') || '', /^https:\/\/korual-control-center\.vercel\.app\//, name + ' og:url');
    assert.equal(metaContent(page, 'property', 'og:locale'), 'ko_KR', name + ' og:locale');
    assert.ok(metaContent(page, 'name', 'twitter:title'), name + ' twitter:title');
    assert.ok(metaContent(page, 'name', 'twitter:description'), name + ' twitter:description');
  }
  for (const name of ['terms.html', 'refund.html', 'privacy.html']) {
    assert.equal(metaContent(html[name], 'property', 'og:url'), canonicalOf(html[name]), name + ' og:url equals canonical');
  }
  // /ai already had og:title/description/url; it gains site name, image and locale.
  const ai = html['ai.html'];
  assert.equal(metaContent(ai, 'property', 'og:site_name'), 'KORUAL');
  assert.equal(metaContent(ai, 'property', 'og:locale'), 'ko_KR');
  assert.match(metaContent(ai, 'property', 'og:image') || '', /^https:\/\/korual-control-center\.vercel\.app\//);
});

test('home and /product each link to five or more public pages', () => {
  const homePaths = internalPaths(html['index.html']);
  const productPaths = internalPaths(html['product.html']);
  for (const required of ['/product', '/ai', '/terms', '/refund', '/privacy']) {
    assert.ok(homePaths.has(required), 'home links to ' + required);
  }
  for (const required of ['/', '/ai', '/terms', '/refund', '/privacy']) {
    assert.ok(productPaths.has(required), '/product links to ' + required);
  }
  assert.ok(homePaths.size >= 5, 'home has at least five distinct internal links, found ' + [...homePaths].join(', '));
  assert.ok(productPaths.size >= 5, '/product has at least five distinct internal links, found ' + [...productPaths].join(', '));
  // The new footer links are real anchors in the static HTML, not script-injected.
  assert.match(html['index.html'], /<footer class="site-footer"[\s\S]*?href="\/terms\.html"[\s\S]*?href="\/refund\.html"[\s\S]*?href="\/privacy\.html"/);
  assert.match(html['product.html'], /<a href="\/ai">KORUAL AI 상담<\/a>/);
});

test('/feed.xml is an RSS feed of real public pages on the canonical host', () => {
  assert.match(feed, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(feed, /<rss version="2\.0" xmlns:atom="http:\/\/www\.w3\.org\/2005\/Atom">/);
  assert.match(feed, /<channel>/);
  assert.match(feed, /<title>KORUAL \(코루알\) 공식 안내 피드<\/title>/);
  assert.match(feed, /<link>https:\/\/korual-control-center\.vercel\.app\/<\/link>/);
  assert.match(feed, /<language>ko<\/language>/);
  assert.match(feed, /<atom:link href="https:\/\/korual-control-center\.vercel\.app\/feed\.xml" rel="self" type="application\/rss\+xml" \/>/);
  assert.match(feed, /<lastBuildDate>Sat, 02 Jan 2027 21:00:00 \+0900<\/lastBuildDate>/);
  assert.equal(/korual\.shop/.test(feed), false, 'the parked korual.shop domain is never used in the feed');

  const items = [...feed.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
  assert.ok(items.length >= 5, 'feed lists the public pages');
  const allowed = new Set(['/', '/product', '/ai', '/terms', '/refund', '/privacy']);
  const seen = new Set();
  for (const item of items) {
    const link = (item.match(/<link>([^<]+)<\/link>/) || [])[1];
    const guid = (item.match(/<guid isPermaLink="true">([^<]+)<\/guid>/) || [])[1];
    assert.ok(link && guid, 'each item has a link and a permalink guid');
    assert.equal(link, guid, 'guid matches the item link');
    assert.ok(link.startsWith(HOST + '/'), 'item link stays on the canonical host: ' + link);
    const pathname = link.slice(HOST.length);
    assert.ok(allowed.has(pathname), 'item link is a real public page: ' + pathname);
    assert.equal(seen.has(pathname), false, 'no duplicate item link: ' + pathname);
    seen.add(pathname);
    assert.ok((item.match(/<title>([^<]+)<\/title>/) || [])[1], 'item has a title');
    assert.ok((item.match(/<description>([^<]+)<\/description>/) || [])[1], 'item has a description');
    const date = (item.match(/<pubDate>([^<]+)<\/pubDate>/) || [])[1];
    assert.ok(date && !Number.isNaN(Date.parse(date)), 'item pubDate parses: ' + date);
    assert.ok(Date.parse(date) <= Date.parse('2027-01-02T21:00:00+09:00'), 'item date is not in the future');
  }
  for (const pathname of ['/product', '/ai', '/', '/refund', '/privacy', '/terms']) {
    assert.ok(seen.has(pathname), 'feed includes ' + pathname);
  }
  assert.equal(/공지\s*[:：]?\s*\[?(새|출시|이벤트)/.test(feed), false, 'no invented announcement is written');
});

test('each public page links the RSS feed in <head>, and the feed is shipped and routed', () => {
  for (const name of pages) {
    const head = headOf(html[name]);
    const links = [...head.matchAll(/<link\b[^>]*>/g)].map((m) => m[0]);
    const rss = links.filter((tag) => /rel="alternate"/.test(tag) && /type="application\/rss\+xml"/.test(tag));
    assert.equal(rss.length, 1, name + ' has exactly one RSS alternate link');
    assert.match(rss[0], /href="https:\/\/korual-control-center\.vercel\.app\/feed\.xml"/, name + ' RSS href');
  }
  // build.mjs copies public/feed.xml to dist/feed.xml through publicRootFiles.
  const rootFiles = build.match(/const publicRootFiles = \[([\s\S]*?)\];/);
  assert.ok(rootFiles, 'build.mjs keeps publicRootFiles');
  assert.match(rootFiles[1], /^\s*'feed\.xml',$/m, 'build.mjs publicRootFiles lists feed.xml');
  assert.match(build, /public\/\$\{file\}/, 'build.mjs copies publicRootFiles from public/');
  assert.ok(postbuild.includes("'feed.xml'"), 'postbuild-verify requires dist/feed.xml');
  assert.ok(ciGate.includes("'platform/public/feed.xml'"), 'ci-gate requires platform/public/feed.xml');
  const entry = (vercel.headers || []).find((rule) => rule.source === '/feed.xml');
  assert.ok(entry, 'vercel.json sets headers for /feed.xml');
  const headers = Object.fromEntries(entry.headers.map((h) => [h.key, h.value]));
  assert.match(headers['Content-Type'], /^application\/rss\+xml;\s*charset=utf-8$/);
});
