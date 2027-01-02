import { rm, mkdir, cp, copyFile, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { toBrowserModule } from '../shared/quote-trust-build.mjs';
import { assemblePages } from './src/assemble.mjs';

const base = new URL('./', import.meta.url);
const dist = new URL('./dist/', import.meta.url);

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

const files = [
  'index.html',
  'meta.js',
  'schema.js',
  'superapp-core.js',
  'style.css',
  'app.js',
  'simulator.html',
  'simulator.js',
  'simulator-model.js',
  // The sales surface (draft 06): the product page, the operator console and
  // the two scripts they call. Kept as plain files so a deployment serves them
  // without a bundler.
  'product.html',
  // Public legal pages (terms, refund, privacy) are NOT copied: they are assembled
  // from src/pages + src/partials below (docs/platform-source-structure.md).
  // 404 page: Vercel answers any unmatched path with this file and HTTP 404
  // (2026-12-31, the catch-all rewrite to index.html was removed — it made
  // every unknown path answer 200 with the home page).
  '404.html',
  'storefront.js',
  // AI 견적 도우미: /ai(ai.js)와 /product(storefront.js)가 함께 쓰는 수량·메모 규칙.
  'quote-helper.js',
  'korual-ai.js',
  'ai.html',
  'ai.js',
  'ai.css',
  'ai-visual.svg',
  // The first-order practice room (/lab.html): mock data only, no API calls.
  // Its engine is a plain ES module so the same file is unit-tested in Node.
  'lab.html',
  'lab.js',
  'lab-engine.js',
  'operator.html',
  'operator-ui.js',
  'site.css',
  'discovery.css',
  'redesign.css',
  'growth.css',
  'ui-v2.css',
  'ui-v3.css',
  'ui-v4.css',
  'ui-v5.css',
  'ui-v6.css',
  'ui-v7.css',
  'success-layer.css',
  // Premium brand layer (2026-12-13): loaded last, owns the palette and rhythm.
  'premium.css',
  'experience.css',
  'experience-planner.js',
  'experience-i18n.js',
  'experience-ui.js',
  'site.js',
  // One definition of domains, categories and services; read by site.js,
  // ui-v3.js and success-layer.js.
  'categories.js',
  'service-discovery.js',
  'privacy.js',
  'i18n.js',
  'growth.js',
  'ui-v2.js',
  'ui-v3.js',
  'ui-v4.js',
  'ui-v5.js',
  'ui-v6.js',
  'ui-v7.js',
  'success-layer.js',
  'seoul-night.webp',
  'service-scenes.png',
  'category-life-v2.webp',
  'category-travel-v2.webp',
  'category-wellness-v2.webp',
  'category-charter-v1.webp',
  'category-business-v1.webp',
  'manifest.webmanifest',
  'icon.svg',
  // Crawler files. Shipped in dist so they are served as static files ahead
  // of the rewrites; without them a request for /robots.txt answered with
  // index.html (2026-12-15).
  'robots.txt',
  'sitemap.xml',
  // AI search·shopping agents (llmstxt.org convention): site summary and a
  // markdown product page. product.md stays out of the sitemap and gets
  // noindex + canonical-to-HTML headers in vercel.json; the HTML page is
  // still the canonical document.
  'llms.txt',
  'product.md',
];

for (const file of files) {
  await copyFile(new URL(file, base), new URL(file, dist));
}

// Pilot page assembly (2027-01-02): the three legal pages are built from
// platform/src/pages/*.html with <!-- include: partials/… --> markers expanded,
// sharing the design tokens and the legal-family CSS instead of copying inline
// styles into every page. The output is still a complete standalone HTML file.
await mkdir(new URL('./dist/', base), { recursive: true });
const assembledPages = await assemblePages({ outDir: fileURLToPath(dist) });
await copyFile(new URL('./src/tokens.css', base), new URL('./dist/tokens.css', base));
await copyFile(new URL('./src/legal.css', base), new URL('./dist/legal.css', base));

// Product photography used by the home plate and the product page.
const assets = [
  'assets/product-13-bath-towel.jpg',
  'assets/fonts/nanum-myeongjo-regular.woff2',
  'assets/fonts/nanum-myeongjo-bold.woff2',
];
await mkdir(new URL('./dist/assets/fonts/', base), { recursive: true });
for (const file of assets) {
  await copyFile(new URL(file, base), new URL(file, dist));
}

// The control center app (login + dashboard on the ops sheet v2). Served at
// /cc by the rewrite in vercel.json; the files stay plain so no bundler runs.
await cp(new URL('./public/cc/', base), new URL('./dist/cc/', base), { recursive: true });

// TikTok developer app files, served from the site root (2027-01-02):
//  - tiktokZErLh9tfVV3EEDJpLZScv1lIWkjmGtx7.txt — URL-prefix ownership check
//    (contents: tiktok-developers-site-verification=...). TikTok fetches it at
//    https://<host>/<file> and never follows a rewrite.
//  - korual-tiktok-icon-1024.png — app icon uploaded in the developer console.
// Both were committed under public/ (2027-01-01) but only public/cc was copied
// into dist, so production answered 404 for each of them.
const publicRootFiles = [
  'tiktokZErLh9tfVV3EEDJpLZScv1lIWkjmGtx7.txt',
  'korual-tiktok-icon-1024.png',
  // RSS feed for AI crawlers / feed readers (2027-01-02 GEO/AEO): a static
  // list of the real public pages. Head <link rel="alternate"> points here.
  'feed.xml',
];
for (const file of publicRootFiles) {
  await copyFile(new URL(`./public/${file}`, base), new URL(file, dist));
}

// The quote source/fee/expiry engine is shared with the Node tests and the edge
// function; the browser gets a generated classic script (see shared/quote-trust.mjs).
const trust = await readFile(new URL('../shared/quote-trust.mjs', import.meta.url), 'utf8');
await writeFile(new URL('./dist/quote-trust.js', base), toBrowserModule(trust));

console.log(`KORUAL production build complete: ${files.length} assets + ${assembledPages.length} assembled pages (${assembledPages.join(', ')}) + tokens.css/legal.css + cc app + ${publicRootFiles.length} public root files + quote-trust.js + ${assets.length} images`); // success-flow-2026-10-02
