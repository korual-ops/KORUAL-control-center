/* Idempotency-Key middleware (Express and the operator router).
 *
 * Applied after the body is parsed and after the caller is identified, so the
 * scope can name the session. It answers on its own when a key is replayed,
 * reused with a different body, or still in flight, and otherwise lets the
 * handler run once and stores its 2xx JSON answer.
 *
 * Store failures fail closed: a mutation that cannot be deduplicated is the
 * duplicate we were trying to prevent.
 */

import {
  IDEMPOTENCY_HEADER,
  DEFAULT_TTL_SECONDS,
  normalizeKey,
  readKey,
  fingerprintRequest,
  replayDecision,
  isReplayable
} from './idempotency.mjs';

/**
 * @param {object} options
 * @param {string|Function} options.scope   String, or (req) => string.
 * @param {object} options.store            Store from idempotency-store.mjs.
 * @param {boolean} [options.required]      true: a missing key is a 400.
 * @param {string[]} [options.bodyFields]   Body fields accepted as a key.
 * @param {number} [options.ttlSeconds]     Defaults to 24h.
 * @param {Function} [options.now]          Clock, ms.
 */
export function idempotency(options) {
  const config = options || {};
  const store = config.store;
  const required = config.required === true;
  const ttlSeconds = Number(config.ttlSeconds) || DEFAULT_TTL_SECONDS;
  const clock = config.now || function () { return Date.now(); };
  const scopeFor = typeof config.scope === 'function' ? config.scope : function () { return config.scope; };

  return async function idempotencyGuard(req, res, next) {
    const header = req.get ? req.get(IDEMPOTENCY_HEADER) : req.headers[IDEMPOTENCY_HEADER];
    const key = readKey(header, req.body, config.bodyFields);
    if (!key.ok) {
      if (key.code === 'IDEMPOTENCY_KEY_REQUIRED' && !required) return next();
      return res.status(400).json({ ok: false, error: key.code });
    }

    const scope = String(scopeFor(req) || 'default');
    const fingerprint = await fingerprintRequest({ method: req.method, path: req.originalUrl || req.url, body: req.body });
    let claimed;
    try {
      claimed = await store.claim(scope, key.value, fingerprint, ttlSeconds);
    } catch (error) {
      req.idempotencyError = error;
      return res.status(503).json({ ok: false, error: 'IDEMPOTENCY_UNAVAILABLE' });
    }

    // The owner of the key proceeds immediately; everyone else is decided by
    // what the first caller left behind.
    const decision = claimed.claimed
      ? { action: 'proceed' }
      : replayDecision(claimed.record, fingerprint, clock());
    if (decision.action === 'conflict') {
      return res.status(422).json({ ok: false, error: decision.code });
    }
    if (decision.action === 'in_progress') {
      res.set('Retry-After', '1');
      return res.status(409).json({ ok: false, error: decision.code });
    }
    if (decision.action === 'replay') {
      res.set('Idempotency-Control', 'replay');
      res.set('Cache-Control', 'private, no-store');
      return res.status(decision.status).json(decision.body);
    }

    req.idempotencyKey = key.value;
    req.idempotencyScope = scope;
    let settled = false;

    // The recorded answer is written before the response leaves, so a retry that
    // arrives immediately after the first reply cannot see 'in_progress'.
    const finish = async function (status, body) {
      if (settled) return;
      settled = true;
      if (!isReplayable(status)) {
        // The first attempt produced no usable result: let the caller retry with
        // the same key rather than pinning an error for a day.
        try { await store.release(scope, key.value); } catch (error) { /* the key expires on its own */ }
        return;
      }
      try {
        await store.complete(scope, key.value, status, body, ttlSeconds);
      } catch (error) {
        // The mutation already happened; answer it, but do not leave a key stuck
        // in_progress when the store is the thing that failed.
        try { await store.release(scope, key.value); } catch (ignored) { /* ignore */ }
      }
    };

    const originalJson = res.json.bind(res);
    res.json = function (body) {
      return finish(res.statusCode, body).then(function () { return originalJson(body); });
    };

    const originalEnd = res.end.bind(res);

    const jsonFromWire = function (chunk) {
      if (chunk === undefined || chunk === null) return { ok: false };
      let text;
      try {
        text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      } catch (error) {
        return { ok: false };
      }
      const trimmed = text.trim();
      if (!trimmed) return { ok: false };
      try {
        return { ok: true, value: JSON.parse(trimmed) };
      } catch (error) {
        return { ok: false };
      }
    };

    const releaseKey = function () {
      if (settled) return Promise.resolve();
      settled = true;
      try { return Promise.resolve(store.release(scope, key.value)).catch(function () {}); }
      catch (error) { return Promise.resolve(); }
    };

    // Every Express reply ends here — res.json, res.send and a bare res.end alike.
    // Finalising only on res.json left any other reply (res.send, res.end) with
    // the key pinned at in_progress for the whole TTL, so a retry of a request
    // that had already succeeded was answered 409 until the key expired.
    // A replay answers res.status(status).json(body), so only a JSON body is
    // recorded; any other 2xx releases the key instead of pinning it.
    res.end = function (chunk, encoding, callback) {
      if (typeof chunk === 'function') { callback = chunk; chunk = undefined; encoding = undefined; }
      if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
      if (settled) return originalEnd(chunk, encoding, callback);

      const status = res.statusCode;
      const parsed = isReplayable(status) ? jsonFromWire(chunk) : { ok: false };
      const done = parsed.ok ? finish(status, parsed.value) : releaseKey();
      Promise.resolve(done).then(
        function () { originalEnd(chunk, encoding, callback); },
        function () { originalEnd(chunk, encoding, callback); }
      );
      return res;
    };

    res.on('close', function () {
      // The client went away before the handler answered (or the handler never
      // called res.end): free the key so a retry is not stuck in_progress.
      if (!res.writableEnded) finish(499, null);
    });

    return next();
  };
}

export { IDEMPOTENCY_HEADER, normalizeKey };
