/* What the deployment publishes besides the pages themselves.
 *
 * Until 2026-12-31 the platform answered every unknown path with index.html
 * (the catch-all rewrite in vercel.json), so a file that was not in the build
 * was not a 404: it was the marketing page with a 200. On 2026-12-15 that is
 * what /robots.txt and /sitemap.xml did, and a crawler would have read HTML.
 * The catch-all is gone now: an unknown path answers HTTP 404 with dist/404.html,
 * which is shipped here, and the admin screens still say noindex themselves.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (name) => readFile(new URL('../' + name, import.meta.url), 'utf8');

const robots = await read('robots.txt');
const sitemap = await read('sitemap.xml');
const build = await read('build.mjs');
const index = await read('index.html');
const product = await read('product.html');
const notFound = await read('404.html');
const cc = await read('public/cc/index.html');
const dashboard = await read('public/cc/dashboard.html');
const uiV7 = await read('ui-v7.js');
const postbuild = await readFile(new URL('../../scripts/postbuild-verify.mjs', import.meta.url), 'utf8');
const vercel = JSON.parse(await read('vercel.json'));
const FEED_PATH = '/api/catalog/feed';

test('robots.txt keeps crawlers out of the two admin screens and points at the sitemap', () => {
  assert.match(robots, /^User-agent: \*/m);
  assert.match(robots, /^Allow: \/$/m);
  for (const path of ['/cc', '/operator', '/api/']) {
    assert.match(robots, new RegExp('^Disallow: ' + path.replace('/', '\\/') + '$', 'm'), path + ' is not disallowed');
  }
  assert.match(robots, /^Sitemap: https:\/\/\S+\/sitemap\.xml$/m);
});

test('robots.txt allows only the public product feed under /api/ and lists Allow before Disallow', () => {
  assert.match(robots, /^Allow: \/api\/catalog\/feed$/m);
  const allowAt = robots.search(/^Allow: \/api\/catalog\/feed$/m);
  const disallowAt = robots.search(/^Disallow: \/api\/$/m);
  assert.ok(allowAt >= 0 && disallowAt > allowAt, 'Allow: /api/catalog/feed must come before Disallow: /api/');
  // 다른 /api/ 경로를 허용하는 Allow 줄은 없다(관리·운영 API는 계속 차단).
  const allows = [...robots.matchAll(/^Allow:\s*(\S+)\s*$/gm)].map((m) => m[1]);
  assert.deepEqual(allows, ['/', '/api/catalog/feed']);
  // 왜 허용하는지 주석이 남아 있다.
  assert.match(robots, /#.*public product feed.*\/api\/catalog\/feed/i);
});

test('the sitemap lists the public pages and none of the admin ones', () => {
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  assert.deepEqual(urls.map((url) => new URL(url).pathname), ['/', '/product', '/brand', '/terms', '/refund', '/privacy']);
  for (const url of urls) assert.match(url, /^https:\/\//);
  for (const url of urls) assert.match(url, /^https:\/\/korual-control-center\.vercel\.app(\/|\/product$|\/brand$|\/terms$|\/refund$|\/privacy$)/);
  // The comment above may name the admin screens; only <loc> values matter.
  assert.doesNotMatch(sitemap.replace(/<!--[\s\S]*?-->/g, ''), /\/cc|\/operator|\/api\//);
});

test('the sitemap lastmod is 2027-01-02 for /brand and 2026-12-31 for the other five public pages, not the stale 2026-12-27 or 2026-12-15', () => {
  const lastmods = [...sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((match) => match[1]);
  assert.equal(lastmods.length, 6);
  assert.deepEqual(lastmods, ['2026-12-31', '2026-12-31', '2027-01-02', '2026-12-31', '2026-12-31', '2026-12-31']);
  assert.equal(sitemap.includes('2026-12-27'), false);
  assert.equal(sitemap.includes('2026-12-15'), false);
  // 호스트 안내 주석은 그대로 남아 있다.
  assert.match(sitemap, /When korual\.shop starts serving this platform the <loc> values move to that host/);
});

test('both public pages advertise the product feed and the RSS feed with alternate links in <head>', () => {
  // 2027-01-02: the RSS alternate (<link rel="alternate" type="application/rss+xml">)
  // joins the product JSON feed link, so the guard now counts each type on its own.
  for (const [name, html] of [['index.html', index], ['product.html', product]]) {
    const head = html.slice(0, html.indexOf('</head>'));
    const links = [...head.matchAll(/<link\b[^>]*>/g)].map((m) => m[0]);
    const alternates = links.filter((tag) => /rel="alternate"/.test(tag));
    const json = alternates.filter((tag) => /type="application\/json"/.test(tag));
    assert.equal(json.length, 1, name + ' must carry exactly one JSON alternate link');
    assert.match(json[0], new RegExp('href="' + FEED_PATH + '"'), name + ' alternate href');
    const rss = alternates.filter((tag) => /type="application\/rss\+xml"/.test(tag));
    assert.equal(rss.length, 1, name + ' must carry exactly one RSS alternate link');
    assert.match(rss[0], /href="https:\/\/korual-control-center\.vercel\.app\/feed\.xml"/, name + ' RSS alternate href');
    assert.equal((html.match(new RegExp(FEED_PATH, 'g')) || []).length >= 1, true);
  }
});

test('the build ships both crawler files and the 404 page, so they are served instead of index.html', () => {
  assert.match(build, /^\s*'robots\.txt',$/m);
  assert.match(build, /^\s*'sitemap\.xml',$/m);
  assert.match(build, /^\s*'404\.html',$/m);
  // 링크를 넣은 두 페이지도 빌드가 dist로 내보내고, postbuild가 산출물을 검사한다.
  for (const file of ['index.html', 'product.html']) {
    assert.match(build, new RegExp("^\\s*'" + file.replace('.', '\\.') + "',$", 'm'), file);
  }
  for (const distFile of ['index.html', 'product.html', 'robots.txt', 'sitemap.xml', '404.html']) {
    assert.equal(postbuild.includes("'" + distFile + "'"), true, 'postbuild must verify dist/' + distFile);
  }
});

test('the build ships the TikTok verification file and app icon at the site root', async () => {
  // 2027-01-02: both files were committed under public/, but build.mjs only
  // copied public/cc into dist, so production answered 404 for each of them
  // and TikTok's URL-prefix ownership check could not read its file. They are
  // copied to dist as-is and checked after the build.
  const files = ['tiktokZErLh9tfVV3EEDJpLZScv1lIWkjmGtx7.txt', 'korual-tiktok-icon-1024.png'];
  for (const file of files) {
    const source = await read('public/' + file);
    assert.ok(source.length > 0, 'public/' + file + ' must exist');
    assert.equal(build.includes(`'./public/${file}'`) || build.includes(file), true, 'build must copy public/' + file);
    assert.equal(postbuild.includes("'" + file + "'"), true, 'postbuild must verify dist/' + file);
  }
  assert.equal(await read('public/tiktokZErLh9tfVV3EEDJpLZScv1lIWkjmGtx7.txt'), 'tiktok-developers-site-verification=ZErLh9tfVV3EEDJpLZScv1lIWkjmGtx7');
});

test('the pages describe themselves to a link preview', () => {
  for (const [name, html] of [['index.html', index], ['product.html', product]]) {
    for (const tag of ['og:title', 'og:description', 'og:image', 'og:url']) {
      assert.match(html, new RegExp('property="' + tag + '" content="https?[^"]*"|property="' + tag + '" content="[^"]+"'), name + ' has no ' + tag);
    }
    assert.match(html, /<link rel="canonical" href="https:\/\/[^"]+"\s*\/?>/, name + ' has no canonical link');
  }
});

test('the login screen and the dashboard shell are not indexed', () => {
  assert.match(cc, /<meta name="robots" content="noindex,nofollow">/);
  // The dashboard HTML is static and public (its data needs a session, the shell
  // does not), so it says noindex itself instead of relying on robots.txt alone.
  assert.match(dashboard, /<meta name="robots" content="noindex,nofollow">/);
});

test('the success layer is loaded once, not once by the page and once by its loader', () => {
  // ui-v7.js carries the production loader. Its guard only sees a tag that
  // marks itself, so the page's own tag has to carry the marker; without it the
  // file was fetched and initialised twice and every funnel session counted double.
  assert.match(uiV7, /document\.querySelector\('script\[data-korual-success-loader\]'\)/);
  const tags = [...index.matchAll(/<script[^>]*success-layer\.js[^>]*>/g)].map((match) => match[0]);
  assert.equal(tags.length, 1);
  assert.match(tags[0], /data-korual-success-loader="true"/);
});

test('vercel.json has no catch-all rewrite to index.html: an unknown path is a real 404', () => {
  const rewrites = vercel.rewrites || [];
  assert.ok(rewrites.length > 0, 'rewrites still open the pretty routes');
  // The catch-all `/(.*) → /index.html` made every unknown path HTTP 200 + home HTML (2026-12-31 실측).
  assert.equal(rewrites.some((rule) => rule.source === '/(.*)'), false, 'catch-all rewrite must stay removed');
  assert.equal(rewrites.some((rule) => rule.destination === '/index.html'), false, 'nothing rewrites to index.html any more');
  // 404.html is a static file in dist; Vercel serves it with HTTP 404 for unmatched paths.
  assert.equal(rewrites.some((rule) => /404/.test(String(rule.destination))), false, 'the 404 page is served by the file, not a rewrite');
});

test('every pretty route keeps its exact rewrite and its trailing-slash variant', () => {
  const map = new Map((vercel.rewrites || []).map((rule) => [rule.source, rule.destination]));
  const expected = {
    '/operator': '/operator.html', '/operator/': '/operator.html',
    '/product': '/product.html', '/product/': '/product.html',
    '/brand': '/brand.html', '/brand/': '/brand.html',
    '/lab': '/lab.html', '/lab/': '/lab.html',
    '/terms': '/terms.html', '/terms/': '/terms.html',
    '/refund': '/refund.html', '/refund/': '/refund.html',
    '/privacy': '/privacy.html', '/privacy/': '/privacy.html',
    '/cc': '/cc/index.html', '/cc/': '/cc/index.html',
    '/simulator': '/simulator.html', '/simulator/': '/simulator.html'
  };
  for (const [source, destination] of Object.entries(expected)) {
    assert.equal(map.get(source), destination, source + ' rewrite');
  }
  // Every rewrite is an exact path or the operator API tail — no wildcard page rewrite sneaks back in.
  for (const rule of vercel.rewrites || []) {
    assert.equal(rule.source === '/(.*)' || /^\(.*\)$/.test(rule.source), false, 'wildcard page rewrite: ' + rule.source);
  }
  // The operator API rewrites stay ahead of the static operator page.
  const sources = (vercel.rewrites || []).map((rule) => rule.source);
  for (const apiSource of ['/operator/api/(.*)', '/operator/api', '/api/operator/(.*)']) {
    assert.ok(sources.indexOf(apiSource) >= 0, apiSource + ' must stay');
    assert.ok(sources.indexOf(apiSource) < sources.indexOf('/operator'), apiSource + ' must come before /operator');
  }
});

test('404.html is a self-contained Korean noindex page that leads back to every public page', () => {
  assert.match(notFound, /<html lang="ko"/);
  assert.match(notFound, /<meta name="viewport"/);
  assert.match(notFound, /<meta name="robots" content="noindex,follow"\s*\/?>/);
  assert.doesNotMatch(notFound, /<link rel="canonical"/, 'a 404 page has no canonical URL');
  assert.match(notFound, /<title>[^<]*찾을 수 없습니다[^<]*KORUAL[^<]*<\/title>/);
  for (const href of ['/', '/product.html', '/lab.html', '/terms.html', '/refund.html', '/privacy.html']) {
    assert.match(notFound, new RegExp('href="' + href.replace('.', '\\.') + '"'), '404.html link to ' + href);
  }
  // Same brand footer as the legal pages.
  assert.match(notFound, /대표 김양수/);
  assert.match(notFound, /korual@naver\.com/);
  // Self-contained: no external script that could fail on a broken path.
  assert.doesNotMatch(notFound, /<script\b/i);
});
