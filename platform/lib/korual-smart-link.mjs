/* KORUAL 스마트링크 — 인앱 브라우저 탈출 + UTM 병합 + 폴백 인터스티셜.
 *
 * 공개 경로는 `/g/:slug` 와 `/g?u=...` 이고, Vercel Hobby 서버리스 함수
 * 한도(12개)를 지키기 위해 새 함수를 만들지 않고 `vercel.json` rewrite로
 * `/api/quote?mode=smartlink` 에 연결한다 (korual-tiktok.mjs와 같은 패턴).
 *
 * 원칙
 *  - 의존성 0, ESM. 외부 오픈소스 코드를 복사하지 않고 자체 구현했다.
 *  - 오픈 리다이렉트 방지: `/g?u=` 는 허용 호스트 allowlist만, `/g/:slug` 는
 *    기본 슬러그 맵 또는 KORUAL_SMART_LINKS_JSON 에 등록된 slug만 허용한다.
 *  - 모든 대상 URL은 https/http 만 허용하고 localhost·사설 IP·계정정보 포함
 *    URL은 거부한다.
 *  - iOS 인앱 스킴(instagram://, barcelona://, x-safari-)은 비공식이고 앱
 *    업데이트로 바뀔 수 있으므로, 항상 수동 버튼 3개(외부 브라우저로 열기 ·
 *    링크 복사 · 여기서 계속 보기)를 함께 내려준다.
 *  - `_iab=1` 로 다시 들어오면 인터스티셜을 다시 보여주지 않고 바로 302로
 *    보내 무한 루프를 막는다.
 */

export const SMART_LINK_UTM_KEYS = Object.freeze([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
]);

/** `/g?u=` 로 한 번에 열 수 있는 호스트. 정확히 일치하거나 하위 도메인만 허용한다. */
export const ALLOWED_SMART_LINK_HOSTS = Object.freeze([
  'korual.cafe24.com',
  'm.smartstore.naver.com',
  'smartstore.naver.com',
  'naver.me',
  'link.coupang.com',
  'www.coupang.com',
  'coupang.com',
  'korual-control-center.vercel.app',
]);

/** 환경변수가 없을 때 쓰는 기본 슬러그. 값은 공개된 KORUAL 판매 채널뿐이다. */
export const DEFAULT_SMART_LINKS = Object.freeze({
  store: Object.freeze({ url: 'https://korual.cafe24.com/' }),
  smartstore: Object.freeze({ url: 'https://smartstore.naver.com/kys7712' }),
});

export const APP_LABELS = Object.freeze({
  instagram: '인스타그램',
  threads: 'Threads',
  facebook: '페이스북·메신저',
  kakaotalk: '카카오톡',
  line: 'LINE',
  tiktok: '틱톡',
  x: 'X',
  telegram: '텔레그램',
  linkedin: 'LinkedIn',
});

const MAX_URL_LENGTH = 2048;
const MAX_UTM_LENGTH = 120;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function firstString(value) {
  if (Array.isArray(value)) return firstString(value[0]);
  return typeof value === 'string' ? value : '';
}

function normalizeSlug(value) {
  const slug = firstString(value).trim().toLowerCase();
  return SLUG_PATTERN.test(slug) ? slug : '';
}

/** localhost·사설 IP·단일 라벨 내부 호스트인지. URL.hostname 기준. */
export function isPrivateHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')
    || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host.startsWith('[')) {
    const v6 = host.slice(1, -1);
    if (v6 === '::1' || v6 === '::') return true;
    if (/^(fe[89ab]|f[cd])/.test(v6)) return true; // link-local(fe80::/10), unique local(fc00::/7)
    if (v6.startsWith('::ffff:')) return true; // IPv4-mapped
    return false;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (!host.includes('.')) return true;
  return false;
}

/**
 * 대상 URL 검증. https/http 만 허용하고 비공개 호스트·계정정보가 들어간 URL,
 * 제어문자가 섞인 입력은 거부한다. `_iab` 제어 파라미터는 제거한다.
 *
 * @returns {{ok:true, url:URL, href:string} | {ok:false, code:string}}
 */
export function validateTargetUrl(raw) {
  const text = firstString(raw).trim();
  if (!text || text.length > MAX_URL_LENGTH) return { ok: false, code: 'INVALID_TARGET' };
  if (/[\u0000-\u001f\u007f]/.test(text)) return { ok: false, code: 'INVALID_TARGET' };
  let url;
  try {
    url = new URL(text);
  } catch (error) {
    return { ok: false, code: 'INVALID_TARGET' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, code: 'INVALID_SCHEME' };
  if (url.username || url.password) return { ok: false, code: 'INVALID_TARGET' };
  if (isPrivateHostname(url.hostname)) return { ok: false, code: 'BLOCKED_HOST' };
  url.searchParams.delete('_iab');
  return { ok: true, url, href: url.href };
}

export function isAllowedSmartLinkHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  return ALLOWED_SMART_LINK_HOSTS.some((allowed) => host === allowed || host.endsWith('.' + allowed));
}

/** 기본 슬러그 위에 KORUAL_SMART_LINKS_JSON({ "slug": "url" | { url, utm } })을 덮어쓴다. */
export function loadSmartLinkMap(env) {
  const map = new Map();
  for (const [slug, entry] of Object.entries(DEFAULT_SMART_LINKS)) {
    map.set(slug, { url: entry.url, utm: entry.utm || null });
  }
  const source = env && typeof env.KORUAL_SMART_LINKS_JSON === 'string'
    ? env.KORUAL_SMART_LINKS_JSON.trim()
    : '';
  if (source) {
    try {
      const parsed = JSON.parse(source);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [rawSlug, value] of Object.entries(parsed)) {
          const slug = normalizeSlug(rawSlug);
          if (!slug) continue;
          if (typeof value === 'string') {
            map.set(slug, { url: value, utm: null });
          } else if (value && typeof value === 'object' && typeof value.url === 'string') {
            map.set(slug, {
              url: value.url,
              utm: value.utm && typeof value.utm === 'object' && !Array.isArray(value.utm) ? value.utm : null,
            });
          }
        }
      }
    } catch (error) {
      // 잘못된 환경변수 JSON은 무시하고 기본 슬러그만 쓴다.
    }
  }
  return map;
}

function cleanUtmValue(value) {
  return firstString(value)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, MAX_UTM_LENGTH);
}

/** 요청 UTM이 대상 URL의 기존 값을 덮어쓰고, 없으면 슬러그 기본 UTM을 채운다. */
function applyUtm(target, defaults, incoming) {
  for (const key of SMART_LINK_UTM_KEYS) {
    const fromRequest = cleanUtmValue(incoming && incoming[key]);
    const fallback = cleanUtmValue(defaults && defaults[key]);
    if (fromRequest) target.searchParams.set(key, fromRequest);
    else if (fallback && !target.searchParams.get(key)) target.searchParams.set(key, fallback);
  }
}

export function extractUtm(query) {
  const out = {};
  const source = query && typeof query === 'object' ? query : {};
  for (const key of SMART_LINK_UTM_KEYS) {
    const value = cleanUtmValue(source[key]);
    if (value) out[key] = value;
  }
  return out;
}

/**
 * 슬러그 또는 u 파라미터를 최종 대상 URL로 해석한다.
 * 실패하면 HTTP 상태와 코드를 함께 돌려준다.
 *
 * @param {{slug?:string, u?:string, utm?:object, env?:object}} options
 * @returns {{ok:true, slug:string|null, href:string, url:URL} | {ok:false, code:string, status:number}}
 */
export function resolveSmartLink(options) {
  const input = options || {};
  const env = input.env || {};
  const incomingUtm = input.utm && typeof input.utm === 'object' ? input.utm : {};
  const slugRaw = firstString(input.slug).trim();
  const uRaw = firstString(input.u).trim();
  let target;
  let slug = null;

  if (slugRaw) {
    slug = normalizeSlug(slugRaw);
    if (!slug) return { ok: false, code: 'SLUG_NOT_FOUND', status: 404 };
    const entry = loadSmartLinkMap(env).get(slug);
    if (!entry) return { ok: false, code: 'SLUG_NOT_FOUND', status: 404 };
    const checked = validateTargetUrl(entry.url);
    if (!checked.ok) return { ok: false, code: checked.code, status: 400 };
    target = checked.url;
    applyUtm(target, entry.utm, incomingUtm);
  } else if (uRaw) {
    const checked = validateTargetUrl(uRaw);
    if (!checked.ok) return { ok: false, code: checked.code, status: 400 };
    if (!isAllowedSmartLinkHost(checked.url.hostname)) {
      return { ok: false, code: 'OPEN_REDIRECT_BLOCKED', status: 400 };
    }
    target = checked.url;
    applyUtm(target, null, incomingUtm);
  } else {
    return { ok: false, code: 'MISSING_TARGET', status: 400 };
  }

  target.searchParams.delete('_iab');
  return { ok: true, slug, href: target.href, url: target };
}

const APP_RULES = Object.freeze([
  { app: 'threads', pattern: /Barcelona/i },
  { app: 'instagram', pattern: /Instagram/i },
  { app: 'facebook', pattern: /FBAN|FBAV|FB_IAB|FBIOS|FB4A|MessengerFor/i },
  { app: 'kakaotalk', pattern: /KAKAOTALK/i },
  { app: 'line', pattern: /Line\/\d/i },
  { app: 'tiktok', pattern: /musical_ly|TikTok|BytedanceWebview|Aweme/i },
  { app: 'x', pattern: /TwitterAndroid|\bTwitter\b/i },
  { app: 'telegram', pattern: /Telegram/i },
  { app: 'linkedin', pattern: /LinkedInApp|LinkedIn/i },
]);

/**
 * User-Agent로 인앱 브라우저와 OS를 판별한다.
 * 일반 Safari·Chrome·데스크톱은 inApp:false 로 돌아간다.
 */
export function detectInAppBrowser(userAgent) {
  const ua = firstString(userAgent);
  const os = /iPhone|iPad|iPod/i.test(ua) ? 'ios' : /Android/i.test(ua) ? 'android' : 'other';
  let app = null;
  if (ua) {
    for (const rule of APP_RULES) {
      if (rule.pattern.test(ua)) {
        app = rule.app;
        break;
      }
    }
  }
  return { inApp: Boolean(app), app, os, label: app ? (APP_LABELS[app] || app) : null };
}

/**
 * 외부 브라우저로 탈출하는 스킴을 만든다.
 *  - Android 인앱: intent://... (패키지 고정 없이 기본 브라우저로 연다)
 *  - iOS Instagram: instagram://extbrowser/?url=<encoded>
 *  - iOS Threads:   barcelona://extbrowser/?url=<encoded>
 *  - iOS Facebook/Messenger: x-safari-https://...
 *  - 그 밖의 iOS 인앱: 자동 스킴 없음(null) — 수동 버튼·복사 폴백만.
 */
export function buildEscapeUrl(targetHref, detection) {
  const info = detection || {};
  if (!info.inApp) return null;
  let url;
  try {
    url = new URL(targetHref);
  } catch (error) {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const scheme = url.protocol === 'https:' ? 'https' : 'http';
  if (info.os === 'android') {
    return 'intent://' + url.host + url.pathname + url.search
      + '#Intent;scheme=' + scheme + ';end';
  }
  if (info.os !== 'ios') return null;
  const encoded = encodeURIComponent(url.href);
  if (info.app === 'instagram') return 'instagram://extbrowser/?url=' + encoded;
  if (info.app === 'threads') return 'barcelona://extbrowser/?url=' + encoded;
  if (info.app === 'facebook') return 'x-safari-' + url.href;
  return null;
}

export function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** <script> 안에 JSON을 넣을 때 태그·스크립트 종료를 깨뜨리지 못하게 이스케이프한다. */
function jsonForScript(value) {
  return JSON.stringify(value === undefined ? null : value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** 인터스티셜의 "여기서 계속 보기"가 돌아올 주소. `_iab=1` 로 루프 가드를 켠다. */
export function buildContinueUrl(query, slug) {
  const source = query && typeof query === 'object' ? query : {};
  const params = new URLSearchParams();
  const resolvedSlug = normalizeSlug(slug || source.slug);
  if (resolvedSlug) params.set('slug', resolvedSlug);
  else if (firstString(source.u)) params.set('u', firstString(source.u));
  for (const key of SMART_LINK_UTM_KEYS) {
    const value = cleanUtmValue(source[key]);
    if (value) params.set(key, value);
  }
  params.set('_iab', '1');
  return '/g?' + params.toString();
}

const INTERSTITIAL_CSS = `
:root{color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#0b0b0c;color:#f3efe4;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR",sans-serif;line-height:1.5}
main{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 18px}
.card{width:100%;max-width:440px;background:#141416;border:1px solid rgba(212,175,55,.35);border-radius:20px;padding:28px 22px;box-shadow:0 18px 50px rgba(0,0,0,.45);animation:rise .35s ease-out both}
.brand{margin:0 0 14px;font-size:12px;letter-spacing:.32em;color:#d4af37;font-weight:700}
h1{margin:0 0 10px;font-size:21px;font-weight:700;letter-spacing:-.01em}
.lede{margin:0 0 16px;font-size:14px;color:#c9c4b6}
.lede strong{color:#d4af37}
.url{margin:0 0 20px;padding:11px 13px;border-radius:12px;background:#0b0b0c;border:1px solid #2a2a2e;font-size:12px;color:#9d988c;word-break:break-all}
.actions{display:flex;flex-direction:column;gap:10px}
.btn{display:block;width:100%;padding:14px 16px;border-radius:12px;font-size:15px;font-weight:700;text-align:center;text-decoration:none;cursor:pointer;border:1px solid transparent;font-family:inherit;transition:transform .15s ease,background .15s ease,opacity .15s ease}
.btn:active{transform:scale(.98)}
.btn.primary{background:#d4af37;color:#0b0b0c}
.btn.secondary{background:#1d1d20;color:#f3efe4;border-color:#3a3a40}
.btn.ghost{background:transparent;color:#c9c4b6;border-color:#2a2a2e}
.status{min-height:20px;margin:14px 0 0;font-size:13px;color:#d4af37}
.hint{margin:10px 0 0;font-size:12px;color:#8a857a}
@keyframes rise{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion: reduce){
  .card{animation:none}
  .btn{transition:none}
  .btn:active{transform:none}
}
`;

/**
 * 인앱 브라우저 사용자에게 보여 주는 인터스티셜 HTML.
 * 모든 사용자 입력·URL은 escapeHtml / jsonForScript로만 넣는다.
 */
export function renderInterstitial(options) {
  const input = options || {};
  const targetHref = String(input.targetHref || '');
  const detection = input.detection || { app: null, os: 'other', label: null };
  const escapeUrl = typeof input.escapeUrl === 'string' && input.escapeUrl ? input.escapeUrl : '';
  const continueUrl = String(input.continueUrl || '/g?_iab=1');
  const appLabel = detection.label || APP_LABELS[detection.app] || '인앱';
  const openHref = escapeUrl || targetHref;
  const openAttrs = escapeUrl ? '' : ' target="_blank" rel="noopener noreferrer"';
  const hint = escapeUrl
    ? '자동으로 열리지 않으면 <strong>외부 브라우저로 열기</strong>를 누르세요. 화면이 그대로면 <strong>링크 복사</strong> 후 브라우저 주소창에 붙여넣어도 됩니다.'
    : '이 앱은 자동 외부 브라우저 열기를 지원하지 않습니다. 우측 상단 메뉴에서 <strong>브라우저로 열기</strong>를 고르거나, <strong>링크 복사</strong> 후 브라우저 주소창에 붙여넣어 주세요.';

  return '<!doctype html>\n'
    + '<html lang="ko">\n<head>\n'
    + '<meta charset="utf-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
    + '<meta name="robots" content="noindex, nofollow">\n'
    + '<meta name="referrer" content="no-referrer">\n'
    + '<title>외부 브라우저로 여는 중 — KORUAL</title>\n'
    + '<style>' + INTERSTITIAL_CSS + '</style>\n'
    + '</head>\n<body>\n'
    + '<main>\n'
    + '<section class="card">\n'
    + '<p class="brand">KORUAL</p>\n'
    + '<h1>외부 브라우저로 여는 중</h1>\n'
    + '<p class="lede">지금 <strong>' + escapeHtml(appLabel) + '</strong> 인앱 브라우저에서 열려 있어 로그인이 풀리거나 결제가 막힐 수 있습니다. 기본 브라우저로 열면 로그인 상태가 유지됩니다.</p>\n'
    + '<p class="url" id="targetUrl">' + escapeHtml(targetHref) + '</p>\n'
    + '<div class="actions">\n'
    + '<a class="btn primary" id="openExternal" href="' + escapeHtml(openHref) + '"' + openAttrs + '>외부 브라우저로 열기</a>\n'
    + '<button class="btn secondary" id="copyLink" type="button">링크 복사</button>\n'
    + '<a class="btn ghost" id="continueHere" href="' + escapeHtml(continueUrl) + '">여기서 계속 보기</a>\n'
    + '</div>\n'
    + '<p class="status" id="status" role="status" aria-live="polite"></p>\n'
    + '<p class="hint">' + hint + '</p>\n'
    + '</section>\n'
    + '</main>\n'
    + '<script>\n'
    + '(function(){\n'
    + '  var escapeUrl = ' + jsonForScript(escapeUrl) + ';\n'
    + '  var targetUrl = ' + jsonForScript(targetHref) + ';\n'
    + '  var statusEl = document.getElementById("status");\n'
    + '  function setStatus(message){ if (statusEl) statusEl.textContent = message; }\n'
    + '  var copyBtn = document.getElementById("copyLink");\n'
    + '  if (copyBtn) copyBtn.addEventListener("click", function(){\n'
    + '    function fallback(){\n'
    + '      var area = document.createElement("textarea");\n'
    + '      area.value = targetUrl; area.setAttribute("readonly", "");\n'
    + '      area.style.position = "fixed"; area.style.opacity = "0";\n'
    + '      document.body.appendChild(area); area.select();\n'
    + '      var ok = false;\n'
    + '      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }\n'
    + '      document.body.removeChild(area);\n'
    + '      setStatus(ok ? "링크가 복사되었습니다. 브라우저 주소창에 붙여넣어 열어 주세요." : "복사가 차단되었습니다. 위 주소를 길게 눌러 복사해 주세요.");\n'
    + '    }\n'
    + '    if (navigator.clipboard && navigator.clipboard.writeText) {\n'
    + '      navigator.clipboard.writeText(targetUrl).then(function(){ setStatus("링크가 복사되었습니다."); }, fallback);\n'
    + '    } else { fallback(); }\n'
    + '  });\n'
    + '  if (escapeUrl) {\n'
    + '    setStatus("외부 브라우저를 여는 중…");\n'
    + '    window.setTimeout(function(){ try { window.location.href = escapeUrl; } catch (e) {} }, 200);\n'
    + '  } else {\n'
    + '    setStatus("이 앱에서는 자동으로 외부 브라우저를 열 수 없습니다. 우측 상단 메뉴에서 \\"브라우저로 열기\\"를 선택하거나, 링크를 복사해 붙여넣어 주세요.");\n'
    + '  }\n'
    + '})();\n'
    + '</script>\n'
    + '</body>\n</html>\n';
}

/**
 * GET/HEAD `/g/:slug` · `/g?u=...` 핸들러.
 *  - 일반 브라우저 또는 `_iab=1` → 302
 *  - 인앱 브라우저 → 200 인터스티셜 HTML
 *  - 잘못된 대상/미등록 slug → 400/404 JSON
 */
export function createSmartLinkHandler(options) {
  const input = options || {};
  const env = input.env || process.env;

  async function handle(req, res) {
    res.setHeader?.('Cache-Control', 'no-store');
    const method = String(req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader?.('Allow', 'GET, HEAD');
      return res.status(405).json({ ok: false, code: 'METHOD_NOT_ALLOWED', error: 'METHOD_NOT_ALLOWED' });
    }
    const query = req.query && typeof req.query === 'object' ? req.query : {};
    const headers = req.headers && typeof req.headers === 'object' ? req.headers : {};
    const userAgent = firstString(headers['user-agent'] !== undefined ? headers['user-agent'] : headers['User-Agent']);
    res.setHeader?.('X-Robots-Tag', 'noindex, nofollow');

    const resolved = resolveSmartLink({
      slug: query.slug,
      u: query.u,
      utm: extractUtm(query),
      env,
    });
    if (!resolved.ok) {
      return res.status(resolved.status).json({ ok: false, code: resolved.code, error: resolved.code });
    }

    const detection = detectInAppBrowser(userAgent);
    if (!detection.inApp || firstString(query._iab) === '1') {
      res.setHeader?.('Location', resolved.href);
      res.status(302);
      res.end?.();
      return res;
    }

    res.setHeader?.('Content-Type', 'text/html; charset=utf-8');
    const html = renderInterstitial({
      targetHref: resolved.href,
      detection,
      escapeUrl: buildEscapeUrl(resolved.href, detection),
      continueUrl: buildContinueUrl(query, resolved.slug),
    });
    res.status(200);
    if (typeof res.send === 'function') return res.send(html);
    res.end?.(html);
    return res;
  }

  return { handle };
}
