/* Alibaba.com Open Platform (Buyer Procurement Solution) OAuth bridge for KORUAL.
 *
 * Public surface: /api/alibaba/callback (rewritten to /api/quote?mode=alibaba).
 * Keeping it inside the existing quote function avoids another Vercel
 * serverless function.
 *
 * Verified against the official docs on 2027-01-02 (openapi.alibaba.com/doc):
 *   - Buyer ISV authorization (docId=99): OAuth 2.0 "code for token".
 *       authorize: https://openapi-auth.alibaba.com/oauth/authorize
 *                  ?response_type=code&redirect_uri=...&client_id={app_key}
 *       token:     /auth/token/create   (business param: code)
 *       refresh:   /auth/token/refresh  (business param: refresh_token)
 *   - Signature algorithm (docId=60) and HTTP request sample (docId=61):
 *       https://openapi-api.alibaba.com/rest{api_path}?{query}
 *       sign = UPPER(hex(HMAC_SHA256(app_secret,
 *                api_path + ascii_sorted(key + value ...))))
 *       common params: app_key, timestamp(ms), sign_method=sha256, simplify=true,
 *       access_token (buyer-authorized calls only), sign.
 *
 * Secrets stay server-side: ALIBABA_APP_KEY, ALIBABA_APP_SECRET,
 * ALIBABA_REDIRECT_URI. Tokens are never returned in API responses.
 *
 * Status: the Open Platform developer profile was submitted 2027-01-02 and is
 * under review (2-5 working days). App Key/Secret and API permissions are
 * issued only after that review, so this module stays inert until the env
 * keys exist.
 */

import { createHmac } from 'node:crypto';

const AUTH_URL = 'https://openapi-auth.alibaba.com/oauth/authorize';
const API_BASE = 'https://openapi-api.alibaba.com/rest';
const TOKEN_CREATE_PATH = '/auth/token/create';
const TOKEN_REFRESH_PATH = '/auth/token/refresh';
const SIGN_METHOD = 'sha256';

function str(v, max = 300) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

export function alibabaConfig(env) {
  const source = env || {};
  const appKey = str(source.ALIBABA_APP_KEY, 200);
  const appSecret = str(source.ALIBABA_APP_SECRET, 400);
  return {
    configured: Boolean(appKey && appSecret),
    appKey,
    appSecret,
    redirectUri: str(source.ALIBABA_REDIRECT_URI, 500) || 'https://korual-control-center.vercel.app/api/alibaba/callback',
  };
}

/** docId=60: api_path + ascii-sorted(key+value) -> HMAC_SHA256 -> upper hex. */
export function signAlibabaRequest(apiPath, params, appSecret) {
  const path = str(apiPath, 300);
  const secret = typeof appSecret === 'string' ? appSecret : '';
  const keys = Object.keys(params || {})
    .filter((k) => k && k !== 'sign' && params[k] !== undefined && params[k] !== null && params[k] !== '')
    .sort();
  let payload = path;
  for (const k of keys) payload += k + String(params[k]);
  return createHmac('sha256', secret).update(payload, 'utf8').digest('hex').toUpperCase();
}

/** Build the buyer authorization URL (Buyer ISV authorization, docId=99). */
export function buildAlibabaAuthorizeUrl(env, options) {
  const cfg = alibabaConfig(env);
  if (!cfg.configured) return { ok: false, error: 'ALIBABA_NOT_CONFIGURED' };
  const input = options || {};
  const params = new URLSearchParams({
    response_type: 'code',
    redirect_uri: cfg.redirectUri,
    client_id: cfg.appKey,
  });
  const state = str(input.state, 120);
  if (state) params.set('state', state);
  return { ok: true, url: AUTH_URL + '?' + params.toString() };
}

/** Call any Open Platform API with the documented signature scheme. */
export async function callAlibabaApi(env, apiPath, params, options) {
  const cfg = alibabaConfig(env);
  if (!cfg.configured) return { ok: false, error: 'ALIBABA_NOT_CONFIGURED' };
  const input = options || {};
  const path = str(apiPath, 300);
  if (!path.startsWith('/')) return { ok: false, error: 'INVALID_API_PATH' };
  const clean = {};
  const merged = Object.assign({}, params || {});
  if (input.accessToken) merged.access_token = str(input.accessToken, 2000);
  for (const [k, v] of Object.entries(merged)) {
    if (v === undefined || v === null || v === '') continue;
    clean[k] = String(v);
  }
  clean.app_key = cfg.appKey;
  clean.timestamp = String(Number.isFinite(input.now) ? input.now : Date.now());
  clean.sign_method = SIGN_METHOD;
  clean.simplify = 'true';
  const sign = signAlibabaRequest(path, clean, cfg.appSecret);
  const query = new URLSearchParams(clean);
  query.set('sign', sign);
  const doFetch = typeof input.fetchImpl === 'function' ? input.fetchImpl : globalThis.fetch;
  const response = await doFetch(API_BASE + path + '?' + query.toString(), {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  let data;
  try { data = await response.json(); } catch (error) { return { ok: false, error: 'ALIBABA_INVALID_JSON' }; }
  const code = data && data.code !== undefined && data.code !== null ? String(data.code) : '0';
  if (!response.ok || code !== '0') {
    return { ok: false, error: str(data && (data.error_message || data.message || data.error_code), 200) || 'ALIBABA_API_ERROR', code };
  }
  return { ok: true, data };
}

function normalizeToken(result) {
  if (!result.ok) return result;
  const data = result.data || {};
  if (!data.access_token) return { ok: false, error: 'ALIBABA_TOKEN_MISSING' };
  return {
    ok: true,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || null,
    expiresIn: Number(data.expires_in) || null,
    refreshExpiresIn: Number(data.refresh_expires_in) || null,
    buyerId: data.buyer_id || null,
    userId: data.user_id || null,
    userNick: data.user_nick || null,
    account: data.account || null,
    platform: data.account_platform || null,
  };
}

/** Exchange the authorization code (valid 30 minutes) for an access token. */
export async function exchangeAlibabaCode(env, code, fetchImpl) {
  const authorizationCode = str(code, 800);
  if (!authorizationCode) return { ok: false, error: 'MISSING_CODE' };
  const result = await callAlibabaApi(env, TOKEN_CREATE_PATH, { code: authorizationCode }, { fetchImpl });
  return normalizeToken(result);
}

/** Refresh an access token. refresh_expires_in must be > 0 to be refreshable. */
export async function refreshAlibabaToken(env, refreshToken, fetchImpl) {
  const token = str(refreshToken, 2000);
  if (!token) return { ok: false, error: 'MISSING_REFRESH_TOKEN' };
  const result = await callAlibabaApi(env, TOKEN_REFRESH_PATH, { refresh_token: token }, { fetchImpl });
  return normalizeToken(result);
}

function redirect(res, location) {
  res.setHeader?.('Location', location);
  res.status(302).end?.();
  return res;
}

/** Handler for GET /api/alibaba/callback?code=... plus action=authorize|status. */
export function createAlibabaHandler(options) {
  const input = options || {};
  const env = input.env || process.env;
  const fetchImpl = input.fetchImpl || function () { return globalThis.fetch.apply(null, arguments); };

  async function handle(req, res) {
    res.setHeader?.('Cache-Control', 'no-store');
    const query = req.query || {};
    const action = str(query.action, 40);

    if (req.method === 'GET' && action === 'authorize') {
      const built = buildAlibabaAuthorizeUrl(env, { state: query.state });
      if (!built.ok) return res.status(503).json({ ok: false, code: built.error, error: built.error });
      return redirect(res, built.url);
    }

    if (req.method === 'GET' && action === 'status') {
      const cfg = alibabaConfig(env);
      return res.status(200).json({
        ok: true,
        service: 'korual-alibaba',
        configured: cfg.configured,
        redirect_uri: cfg.redirectUri,
      });
    }

    if (req.method === 'GET' && query.code) {
      const result = await exchangeAlibabaCode(env, query.code, fetchImpl);
      if (!result.ok) return res.status(502).json({ ok: false, code: result.error, error: result.error });
      return res.status(200).json({
        ok: true,
        account: {
          buyer_id: result.buyerId,
          user_id: result.userId,
          user_nick: result.userNick,
          account: result.account,
        },
        expires_in: result.expiresIn,
        refresh_expires_in: result.refreshExpiresIn,
        // Never echo access_token or refresh_token.
      });
    }

    if (req.method === 'GET') {
      const cfg = alibabaConfig(env);
      return res.status(200).json({
        ok: true,
        service: 'korual-alibaba',
        configured: cfg.configured,
        login: 'GET /api/alibaba/callback?action=authorize',
        callback: 'GET /api/alibaba/callback?code=...',
      });
    }

    return res.status(405).json({ ok: false, code: 'METHOD_NOT_ALLOWED', error: 'METHOD_NOT_ALLOWED' });
  }

  return { handle };
}

export const ALIBABA_DEFAULTS = Object.freeze({
  AUTH_URL,
  API_BASE,
  TOKEN_CREATE_PATH,
  TOKEN_REFRESH_PATH,
  SIGN_METHOD,
});
