/* Structured data and link-preview metadata for the two public pages.
 *
 * 2027-01-01: the home page still described itself as a "견적 비교" service while
 * the shop sells one product (코마 40수 180g 백색 호텔 타월). Search engines and
 * link previews read the static <head>, so the copy and the JSON-LD are pinned
 * here:
 *  1. the stale quote-comparison copy is gone from every meta/OG/Twitter tag;
 *  2. the home copy names the product, the restock notice and B2B quotes, and
 *     never claims the sold-out towel is in stock;
 *  3. both JSON-LD blocks are valid JSON, and Organization points at the two
 *     public channels (YouTube @korual_official, Threads @korual.shop);
 *  4. the Product offer takes its price from the catalogue at runtime — the
 *     static page holds no price and never says InStock.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { publicCatalog } from '../lib/catalog.mjs';

const home = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const product = await readFile(new URL('../product.html', import.meta.url), 'utf8');
const CATALOG = publicCatalog();

const context = vm.createContext({});
vm.runInContext(await readFile(new URL('../storefront.js', import.meta.url), 'utf8'), context, { filename: 'storefront.js' });
const store = context.KorualStorefront;

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function headOf(html) {
  const end = html.indexOf('</head>');
  assert.ok(end > 0, 'page has a </head>');
  return html.slice(0, end);
}

function metaContent(html, attr, name) {
  const pattern = new RegExp('<meta\\s+' + attr + '="' + name.replace(/[:.]/g, '\\$&') + '"\\s+content="([^"]*)"\\s*\\/?>', 'g');
  return [...html.matchAll(pattern)].map((match) => match[1]);
}

function jsonLdBlocks(html) {
  return [...html.matchAll(/<script\s+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
}

test('the home page no longer sells itself as a quote-comparison service', () => {
  const head = headOf(home);
  for (const stale of ['검증된 업체의 견적을 비교', '견적을 비교하고 예약까지', '생활과 여행을 연결하다']) {
    assert.equal(head.includes(stale), false, 'stale home <head> copy is still present: ' + stale);
  }
  for (const tag of ['description', 'og:description', 'twitter:description']) {
    const attr = tag === 'description' ? 'name' : 'property';
    const values = tag === 'twitter:description' ? metaContent(head, 'name', tag) : metaContent(head, attr, tag);
    assert.equal(values.length, 1, tag + ' must appear exactly once');
    assert.equal(values[0].includes('검증된 업체'), false, tag + ' still carries the old copy');
    for (const phrase of ['코루알(KORUAL)', '코마 40수 180g 백색 호텔 타월', '재입고 알림', '호텔·숙소 B2B 납품·견적 문의']) {
      assert.ok(values[0].includes(phrase), tag + ' is missing: ' + phrase);
    }
  }
});

test('the home page never claims the sold-out towel can be bought right now', () => {
  const head = headOf(home);
  const texts = [
    ...metaContent(head, 'name', 'description'),
    ...metaContent(head, 'property', 'og:description'),
    ...metaContent(head, 'name', 'twitter:description'),
    ...metaContent(head, 'property', 'og:title'),
    ...metaContent(head, 'name', 'twitter:title')
  ];
  for (const text of texts) {
    for (const claim of ['구매 가능', '재고 있음', '판매 중', '바로 구매', 'InStock']) {
      assert.equal(text.includes(claim), false, 'forbidden in-stock claim "' + claim + '" in: ' + text);
    }
  }
});

test('the home title is the one brand line in <title>, og:title and twitter:title', () => {
  const head = headOf(home);
  const title = head.match(/<title>([^<]+)<\/title>/);
  assert.ok(title, 'home has a <title>');
  assert.equal(title[1], 'KORUAL — 생활과 여행을 연결하는 호텔 타월 브랜드');
  assert.deepEqual(metaContent(head, 'property', 'og:title'), [title[1]]);
  assert.deepEqual(metaContent(head, 'name', 'twitter:title'), [title[1]]);
});

test('both public pages declare English and Japanese alternates for og:locale', () => {
  for (const [name, html] of [['index.html', home], ['product.html', product]]) {
    const head = headOf(html);
    assert.deepEqual(metaContent(head, 'property', 'og:locale'), ['ko_KR'], name + ' og:locale');
    assert.deepEqual(metaContent(head, 'property', 'og:locale:alternate'), ['en_US', 'ja_JP'], name + ' og:locale:alternate');
  }
});

test('the home page carries an Organization JSON-LD naming both official channels', () => {
  const blocks = jsonLdBlocks(home).map((raw) => JSON.parse(raw));
  const org = blocks.find((block) => block['@type'] === 'Organization');
  assert.ok(org, 'home has an Organization JSON-LD block');
  assert.equal(org['@context'], 'https://schema.org');
  assert.equal(org.name, 'KORUAL');
  assert.equal(org.alternateName, '코루알');
  assert.equal(org.url, 'https://korual-control-center.vercel.app/');
  assert.equal(org.email, 'korual@naver.com');
  assert.ok(Array.isArray(org.sameAs), 'Organization.sameAs is an array');
  assert.ok(org.sameAs.includes('https://www.youtube.com/@korual_official'), 'sameAs has YouTube @korual_official');
  assert.ok(org.sameAs.includes('https://www.threads.com/@korual.shop'), 'sameAs has Threads @korual.shop');
  // The JSON-LD lives in <head> where crawlers read it without running scripts.
  assert.ok(headOf(home).includes('application/ld+json'));
});

test('the product page has a complete Twitter Card and keeps its OG/canonical tags', () => {
  const head = headOf(product);
  assert.deepEqual(metaContent(head, 'name', 'twitter:card'), ['summary_large_image']);
  assert.deepEqual(metaContent(head, 'name', 'twitter:title'), ['KORUAL BATH TOWEL — 코루알 호텔 타월']);
  assert.deepEqual(metaContent(head, 'name', 'twitter:description'), ['코마 40수 180g 백색 호텔 타월. 1·2·4장 구성 가격과 호텔·숙소 B2B 단가표, 견적 요청.']);
  assert.deepEqual(metaContent(head, 'name', 'twitter:image'), ['https://korual-control-center.vercel.app/assets/product-13-bath-towel.jpg']);
  assert.deepEqual(metaContent(head, 'property', 'og:image'), metaContent(head, 'name', 'twitter:image'));
  assert.deepEqual(metaContent(head, 'property', 'og:title'), ['KORUAL BATH TOWEL — 코루알 호텔 타월']);
  assert.match(head, /<link rel="canonical" href="https:\/\/korual-control-center\.vercel\.app\/product"\s*\/?>/);
});

test('the product page carries a Product JSON-LD that is valid, sold out, and holds no price of its own', () => {
  const raw = jsonLdBlocks(product);
  // 2027-01-02: a FAQPage block was added next to the Product block for the
  // GEO/AEO audit. The Product block stays first (storefront.js reads
  // #productJsonLd by id); FAQPage has its own block and its own test.
  assert.ok(raw.length >= 1);
  assert.equal(JSON.parse(raw[0])['@type'], 'Product');
  const rawProduct = raw[0];
  const block = JSON.parse(rawProduct);
  assert.equal(block['@context'], 'https://schema.org');
  assert.equal(block['@type'], 'Product');
  assert.equal(block.name, 'KORUAL BATH TOWEL');
  assert.equal(block.alternateName, '코루알 호텔 타월');
  assert.equal(block.sku, 'P000000N');
  assert.equal(block.image, 'https://korual-control-center.vercel.app/assets/product-13-bath-towel.jpg');
  assert.equal(block.url, 'https://korual-control-center.vercel.app/product');
  assert.equal(block.brand['@type'], 'Brand');
  assert.equal(block.brand.name, 'KORUAL');
  assert.equal(block.offers['@type'], 'Offer');
  assert.equal(block.offers.priceCurrency, 'KRW');
  // Current catalogue: every B2C variant is sold out. Never InStock.
  assert.equal(block.offers.availability, 'https://schema.org/OutOfStock');
  assert.equal(rawProduct.includes('InStock'), false);
  // The static page holds no price literal; storefront.js fills it from /api/catalog.
  assert.equal(block.offers.price, undefined);
  // JSON-LD sits in <head>, and the script is findable by storefront.js.
  assert.ok(headOf(product).includes('application/ld+json'));
  assert.match(product, /<script type="application\/ld\+json" id="productJsonLd">/);
});

test('storefront.js writes the catalogue offer into the Product JSON-LD', () => {
  const offer = plain(store.productOffer(CATALOG));
  const single = CATALOG.variants.find((variant) => variant.quantity === 1);
  assert.equal(offer['@type'], 'Offer');
  assert.equal(offer.url, 'https://korual-control-center.vercel.app/product');
  assert.equal(offer.priceCurrency, 'KRW');
  assert.equal(offer.price, single.price);
  assert.equal(offer.availability, 'https://schema.org/OutOfStock');

  // Only plain states are mapped; anything unknown is left out, never guessed InStock.
  assert.equal(store.availabilityUrl('on_sale'), 'https://schema.org/InStock');
  assert.equal(store.availabilityUrl('sold_out'), 'https://schema.org/OutOfStock');
  assert.equal(store.availabilityUrl('preparing'), null);
  assert.equal(store.availabilityUrl('something_new'), null);
  assert.equal(store.productOffer(null), null);
  assert.equal(store.productOffer({ ok: false }), null);

  // A live catalogue flips the offer to InStock with that catalogue's price.
  const live = plain(CATALOG);
  live.variants[0].availability = 'on_sale';
  live.variants[0].price = 43000;
  const liveOffer = plain(store.productOffer(live));
  assert.equal(liveOffer.price, 43000);
  assert.equal(liveOffer.availability, 'https://schema.org/InStock');

  // The in-page script is updated in place, keeping its static fields and seller.
  const staticBlock = JSON.parse(jsonLdBlocks(product)[0]);
  const script = { textContent: jsonLdBlocks(product)[0] };
  const doc = { getElementById: (id) => (id === 'productJsonLd' ? script : null) };
  const applied = plain(store.applyProductJsonLd(doc, CATALOG));
  assert.equal(applied.sku, staticBlock.sku);
  assert.equal(applied.offers.price, single.price);
  assert.equal(applied.offers.availability, 'https://schema.org/OutOfStock');
  assert.equal(applied.offers.seller.name, 'KORUAL');
  const written = JSON.parse(script.textContent);
  assert.equal(written.offers.price, single.price);

  // A broken block or missing element is left alone, not replaced with a guess.
  assert.equal(store.applyProductJsonLd({ getElementById: () => null }, CATALOG), null);
  const broken = { textContent: '{not json' };
  assert.equal(store.applyProductJsonLd({ getElementById: () => broken }, CATALOG), null);
  assert.equal(broken.textContent, '{not json');
});
