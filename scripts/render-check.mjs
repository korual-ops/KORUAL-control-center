#!/usr/bin/env node
/* KORUAL 웹페이지 렌더링 자동 점검 (렌더 오토시뮬레이션).
 *
 * 배포된/빌드된 KORUAL 웹페이지의 주요 화면을 Playwright(Chromium)로 실제 렌더해서
 * 데스크톱(1440×900)과 모바일(390×844, 터치·모바일 UA·DPR 2) 레이아웃 깨짐을 잡는다.
 *
 *   node scripts/render-check.mjs                      # platform/dist를 내장 정적 서버로 점검
 *   node scripts/render-check.mjs --base-url https://korual-control-center.vercel.app
 *
 * 각 페이지·뷰포트마다:
 *   (a) 가로 오버플로 없음 — scrollWidth가 실제 기준 폭(innerWidth·clientWidth·요청 뷰포트 폭 중
 *       가장 작은 값, 허용오차 1px)을 넘지 않음. 모바일 Chromium은 내용이 넓으면 innerWidth를
 *       늘려 버리므로 innerWidth만과 비교하면 진짜 넘침을 놓친다(2027-01-02 /product 모바일 402px).
 *   (b) 콘솔 오류·런타임 예외 없음
 *   (c) 리소스 로드 실패 / 4xx·5xx 없음
 *   (d) 한글 텍스트 요소가 화면 밖으로 넘치지 않음 (bounding box 휴리스틱)
 *   (e) 전체 페이지 스크린샷 artifacts/render-check/<viewport>/<page>.png
 *       + 결과 요약 artifacts/render-check/render-check-report.json
 *
 * 실패 항목이 하나라도 있으면 종료 코드 1, 설정 오류(빌드 없음·playwright 없음)는 2.
 *
 * 로컬(dist) 모드는 Playwright 패키지를 `platform/package.json`의 devDependency에서 찾는다.
 * 내장 정적 서버는 `platform/vercel.json`의 정적 rewrite(/product→/product.html 등)를 그대로
 * 적용하고, /api/catalog는 실제 카탈로그 모듈(platform/lib/catalog-inventory.mjs)의 정적
 * 결과를 돌려준다 — 상품·AI 페이지가 가격표 없이 빈 화면으로 통과하지 않게 하기 위해서다.
 */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, stat, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PAGES,
  VIEWPORTS,
  OVERFLOW_TOLERANCE_PX,
  USAGE,
  parseArgs,
  targetUrl,
  evaluateHorizontalOverflow,
  selectTextOverflowOffenders,
  summarizeResults,
  formatSummaryTable,
  describeFailure,
  buildReport
} from './render-check-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLATFORM = path.join(ROOT, 'platform');
const DIST = path.join(PLATFORM, 'dist');
const CONFIG = path.join(PLATFORM, 'vercel.json');
const REPORT_NAME = 'render-check-report.json';
const SETTLE_MS = 250;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/rss+xml; charset=utf-8'
};

const platformRequire = createRequire(path.join(PLATFORM, 'package.json'));

function loadPlaywright() {
  try {
    return platformRequire('playwright');
  } catch (error) {
    const first = String((error && error.message) || error).split('\n')[0];
    throw new Error(
      `playwright를 찾을 수 없습니다. \`cd platform && npm install\` 후 \`npx playwright install --with-deps chromium\`을 실행하세요. (${first})`
    );
  }
}

function playwrightVersion() {
  try {
    return platformRequire('playwright/package.json').version || null;
  } catch {
    return null;
  }
}

/* ---------- 로컬 dist 정적 서버 (vercel.json 정적 rewrite + 카탈로그 스텁) ---------- */

async function loadStaticRewrites() {
  const map = new Map();
  let vercel;
  try {
    vercel = JSON.parse(await readFile(CONFIG, 'utf8'));
  } catch {
    return map;
  }
  for (const rule of vercel.rewrites || []) {
    if (!rule || typeof rule.source !== 'string' || typeof rule.destination !== 'string') continue;
    // 동적 경로(:slug, (.*))와 API 함수는 정적 서버가 흉내 낼 대상이 아니다.
    if (/[:*()]/.test(rule.source)) continue;
    if (!rule.destination.startsWith('/') || rule.destination.startsWith('/api/')) continue;
    if (rule.destination.includes('?') || rule.destination.includes('#')) continue;
    map.set(rule.source, rule.destination);
  }
  return map;
}

function resolveInside(root, pathname) {
  if (typeof pathname !== 'string' || pathname.includes('\0') || pathname.includes('\\')) return null;
  const full = path.resolve(root, '.' + (pathname.startsWith('/') ? pathname : '/' + pathname));
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  return full;
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

async function sendFile(res, filePath, cache = false) {
  const data = await readFile(filePath);
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
    'Cache-Control': cache ? 'public, max-age=31536000, immutable' : 'no-store, max-age=0'
  });
  res.end(data);
}

async function isFile(filePath) {
  if (!filePath) return false;
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function startStaticServer() {
  const rewrites = await loadStaticRewrites();
  let catalogModule = null;

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return sendJson(res, 400, { ok: false, error: 'INVALID_PATH' });
      }

      if (pathname === '/healthz') {
        return sendJson(res, 200, { ok: true, app: 'korual-render-check', runtime: 'local-dist' });
      }

      // 홈(index.html→app.js)은 로드 직후 /api/health·/api/version을 확인해 상태를 그린다.
      // Vercel 함수가 없는 로컬 dist에서도 이 상태 표시가 정상 렌더되도록 최소 응답을 준다.
      if (pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, service: 'korual-platform', mode: 'local-dist-stub' });
      }
      if (pathname === '/api/version') {
        return sendJson(res, 200, {
          ok: true,
          service: 'korual-platform',
          commit: 'local',
          ref: null,
          environment: 'local-dist',
          region: null
        });
      }

      if (pathname === '/api/catalog') {
        if (!catalogModule) {
          const modUrl = pathToFileURL(path.join(PLATFORM, 'lib', 'catalog-inventory.mjs')).href;
          catalogModule = await import(modUrl);
        }
        // env를 비워 Supabase 오버레이 없이 정적 카탈로그를 그대로 받는다(네트워크 무관).
        const payload = await catalogModule.loadPublicCatalog({ env: {} });
        return sendJson(res, 200, payload);
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { ok: false, error: 'NOT_FOUND' });
      }

      const mapped = rewrites.get(pathname) || pathname;
      const candidate = resolveInside(DIST, mapped === '/' ? '/index.html' : mapped);
      if (await isFile(candidate)) {
        return sendFile(res, candidate, pathname.includes('/assets/'));
      }
      if (candidate) {
        const dirIndex = resolveInside(DIST, path.posix.join(mapped, 'index.html'));
        if (await isFile(dirIndex)) return sendFile(res, dirIndex);
      }

      if (path.posix.extname(pathname)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end('Not found');
      }

      // Vercel과 같은 동작: 알 수 없는 경로는 404.html을 HTTP 404로 응답한다.
      const notFound = resolveInside(DIST, '/404.html');
      if (await isFile(notFound)) {
        const body = await readFile(notFound);
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(body);
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('Not found');
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'STATIC_SERVER_ERROR', message: String((error && error.message) || error) }));
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

/* ---------- 페이지 한 장 × 뷰포트 하나 점검 ---------- */

async function checkOne({ chromium, page: spec, viewport, baseUrl, outDir, timeoutMs, tolerance }) {
  const url = targetUrl(baseUrl, spec.path);
  const context = await chromium.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.deviceScaleFactor,
    isMobile: viewport.isMobile,
    hasTouch: viewport.hasTouch,
    ...(viewport.userAgent ? { userAgent: viewport.userAgent } : {}),
    locale: 'ko-KR',
    colorScheme: 'light'
  });
  const page = await context.newPage();
  page.setDefaultTimeout(timeoutMs);

  const errors = [];
  const networkFailures = [];

  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    errors.push({ source: 'console', text: msg.text().slice(0, 300) });
  });
  page.on('pageerror', (error) => {
    errors.push({ source: 'pageerror', text: String((error && error.message) || error).slice(0, 300) });
  });
  page.on('requestfailed', (request) => {
    const failure = request.failure();
    networkFailures.push({
      url: request.url(),
      type: request.resourceType(),
      error: (failure && failure.errorText) || 'REQUEST_FAILED'
    });
  });
  page.on('response', (response) => {
    if (response.status() < 400) return;
    networkFailures.push({
      url: response.url(),
      type: response.request().resourceType(),
      status: response.status()
    });
  });

  const startedAt = Date.now();
  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: timeoutMs });
  } catch (error) {
    errors.push({ source: 'navigation', text: String((error && error.message) || error).split('\n')[0].slice(0, 300) });
  }
  try {
    await page.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true));
  } catch {
    // 문서가 없으면 아래 측정이 실패로 드러난다.
  }
  await page.waitForTimeout(SETTLE_MS);

  // (a) 가로 오버플로 + (d) 한글 텍스트 후보 수집 — DOM에서 직접 잰다.
  let metrics;
  try {
    metrics = await page.evaluate(({ tolerancePx, expectedWidth }) => {
      const hangul = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7A3]/;
      const innerWidth = window.innerWidth;
      const clientWidth = document.documentElement.clientWidth;
      const scrollWidth = document.documentElement.scrollWidth;
      const bodyScrollWidth = document.body ? document.body.scrollWidth : 0;
      // 모바일 Chromium은 내용이 넓으면 innerWidth를 늘려 버리므로, 요청한 뷰포트 폭까지
      // 포함해 가장 작은 값을 실제 기준 폭으로 쓴다.
      const bounds = [innerWidth, clientWidth, expectedWidth].filter((value) => value > 0);
      const referenceWidth = bounds.length ? Math.min.apply(null, bounds) : 0;
      const items = [];
      const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
      const root = document.body || document.documentElement;
      const elements = root ? root.querySelectorAll('*') : [];
      for (const el of elements) {
        if (skipTags.has(el.tagName)) continue;
        let hasHangul = false;
        for (const child of el.childNodes) {
          if (child.nodeType === 3 && hangul.test(child.nodeValue || '')) {
            hasHangul = true;
            break;
          }
        }
        if (!hasHangul) continue;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') continue;
        if (Number(style.opacity) === 0) continue;
        if (el.closest('[hidden], [aria-hidden="true"], [inert]')) continue;
        if (style.clip === 'rect(0px, 0px, 0px, 0px)' || style.clipPath === 'inset(50%)') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 1 || rect.height <= 1) continue;
        if (rect.right <= referenceWidth + tolerancePx && rect.left >= -tolerancePx) continue;
        // 뷰포트 안쪽에서 잘라 주는 조상(overflow hidden/clip/auto/scroll)이 있으면
        // 화면 밖으로 흘러넘치는 것이 아니라 그 상자 안에서 클리핑된 것이다.
        let clipped = false;
        for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
          const as = getComputedStyle(a);
          if (as.overflowX === 'hidden' || as.overflowX === 'clip' || as.overflowX === 'auto' || as.overflowX === 'scroll') {
            const ar = a.getBoundingClientRect();
            if (ar.left >= -tolerancePx && ar.right <= referenceWidth + tolerancePx) {
              clipped = true;
              break;
            }
          }
        }
        if (clipped) continue;
        items.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className || '').slice(0, 80),
          text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        });
      }
      return { innerWidth, clientWidth, scrollWidth, bodyScrollWidth, referenceWidth, textCandidates: items.slice(0, 60) };
    }, { tolerancePx: tolerance, expectedWidth: viewport.width });
  } catch (error) {
    errors.push({ source: 'evaluate', text: String((error && error.message) || error).split('\n')[0].slice(0, 300) });
    metrics = { innerWidth: 0, clientWidth: 0, scrollWidth: 0, bodyScrollWidth: 0, referenceWidth: 0, textCandidates: [] };
  }

  // (e) 전체 페이지 스크린샷.
  const screenshotRel = path.posix.join(viewport.name, `${spec.slug}.png`);
  const screenshotAbs = path.join(outDir, viewport.name, `${spec.slug}.png`);
  let screenshot = screenshotRel;
  try {
    await mkdir(path.dirname(screenshotAbs), { recursive: true });
    await page.screenshot({ path: screenshotAbs, fullPage: true, animations: 'disabled' });
  } catch (error) {
    screenshot = null;
    errors.push({ source: 'screenshot', text: String((error && error.message) || error).split('\n')[0].slice(0, 300) });
  }

  await context.close();

  const overflow = evaluateHorizontalOverflow({
    innerWidth: metrics.innerWidth,
    clientWidth: metrics.clientWidth,
    scrollWidth: metrics.scrollWidth,
    viewportWidth: viewport.width
  }, tolerance);
  const referenceWidth = overflow.referenceWidth > 0 ? overflow.referenceWidth : viewport.width;
  const offenders = selectTextOverflowOffenders(metrics.textCandidates, referenceWidth, tolerance);
  const checks = {
    horizontalOverflow: {
      ok: overflow.ok,
      detail: { ...overflow, bodyScrollWidth: metrics.bodyScrollWidth }
    },
    consoleErrors: {
      ok: errors.length === 0,
      detail: { count: errors.length, errors: errors.slice(0, 20) }
    },
    networkFailures: {
      ok: networkFailures.length === 0,
      detail: { count: networkFailures.length, failures: networkFailures.slice(0, 20) }
    },
    koreanTextOverflow: {
      ok: offenders.length === 0,
      detail: { count: offenders.length, offenders: offenders.slice(0, 20) }
    }
  };
  const ok = Object.values(checks).every((check) => check.ok === true);

  return {
    page: spec.path,
    slug: spec.slug,
    title: spec.title,
    viewport: viewport.name,
    viewportSize: `${viewport.width}x${viewport.height}`,
    url,
    ok,
    durationMs: Date.now() - startedAt,
    checks,
    screenshot
  };
}

/* ---------- main ---------- */

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`render-check: ${error.message}`);
    console.error('도움말: node scripts/render-check.mjs --help');
    return 2;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }

  let chromium;
  let playwrightVersionValue = null;
  try {
    const playwright = loadPlaywright();
    chromium = playwright.chromium;
    playwrightVersionValue = playwrightVersion();
  } catch (error) {
    console.error(`render-check: ${error.message}`);
    return 2;
  }

  let server = null;
  let baseUrl = args.baseUrl;
  const mode = baseUrl ? 'remote' : 'local-dist';
  if (!baseUrl) {
    if (!existsSync(path.join(DIST, 'index.html'))) {
      console.error('render-check: platform/dist가 없습니다. 먼저 `cd platform && npm run build`를 실행하세요.');
      return 2;
    }
    try {
      const started = await startStaticServer();
      server = started.server;
      baseUrl = started.baseUrl;
    } catch (error) {
      console.error(`render-check: 로컬 정적 서버를 시작하지 못했습니다: ${error.message}`);
      return 2;
    }
  }

  const outDir = path.isAbsolute(args.outDir) ? args.outDir : path.resolve(ROOT, args.outDir);
  const results = [];
  let browser = null;
  let chromiumVersion = null;
  const generatedAt = new Date().toISOString();

  try {
    await mkdir(outDir, { recursive: true });
    browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    chromiumVersion = browser.version();

    console.log(`KORUAL render check — mode=${mode} baseUrl=${baseUrl}`);
    for (const viewport of VIEWPORTS) {
      for (const spec of PAGES) {
        const result = await checkOne({
          chromium: browser,
          page: spec,
          viewport,
          baseUrl,
          outDir,
          timeoutMs: args.timeoutMs,
          tolerance: OVERFLOW_TOLERANCE_PX
        });
        results.push(result);
        console.log(`  ${result.ok ? 'PASS' : 'FAIL'} ${viewport.name.padEnd(7)} ${spec.path.padEnd(16)} ${result.durationMs}ms`);
      }
    }
  } catch (error) {
    console.error(`render-check: 실행 실패: ${(error && error.stack) || error}`);
    return 2;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve));
  }

  const summary = summarizeResults(results);
  const report = buildReport({
    baseUrl,
    mode,
    generatedAt,
    nodeVersion: process.version,
    playwrightVersion: playwrightVersionValue,
    chromiumVersion,
    tolerancePx: OVERFLOW_TOLERANCE_PX,
    results
  });
  const reportPath = path.join(outDir, REPORT_NAME);
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

  console.log('');
  console.log(formatSummaryTable(results));
  const failures = results.filter((result) => !result.ok);
  for (const failure of failures) {
    console.log('');
    console.log(`[FAIL] ${failure.slug} [${failure.viewport}] ${failure.url}`);
    for (const line of describeFailure(failure)) console.log(`  - ${line}`);
  }
  console.log('');
  console.log(`render-check: ${summary.passed}/${summary.total} passed, ${summary.failed} failed`);
  console.log(`report: ${path.relative(process.cwd(), reportPath) || REPORT_NAME}`);
  console.log(`screenshots: ${path.relative(process.cwd(), outDir) || '.'}/<viewport>/<page>.png`);

  return summary.exitCode;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(`render-check: 예기치 못한 오류: ${(error && error.stack) || error}`);
    process.exitCode = 2;
  });
