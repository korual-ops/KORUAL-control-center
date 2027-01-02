/* 렌더링 자동 점검(렌더 오토시뮬레이션) 단위·계약 테스트 (2027-01-02).
 *
 * scripts/render-check-lib.mjs의 순수 로직(뷰포트·페이지 정의, 인자 해석, 4가지 판정,
 * 요약표·리포트)을 직접 검증하고, scripts/render-check.mjs CLI·package.json 스크립트·
 * GitHub Actions 워크플로·문서가 계약대로 붙어 있는지 파일로 확인한다.
 * 실제 Chromium 렌더는 여기서 재현하지 않는다(워크플로가 platform/dist로 실행).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_OUT_DIR,
  DEFAULT_TIMEOUT_MS,
  MOBILE_USER_AGENT,
  OVERFLOW_TOLERANCE_PX,
  PAGES,
  USAGE,
  VIEWPORTS,
  buildReport,
  describeFailure,
  evaluateHorizontalOverflow,
  formatSummaryTable,
  normalizeBaseUrl,
  parseArgs,
  selectTextOverflowOffenders,
  summarizeResults,
  targetUrl
} from '../../scripts/render-check-lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'render-check.mjs');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

/* ---------- 페이지·뷰포트 정의 ---------- */

test('점검 페이지는 대표가 지정한 주요 8개 화면이다', () => {
  assert.deepEqual(PAGES.map((p) => p.path), ['/', '/product', '/ai', '/terms', '/refund', '/privacy', '/lab.html', '/simulator.html']);
  assert.equal(new Set(PAGES.map((p) => p.slug)).size, PAGES.length);
  for (const page of PAGES) {
    assert.ok(page.title.length > 0);
    assert.match(page.slug, /^[a-z0-9-]+$/);
  }
});

test('뷰포트는 데스크톱 1440×900과 모바일 390×844(터치·모바일 UA·DPR 2)다', () => {
  assert.equal(VIEWPORTS.length, 2);
  const [desktop, mobile] = VIEWPORTS;
  assert.deepEqual(
    { name: desktop.name, w: desktop.width, h: desktop.height, dpr: desktop.deviceScaleFactor, isMobile: desktop.isMobile, hasTouch: desktop.hasTouch },
    { name: 'desktop', w: 1440, h: 900, dpr: 1, isMobile: false, hasTouch: false }
  );
  assert.equal(desktop.userAgent, null);
  assert.deepEqual(
    { name: mobile.name, w: mobile.width, h: mobile.height, dpr: mobile.deviceScaleFactor, isMobile: mobile.isMobile, hasTouch: mobile.hasTouch },
    { name: 'mobile', w: 390, h: 844, dpr: 2, isMobile: true, hasTouch: true }
  );
  assert.match(mobile.userAgent, /iPhone|Mobile/);
  assert.equal(mobile.userAgent, MOBILE_USER_AGENT);
});

/* ---------- URL·인자 ---------- */

test('normalizeBaseUrl은 http(s)만 허용하고 끝 슬래시를 뗀다', () => {
  assert.equal(normalizeBaseUrl('https://korual-control-center.vercel.app/'), 'https://korual-control-center.vercel.app');
  assert.equal(normalizeBaseUrl(' http://127.0.0.1:3000/// '), 'http://127.0.0.1:3000');
  assert.equal(normalizeBaseUrl('https://example.com/base/'), 'https://example.com/base');
  assert.throws(() => normalizeBaseUrl('not a url'), /invalid --base-url/);
  assert.throws(() => normalizeBaseUrl('ftp://example.com'), /must be http\(s\)/);
});

test('targetUrl은 루트와 페이지 경로를 붙인다', () => {
  assert.equal(targetUrl('https://example.com', '/'), 'https://example.com/');
  assert.equal(targetUrl('https://example.com', '/product'), 'https://example.com/product');
  assert.equal(targetUrl('https://example.com/base', '/lab.html'), 'https://example.com/base/lab.html');
  assert.throws(() => targetUrl('', '/'), /baseUrl is required/);
});

test('parseArgs는 기본값을 쓰고 옵션을 해석한다', () => {
  assert.deepEqual(parseArgs([]), { baseUrl: null, outDir: DEFAULT_OUT_DIR, timeoutMs: DEFAULT_TIMEOUT_MS, help: false });
  assert.equal(parseArgs(['--help']).help, true);
  assert.equal(parseArgs(['-h']).help, true);

  const spaced = parseArgs(['--base-url', 'https://korual-control-center.vercel.app/']);
  assert.equal(spaced.baseUrl, 'https://korual-control-center.vercel.app');

  const inline = parseArgs(['--base-url=https://example.com/', '--out-dir=custom/out', '--timeout=1500']);
  assert.equal(inline.baseUrl, 'https://example.com');
  assert.equal(inline.outDir, 'custom/out');
  assert.equal(inline.timeoutMs, 1500);

  assert.equal(parseArgs(['--timeout', '2500.9']).timeoutMs, 2500);
  assert.equal(parseArgs(['--out-dir', 'somewhere']).outDir, 'somewhere');

  // 워크플로가 빈 dispatch 입력을 그대로 넘기는 경우 → 로컬(dist) 모드.
  assert.equal(parseArgs(['--base-url', '']).baseUrl, null);
  assert.equal(parseArgs(['--base-url=']).baseUrl, null);
});

test('parseArgs는 잘못된 옵션·빈 값을 조용히 넘기지 않는다', () => {
  assert.throws(() => parseArgs(['--unknown']), /unknown option: --unknown/);
  assert.throws(() => parseArgs(['--base-url']), /missing value for --base-url/);
  assert.throws(() => parseArgs(['--out-dir', '--timeout', '1000']), /missing value for --out-dir/);
  assert.throws(() => parseArgs(['--out-dir', '']), /out-dir must not be empty/);
  assert.throws(() => parseArgs(['--timeout', 'abc']), /positive number/);
  assert.throws(() => parseArgs(['--timeout', '0']), /positive number/);
  assert.throws(() => parseArgs(['--base-url', 'socks://host']), /must be http\(s\)/);
});

/* ---------- (a) 가로 오버플로 ---------- */

test('evaluateHorizontalOverflow: 정상 페이지는 통과하고 허용오차 1px까지 본다', () => {
  const desktop = evaluateHorizontalOverflow({ innerWidth: 1440, clientWidth: 1440, scrollWidth: 1440, viewportWidth: 1440 });
  assert.equal(desktop.ok, true);
  assert.equal(desktop.referenceWidth, 1440);
  assert.equal(desktop.overflowPx, 0);

  assert.equal(evaluateHorizontalOverflow({ innerWidth: 390, clientWidth: 390, scrollWidth: 391, viewportWidth: 390 }).ok, true);
  const over = evaluateHorizontalOverflow({ innerWidth: 390, clientWidth: 390, scrollWidth: 392, viewportWidth: 390 });
  assert.equal(over.ok, false);
  assert.equal(over.overflowPx, 2);
  assert.equal(OVERFLOW_TOLERANCE_PX, 1);
});

test('evaluateHorizontalOverflow: 모바일에서 innerWidth가 늘어난 경우도 넘침으로 잡는다', () => {
  // 2027-01-02 /product 모바일 실제 측정값: innerWidth=792, clientWidth=390, scrollWidth=792.
  const real = evaluateHorizontalOverflow({ innerWidth: 792, clientWidth: 390, scrollWidth: 792, viewportWidth: 390 });
  assert.equal(real.ok, false);
  assert.equal(real.referenceWidth, 390);
  assert.equal(real.overflowPx, 402);

  // scrollWidth는 맞는데 innerWidth만 늘어난 경우도 통과시키지 않는다.
  const widened = evaluateHorizontalOverflow({ innerWidth: 792, clientWidth: 390, scrollWidth: 390, viewportWidth: 390 });
  assert.equal(widened.ok, false);
  assert.equal(widened.overflowPx, 0);
});

test('evaluateHorizontalOverflow: 기준 폭이 없거나 측정이 비면 통과시키지 않는다', () => {
  assert.equal(evaluateHorizontalOverflow({}).ok, false);
  assert.equal(evaluateHorizontalOverflow(null).referenceWidth, 0);
  // clientWidth·viewportWidth가 없는 호출은 innerWidth만으로 기준을 잡는다.
  const fallback = evaluateHorizontalOverflow({ innerWidth: 1440, scrollWidth: 1440 });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.referenceWidth, 1440);
});

/* ---------- (d) 한글 텍스트 넘침 ---------- */

test('selectTextOverflowOffenders: 뷰포트 좌우를 넘는 한글 텍스트 요소를 잡는다', () => {
  const items = [
    { tag: 'p', text: '오른쪽으로 넘침', left: 300, right: 450, width: 150, height: 20 },
    { tag: 'span', text: '왼쪽으로 넘침', left: -30, right: 80, width: 110, height: 20 },
    { tag: 'p', text: '정상', left: 20, right: 370, width: 350, height: 20 },
    { tag: 'p', text: '허용오차 경계', left: 20, right: 391, width: 371, height: 20 }
  ];
  const offenders = selectTextOverflowOffenders(items, 390);
  assert.deepEqual(offenders.map((x) => x.text), ['오른쪽으로 넘침', '왼쪽으로 넘침']);
});

test('selectTextOverflowOffenders: 화면과 겹치지 않는 숨김 요소·크기 0은 제외한다', () => {
  const items = [
    // 포커스를 받기 전 왼쪽 -9999px에 숨겨 둔 "본문 바로가기"
    { tag: 'a', text: '본문 바로가기', left: -9999, right: -9871, width: 128, height: 18 },
    // 화면 오른쪽 밖에 대기하는 드로어
    { tag: 'nav', text: '메뉴', left: 390, right: 600, width: 210, height: 844 },
    // 크기가 0인 요소(렌더되지 않음)
    { tag: 'div', text: '숨김', left: 10, right: 500, width: 0, height: 0 },
    { tag: 'div', text: '높이 0', left: 10, right: 500, width: 490, height: 0 },
    // 실제로 넘침
    { tag: 'strong', text: '동의 문구가 길어서 넘친다', left: 71, right: 638, width: 567, height: 24 }
  ];
  const offenders = selectTextOverflowOffenders(items, 390);
  assert.deepEqual(offenders.map((x) => x.text), ['동의 문구가 길어서 넘친다']);
});

test('selectTextOverflowOffenders: 잘못된 입력은 빈 배열로 돌려준다', () => {
  assert.deepEqual(selectTextOverflowOffenders(null, 390), []);
  assert.deepEqual(selectTextOverflowOffenders([{ left: 0, right: 500, width: 500, height: 10 }], 0), []);
  assert.deepEqual(selectTextOverflowOffenders([null, { left: 0, right: 999, width: 999, height: 10 }], 390).length, 1);
});

/* ---------- 집계·요약표·실패 설명 ---------- */

const passingResult = (overrides = {}) => ({
  page: '/',
  slug: 'home',
  viewport: 'desktop',
  url: 'http://127.0.0.1:4000/',
  ok: true,
  screenshot: 'desktop/home.png',
  checks: {
    horizontalOverflow: { ok: true, detail: { overflowPx: 0, scrollWidth: 1440, innerWidth: 1440, referenceWidth: 1440 } },
    consoleErrors: { ok: true, detail: { count: 0, errors: [] } },
    networkFailures: { ok: true, detail: { count: 0, failures: [] } },
    koreanTextOverflow: { ok: true, detail: { count: 0, offenders: [] } }
  },
  ...overrides
});

const failingResult = () => ({
  page: '/product',
  slug: 'product',
  viewport: 'mobile',
  url: 'http://127.0.0.1:4000/product',
  ok: false,
  screenshot: null,
  checks: {
    horizontalOverflow: { ok: false, detail: { overflowPx: 402, scrollWidth: 792, innerWidth: 792, referenceWidth: 390 } },
    consoleErrors: { ok: false, detail: { count: 1, errors: [{ source: 'console', text: 'Failed to load resource' }] } },
    networkFailures: { ok: false, detail: { count: 1, failures: [{ url: 'http://x/api/catalog', type: 'fetch', status: 404 }] } },
    koreanTextOverflow: { ok: false, detail: { count: 25, offenders: [{ tag: 'strong', text: '동의 문구', left: 71, right: 638 }] } }
  }
});

test('summarizeResults: 통과/실패 집계와 종료 코드를 낸다', () => {
  assert.deepEqual(summarizeResults([passingResult(), passingResult()]), { total: 2, passed: 2, failed: 0, exitCode: 0 });
  assert.deepEqual(summarizeResults([passingResult(), failingResult()]), { total: 2, passed: 1, failed: 1, exitCode: 1 });
  assert.deepEqual(summarizeResults([]), { total: 0, passed: 0, failed: 0, exitCode: 1 });
  // ok가 true가 아닌 항목(null 포함)은 실패로 센다.
  assert.equal(summarizeResults([null, { ok: 'yes' }]).failed, 2);
  assert.equal(summarizeResults().total, 0);
});

test('formatSummaryTable: 헤더·구분선과 페이지별 수치를 출력한다', () => {
  const table = formatSummaryTable([passingResult(), failingResult()]);
  const lines = table.split('\n');
  assert.match(lines[0], /^page\s+\| viewport/);
  assert.match(lines[1], /^-+\+-+/);
  assert.match(lines[2], /home\s+\| desktop\s+\| PASS\s+\| 0\s+\| 0\s+\| 0\s+\| 0\s+\| desktop\/home\.png/);
  assert.match(lines[3], /product\s+\| mobile\s+\| FAIL\s+\| 402\s+\| 1\s+\| 1\s+\| 25\s+\| -/);

  const bare = formatSummaryTable([{ ok: true, slug: 'ai', viewport: 'mobile', screenshot: '' }]);
  assert.match(bare.split('\n')[2], /ai\s+\| mobile\s+\| PASS\s+\| -\s+\| -\s+\| -\s+\| -\s+\| -/);

  const empty = formatSummaryTable([]);
  assert.equal(empty.split('\n').length, 2);
  assert.equal(formatSummaryTable(undefined).split('\n').length, 2);
});

test('describeFailure: 실패한 검사만 사람이 읽는 줄로 바꾼다', () => {
  const lines = describeFailure(failingResult());
  assert.equal(lines.length, 4);
  assert.match(lines[0], /horizontalOverflow: scrollWidth 792px > referenceWidth 390px \(\+402px, innerWidth 792px\)/);
  assert.match(lines[1], /consoleErrors: 1건 — \[console\] Failed to load resource/);
  assert.match(lines[2], /networkFailures: 1건 — 404 http:\/\/x\/api\/catalog/);

  assert.match(lines[3], /koreanTextOverflow: 25건 — <strong> "동의 문구" \(left 71px, right 638px\)/);

  assert.deepEqual(describeFailure(passingResult()), []);
  assert.deepEqual(describeFailure(null), []);

  // 첫 항목이 없을 때와, 오류만 있는 네트워크 실패, 알 수 없는 검사 이름.
  const bare = describeFailure({
    ok: false,
    checks: {
      consoleErrors: { ok: false, detail: { count: 2, errors: [] } },
      networkFailures: { ok: false, detail: { count: 1, failures: [{ url: 'http://x/a.js', type: 'script', error: 'net::ERR_FAILED' }] } },
      koreanTextOverflow: { ok: false, detail: { count: 2, offenders: [] } },
      somethingElse: { ok: false },
      skipped: null
    }
  });
  assert.deepEqual(bare, [
    'consoleErrors: 2건',
    'networkFailures: 1건 — net::ERR_FAILED http://x/a.js',
    'koreanTextOverflow: 2건',
    'somethingElse: failed'
  ]);
});

/* ---------- 리포트 ---------- */

test('buildReport: 메타데이터·집계·종료 코드를 리포트로 조립한다', () => {
  const report = buildReport({
    baseUrl: 'https://korual-control-center.vercel.app',
    mode: 'remote',
    generatedAt: '2027-01-02T00:00:00.000Z',
    nodeVersion: 'v22.20.0',
    playwrightVersion: '1.49.1',
    chromiumVersion: '131.0.0',
    results: [passingResult(), failingResult()]
  });
  assert.equal(report.ok, false);
  assert.equal(report.exitCode, 1);
  assert.equal(report.generatedAt, '2027-01-02T00:00:00.000Z');
  assert.equal(report.mode, 'remote');
  assert.equal(report.baseUrl, 'https://korual-control-center.vercel.app');
  assert.equal(report.nodeVersion, 'v22.20.0');
  assert.equal(report.playwrightVersion, '1.49.1');
  assert.equal(report.chromiumVersion, '131.0.0');
  assert.equal(report.tolerancePx, 1);
  assert.deepEqual(report.pages, PAGES.map((p) => p.path));
  assert.deepEqual(report.viewports.map((v) => v.name), ['desktop', 'mobile']);
  assert.equal(report.viewports[1].deviceScaleFactor, 2);
  assert.equal(report.viewports[1].isMobile, true);
  assert.equal(report.viewports[1].hasTouch, true);
  assert.equal(report.viewports[0].userAgent, undefined);
  assert.deepEqual(report.summary, { total: 2, passed: 1, failed: 1 });

  const ok = buildReport({ mode: 'local-dist', results: [passingResult()] });
  assert.equal(ok.ok, true);
  assert.equal(ok.exitCode, 0);
  assert.equal(ok.baseUrl, null);
  assert.deepEqual(ok.summary, { total: 1, passed: 1, failed: 0 });
  assert.equal(ok.nodeVersion, null);
  assert.match(ok.generatedAt, /^\d{4}-\d{2}-\d{2}T/);

  const none = buildReport({});
  assert.equal(none.ok, false);
  assert.equal(none.exitCode, 1);
  assert.equal(none.mode, undefined);
});

/* ---------- CLI·패키지·워크플로 계약 ---------- */

test('render-check.mjs는 문법이 맞고 --help·잘못된 인자를 Playwright 없이 처리한다', () => {
  const syntax = spawnSync(process.execPath, ['--check', SCRIPT], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);

  const help = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /사용법:/);
  assert.match(help.stdout, /\/simulator\.html/);
  assert.equal(help.stdout.trim(), USAGE.trim());

  const unknown = spawnSync(process.execPath, [SCRIPT, '--bogus'], { encoding: 'utf8' });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown option: --bogus/);

  const badTimeout = spawnSync(process.execPath, [SCRIPT, '--timeout', 'abc'], { encoding: 'utf8' });
  assert.equal(badTimeout.status, 2);
  assert.match(badTimeout.stderr, /positive number/);
});

test('스크립트는 요청한 4가지 검사·스크린샷·리포트·로컬 스텁을 갖고 있다', () => {
  const src = read('scripts/render-check.mjs');
  assert.match(src, /waitUntil: 'networkidle'/);
  assert.match(src, /fullPage: true/);
  assert.match(src, /document\.documentElement\.scrollWidth/);
  assert.match(src, /document\.documentElement\.clientWidth/);
  assert.match(src, /msg\.type\(\) !== 'error'/);
  assert.match(src, /requestfailed/);
  assert.match(src, /response\.status\(\) < 400/);
  assert.match(src, /render-check-report\.json/);
  assert.match(src, /loadPublicCatalog\(\{ env: \{\} \}\)/);
  assert.match(src, /pathname === '\/api\/health'/);
  assert.match(src, /pathname === '\/api\/version'/);
  assert.match(src, /vercel\.json/);
  assert.match(src, /playwright/);
  assert.match(src, /process\.exitCode = code/);
});

test('platform/package.json: render:check 스크립트와 고정된 playwright devDependency', () => {
  const pkg = JSON.parse(read('platform/package.json'));
  assert.equal(pkg.scripts['render:check'], 'node ../scripts/render-check.mjs');
  assert.match(pkg.scripts.build, /npm test/);
  assert.match(pkg.scripts.build, /postbuild-verify/);
  assert.match(pkg.devDependencies.playwright, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.devDependencies.playwright, '1.49.1');
  const lock = JSON.parse(read('platform/package-lock.json'));
  assert.equal(lock.packages[''].devDependencies.playwright, '1.49.1');
  assert.equal(lock.packages['node_modules/playwright'].version, '1.49.1');
  assert.equal(lock.packages['node_modules/playwright-core'].version, '1.49.1');
});

test('render-check 워크플로: push/PR(main)·수동 실행, 빌드·Chromium 설치·아티팩트 업로드', () => {
  const yml = read('.github/workflows/render-check.yml');
  assert.match(yml, /name: KORUAL Render Check/);
  assert.match(yml, /push:\s*\n\s*branches: \[main\]/);
  assert.match(yml, /pull_request:\s*\n\s*branches: \[main\]/);
  assert.match(yml, /workflow_dispatch:/);
  assert.match(yml, /node-version: 22/);
  assert.match(yml, /working-directory: platform\s*\n\s*run: npm ci/);
  assert.match(yml, /npx playwright install --with-deps chromium/);
  assert.match(yml, /fonts-noto-cjk/);
  assert.match(yml, /working-directory: platform\s*\n\s*run: npm run build/);
  assert.match(yml, /node scripts\/render-check\.mjs --base-url "\$RENDER_CHECK_BASE_URL" --out-dir artifacts\/render-check/);
  assert.match(yml, /if: always\(\)\s*\n\s*uses: actions\/upload-artifact@v4/);
  assert.match(yml, /path: artifacts\/render-check/);
  // 기존 CI 워크플로는 건드리지 않는다.
  assert.doesNotMatch(read('.github/workflows/korual-platform-ci.yml'), /render-check/);
});

test('문서·gitignore: 로컬 실행법이 남아 있고 산출물은 커밋되지 않는다', () => {
  assert.equal(existsSync(path.join(ROOT, 'docs', 'render-check.md')), true);
  const doc = read('docs/render-check.md');
  assert.match(doc, /npm run render:check/);
  assert.match(doc, /--base-url/);
  assert.match(doc, /artifacts\/render-check\/render-check-report\.json/);
  assert.match(doc, /390×844/);
  assert.match(doc, /1440×900/);
  const ignore = read('.gitignore');
  assert.match(ignore, /^artifacts\/$/m);
  assert.match(read('scripts/render-check.mjs'), /referenceWidth/);
});
