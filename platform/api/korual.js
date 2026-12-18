import { timingSafeEqual } from 'node:crypto';
import { readJsonBody, contentTypeProblem } from '../lib/api-contract.mjs';

/* Apps Script answers a cold `listRecords` in about 14s (measured 2026-12-15),
 * so a 15s ceiling aborted the first call of a cold deployment and the gateway
 * answered 502 UPSTREAM_REQUEST_FAILED while the retry succeeded. 28s leaves
 * that cold start room; `functions["api/korual.js"].maxDuration` in
 * platform/vercel.json must stay above it or Vercel kills the function first. */
const UPSTREAM_TIMEOUT_MS = 28_000;
const MAX_PAYLOAD_BYTES = 32 * 1024;
const MAX_REQUEST_BYTES = 64 * 1024;
const MIN_INTERNAL_TOKEN_BYTES = 32;
const ALLOWED_ACTIONS = new Set([
  'ping', 'summary', 'syncProducts', 'syncOrders', 'syncShipping', 'dailyReport',
  'listMacros', 'runMacro',
  'listRecords', 'createRecord', 'updateRecord', 'deleteRecord',
]);

function getConfig() {
  const url = process.env.KORUAL_GAS_URL;
  const secret = process.env.KORUAL_GAS_SECRET;
  if (!url || !secret) throw new Error('KORUAL_UPSTREAM_NOT_CONFIGURED');
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'script.google.com') {
    throw new Error('KORUAL_UPSTREAM_INVALID');
  }
  return { url: parsed, secret };
}

function normalizeAction(value) {
  const action = typeof value === 'string' ? value.trim() : '';
  return ALLOWED_ACTIONS.has(action) ? action : null;
}

function authorizedInternalRequest(req, token = process.env.KORUAL_INTERNAL_API_TOKEN) {
  if (typeof token !== 'string' || Buffer.byteLength(token, 'utf8') < MIN_INTERNAL_TOKEN_BYTES) return false;
  const auth = req.headers?.authorization;
  const bearer = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!bearer) return false;
  const actual = Buffer.from(bearer, 'utf8');
  const expected = Buffer.from(token, 'utf8');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function readJson(response) {
  const text = await response.text();
  try { return JSON.parse(text); }
  catch { return { ok: false, error: 'BAD_UPSTREAM_RESPONSE' }; }
}

/**
 * Apps Script가 200으로 감싸지 않고 직접 돌려준 HTTP 상태를 보존한다.
 * 업스트림 429(할당량)를 502로 바꿔 버리면 호출자가 재시도 여부를 판단할 수 없다.
 */
function upstreamReplyStatus(response, data) {
  const status = Number(response && response.status) || 0;
  if (response && response.ok && data?.ok !== false) return 200;
  // Apps Script ContentService는 항상 HTTP 200을 쓰므로, 본문의 status를 존중한다.
  const declared = Number(data && data.status);
  if (Number.isFinite(declared) && declared >= 400 && declared < 500) return declared;
  if (status === 429) return 429;
  if (status >= 400 && status < 500) return status;
  return 502;
}

export function createKorualHandler(options = {}) {
  const timeoutMs = Number.isFinite(options.upstreamTimeoutMs) && options.upstreamTimeoutMs > 0
    ? options.upstreamTimeoutMs : UPSTREAM_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl;

  return async function handler(req, res) {
    res.setHeader?.('Cache-Control', 'no-store');
    if (!['GET', 'POST'].includes(req.method)) return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });

    // A public liveness probe must not reveal operational data.
    if (req.method === 'GET') {
      if (req.query?.action !== 'ping') return res.status(405).json({ ok: false, error: 'POST_REQUIRED' });
      return res.status(200).json({ ok: true, service: 'korual-automation-gateway' });
    }

    // Operational reads and mutations are service-to-service only. Never
    // distribute the internal token to a Vite bundle or unauthenticated browser.
    // Authentication comes before action validation: otherwise an anonymous caller
    // can tell a valid action (401) from an unknown one (400) and enumerate the
    // allowed action names from the difference (diagnosis D16).
    const configuredToken = process.env.KORUAL_INTERNAL_API_TOKEN;
    if (typeof configuredToken !== 'string' || Buffer.byteLength(configuredToken, 'utf8') < MIN_INTERNAL_TOKEN_BYTES) {
      return res.status(503).json({ ok: false, error: 'INTERNAL_AUTH_NOT_CONFIGURED' });
    }
    if (!authorizedInternalRequest(req, configuredToken)) return res.status(401).json({ ok: false, error: 'UNAUTHORIZED' });

    const typeProblem = contentTypeProblem(req);
    if (typeProblem) return res.status(415).json({ ok: false, error: typeProblem });

    const parsed = readJsonBody(req, MAX_REQUEST_BYTES);
    if (parsed.code) {
      const status = parsed.code === 'BODY_TOO_LARGE' ? 413 : 400;
      return res.status(status).json({ ok: false, error: parsed.code });
    }
    const body = parsed.value;

    const action = normalizeAction(body.action);
    if (!action) return res.status(400).json({ ok: false, error: 'UNSUPPORTED_ACTION' });

    const payload = body.payload ?? {};
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      return res.status(400).json({ ok: false, error: 'INVALID_PAYLOAD' });
    }
    if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_PAYLOAD_BYTES) {
      return res.status(413).json({ ok: false, error: 'PAYLOAD_TOO_LARGE' });
    }

    try {
      const { url, secret } = getConfig();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        url.searchParams.set('action', action);
        const doFetch = typeof fetchImpl === 'function' ? fetchImpl : fetch;
        const response = await doFetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, secret, payload }),
          redirect: 'follow',
          signal: controller.signal,
        });
        // The ceiling covers the body as well. Clearing the timer when `fetch`
        // resolved let an upstream that sends headers and then stalls hold the
        // request until the platform killed it.
        const data = await readJson(response);
        return res.status(upstreamReplyStatus(response, data)).json(data);
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      const code = error?.message === 'KORUAL_UPSTREAM_NOT_CONFIGURED' || error?.message === 'KORUAL_UPSTREAM_INVALID'
        ? error.message : 'UPSTREAM_REQUEST_FAILED';
      return res.status(code === 'KORUAL_UPSTREAM_NOT_CONFIGURED' ? 503 : 502).json({ ok: false, error: code });
    }
  };
}

export default createKorualHandler();

export { ALLOWED_ACTIONS, UPSTREAM_TIMEOUT_MS, normalizeAction, authorizedInternalRequest, upstreamReplyStatus };
