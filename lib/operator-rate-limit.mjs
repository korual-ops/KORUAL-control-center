/* KORUAL operator rate limiting.
 * Process-local fixed windows. Correct for a single long-lived process
 * (Railway/VM). On a serverless platform each instance keeps its own bucket,
 * so this is a first line of defence only: move to a shared counter table
 * (public.operator_rate_windows) before relying on it for quota or abuse
 * protection. The table is created by the #28 migration but is not used here.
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

export const OPERATOR_LIMITS = Object.freeze({
  session: { windowMs: 15 * 60 * 1000, max: 10 },
  account: { windowMs: 15 * 60 * 1000, max: 5 },
  operator: { windowMs: 60 * 1000, max: 60 },
  ip: { windowMs: 60 * 1000, max: 300 },
  sync: { windowMs: 60 * 1000, max: 6 }
});
