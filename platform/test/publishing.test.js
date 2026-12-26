/* What the deployment publishes besides the pages themselves.
 *
 * The platform answers every unknown path with index.html (the rewrite in
 * vercel.json), so a file that is not in the build is not a 404: it is the
 * marketing page with a 200. On 2026-12-15 that is what /robots.txt and
 * /sitemap.xml did, and a crawler would have read HTML. The admin screens are
 * behind the same catch-all, so they have to say noindex themselves.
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
const cc = await read('public/cc/index.html');
const dashboard = await read('public/cc/dashboard.html');
const uiV7 = await read('ui-v7.js');
const postbuild = await readFile(new URL('../../scripts/postbuild-verify.mjs', import.meta.url), 'utf8');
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
  assert.deepEqual(urls.map((url) => new URL(url).pathname), ['/', '/product']);
  for (const url of urls) assert.match(url, /^https:\/\//);
  // The comment above may name the admin screens; only <loc> values matter.
  assert.doesNotMatch(sitemap.replace(/<!--[\s\S]*?-->/g, ''), /\/cc|\/operator|\/api\//);
});

test('the sitemap lastmod is 2026-12-27 for both public pages, not the stale 2026-12-15', () => {
  const lastmods = [...sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((match) => match[1]);
  assert.equal(lastmods.length, 2);
  assert.deepEqual(lastmods, ['2026-12-27', '2026-12-27']);
  assert.equal(sitemap.includes('2026-12-15'), false);
  // 호스트 안내 주석은 그대로 남아 있다.
  assert.match(sitemap, /When korual\.shop starts\s+serving this platform the <loc> values move to that host/);
});

test('both public pages advertise the product feed with an alternate JSON link in <head>', () => {
  for (const [name, html] of [['index.html', index], ['product.html', product]]) {
    const head = html.slice(0, html.indexOf('</head>'));
    const links = [...head.matchAll(/<link\b[^>]*>/g)].map((m) => m[0]);
    const alternates = links.filter((tag) => /rel="alternate"/.test(tag));
    assert.equal(alternates.length, 1, name + ' must carry exactly one alternate link');
    assert.match(alternates[0], /type="application\/json"/, name + ' alternate type');
    assert.match(alternates[0], new RegExp('href="' + FEED_PATH + '"'), name + ' alternate href');
    assert.equal((html.match(new RegExp(FEED_PATH, 'g')) || []).length >= 1, true);
  }
});

test('the build ships both crawler files, so they are served instead of index.html', () => {
  assert.match(build, /^\s*'robots\.txt',$/m);
  assert.match(build, /^\s*'sitemap\.xml',$/m);
  // 링크를 넣은 두 페이지도 빌드가 dist로 내보내고, postbuild가 산출물을 검사한다.
  for (const file of ['index.html', 'product.html']) {
    assert.match(build, new RegExp("^\\s*'" + file.replace('.', '\\.') + "',$", 'm'), file);
  }
  for (const distFile of ['index.html', 'product.html', 'robots.txt', 'sitemap.xml']) {
    assert.equal(postbuild.includes("'" + distFile + "'"), true, 'postbuild must verify dist/' + distFile);
  }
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
