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

test('robots.txt keeps crawlers out of the two admin screens and points at the sitemap', () => {
  assert.match(robots, /^User-agent: \*/m);
  assert.match(robots, /^Allow: \/$/m);
  for (const path of ['/cc', '/operator', '/api/']) {
    assert.match(robots, new RegExp('^Disallow: ' + path.replace('/', '\\/') + '$', 'm'), path + ' is not disallowed');
  }
  assert.match(robots, /^Sitemap: https:\/\/\S+\/sitemap\.xml$/m);
});

test('the sitemap lists the public pages and none of the admin ones', () => {
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  assert.deepEqual(urls.map((url) => new URL(url).pathname), ['/', '/product']);
  for (const url of urls) assert.match(url, /^https:\/\//);
  // The comment above may name the admin screens; only <loc> values matter.
  assert.doesNotMatch(sitemap.replace(/<!--[\s\S]*?-->/g, ''), /\/cc|\/operator|\/api\//);
});

test('the build ships both crawler files, so they are served instead of index.html', () => {
  assert.match(build, /^\s*'robots\.txt',$/m);
  assert.match(build, /^\s*'sitemap\.xml',$/m);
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
