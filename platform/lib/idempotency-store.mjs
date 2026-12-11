/* Idempotency-Key stores.
 *
 * Same three calls for both backends:
 *   claim(scope, key, fingerprint, ttlSeconds) → { record, claimed }
 *   complete(scope, key, status, body, ttlSeconds) → record | null
 *   release(scope, key) → void   (the first call failed; the key may be reused)
 *
 * The Supabase store uses public.request_idempotency through three functions
 * (20261211_request_idempotency_v1.sql) so the claim is one atomic statement:
 * a plain insert-then-select races two instances into both believing they own
 * the key. If the migration is not applied yet, the store falls back to the
 * process-local map once and keeps serving, so deploying this code before the
 * migration does not break the endpoint.
 */

export function createMemoryIdempotencyStore(options) {
  const config = options || {};
  const clock = config.now || function () { return Date.now(); };
  const records = new Map();

  function keyOf(scope, key) { return String(scope) + '\u0000' + String(key); }

  return {
    kind: 'memory',
    async claim(scope, key, fingerprint, ttlSeconds) {
      const name = keyOf(scope, key);
      const now = clock();
      const existing = records.get(name);
      if (existing && new Date(existing.expires_at).getTime() <= now) records.delete(name);
      const current = records.get(name);
      if (current) return { claimed: false, record: current };
      const record = {
        scope: scope,
        key: key,
        fingerprint: fingerprint,
        state: 'in_progress',
        status_code: null,
        response_body: null,
        created_at: new Date(now).toISOString(),
        completed_at: null,
        expires_at: new Date(now + (ttlSeconds || 86_400) * 1000).toISOString()
      };
      records.set(name, record);
      return { claimed: true, record: record };
    },
    async complete(scope, key, status, body, ttlSeconds) {
      const name = keyOf(scope, key);
      const record = records.get(name);
      if (!record) return null;
      const now = clock();
      Object.assign(record, {
        state: 'completed',
        status_code: status,
        response_body: body === undefined ? null : body,
        completed_at: new Date(now).toISOString(),
        expires_at: new Date(now + (ttlSeconds || 86_400) * 1000).toISOString()
      });
      return record;
    },
    async release(scope, key) {
      const name = keyOf(scope, key);
      const record = records.get(name);
      // Mirrors request_idempotency_release(): a completed answer stays.
      if (record && record.state !== 'completed') records.delete(name);
    },
    size() { return records.size; }
  };
}

export function isUniqueViolation(error) {
  if (!error) return false;
  const code = String(error.code || '');
  if (code === '23505' || code === '409') return true;
  return /duplicate key|already exists/i.test(String(error.message || ''));
}

function isMissingFunction(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const message = String(error.message || '');
  return code === 'PGRST202' || /could not find the function|does not exist/i.test(message);
}

/**
 * @param {object} options
 * @param {object} options.db            Supabase service-role client.
 * @param {object} [options.log]         Logger (default console).
 * @param {object} [options.fallback]    Store used while the RPCs are missing.
 */
export function createSupabaseIdempotencyStore(options) {
  const config = options || {};
  const db = config.db;
  const log = config.log || console;
  const fallback = config.fallback || createMemoryIdempotencyStore(options);
  let useFallback = !db || typeof db.rpc !== 'function';

  function note(error) {
    if (!isMissingFunction(error)) return false;
    if (!useFallback) {
      log.error('KORUAL idempotency: request_idempotency RPC missing, using the in-process store until the migration lands');
    }
    useFallback = true;
    return true;
  }

  return {
    kind: 'supabase',
    async claim(scope, key, fingerprint, ttlSeconds) {
      if (useFallback) return fallback.claim(scope, key, fingerprint, ttlSeconds);
      const { data, error } = await db.rpc('request_idempotency_claim', {
        p_scope: scope,
        p_key: key,
        p_fingerprint: fingerprint,
        p_ttl_seconds: ttlSeconds || 86_400
      });
      if (error) {
        if (note(error)) return fallback.claim(scope, key, fingerprint, ttlSeconds);
        throw error;
      }
      const payload = data && typeof data === 'object' ? data : {};
      return { claimed: payload.claimed === true, record: payload.record || null };
    },
    async complete(scope, key, status, body, ttlSeconds) {
      if (useFallback) return fallback.complete(scope, key, status, body, ttlSeconds);
      const { data, error } = await db.rpc('request_idempotency_complete', {
        p_scope: scope,
        p_key: key,
        p_status: status,
        p_body: body === undefined ? null : body,
        p_ttl_seconds: ttlSeconds || 86_400
      });
      if (error) {
        if (note(error)) return fallback.complete(scope, key, status, body, ttlSeconds);
        throw error;
      }
      return data || null;
    },
    async release(scope, key) {
      if (useFallback) return fallback.release(scope, key);
      const { error } = await db.rpc('request_idempotency_release', { p_scope: scope, p_key: key });
      if (error) {
        if (note(error)) return fallback.release(scope, key);
        throw error;
      }
      return undefined;
    },
    usingFallback() { return useFallback; }
  };
}
