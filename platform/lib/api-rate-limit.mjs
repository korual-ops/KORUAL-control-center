/* 공개 견적 엔드포인트의 레이트리밋 — 인스턴스가 여러 개여도 한 예산.
 *
 * Why this exists: `/api/quote` was a public POST with no limit at all, and
 * `/api/b2b-quote` counted hits in a `Map` that every warm serverless instance
 * keeps to itself — five instances meant five times the limit. The counters
 * already have a home: `public.operator_rate_windows` with the
 * `operator_rate_hit()` function (platform/db/migrations/20261211_operator_rate_hit_v1.sql),
 * one row per bucket and one INSERT ... ON CONFLICT, so instances serialise on the
 * row lock and share one budget.
 *
 * `operator_rate_hit` answers a jsonb object
 * `{allowed, remaining, retry_after_seconds, limit, window_ms, count}`. This module
 * reaches it over PostgREST with the service key — the platform functions
 * deliberately carry no Supabase SDK (see platform/lib/quote-store.mjs) — and hands
 * the result to `createSharedLimiter` from the operator BFF, so both surfaces obey
 * the same contract.
 *
 * Failure policy — NOT fail-open:
 *   * the database call fails, times out, or answers something that is not the
 *     documented object  → that instance falls back to its own fixed-window
 *     bucket and reports `degraded: true`. The request is still limited, just to
 *     the per-instance budget; it is never let through uncounted.
 *   * no Supabase configuration at all (local dev, tests) → the process-local
 *     limiter, `mode: 'memory'`.
 *   * `KORUAL_QUOTE_RATE_LIMIT=memory` forces the local limiter; `postgres`
 *     forces the shared one and lets a missing counter fail closed into the
 *     local bucket. Unset means `postgres` whenever Supabase is configured.
 */

import { createLimiter, createSharedLimiter } from './operator/operator-rate-limit.mjs';

/** 한도는 "한 사람이 정상적으로 쓸 수 있는 양"보다 넉넉하고, 남용에는 좁게. */
export const API_RATE_LIMITS = Object.freeze({
  // A customer compares a few conditions in a row; 20 in ten minutes is generous.
  quote: { windowMs: 10 * 60 * 1000, max: 20 },
  // An actual inquiry: 5 per ten minutes per IP, the same budget as before.
  b2b: { windowMs: 10 * 60 * 1000, max: 5 },
  // 재입고 알림 신청: 견적 문의와 같은 5 per ten minutes per IP.
  restock: { windowMs: 10 * 60 * 1000, max: 5 },
  // KORUAL AI 상담: 짧은 대화 몇 번은 넉넉하되 남용은 막는 12 per ten minutes per IP.
  ai: { windowMs: 10 * 60 * 1000, max: 12 },
  // 원격 MCP: Claude 커넥터의 도구 호출을 넉넉히 허용하되 자동화 남용은 막는다.
  mcp: { windowMs: 10 * 60 * 1000, max: 60 }
});

/** How long the shared counter RPC may take before the instance falls back.
 *
 * This call sits in front of the body parse on every public POST. Without a
 * ceiling a hung PostgREST held the request until the platform killed it; a
 * timeout turns the same failure into a `RATE_RPC_TIMEOUT` error the existing
 * fallback already handles (per-instance bucket, `degraded: true`). */
const RPC_TIMEOUT_MS = 5000;

function supabaseConfig(env) {
  const url = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const key = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY || '').trim();
  if (!url || !key) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return null;
    return { url: parsed.toString().replace(/\/$/, ''), key: key };
  } catch (error) {
    return null;
  }
}

/**
 * The `db` object `createSharedLimiter` expects ({rpc}), over PostgREST.
 * An answer that is not the documented object is reported as an error, so the
 * caller falls back to the local bucket rather than reading "no row" as "allowed".
 */
export function createPostgrestRateRpc(config, fetchImpl, timeoutMs) {
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : function () { return globalThis.fetch.apply(null, arguments); };
  const cap = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : RPC_TIMEOUT_MS;
  return {
    async rpc(name, args) {
      const endpoint = config.url + '/rest/v1/rpc/' + encodeURIComponent(name);
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(cap)
        : undefined;
      let response;
      try {
        response = await doFetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            apikey: config.key,
            Authorization: 'Bearer ' + config.key
          },
          body: JSON.stringify(args),
          redirect: 'error',
          signal: signal
        });
      } catch (error) {
        const name = String(error?.name || '');
        if (name === 'TimeoutError' || name === 'AbortError') return { error: { message: 'RATE_RPC_TIMEOUT' } };
        return { error: { message: 'RATE_RPC_UNREACHABLE' } };
      }
      if (!response || !response.ok) {
        return { error: { message: 'RATE_RPC_' + (response ? response.status : 'NO_RESPONSE') } };
      }
      let data;
      try {
        data = await response.json();
      } catch (error) {
        return { error: { message: 'RATE_RPC_INVALID_JSON' } };
      }
      if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.allowed !== 'boolean') {
        return { error: { message: 'RATE_RPC_UNEXPECTED_ANSWER' } };
      }
      return { data: data };
    }
  };
}

/** 같은 경고를 요청마다 찍으면 로그가 그것만 남는다. 60초에 한 번만. */
function throttledLogger(log, clock) {
  const seen = new Map();
  return {
    error(message, detail) {
      const key = String(message);
      const now = clock();
      const last = seen.get(key);
      if (last !== undefined && now - last < 60 * 1000) return;
      seen.set(key, now);
      if (log && typeof log.error === 'function') log.error(message, detail);
    }
  };
}

/**
 * @param {object} [options]
 * @param {object} [options.env]        environment to read (defaults to process.env)
 * @param {'quote'|'b2b'|'restock'} [options.surface]
 * @param {string} [options.mode]       'postgres' | 'memory'
 * @param {number} [options.max]        override the surface's per-window limit
 * @param {number} [options.windowMs]   override the surface's window
 * @param {Function} [options.fetchImpl] injected fetch (tests)
 * @param {object} [options.log]        logger with .error (defaults to console)
 * @param {Function} [options.now]      () => epoch ms
 */
export function createApiRateLimiter(options) {
  const input = options || {};
  const env = input.env || process.env;
  const surface = input.surface === 'b2b' || input.surface === 'restock' || input.surface === 'ai' || input.surface === 'mcp' ? input.surface : 'quote';
  const preset = API_RATE_LIMITS[surface];
  const windowMs = Number.isFinite(input.windowMs) && input.windowMs > 0 ? input.windowMs : preset.windowMs;
  const max = Number.isSafeInteger(input.max) && input.max > 0 ? input.max : preset.max;
  const clock = typeof input.now === 'function' ? input.now : function () { return Date.now(); };
  const log = throttledLogger(input.log || console, clock);

  const requested = String(input.mode !== undefined ? input.mode : env.KORUAL_QUOTE_RATE_LIMIT || '').trim().toLowerCase();
  const config = supabaseConfig(env);
  const shared = requested === 'memory' ? false : requested === 'postgres' ? true : Boolean(config);

  const limiter = shared && config
    ? createSharedLimiter({
      db: createPostgrestRateRpc(config, input.fetchImpl, input.rpcTimeoutMs),
      windowMs: windowMs,
      max: max,
      log: log
    })
    : createLimiter({ windowMs: windowMs, max: max });

  return {
    mode: shared && config ? 'postgres' : 'memory',
    limit: max,
    windowMs: windowMs,
    /**
     * @returns {Promise<{allowed:boolean, remaining:number, retryAfterSeconds:number,
     *   limit:number, windowMs:number, degraded?:boolean}>}
     */
    async hit(key, cost) {
      return limiter.hit(key, cost, clock());
    }
  };
}
