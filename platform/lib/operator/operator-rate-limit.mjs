/* KORUAL operator rate limiting.
 *
 * Two implementations share one contract, `hit(key, cost?, now?)` returning
 * `{ allowed, remaining, retryAfterSeconds, limit, windowMs }`:
 *
 *   createLimiter       process-local fixed windows (Map). Correct for a single
 *                       long-lived process (Railway/VM). On a serverless
 *                       platform each instance keeps its own bucket, so five
 *                       warm Lambdas multiply every limit by five.
 *   createSharedLimiter fixed windows in public.operator_rate_windows, through
 *                       the operator_rate_hit() function. One budget for every
 *                       instance; `hit` is async and must be awaited.
 *
 * A shared limiter whose database call fails does not fail open: it falls back
 * to a process-local bucket for that instance and reports `degraded: true`, so
 * the request is still limited to the per-instance budget at worst.
 */

export function createLimiter(options) {
  const config = options || {};
  const windowMs = Number(config.windowMs) || 60 * 1000;
  const max = Number(config.max) || 60;
  const buckets = new Map();
  let lastSweep = Date.now();

  function sweep(now) {
    if (now - lastSweep < windowMs * 10) return;
    lastSweep = now;
    buckets.forEach(function (bucket, key) {
      if (now - bucket.started >= windowMs) buckets.delete(key);
    });
  }

  return {
    hit: function (key, cost, now) {
      const at = Number.isFinite(now) ? now : Date.now();
      sweep(at);
      const name = String(key || 'unknown');
      const weight = Number.isFinite(cost) && cost > 0 ? cost : 1;
      let bucket = buckets.get(name);
      if (!bucket || at - bucket.started >= windowMs) {
        bucket = { started: at, count: 0 };
        buckets.set(name, bucket);
      }
      bucket.count += weight;
      const allowed = bucket.count <= max;
      return {
        allowed: allowed,
        remaining: Math.max(0, max - bucket.count),
        retryAfterSeconds: allowed ? 0 : Math.ceil((bucket.started + windowMs - at) / 1000),
        limit: max,
        windowMs: windowMs
      };
    },
    reset: function () { buckets.clear(); },
    size: function () { return buckets.size; }
  };
}

function toResult(row, max, windowMs) {
  const source = row && typeof row === 'object' ? row : {};
  const allowed = source.allowed === true;
  const remaining = Number(source.remaining);
  const retryAfter = Number(source.retry_after_seconds);
  return {
    allowed: allowed,
    remaining: Number.isFinite(remaining) ? Math.max(0, Math.round(remaining)) : (allowed ? max : 0),
    retryAfterSeconds: Number.isFinite(retryAfter) ? Math.max(0, Math.round(retryAfter)) : (allowed ? 0 : Math.ceil(windowMs / 1000)),
    limit: max,
    windowMs: windowMs
  };
}

/**
 * @param {object} options
 * @param {object} options.db          Supabase service-role client (needs .rpc).
 * @param {number} options.windowMs    Window length.
 * @param {number} options.max         Hits allowed per window.
 * @param {string} [options.rpcName]   Defaults to operator_rate_hit.
 * @param {object} [options.log]       Logger (default console).
 */
export function createSharedLimiter(options) {
  const config = options || {};
  const db = config.db;
  const windowMs = Number(config.windowMs) || 60 * 1000;
  const max = Number(config.max) || 60;
  const rpcName = config.rpcName || 'operator_rate_hit';
  const log = config.log || console;
  // Per-instance bucket used only while the shared counter is unreachable.
  const fallback = createLimiter({ windowMs: windowMs, max: max });
  let degraded = false;

  return {
    hit: async function (key, cost, now) {
      const at = Number.isFinite(now) ? now : Date.now();
      const weight = Number.isFinite(cost) && cost > 0 ? cost : 1;
      if (!db || typeof db.rpc !== 'function') {
        degraded = true;
        return Object.assign(fallback.hit(key, weight, at), { degraded: true });
      }
      let row;
      try {
        const { data, error } = await db.rpc(rpcName, {
          p_key: String(key || 'unknown'),
          p_window_seconds: Math.max(1, Math.round(windowMs / 1000)),
          p_limit: max,
          p_cost: weight
        });
        if (error) throw new Error(error.message || 'rate rpc failed');
        row = data;
      } catch (error) {
        degraded = true;
        log.error('KORUAL operator shared limiter unavailable:', error && error.message ? error.message : 'unknown');
        return Object.assign(fallback.hit(key, weight, at), { degraded: true });
      }
      degraded = false;
      return toResult(row, max, windowMs);
    },
    reset: function () { fallback.reset(); },
    degraded: function () { return degraded; }
  };
}

/**
 * Builds the five limiters the operator router uses.
 * `mode` is 'postgres' for a shared counter, anything else for process-local.
 */
export function createOperatorLimiters(options) {
  const config = options || {};
  const limits = Object.assign({}, OPERATOR_LIMITS, config.limits || {});
  const shared = String(config.mode || '') === 'postgres';
  const build = shared
    ? function (spec) { return createSharedLimiter({ db: config.db, windowMs: spec.windowMs, max: spec.max, log: config.log }); }
    : function (spec) { return createLimiter(spec); };
  return {
    mode: shared ? 'postgres' : 'memory',
    ip: build(limits.ip),
    operator: build(limits.operator),
    session: build(limits.session),
    account: build(limits.account),
    sync: build(limits.sync)
  };
}

export const OPERATOR_LIMITS = Object.freeze({
  session: { windowMs: 15 * 60 * 1000, max: 10 },
  account: { windowMs: 15 * 60 * 1000, max: 5 },
  operator: { windowMs: 60 * 1000, max: 60 },
  ip: { windowMs: 60 * 1000, max: 300 },
  sync: { windowMs: 60 * 1000, max: 6 }
});
