/* POST /api/nhproxy?path=/n2/acctinfo — NH투자증권 나무 플러그 Open API 중계.
 *
 * 왜 필요한가: 작업 환경(셸)에서 api.nhplug.com:8443 outbound가 막혀 있어
 * (connection refused, 포워드 프록시 403) 나무 플러그 Open API를 Vercel 서버가
 * 대신 호출한다. 대표가 발급받은 appkey/appsecretkey/access_token은 이 프록시를
 * 거쳐 그대로 upstream으로만 흐르고, 응답·로그 어디에도 남기지 않는다.
 *
 * 열린 프록시가 되지 않도록:
 *   - NH_PROXY_KEY(env)가 비어 있으면 503 — 키 없이 뚫리는 상태를 만들지 않는다.
 *   - 요청 헤더 x-proxy-key가 NH_PROXY_KEY와 같아야 통과(다르거나 없으면 401).
 *   - upstream 경로는 `/oauth2/`, `/n2/`, `/krstock/` 프리픽스만 허용하고
 *     `/`로 시작하지 않거나 `..`가 있거나 200자를 넘으면 400.
 *   - `?env=`는 upstream 호스트 선택: 없거나 `live`면 운영(api.nhplug.com:8443),
 *     `mock`이면 모의투자(moapi.nhplug.com:8443). 그 외 값(대소문자 변형 포함)은
 *     400 INVALID_ENV. 모의투자 계좌(계좌유형 03)는 moapi 호스트에서만 조회된다.
 *   - `?fmt=`는 upstream Content-Type 선택: 없거나 `json`이면 application/json(기본),
 *     `form`이면 application/x-www-form-urlencoded(Accept는 application/json 그대로).
 *     NH투자증권 접근토큰 발급(POST /oauth2/token)은 form만 받는다. 그 외 값
 *     (대소문자 변형·빈 문자열·배열/객체 등)은 400 INVALID_FMT. env와 독립이다.
 *   - 본문은 64KB 이하 원문만 그대로 넘긴다(넘으면 413).
 *   - 메서드는 POST만(아니면 405).
 *
 * 응답: upstream의 상태코드와 본문을 그대로, Content-Type: application/json으로
 * 돌려준다(upstream이 4xx/5xx HTTP 상태를 준 경우도 그대로 전달).
 * upstream 통신 오류 → 502, 20초 타임아웃 → 504, 본문은 {"error":"..."}뿐이다.
 *
 * 라우트: Express(server.js)에 `/api/nhproxy`로 마운트되어 있고, server.js가
 * 본문을 원문 Buffer로 잡도록 express.json보다 먼저 express.raw를 붙인다.
 */

import https from 'node:https';
import crypto from 'node:crypto';

export const UPSTREAM_PROTOCOL = 'https:';
export const UPSTREAM_HOST = 'api.nhplug.com';
export const UPSTREAM_MOCK_HOST = 'moapi.nhplug.com';
export const UPSTREAM_HOSTS = Object.freeze({ live: UPSTREAM_HOST, mock: UPSTREAM_MOCK_HOST });
export const UPSTREAM_CONTENT_TYPES = Object.freeze({
  json: 'application/json',
  form: 'application/x-www-form-urlencoded'
});
export const UPSTREAM_PORT = 8443;
export const ALLOWED_PATH_PREFIXES = Object.freeze(['/oauth2/', '/n2/', '/krstock/']);
export const MAX_PATH_LENGTH = 200;
export const MAX_BODY_BYTES = 64 * 1024;
export const UPSTREAM_TIMEOUT_MS = 20000;

const CONTROL_OR_WHITESPACE = /[\s\u0000-\u001f\u007f\\]/;

/** `?path=` 값이 upstream으로 보내도 되는 경로인지. 통과는 프리픽스 화이트리스트뿐이다. */
export function validateUpstreamPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH) return false;
  if (value[0] !== '/') return false;
  if (value.includes('..')) return false;
  if (CONTROL_OR_WHITESPACE.test(value)) return false;
  let decoded;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return false;
  }
  if (decoded.includes('..') || CONTROL_OR_WHITESPACE.test(decoded)) return false;
  return ALLOWED_PATH_PREFIXES.some((prefix) => value.startsWith(prefix));
}

/**
 * `?env=` 값 → upstream 호스트. 없거나 `live`면 운영, `mock`이면 모의투자.
 * 그 외(대소문자 변형·빈 문자열·문자열이 아닌 값 포함)는 null — 호출부가 400으로 끊는다.
 */
export function resolveUpstreamHost(value) {
  if (value === undefined) return UPSTREAM_HOST;
  if (typeof value === 'string' && Object.hasOwn(UPSTREAM_HOSTS, value)) return UPSTREAM_HOSTS[value];
  return null;
}

/**
 * `?fmt=` 값 → upstream Content-Type. 없거나 `json`이면 application/json,
 * `form`이면 application/x-www-form-urlencoded.
 * 그 외(대소문자 변형·빈 문자열·문자열이 아닌 값 포함)는 null — 호출부가 400으로 끊는다.
 */
export function resolveUpstreamContentType(value) {
  if (value === undefined) return UPSTREAM_CONTENT_TYPES.json;
  if (typeof value === 'string' && Object.hasOwn(UPSTREAM_CONTENT_TYPES, value)) return UPSTREAM_CONTENT_TYPES[value];
  return null;
}

function firstString(value) {
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : undefined;
  return typeof value === 'string' ? value : undefined;
}

/** Express는 req.query를 채우고, 원시 Node 요청은 req.url만 준다 — 둘 다 읽는다. */
function requestedPath(req) {
  if (req && req.query && typeof req.query === 'object' && req.query.path !== undefined) {
    return firstString(req.query.path);
  }
  const url = req && typeof req.url === 'string' ? req.url : '';
  const mark = url.indexOf('?');
  if (mark < 0) return undefined;
  const value = new URLSearchParams(url.slice(mark + 1)).get('path');
  return value === null ? undefined : value;
}

/** `?env=` 값. 없다고 보면 undefined — 배열은 첫 문자열, 그 밖의 비문자열 값은 그대로 돌려 400으로 보낸다. */
function requestedEnv(req) {
  if (req && req.query && typeof req.query === 'object' && req.query.env !== undefined) {
    const value = firstString(req.query.env);
    return value === undefined ? req.query.env : value;
  }
  const url = req && typeof req.url === 'string' ? req.url : '';
  const mark = url.indexOf('?');
  if (mark < 0) return undefined;
  const value = new URLSearchParams(url.slice(mark + 1)).get('env');
  return value === null ? undefined : value;
}

/**
 * `?fmt=` 값. 없다고 보면 undefined. Express가 배열·객체로 준 값은 그대로 돌려
 * 400으로 보낸다(env와 달리 배열의 첫 값을 쓰지 않는다).
 */
function requestedFmt(req) {
  if (req && req.query && typeof req.query === 'object' && req.query.fmt !== undefined) {
    return req.query.fmt;
  }
  const url = req && typeof req.url === 'string' ? req.url : '';
  const mark = url.indexOf('?');
  if (mark < 0) return undefined;
  const value = new URLSearchParams(url.slice(mark + 1)).get('fmt');
  return value === null ? undefined : value;
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return undefined;
  return firstString(headers[name]);
}

/** 길이가 달라도 같은 시간에 비교한다(키 길이를 응답 시간으로 흘리지 않는다). */
function keysMatch(expected, provided) {
  if (typeof provided !== 'string' || provided.length === 0) return false;
  const a = crypto.createHash('sha256').update(expected, 'utf8').digest();
  const b = crypto.createHash('sha256').update(provided, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * upstream으로 보낼 본문 원문. server.js는 express.raw가 잡은 Buffer를 req.body에
 * 넣어 준다. Vercel 런타임이 이미 파싱한 객체만 있을 때는 그 값을 JSON으로 되돌린다.
 */
function rawRequestBody(req) {
  if (req && Buffer.isBuffer(req.rawBody)) return req.rawBody.toString('utf8');
  if (req && typeof req.rawBody === 'string') return req.rawBody;
  const body = req ? req.body : undefined;
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  if (typeof body === 'string') return body;
  if (body === undefined || body === null) return '';
  if (typeof body === 'object' && Object.keys(body).length === 0) return '';
  return JSON.stringify(body);
}

function callUpstream(input) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    let upstreamReq;
    try {
      upstreamReq = input.transport.request({
        protocol: UPSTREAM_PROTOCOL,
        hostname: input.hostname,
        port: UPSTREAM_PORT,
        method: 'POST',
        path: input.path,
        headers: input.headers,
        timeout: input.timeoutMs
      }, (upstreamRes) => {
        const chunks = [];
        upstreamRes.on('data', (chunk) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        });
        upstreamRes.on('end', () => {
          const status = Number.isInteger(upstreamRes.statusCode) ? upstreamRes.statusCode : 502;
          finish({ status: status, body: Buffer.concat(chunks).toString('utf8') });
        });
        upstreamRes.on('error', () => finish({ status: 502, error: 'UPSTREAM_ERROR' }));
      });
    } catch {
      finish({ status: 502, error: 'UPSTREAM_ERROR' });
      return;
    }

    upstreamReq.on('timeout', () => {
      upstreamReq.destroy();
      finish({ status: 504, error: 'UPSTREAM_TIMEOUT' });
    });
    upstreamReq.on('error', () => finish({ status: 502, error: 'UPSTREAM_ERROR' }));
    try {
      upstreamReq.end(input.body);
    } catch {
      finish({ status: 502, error: 'UPSTREAM_ERROR' });
    }
  });
}

/**
 * @param {object} [options] { env, transport, timeoutMs }
 *   env: NH_PROXY_KEY를 읽는다. transport: https와 같은 { request(options, cb) } — 테스트가 주입한다.
 */
export function createNhProxyHandler(options) {
  const input = options || {};
  const env = input.env || process.env;
  const transport = input.transport || https;
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : UPSTREAM_TIMEOUT_MS;

  async function handle(req, res) {
    res.setHeader?.('Cache-Control', 'no-store');

    if (!req || req.method !== 'POST') {
      res.setHeader?.('Allow', 'POST');
      return res.status(405).json({ error: 'METHOD_NOT_ALLOWED' });
    }

    const expectedKey = typeof env.NH_PROXY_KEY === 'string' ? env.NH_PROXY_KEY.trim() : '';
    if (!expectedKey) return res.status(503).json({ error: 'PROXY_NOT_CONFIGURED' });
    if (!keysMatch(expectedKey, headerValue(req.headers, 'x-proxy-key'))) {
      return res.status(401).json({ error: 'UNAUTHORIZED' });
    }

    const upstreamPath = requestedPath(req);
    if (!validateUpstreamPath(upstreamPath)) return res.status(400).json({ error: 'INVALID_PATH' });

    const upstreamHost = resolveUpstreamHost(requestedEnv(req));
    if (!upstreamHost) return res.status(400).json({ error: 'INVALID_ENV' });

    const contentType = resolveUpstreamContentType(requestedFmt(req));
    if (!contentType) return res.status(400).json({ error: 'INVALID_FMT' });

    const rawBody = rawRequestBody(req);
    const bodyBytes = Buffer.byteLength(rawBody, 'utf8');
    if (bodyBytes > MAX_BODY_BYTES) return res.status(413).json({ error: 'BODY_TOO_LARGE' });

    const headers = {
      'Content-Type': contentType,
      Accept: 'application/json',
      'Content-Length': String(bodyBytes)
    };
    const authorization = headerValue(req.headers, 'authorization');
    if (authorization) headers.Authorization = authorization;

    const result = await callUpstream({
      transport: transport,
      hostname: upstreamHost,
      timeoutMs: timeoutMs,
      path: upstreamPath,
      headers: headers,
      body: rawBody
    });
    if (result.error) return res.status(result.status).json({ error: result.error });

    res.setHeader?.('Content-Type', 'application/json');
    return res.status(result.status).send(result.body);
  }

  return { handle: handle };
}

let defaultHandler = null;

/** Vercel 함수로 직접 올라갔을 때의 기본 진입점(server.js와 같은 핸들러). */
export default function handler(req, res) {
  if (!defaultHandler) defaultHandler = createNhProxyHandler({ env: process.env });
  return defaultHandler.handle(req, res);
}
