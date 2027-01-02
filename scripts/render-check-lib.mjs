/* 렌더링 자동 점검(렌더 오토시뮬레이션) — 브라우저·파일 I/O가 없는 순수 로직.
 *
 * `scripts/render-check.mjs`가 Playwright(Chromium)로 페이지를 실제로 렌더한 뒤,
 * 그 결과를 판정·요약·리포트로 조립하는 부분만 여기 둔다.
 * `platform/test/render-check.test.js`가 이 파일을 직접 단위 테스트한다.
 */

export const DEFAULT_OUT_DIR = 'artifacts/render-check';
export const DEFAULT_TIMEOUT_MS = 30000;
export const OVERFLOW_TOLERANCE_PX = 1;

/** 모바일 뷰포트는 터치·모바일 UA·DPR 2로 렌더한다. */
export const MOBILE_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

/** 점검 대상 주요 화면. path는 프로덕션(vercel.json rewrite) 기준 공개 경로다. */
export const PAGES = Object.freeze([
  Object.freeze({ slug: 'home', path: '/', title: '홈' }),
  Object.freeze({ slug: 'product', path: '/product', title: '상품 13' }),
  Object.freeze({ slug: 'ai', path: '/ai', title: 'KORUAL AI' }),
  Object.freeze({ slug: 'terms', path: '/terms', title: '이용약관' }),
  Object.freeze({ slug: 'refund', path: '/refund', title: '교환·환불' }),
  Object.freeze({ slug: 'privacy', path: '/privacy', title: '개인정보처리방침' }),
  Object.freeze({ slug: 'lab', path: '/lab.html', title: '연습실' }),
  Object.freeze({ slug: 'simulator', path: '/simulator.html', title: '운영 시뮬레이터' })
]);

/** 데스크톱 1440×900 / 모바일 390×844(터치·모바일 UA·DPR 2). */
export const VIEWPORTS = Object.freeze([
  Object.freeze({
    name: 'desktop',
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    userAgent: null
  }),
  Object.freeze({
    name: 'mobile',
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    userAgent: MOBILE_USER_AGENT
  })
]);

export const USAGE = `KORUAL 렌더링 자동 점검 (데스크톱 ${VIEWPORTS[0].width}×${VIEWPORTS[0].height} · 모바일 ${VIEWPORTS[1].width}×${VIEWPORTS[1].height})

사용법:
  node scripts/render-check.mjs [옵션]

옵션:
  --base-url <url>   이미 배포된 사이트를 점검한다 (예: https://korual-control-center.vercel.app).
                     생략하면 platform/dist를 내장 정적 서버로 띄워 점검한다.
  --out-dir <dir>    스크린샷·리포트 저장 경로 (기본: 저장소 루트의 ${DEFAULT_OUT_DIR})
  --timeout <ms>     페이지당 로드 제한 시간 (기본: ${DEFAULT_TIMEOUT_MS})
  -h, --help         이 도움말

점검 페이지: ${PAGES.map((p) => p.path).join(', ')}
점검 항목: 가로 오버플로 · 콘솔 오류 · 리소스 로드 실패(4xx/5xx) · 한글 텍스트 화면 밖 넘침
종료 코드: 실패 항목이 하나라도 있으면 1, 모두 통과하면 0`;

/** http(s) URL만 허용하고 끝의 슬래시를 떼어 경로 결합을 단순하게 만든다. */
export function normalizeBaseUrl(value) {
  let url;
  try {
    url = new URL(String(value).trim());
  } catch {
    throw new Error(`invalid --base-url: ${value}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`--base-url must be http(s): ${value}`);
  }
  return url.toString().replace(/\/+$/, '');
}

/** 페이지 경로를 기준 URL 뒤에 붙인다. (루트는 '/' 유지) */
export function targetUrl(baseUrl, pagePath) {
  if (!baseUrl) throw new Error('baseUrl is required');
  return baseUrl + (pagePath === '/' ? '/' : pagePath);
}

/**
 * CLI 인자 해석. 모르는 옵션·빈 값은 조용히 넘기지 않고 오류로 알린다.
 * @param {string[]} argv
 * @returns {{baseUrl: string|null, outDir: string, timeoutMs: number, help: boolean}}
 */
export function parseArgs(argv = []) {
  const args = { baseUrl: null, outDir: DEFAULT_OUT_DIR, timeoutMs: DEFAULT_TIMEOUT_MS, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const raw = String(argv[i]);
    if (raw === '--help' || raw === '-h') {
      args.help = true;
      continue;
    }
    const eq = raw.indexOf('=');
    const flag = eq > 0 ? raw.slice(0, eq) : raw;
    const inline = eq > 0 ? raw.slice(eq + 1) : undefined;
    const readValue = () => {
      if (inline !== undefined) return inline;
      const next = argv[i + 1];
      if (next === undefined || String(next).startsWith('--')) throw new Error(`missing value for ${flag}`);
      i += 1;
      return String(next);
    };
    if (flag === '--base-url') {
      const value = readValue().trim();
      // 워크플로가 빈 입력을 그대로 넘기는 경우(dispatch 기본값 '')는 로컬 모드로 해석한다.
      args.baseUrl = value ? normalizeBaseUrl(value) : null;
    } else if (flag === '--out-dir') {
      const value = readValue().trim();
      if (!value) throw new Error('--out-dir must not be empty');
      args.outDir = value;
    } else if (flag === '--timeout') {
      const value = Number(readValue());
      if (!Number.isFinite(value) || value <= 0) throw new Error('--timeout must be a positive number of milliseconds');
      args.timeoutMs = Math.floor(value);
    } else {
      throw new Error(`unknown option: ${raw}`);
    }
  }
  return args;
}

/**
 * (a) 가로 오버플로 판정.
 *
 * 기본 기준은 `document.documentElement.scrollWidth <= window.innerWidth + 1`이지만,
 * Chromium 모바일 에뮬레이션은 내용이 뷰포트보다 넓으면 window.innerWidth 자체를
 * 늘려 버린다(예: 390px 기기인데 innerWidth=792). 그러면 scrollWidth<=innerWidth가
 * 항상 참이 되어 진짜 넘침을 놓친다. 그래서 innerWidth·clientWidth·요청한 뷰포트 폭 중
 * 가장 작은 값을 기준 폭(referenceWidth)으로 삼아 scrollWidth와 innerWidth 둘 다와 비교한다.
 * 기준 폭이 0이면(측정 실패) 통과시키지 않는다.
 */
export function evaluateHorizontalOverflow(metrics, tolerance = OVERFLOW_TOLERANCE_PX) {
  const innerWidth = Number(metrics && metrics.innerWidth) || 0;
  const clientWidth = Number(metrics && metrics.clientWidth) || 0;
  const scrollWidth = Number(metrics && metrics.scrollWidth) || 0;
  const viewportWidth = Number(metrics && metrics.viewportWidth) || 0;
  const candidates = [innerWidth, clientWidth, viewportWidth].filter((value) => value > 0);
  const referenceWidth = candidates.length ? Math.min(...candidates) : 0;
  return {
    ok: referenceWidth > 0 && scrollWidth <= referenceWidth + tolerance && innerWidth <= referenceWidth + tolerance,
    referenceWidth,
    viewportWidth,
    innerWidth,
    clientWidth,
    scrollWidth,
    overflowPx: Math.max(0, scrollWidth - referenceWidth)
  };
}

/**
 * (d) 한글 텍스트 화면 밖 넘침 후보 선별.
 * 후보는 페이지 안에서 "보이고, 렌더되고, 뷰포트 안쪽 클리핑 조상이 없는 한글 텍스트 요소"만
 * 골라 온다. 여기서는 경계 상자가 뷰포트(+허용오차)를 벗어났는지만 다시 확인한다.
 *
 * 뷰포트와 가로로 겹치지 않는 요소(예: 포커스를 받기 전 왼쪽 -9999px에 숨겨 둔
 * "본문 바로가기" 링크, 화면 밖에 대기하는 드로어)는 화면을 깨는 넘침이 아니므로
 * 제외한다. 화면에 일부라도 보이면서 좌우 경계를 넘는 텍스트만 잡는다.
 */
export function selectTextOverflowOffenders(items, viewportWidth, tolerance = OVERFLOW_TOLERANCE_PX) {
  if (!Array.isArray(items)) return [];
  const width = Number(viewportWidth) || 0;
  if (width <= 0) return [];
  return items.filter((item) => {
    if (!item || !(Number(item.width) > 0) || !(Number(item.height) > 0)) return false;
    const left = Number(item.left);
    const right = Number(item.right);
    if (!(right > 0 && left < width)) return false;
    return right > width + tolerance || left < -tolerance;
  });
}

/** 결과 배열 → 통과/실패 집계와 종료 코드. 결과가 하나도 없으면 실패(1)로 본다. */
export function summarizeResults(results = []) {
  const total = results.length;
  const failed = results.filter((r) => !r || r.ok !== true).length;
  return { total, passed: total - failed, failed, exitCode: total === 0 || failed > 0 ? 1 : 0 };
}

/** 콘솔 한 줄 요약표. 한글 폭 계산 없이 숫자·상태만 담아 어디서나 정렬이 맞게 한다. */
export function formatSummaryTable(results = []) {
  const headers = ['page', 'viewport', 'result', 'overflow(px)', 'console', 'network', 'korean-text', 'screenshot'];
  const cell = (value) => (value === undefined || value === null || value === '' ? '-' : String(value));
  const rows = results.map((r) => {
    const checks = (r && r.checks) || {};
    return [
      cell(r && (r.slug || r.page)),
      cell(r && r.viewport),
      r && r.ok === true ? 'PASS' : 'FAIL',
      cell(checks.horizontalOverflow && checks.horizontalOverflow.detail && checks.horizontalOverflow.detail.overflowPx),
      cell(checks.consoleErrors && checks.consoleErrors.detail && checks.consoleErrors.detail.count),
      cell(checks.networkFailures && checks.networkFailures.detail && checks.networkFailures.detail.count),
      cell(checks.koreanTextOverflow && checks.koreanTextOverflow.detail && checks.koreanTextOverflow.detail.count),
      cell(r && r.screenshot)
    ];
  });
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)));
  const line = (cells) => cells.map((value, i) => value.padEnd(widths[i])).join(' | ');
  const rule = widths.map((w) => '-'.repeat(w)).join('-+-');
  return [line(headers), rule, ...rows.map(line)].join('\n');
}

/** 실패 항목 사람이 읽는 상세 줄(요약표 아래에 출력). */
export function describeFailure(result) {
  const checks = (result && result.checks) || {};
  const lines = [];
  for (const [name, check] of Object.entries(checks)) {
    if (!check || check.ok !== false) continue;
    const detail = check.detail || {};
    if (name === 'horizontalOverflow') {
      lines.push(`horizontalOverflow: scrollWidth ${detail.scrollWidth}px > referenceWidth ${detail.referenceWidth}px (+${detail.overflowPx}px, innerWidth ${detail.innerWidth}px)`);
    } else if (name === 'consoleErrors') {
      const first = (detail.errors || [])[0];
      lines.push(`consoleErrors: ${detail.count}건${first ? ` — [${first.source}] ${first.text}` : ''}`);
    } else if (name === 'networkFailures') {
      const first = (detail.failures || [])[0];
      const what = first ? `${first.status ? first.status : first.error} ${first.url}` : '';
      lines.push(`networkFailures: ${detail.count}건${what ? ` — ${what}` : ''}`);
    } else if (name === 'koreanTextOverflow') {
      const first = (detail.offenders || [])[0];
      const what = first ? `<${first.tag}> "${first.text}" (left ${first.left}px, right ${first.right}px)` : '';
      lines.push(`koreanTextOverflow: ${detail.count}건${what ? ` — ${what}` : ''}`);
    } else {
      lines.push(`${name}: failed`);
    }
  }
  return lines;
}

/** render-check-report.json 본문. 수치와 원인을 그대로 남겨 CI artifact만으로 판단할 수 있게 한다. */
export function buildReport({
  baseUrl,
  mode,
  generatedAt,
  nodeVersion = null,
  playwrightVersion = null,
  chromiumVersion = null,
  tolerancePx = OVERFLOW_TOLERANCE_PX,
  results = []
}) {
  const summary = summarizeResults(results);
  return {
    ok: summary.exitCode === 0,
    generatedAt: generatedAt || new Date().toISOString(),
    mode,
    baseUrl: baseUrl || null,
    nodeVersion,
    playwrightVersion,
    chromiumVersion,
    tolerancePx,
    pages: PAGES.map((page) => page.path),
    viewports: VIEWPORTS.map((v) => ({
      name: v.name,
      width: v.width,
      height: v.height,
      deviceScaleFactor: v.deviceScaleFactor,
      isMobile: v.isMobile,
      hasTouch: v.hasTouch
    })),
    summary: { total: summary.total, passed: summary.passed, failed: summary.failed },
    exitCode: summary.exitCode,
    results
  };
}
