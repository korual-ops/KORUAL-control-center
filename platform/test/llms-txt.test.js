/* AI search·shopping agent files: /llms.txt and /product.md.
 *
 * 2027-01-01: the next SEO step after PR #119 (Organization/Product JSON-LD)
 * is the llmstxt.org convention — a plain-text site summary at /llms.txt and
 * a markdown alternate of the product page at /product.md. They are static
 * copies, so what matters is:
 *  1. llms.txt follows the shape (H1, blockquote summary, sections, links on
 *     the canonical host) and never points at the parked korual.shop domain;
 *  2. neither file claims the sold-out towel can be bought right now;
 *  3. the prices and B2B tiers in the files are the numbers the catalogue
 *     actually holds, so a price change cannot leave a stale markdown copy;
 *  4. product.md is a markdown alternate, not a second indexable page:
 *     X-Robots-Tag noindex + Link canonical to /product in vercel.json;
 *  5. both files are shipped by build.mjs and checked by postbuild / ci-gate.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { publicCatalog } from '../lib/catalog.mjs';

const llms = await readFile(new URL('../llms.txt', import.meta.url), 'utf8');
const productMd = await readFile(new URL('../product.md', import.meta.url), 'utf8');
const build = await readFile(new URL('../build.mjs', import.meta.url), 'utf8');
const sitemap = await readFile(new URL('../sitemap.xml', import.meta.url), 'utf8');
const postbuild = await readFile(new URL('../../scripts/postbuild-verify.mjs', import.meta.url), 'utf8');
const ciGate = await readFile(new URL('../../scripts/ci-gate.mjs', import.meta.url), 'utf8');
const vercel = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));

const CATALOG = publicCatalog();
const HOST = 'https://korual-control-center.vercel.app';
const won = (n) => Number(n).toLocaleString('en-US') + '원';
const b2c = CATALOG.variants.filter((variant) => variant.availability !== 'quote_only');

function header(source) {
  const entry = (vercel.headers || []).find((rule) => rule.source === source);
  assert.ok(entry, 'vercel.json has a headers entry for ' + source);
  const map = {};
  for (const item of entry.headers) map[item.key] = item.value;
  return map;
}

test('llms.txt follows the llmstxt.org shape and links to the public pages on the canonical host', () => {
  assert.match(llms, /^# KORUAL \(코루알\)\n/);
  assert.match(llms, /\n> \S/, 'a blockquote summary follows the H1');
  for (const [label, path] of [
    ['홈', '/'],
    ['상품', '/product'],
    ['상품 요약', '/product.md'],
    ['이용약관', '/terms'],
    ['환불·교환 정책', '/refund'],
    ['개인정보 처리방침', '/privacy'],
    ['카탈로그 JSON', '/api/catalog'],
    ['공개 상품 피드', '/api/catalog/feed']
  ]) {
    const url = HOST + path;
    assert.ok(llms.includes('](' + url + ')'), label + ' link is missing: ' + url);
  }
  // The korual.shop domain is on hold and must not be used as a site link;
  // the only korual.shop mention allowed is the Threads handle.
  for (const url of llms.match(/https?:\/\/[^\s)>]+/g) || []) {
    assert.equal(/^https:\/\/(www\.)?korual\.shop/.test(url), false, 'parked domain used as a link: ' + url);
  }
  assert.ok(llms.includes('https://www.threads.com/@korual.shop'));
  assert.ok(llms.includes('https://www.youtube.com/@korual_official'));
});

test('neither file claims the sold-out towel is in stock', () => {
  for (const [name, text] of [['llms.txt', llms], ['product.md', productMd]]) {
    for (const claim of ['InStock', '구매 가능', '재고 있음', '판매 중', '바로 구매']) {
      assert.equal(text.includes(claim), false, name + ' has a forbidden in-stock claim: ' + claim);
    }
    assert.ok(text.includes('품절'), name + ' must state the sold-out state');
  }
});

test('product.md is the markdown alternate of /product: canonical points to the HTML page', () => {
  const front = productMd.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(front, 'product.md has YAML front matter');
  assert.match(front[1], new RegExp('^canonical: ' + HOST.replace(/\./g, '\\.') + '/product$', 'm'));
  assert.match(front[1], /^updated: 2027-01-01$/m);
  assert.match(front[1], /^price_currency: KRW$/m);
  const heads = header('/product.md');
  assert.match(heads['Content-Type'], /^text\/markdown;\s*charset=utf-8$/);
  assert.match(heads['X-Robots-Tag'], /noindex/);
  assert.equal(heads['Link'], '<' + HOST + '/product>; rel="canonical"');
  const llmsHeads = header('/llms.txt');
  assert.match(llmsHeads['Content-Type'], /^text\/plain;\s*charset=utf-8$/);
  // Both are agent files, not extra search landing pages: the sitemap keeps its five pages.
  assert.equal(sitemap.includes('llms.txt'), false);
  assert.equal(sitemap.includes('product.md'), false);
});

test('the prices and B2B tiers in both files match the catalogue', () => {
  for (const variant of b2c) {
    const price = won(variant.price);
    assert.ok(productMd.includes(variant.sku), 'product.md is missing SKU ' + variant.sku);
    assert.ok(productMd.includes(price), 'product.md is missing the catalogue price ' + price);
    assert.ok(llms.includes(price), 'llms.txt is missing the catalogue price ' + price);
    assert.equal(variant.availability, 'sold_out', 'catalogue state changed — update product.md/llms.txt and this test');
  }
  for (const tier of CATALOG.b2b.tiers) {
    const amount = won(tier.amount);
    assert.ok(productMd.includes(amount), 'product.md is missing the B2B tier ' + amount);
    assert.ok(llms.includes(amount), 'llms.txt is missing the B2B tier ' + amount);
    assert.ok(productMd.includes(won(tier.unit_price)), 'product.md is missing the per-towel price ' + won(tier.unit_price));
  }
  assert.ok(productMd.includes('VAT 별도'));
  assert.ok(llms.includes('VAT 별도'));
});

test('llms.txt and product.md carry the facts an answer can cite', () => {
  for (const phrase of ['코마 40수', '180g', '40×80cm', '재입고 알림', 'VAT 별도', '7일 이내', '3개월', '30일', '3영업일', '180일', '769-46-00621', 'korual@naver.com', '0507-1342-7713']) {
    assert.ok(llms.includes(phrase), 'llms.txt is missing: ' + phrase);
    assert.ok(productMd.includes(phrase), 'product.md is missing: ' + phrase);
  }
  assert.ok(llms.includes('무료 샘플'), 'llms.txt states the claims KORUAL does not make');
  assert.ok(productMd.includes('자수'), 'product.md describes the embroidery variant');
});

test('the build ships both agent files and postbuild / ci-gate require them in dist', () => {
  for (const file of ['llms.txt', 'product.md']) {
    assert.match(build, new RegExp("^\\s*'" + file.replace('.', '\\.') + "',$", 'm'), 'build.mjs must ship ' + file);
    assert.equal(postbuild.includes("'" + file + "'"), true, 'postbuild must verify dist/' + file);
    assert.equal(ciGate.includes("'platform/" + file + "'"), true, 'ci-gate must require platform/' + file);
  }
});
