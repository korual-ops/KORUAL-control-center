import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  ALLOWED_SMART_LINK_HOSTS,
  SMART_LINK_UTM_KEYS,
  buildContinueUrl,
  buildEscapeUrl,
  createSmartLinkHandler,
  detectInAppBrowser,
  escapeHtml,
  extractUtm,
  isAllowedSmartLinkHost,
  isPrivateHostname,
  loadSmartLinkMap,
  renderInterstitial,
  resolveSmartLink,
  validateTargetUrl
} from '../lib/korual-smart-link.mjs';
import { createQuoteHandler } from '../api/quote.js';

const IG_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0.0 (iPhone15,2; iOS 17_5; ko_KR; ko-KR; scale=3.00; 1179x2556; 123456789)';
const IG_ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-S918N Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.6367.82 Mobile Safari/537.36 Instagram 348.0.0.34.98 Android (34/14; 480dpi; 1080x2289; samsung; SM-S918N; ko_KR; 123456)';
const THREADS_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Barcelona 337.0.0.14 (iPhone; iOS 17_5; ko_KR)';
const FB_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0.0.42.105;FBBV/123456;FBID/iphone;FBLC/ko_KR]';
const MESSENGER_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/MessengerForiOS;FBAV/470.0.0.0.1;FBBV/1;FBDV/iPhone15,2]';
const KAKAO_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 10.5.0';
const KAKAO_ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36 KAKAOTALK/10.5.0';
const LINE_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Line/14.10.0';
const TIKTOK_ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-S918N; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36 BytedanceWebview/d8a21c6 musical_ly_35.0.0';
const X_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone';
const TELEGRAM_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Telegram-iOS';
const LINKEDIN_ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36 LinkedInApp';
const SAFARI_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const CHROME_ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const DESKTOP_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function fakeRes() {
  return {
    statusCode: 0,
    body: null,
    sent: undefined,
    ended: false,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    send(payload) { this.sent = payload; this.ended = true; return this; },
    end(payload) { if (payload !== undefined) this.sent = payload; this.ended = true; return this; }
  };
}
function fakeReq({ method = 'GET', headers = {}, query = {} } = {}) {
  return { method, query, headers: Object.assign({}, headers) };
}
function smartReq(query, ua, method = 'GET') {
  return fakeReq({ method, query: Object.assign({ mode: 'smartlink' }, query), headers: { 'user-agent': ua } });
}

// ── URL 검증 ──────────────────────────────────────────────────────────────

test('smartlink: validateTargetUrl allows only public http(s) URLs', () => {
  assert.equal(validateTargetUrl('https://korual.cafe24.com/').ok, true);
  assert.equal(validateTargetUrl('http://naver.me/abc').ok, true);
  assert.equal(validateTargetUrl('https://smartstore.naver.com/kys7712?x=1').ok, true);
  assert.equal(validateTargetUrl('https://172.32.0.1/').ok, true, 'public 172.32 is not private');
  assert.equal(validateTargetUrl('   https://naver.me/trim   ').ok, true);
});

test('smartlink: validateTargetUrl rejects dangerous schemes, private hosts, credentials and junk', () => {
  for (const raw of ['javascript:alert(1)', 'data:text/html,<h1>x</h1>', 'file:///etc/passwd', 'ftp://example.com/', 'mailto:a@b.c']) {
    const result = validateTargetUrl(raw);
    assert.equal(result.ok, false, raw);
    assert.equal(result.code, 'INVALID_SCHEME', raw);
  }
  for (const raw of [
    'http://localhost:3000/', 'http://localhost/', 'http://api.localhost/', 'http://printer.local/',
    'http://127.0.0.1/', 'http://127.1.2.3/', 'http://2130706433/', 'http://0.0.0.0/',
    'http://10.0.0.5/', 'http://192.168.0.10/', 'http://172.16.0.1/', 'http://172.31.255.255/',
    'http://169.254.169.254/latest/meta-data/', 'http://100.64.0.1/', 'http://[::1]/', 'http://[fd00::1]/',
    'http://[fe80::1]/', 'http://intranet/'
  ]) {
    const result = validateTargetUrl(raw);
    assert.equal(result.ok, false, raw);
    assert.equal(result.code, 'BLOCKED_HOST', raw);
  }
  assert.equal(validateTargetUrl('https://user:pass@naver.me/x').ok, false);
  assert.equal(validateTargetUrl('').code, 'INVALID_TARGET');
  assert.equal(validateTargetUrl('not a url').code, 'INVALID_TARGET');
  assert.equal(validateTargetUrl('https://naver.me/a\nb').code, 'INVALID_TARGET');
  assert.equal(validateTargetUrl('https://naver.me/' + 'a'.repeat(2100)).code, 'INVALID_TARGET');
  assert.equal(validateTargetUrl(12346).code, 'INVALID_TARGET');
  assert.equal(isPrivateHostname(''), true);
  assert.equal(isPrivateHostname('[::ffff:127.0.0.1]'), true);
  assert.equal(isPrivateHostname('example.com'), false);
});

test('smartlink: validateTargetUrl strips the _iab control parameter', () => {
  const result = validateTargetUrl('https://naver.me/x?_iab=1&a=2');
  assert.equal(result.ok, true);
  assert.equal(result.url.searchParams.get('_iab'), null);
  assert.equal(result.url.searchParams.get('a'), '2');
});

// ── 오픈 리다이렉트 차단 ──────────────────────────────────────────────────

test('smartlink: allowlist matches exact hosts and subdomains only', () => {
  for (const host of ALLOWED_SMART_LINK_HOSTS) assert.equal(isAllowedSmartLinkHost(host), true, host);
  assert.equal(isAllowedSmartLinkHost('www.smartstore.naver.com'), true);
  assert.equal(isAllowedSmartLinkHost('m.coupang.com'), true);
  assert.equal(isAllowedSmartLinkHost('KORUAL.CAFE24.COM'), true);
  assert.equal(isAllowedSmartLinkHost('evil.com'), false);
  assert.equal(isAllowedSmartLinkHost('korual.cafe24.com.evil.com'), false);
  assert.equal(isAllowedSmartLinkHost('evilkorual.cafe24.com'), false);
  assert.equal(isAllowedSmartLinkHost(''), false);
});

test('smartlink: /g?u= blocks unlisted hosts and allows listed ones', () => {
  const blocked = resolveSmartLink({ u: 'https://evil.example.com/phish' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'OPEN_REDIRECT_BLOCKED');
  assert.equal(blocked.status, 400);

  const allowed = resolveSmartLink({ u: 'https://link.coupang.com/a/abc123' });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.href, 'https://link.coupang.com/a/abc123');

  const jsScheme = resolveSmartLink({ u: 'javascript:alert(1)' });
  assert.equal(jsScheme.ok, false);
  assert.equal(jsScheme.code, 'INVALID_SCHEME');
});

test('smartlink: slug map uses defaults, env overrides and rejects unknown slugs', () => {
  const defaults = loadSmartLinkMap({});
  assert.ok(defaults.has('store'));
  assert.ok(defaults.has('smartstore'));

  const ok = resolveSmartLink({ slug: 'store', env: {} });
  assert.equal(ok.ok, true);
  assert.equal(ok.href, 'https://korual.cafe24.com/');

  const unknown = resolveSmartLink({ slug: 'nope', env: {} });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, 'SLUG_NOT_FOUND');
  assert.equal(unknown.status, 404);

  const badSlug = resolveSmartLink({ slug: '../etc/passwd', env: {} });
  assert.equal(badSlug.status, 404);

  const env = { KORUAL_SMART_LINKS_JSON: JSON.stringify({
    launch: { url: 'https://example.org/launch', utm: { utm_source: 'korual', utm_campaign: 'launch' } },
    reel: 'https://naver.me/reel1',
    store: 'https://m.smartstore.naver.com/kys7712',
    'bad slug': 'https://naver.me/x',
    broken: { nope: 1 }
  }) };
  const map = loadSmartLinkMap(env);
  assert.equal(map.has('bad slug'), false);
  assert.equal(map.has('broken'), false);
  assert.equal(map.get('store').url, 'https://m.smartstore.naver.com/kys7712', 'env overrides default slug');
  assert.equal(resolveSmartLink({ slug: 'reel', env }).href, 'https://naver.me/reel1');

  const launched = resolveSmartLink({ slug: 'launch', env, utm: { utm_medium: 'reel' } });
  assert.equal(launched.href, 'https://example.org/launch?utm_source=korual&utm_medium=reel&utm_campaign=launch');

  const brokenEnv = { KORUAL_SMART_LINKS_JSON: '{not json' };
  assert.equal(resolveSmartLink({ slug: 'store', env: brokenEnv }).ok, true, 'invalid env JSON falls back to defaults');
  const arrayEnv = { KORUAL_SMART_LINKS_JSON: '["https://naver.me/x"]' };
  assert.equal(loadSmartLinkMap(arrayEnv).has('store'), true);
});

test('smartlink: missing target and bad slug targets answer with proper codes', () => {
  const missing = resolveSmartLink({});
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'MISSING_TARGET');
  assert.equal(missing.status, 400);

  const privateSlug = resolveSmartLink({ slug: 'internal', env: { KORUAL_SMART_LINKS_JSON: '{"internal":"http://192.168.0.5/secret"}' } });
  assert.equal(privateSlug.ok, false);
  assert.equal(privateSlug.code, 'BLOCKED_HOST');
  assert.equal(privateSlug.status, 400);
});

// ── UTM 병합 ──────────────────────────────────────────────────────────────

test('smartlink: UTM parameters merge onto the target and request values win', () => {
  const country = resolveSmartLink({
    u: 'https://korual.cafe24.com/?utm_source=old&utm_campaign=keep&ref=main',
    utm: { utm_source: 'instagram', utm_medium: 'social', utm_content: 'story1' }
  });
  assert.equal(country.ok, true);
  const url = new URL(country.href);
  assert.equal(url.searchParams.get('utm_source'), 'instagram');
  assert.equal(url.searchParams.get('utm_medium'), 'social');
  assert.equal(url.searchParams.get('utm_content'), 'story1');
  assert.equal(url.searchParams.get('utm_campaign'), 'keep', 'existing target value remains when request lacks it');
  assert.equal(url.searchParams.get('ref'), 'main');

  const slugUtm = resolveSmartLink({ slug: 'store', env: {}, utm: { utm_source: 'threads' } });
  assert.equal(slugUtm.href, 'https://korual.cafe24.com/?utm_source=threads');
  assert.deepEqual([...SMART_LINK_UTM_KEYS], ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content']);
});

test('smartlink: extractUtm sanitizes control characters and caps length', () => {
  const utm = extractUtm({
    utm_source: 'ig\r\nX-Injected: 1',
    utm_medium: '  social  ',
    utm_campaign: ['a'.repeat(200), 'ignored'],
    utm_content: 42,
    evil: 'x'
  });
  assert.equal(utm.utm_source, 'igX-Injected: 1');
  assert.equal(utm.utm_medium, 'social');
  assert.equal(utm.utm_campaign.length, 120);
  assert.equal(utm.utm_content, undefined);
  assert.equal(utm.evil, undefined);

  const resolved = resolveSmartLink({ u: 'https://naver.me/x', utm });
  assert.equal(/[\r\n]/.test(resolved.href), false, 'no header injection through UTM');
  assert.equal(new URL(resolved.href).searchParams.get('utm_medium'), 'social');
});

// ── 인앱 브라우저 감지 ────────────────────────────────────────────────────

test('smartlink: detectInAppBrowser identifies social in-app webviews and OS', () => {
  assert.deepEqual(
    pick(detectInAppBrowser(IG_IOS)),
    { inApp: true, app: 'instagram', os: 'ios' }
  );
  assert.deepEqual(pick(detectInAppBrowser(IG_ANDROID)), { inApp: true, app: 'instagram', os: 'android' });
  assert.deepEqual(pick(detectInAppBrowser(THREADS_IOS)), { inApp: true, app: 'threads', os: 'ios' });
  assert.deepEqual(pick(detectInAppBrowser(FB_IOS)), { inApp: true, app: 'facebook', os: 'ios' });
  assert.deepEqual(pick(detectInAppBrowser(MESSENGER_IOS)), { inApp: true, app: 'facebook', os: 'ios' });
  assert.deepEqual(pick(detectInAppBrowser(KAKAO_IOS)), { inApp: true, app: 'kakaotalk', os: 'ios' });
  assert.deepEqual(pick(detectInAppBrowser(KAKAO_ANDROID)), { inApp: true, app: 'kakaotalk', os: 'android' });
  assert.deepEqual(pick(detectInAppBrowser(LINE_IOS)), { inApp: true, app: 'line', os: 'ios' });
  assert.deepEqual(pick(detectInAppBrowser(TIKTOK_ANDROID)), { inApp: true, app: 'tiktok', os: 'android' });
  assert.deepEqual(pick(detectInAppBrowser(X_IOS)), { inApp: true, app: 'x', os: 'ios' });
  assert.deepEqual(pick(detectInAppBrowser(TELEGRAM_IOS)), { inApp: true, app: 'telegram', os: 'ios' });
  assert.deepEqual(pick(detectInAppBrowser(LINKEDIN_ANDROID)), { inApp: true, app: 'linkedin', os: 'android' });
});

test('smartlink: detectInAppBrowser leaves normal browsers alone', () => {
  assert.deepEqual(pick(detectInAppBrowser(SAFARI_IOS)), { inApp: false, app: null, os: 'ios' });
  assert.deepEqual(pick(detectInAppBrowser(CHROME_ANDROID)), { inApp: false, app: null, os: 'android' });
  assert.deepEqual(pick(detectInAppBrowser(DESKTOP_CHROME)), { inApp: false, app: null, os: 'other' });
  assert.deepEqual(pick(detectInAppBrowser('')), { inApp: false, app: null, os: 'other' });
  assert.deepEqual(pick(detectInAppBrowser(undefined)), { inApp: false, app: null, os: 'other' });
  assert.equal(detectInAppBrowser(IG_IOS).label, '인스타그램');
  assert.equal(detectInAppBrowser(KAKAO_IOS).label, '카카오톡');
  assert.equal(detectInAppBrowser(DESKTOP_CHROME).label, null);
});

function pick(detection) {
  return { inApp: detection.inApp, app: detection.app, os: detection.os };
}

// ── 탈출 스킴 ─────────────────────────────────────────────────────────────

test('smartlink: buildEscapeUrl builds intent:// for Android without pinning a package', () => {
  const target = 'https://korual.cafe24.com/?utm_source=ig';
  const url = buildEscapeUrl(target, { inApp: true, os: 'android', app: 'instagram' });
  assert.equal(url, 'intent://korual.cafe24.com/?utm_source=ig#Intent;scheme=https;end');
  assert.equal(/package=/.test(url), false, 'must open the default browser, not a hard-coded package');
  assert.equal(
    buildEscapeUrl('http://naver.me/abc?x=1', { inApp: true, os: 'android', app: 'kakaotalk' }),
    'intent://naver.me/abc?x=1#Intent;scheme=http;end'
  );
});

test('smartlink: buildEscapeUrl builds iOS app schemes and returns null elsewhere', () => {
  const target = 'https://korual.cafe24.com/?utm_source=ig';
  const encoded = encodeURIComponent(target);
  assert.equal(buildEscapeUrl(target, { inApp: true, os: 'ios', app: 'instagram' }), 'instagram://extbrowser/?url=' + encoded);
  assert.equal(buildEscapeUrl(target, { inApp: true, os: 'ios', app: 'threads' }), 'barcelona://extbrowser/?url=' + encoded);
  assert.equal(buildEscapeUrl(target, { inApp: true, os: 'ios', app: 'facebook' }), 'x-safari-https://korual.cafe24.com/?utm_source=ig');
  assert.equal(buildEscapeUrl(target, { inApp: true, os: 'ios', app: 'kakaotalk' }), null);
  assert.equal(buildEscapeUrl(target, { inApp: true, os: 'ios', app: 'line' }), null);
  assert.equal(buildEscapeUrl(target, { inApp: false, os: 'ios', app: null }), null);
  assert.equal(buildEscapeUrl(target, { inApp: true, os: 'other', app: 'x' }), null);
  assert.equal(buildEscapeUrl('javascript:alert(1)', { inApp: true, os: 'android', app: 'instagram' }), null);
  assert.equal(buildEscapeUrl('not a url', { inApp: true, os: 'android', app: 'instagram' }), null);
  assert.equal(buildEscapeUrl(target, null), null);
});

// ── 인터스티셜 HTML / XSS ─────────────────────────────────────────────────

test('smartlink: escapeHtml escapes every HTML metacharacter', () => {
  assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  assert.equal(escapeHtml("it's & <ok>"), 'it&#39;s &amp; &lt;ok&gt;');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
});

test('smartlink: renderInterstitial escapes injected HTML and script breakouts', () => {
  const html = renderInterstitial({
    targetHref: 'https://naver.me/x?q=<script>alert(1)</script>',
    detection: { inApp: true, app: 'instagram', os: 'ios', label: '<b>인스타</b>' },
    escapeUrl: 'x-safari-https://evil/?a=</script><script>alert(2)</script>',
    continueUrl: '/g?slug=store&_iab=1'
  });
  assert.equal(html.includes('<script>alert(1)'), false, 'target URL is escaped');
  assert.equal(html.includes('<b>인스타</b>'), false, 'app label is escaped');
  assert.equal(html.includes('</script><script>alert(2)'), false, 'escape URL cannot break out of the script');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('\\u003c/script\\u003e\\u003cscript\\u003ealert(2)'));
  assert.ok(html.includes('&lt;b&gt;인스타&lt;/b&gt;'));
});

test('smartlink: interstitial ships dark/gold theme, reduced-motion CSS and three fallback buttons', () => {
  const html = renderInterstitial({
    targetHref: 'https://korual.cafe24.com/?utm_source=ig',
    detection: { inApp: true, app: 'instagram', os: 'ios', label: '인스타그램' },
    escapeUrl: 'instagram://extbrowser/?url=' + encodeURIComponent('https://korual.cafe24.com/?utm_source=ig'),
    continueUrl: '/g?slug=store&utm_source=ig&_iab=1'
  });
  for (const marker of ['#0b0b0c', '#d4af37', 'prefers-reduced-motion', 'lang="ko"', 'noindex', 'viewport']) {
    assert.ok(html.includes(marker), marker);
  }
  assert.ok(html.includes('>외부 브라우저로 열기</a>'));
  assert.ok(html.includes('>링크 복사</button>'));
  assert.ok(html.includes('>여기서 계속 보기</a>'));
  assert.ok(html.includes('href="instagram://extbrowser/?url='));
  assert.ok(html.includes('href="/g?slug=store&amp;utm_source=ig&amp;_iab=1"'));
  assert.ok(html.includes('navigator.clipboard'));
  assert.ok(html.includes('window.location.href = escapeUrl'));
});

test('smartlink: interstitial without an iOS escape scheme still offers the manual fallbacks', () => {
  const html = renderInterstitial({
    targetHref: 'https://korual.cafe24.com/',
    detection: { inApp: true, app: 'kakaotalk', os: 'ios', label: '카카오톡' },
    escapeUrl: null,
    continueUrl: '/g?slug=store&_iab=1'
  });
  assert.ok(html.includes('>외부 브라우저로 열기</a>'));
  assert.ok(html.includes('>링크 복사</button>'));
  assert.ok(html.includes('>여기서 계속 보기</a>'));
  assert.ok(html.includes('href="https://korual.cafe24.com/" target="_blank" rel="noopener noreferrer"'));
  assert.ok(html.includes('자동 외부 브라우저 열기를 지원하지 않습니다'));
  assert.ok(html.includes('var escapeUrl = "";'));
});

test('smartlink: buildContinueUrl carries slug/u, UTM and the _iab guard', () => {
  assert.equal(
    buildContinueUrl({ slug: 'STORE', utm_source: 'ig', utm_medium: 'social', _iab: '0' }, 'store'),
    '/g?slug=store&utm_source=ig&utm_medium=social&_iab=1'
  );
  assert.equal(
    buildContinueUrl({ u: 'https://naver.me/abc', utm_source: 'x' }, null),
    '/g?u=https%3A%2F%2Fnaver.me%2Fabc&utm_source=x&_iab=1'
  );
  assert.equal(buildContinueUrl({}, null), '/g?_iab=1');
});

// ── 핸들러 응답 ───────────────────────────────────────────────────────────

test('smartlink handler: in-app Instagram on iOS gets 200 HTML interstitial', async () => {
  const handler = createSmartLinkHandler({ env: {} });
  const res = fakeRes();
  await handler.handle(smartReq({ slug: 'store', utm_source: 'ig', utm_medium: 'reel' }, IG_IOS), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(res.headers.location, undefined);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow');
  assert.match(res.sent, /인스타그램/);
  assert.match(res.sent, /instagram:\/\/extbrowser\/\?url=https%3A%2F%2Fkorual\.cafe24\.com%2F%3Futm_source%3Dig%26utm_medium%3Dreel/);
  assert.match(res.sent, /여기서 계속 보기/);
});

test('smartlink handler: Android in-app gets intent escape URL', async () => {
  const handler = createSmartLinkHandler({ env: {} });
  const res = fakeRes();
  await handler.handle(smartReq({ u: 'https://link.coupang.com/a/xyz', utm_source: 'threads' }, KAKAO_ANDROID), res);
  assert.equal(res.statusCode, 200);
  assert.match(res.sent, /intent:\/\/link\.coupang\.com\/a\/xyz\?utm_source=threads#Intent;scheme=https;end/);
  assert.match(res.sent, /카카오톡/);
});

test('smartlink handler: normal browsers and the _iab loop guard get a 302 redirect', async () => {
  const handler = createSmartLinkHandler({ env: {} });

  const safari = fakeRes();
  await handler.handle(smartReq({ slug: 'store', utm_source: 'threads' }, SAFARI_IOS), safari);
  assert.equal(safari.statusCode, 302);
  assert.equal(safari.headers.location, 'https://korual.cafe24.com/?utm_source=threads');
  assert.equal(safari.sent, undefined);
  assert.equal(safari.ended, true);

  const desktop = fakeRes();
  await handler.handle(smartReq({ u: 'https://naver.me/abc' }, DESKTOP_CHROME), desktop);
  assert.equal(desktop.statusCode, 302);
  assert.equal(desktop.headers.location, 'https://naver.me/abc');

  const loop = fakeRes();
  await handler.handle(smartReq({ slug: 'store', utm_source: 'ig', _iab: '1' }, IG_IOS), loop);
  assert.equal(loop.statusCode, 302, '_iab=1 skips the interstitial even inside an in-app browser');
  assert.equal(loop.headers.location, 'https://korual.cafe24.com/?utm_source=ig');
  assert.equal(loop.headers['content-type'], undefined);

  const missingUa = fakeReq({ query: { mode: 'smartlink', slug: 'store' } });
  const bare = fakeRes();
  await handler.handle(missingUa, bare);
  assert.equal(bare.statusCode, 302);
});

test('smartlink handler: bad targets are rejected with JSON errors', async () => {
  const handler = createSmartLinkHandler({ env: {} });

  const missing = fakeRes();
  await handler.handle(smartReq({}, IG_IOS), missing);
  assert.equal(missing.statusCode, 400);
  assert.deepEqual(missing.body, { ok: false, code: 'MISSING_TARGET', error: 'MISSING_TARGET' });

  const blocked = fakeRes();
  await handler.handle(smartReq({ u: 'https://evil.example.com/' }, IG_IOS), blocked);
  assert.equal(blocked.statusCode, 400);
  assert.equal(blocked.body.code, 'OPEN_REDIRECT_BLOCKED');

  const notFound = fakeRes();
  await handler.handle(smartReq({ slug: 'unknown' }, SAFARI_IOS), notFound);
  assert.equal(notFound.statusCode, 404);
  assert.equal(notFound.body.code, 'SLUG_NOT_FOUND');

  const method = fakeRes();
  await handler.handle(smartReq({ slug: 'store' }, SAFARI_IOS, 'POST'), method);
  assert.equal(method.statusCode, 405);
  assert.equal(method.headers.allow, 'GET, HEAD');
  assert.equal(method.body.code, 'METHOD_NOT_ALLOWED');
});

test('smartlink handler: XSS payload in UTM never renders as executable HTML', async () => {
  const handler = createSmartLinkHandler({ env: {} });
  const res = fakeRes();
  await handler.handle(smartReq({
    u: 'https://naver.me/abc',
    utm_source: '<img src=x onerror=alert(1)>',
    utm_campaign: '"><script>alert(2)</script>'
  }, IG_IOS), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.sent.includes('<img src=x'), false);
  assert.equal(res.sent.includes('<script>alert(2)'), false);
  assert.ok(res.sent.includes('%3Cimg+src%3Dx+onerror%3Dalert%281%29%3E'));
});

test('smartlink: /api/quote?mode=smartlink dispatch is wired through the quote handler', async () => {
  const env = { KORUAL_SMART_LINKS_JSON: JSON.stringify({ promo: 'https://naver.me/promo' }) };
  const quote = createQuoteHandler({ env, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) });

  const inApp = fakeRes();
  await quote.handle(fakeReq({ query: { mode: 'smartlink', slug: 'promo', utm_source: 'ig' }, headers: { 'user-agent': IG_IOS } }), inApp);
  assert.equal(inApp.statusCode, 200);
  assert.match(inApp.sent, /instagram:\/\/extbrowser\/\?url=https%3A%2F%2Fnaver\.me%2Fpromo%3Futm_source%3Dig/);

  const external = fakeRes();
  await quote.handle(fakeReq({ query: { mode: 'smartlink', slug: 'promo', utm_source: 'ig' }, headers: { 'user-agent': SAFARI_IOS } }), external);
  assert.equal(external.statusCode, 302);
  assert.equal(external.headers.location, 'https://naver.me/promo?utm_source=ig');
});

test('smartlink: vercel.json rewrites /g/:slug and /g to the quote function (no new serverless function)', async () => {
  const vercel = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const map = new Map((vercel.rewrites || []).map((rule) => [rule.source, rule.destination]));
  assert.equal(map.get('/g/:slug'), '/api/quote?mode=smartlink&slug=:slug');
  assert.equal(map.get('/g'), '/api/quote?mode=smartlink');
  assert.equal((vercel.rewrites || []).some((rule) => rule.source === '/g/(.*)'), false, 'no catch-all under /g');
  assert.equal(vercel.functions?.['api/smart-link'], undefined, 'must not add a 12th serverless function');
});
