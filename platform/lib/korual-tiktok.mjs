/* TikTok Login Kit + Content Posting API bridge for KORUAL.
 *
 * The public surface is /api/tiktok/callback (rewritten to
 * /api/quote?mode=tiktok) and /api/tiktok/publish. Keeping both inside the
 * existing quote function avoids adding another Vercel serverless function.
 *
 * Secrets stay server-side: TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET,
 * TIKTOK_REDIRECT_URI. Tokens are never returned in API responses.
 */

import { clientIp } from './api-contract.mjs';

const AUTH_URL = 'https://www.tiktok.com/v2/auth/authorize/';
const TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/';
const USER_INFO_URL = 'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username,avatar_url';
const PUBLISH_INIT_URL = 'https://open.tiktokapis.com/v2/post/publish/video/init/';
const DEFAULT_SCOPES = 'user.info.basic,video.publish';
const STATE_TTL_MS = 10 * 60 * 1000;

function str(v, max = 300) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function key(env) {
  return str(env.TIKTOK_CLIENT_KEY, 200);
}

function secret(env) {
  return str(env.TIKTOK_CLIENT_SECRET, 300);
}

function redirectUri(env) {
  return str(env.TIKTOK_REDIRECT_URI, 500) || 'https://korual-control-center.vercel.app/api/tiktok/callback';
}

export function tiktokConfig(env) {
  const clientKey = key(env);
  const clientSecret = secret(env);
  return {
    configured: Boolean(clientKey && clientSecret),
    clientKey,
    clientSecret,
    redirectUri: redirectUri(env),
  };
}

/** Build the Login Kit authorize URL. State is a short signed nonce payload. */
export function buildTikTokAuthorizeUrl(env, options) {
  const cfg = tiktokConfig(env);
  if (!cfg.configured) return { ok: false, error: 'TIKTOK_NOT_CONFIGURED' };
  const input = options || {};
  const state = str(input.state, 120) || randomState();
  const params = new URLSearchParams({
    client_key: cfg.clientKey,
    scope: str(input.scope, 200) || str(env.TIKTOK_SCOPES, 200) || DEFAULT_SCOPES,
    response_type: 'code',
    redirect_uri: cfg.redirectUri,
    state,
  });
  return { ok: true, url: AUTH_URL + '?' + params.toString(), state };
}

function randomState() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2);
}

export function readTikTokState(env, state) {
  return { state: str(state, 120), valid: Boolean(str(state, 120)) };
}

/** Exchange the authorization code for tokens. Provider response is normalized. */
export async function exchangeTikTokCode(env, code, fetchImpl) {
  const cfg = tiktokConfig(env);
  if (!cfg.configured) return { ok: false, error: 'TIKTOK_NOT_CONFIGURED' };
  const authorizationCode = str(code, 800);
  if (!authorizationCode) return { ok: false, error: 'MISSING_CODE' };
  const body = new URLSearchParams({
    client_key: cfg.clientKey,
    client_secret: cfg.clientSecret,
    code: authorizationCode,
    grant_type: 'authorization_code',
    redirect_uri: cfg.redirectUri,
  });
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  const response = await doFetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString(),
  });
  let data;
  try { data = await response.json(); } catch (error) { return { ok: false, error: 'TOKEN_INVALID_JSON' }; }
  if (!response.ok || data?.error || !data?.access_token) {
    return { ok: false, error: str(data?.error, 80) || 'TOKEN_EXCHANGE_FAILED' };
  }
  return {
    ok: true,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || null,
    expiresIn: Number(data.expires_in) || null,
    openId: data.open_id || null,
    scope: data.scope || null,
  };
}

/** Read the authenticated account after login. */
export async function fetchTikTokUser(accessToken, fetchImpl) {
  const token = str(accessToken, 2000);
  if (!token) return { ok: false, error: 'MISSING_ACCESS_TOKEN' };
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  const response = await doFetch(USER_INFO_URL, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
  });
  let data;
  try { data = await response.json(); } catch (error) { return { ok: false, error: 'USER_INVALID_JSON' }; }
  if (!response.ok || data?.error?.code && data.error.code !== 'ok') {
    return { ok: false, error: str(data?.error?.code || data?.error, 80) || 'USER_INFO_FAILED' };
  }
  const user = data?.data?.user || {};
  return { ok: true, user: { openId: user.open_id || null, username: user.username || null, displayName: user.display_name || null, avatarUrl: user.avatar_url || null } };
}

/** Direct Post init. The caller supplies a public video URL (PULL_FROM_URL). */
export async function publishTikTokVideo(env, accessToken, input, fetchImpl) {
  const token = str(accessToken, 2000);
  const videoUrl = str(input?.video_url, 2000);
  if (!token) return { ok: false, error: 'MISSING_ACCESS_TOKEN' };
  if (!/^https:\/\//i.test(videoUrl)) return { ok: false, error: 'INVALID_VIDEO_URL' };
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  const response = await doFetch(PUBLISH_INIT_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json; charset=UTF-8', Accept: 'application/json' },
    body: JSON.stringify({
      post_info: {
        title: str(input?.title, 1500) || 'KORUAL 호텔 타월',
        privacy_level: str(input?.privacy_level, 40) || 'SELF_ONLY',
        disable_comment: Boolean(input?.disable_comment),
        disable_duet: Boolean(input?.disable_duet),
        disable_stitch: Boolean(input?.disable_stitch),
      },
      source_info: { source: 'PULL_FROM_URL', video_url: videoUrl },
    }),
  });
  let data;
  try { data = await response.json(); } catch (error) { return { ok: false, error: 'PUBLISH_INVALID_JSON' }; }
  if (!response.ok || (data?.error?.code && data.error.code !== 'ok')) {
    return { ok: false, error: str(data?.error?.code || data?.error, 100) || 'PUBLISH_FAILED' };
  }
  return { ok: true, publishId: data?.data?.publish_id || null, uploadUrl: data?.data?.upload_url || null };
}

function redirect(res, location) {
  res.setHeader?.('Location', location);
  res.status(302).end?.();
  return res;
}

/** Handler for GET /api/tiktok/callback?code=...&state=... and OPTIONS/POST. */
export function createTikTokHandler(options) {
  const input = options || {};
  const env = input.env || process.env;
  const fetchImpl = input.fetchImpl || function () { return globalThis.fetch.apply(null, arguments); };

  async function handle(req, res) {
    res.setHeader?.('Cache-Control', 'no-store');
    const query = req.query || {};
    const action = str(query.action || query.mode, 40);

    if (req.method === 'GET' && (action === 'authorize' || action === 'login')) {
      const built = buildTikTokAuthorizeUrl(env, { state: query.state });
      if (!built.ok) return res.status(503).json({ ok: false, code: built.error, error: built.error });
      return redirect(res, built.url);
    }

    if (req.method === 'GET' && action === 'status') {
      const cfg = tiktokConfig(env);
      return res.status(200).json({ ok: true, service: 'korual-tiktok', configured: cfg.configured, redirect_uri: cfg.redirectUri });
    }

    if (req.method === 'GET' && query.code) {
      const result = await exchangeTikTokCode(env, query.code, fetchImpl);
      if (!result.ok) return res.status(502).json({ ok: false, code: result.error, error: result.error });
      const profile = await fetchTikTokUser(result.accessToken, fetchImpl);
      return res.status(200).json({
        ok: true,
        account: profile.ok ? profile.user : null,
        scope: result.scope,
        expires_in: result.expiresIn,
        // Never echo access_token or refresh_token.
      });
    }

    if (req.method === 'GET') {
      const cfg = tiktokConfig(env);
      return res.status(200).json({
        ok: true,
        service: 'korual-tiktok',
        configured: cfg.configured,
        login: 'GET /api/tiktok/callback?action=authorize',
        callback: 'GET /api/tiktok/callback?code=...',
        publish: 'POST /api/tiktok/publish',
      });
    }

    if (req.method !== 'POST') return res.status(405).json({ ok: false, code: 'METHOD_NOT_ALLOWED', error: 'METHOD_NOT_ALLOWED' });

    if (action === 'publish') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const result = await publishTikTokVideo(env, body.access_token, body, fetchImpl);
      if (!result.ok) return res.status(result.error === 'INVALID_VIDEO_URL' ? 422 : 502).json({ ok: false, code: result.error, error: result.error });
      return res.status(200).json({ ok: true, publish_id: result.publishId, upload_url: result.uploadUrl });
    }

    return res.status(400).json({ ok: false, code: 'UNSUPPORTED_ACTION', error: 'UNSUPPORTED_ACTION' });
  }

  return { handle };
}

export const TIKTOK_DEFAULTS = Object.freeze({ AUTH_URL, TOKEN_URL, USER_INFO_URL, PUBLISH_INIT_URL, DEFAULT_SCOPES, STATE_TTL_MS });
