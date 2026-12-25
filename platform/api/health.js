/**
 * /api/health — 배포가 살아 있는지, 그 배포가 실제로 일을 할 수 있는지.
 *
 * It used to answer 200 from "the GAS URL and the internal token are set" alone.
 * On 2026-12-15 the platform answered `{ok:true}` while the Supabase project behind
 * `/api/quote` could have been unreachable and nobody would have known: the
 * deployment probe could not tell "upstream ready" from "database gone".
 *
 * Now the answer carries both:
 *
 *   { ok, service, region, upstream, db: { ok, configured, ms, code? }, degraded? }
 *
 *   region    Vercel Functions region code (VERCEL_REGION), e.g. 'icn1'; null outside Vercel
 *   upstream  'ready' | 'not-configured'   — GAS URL, secret, internal token
 *   db.ok     false + configured:false     — no SUPABASE_URL/SECRET in this env
 *   db.ok     false + code DB_TIMEOUT/DB_UNREACHABLE/DB_<status>
 *
 * Status: 503 when the upstream configuration is missing, or when the database is
 * configured but does not answer. A database that is not configured at all keeps
 * the endpoint at 200 (nothing claims to depend on it there) and is reported as
 * `degraded: true` so a monitor can still see it.
 *
 * The probe is one row from `service_categories` — the smallest readable table
 * that requires the service role. It reveals nothing: the count is not returned.
 * `KORUAL_HEALTH_DB=off` skips it, for an environment where the health endpoint
 * must not touch the database at all.
 *
 * Compatible with the consumers that read only `ok` (the Telegram worker, the
 * monitor in automation/engine.mjs, platform/src/lib/korualApi.js).
 */

const PROBE_PATH = 'service_categories?select=id&limit=1';
const DEFAULT_TIMEOUT_MS = 3000;

function upstreamConfigured(env) {
  return Boolean(env.KORUAL_GAS_URL && env.KORUAL_GAS_SECRET &&
    env.KORUAL_INTERNAL_API_TOKEN &&
    Buffer.byteLength(String(env.KORUAL_INTERNAL_API_TOKEN), 'utf8') >= 32);
}

function supabaseConfig(env) {
  const url = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const key = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY || '').trim();
  if (!url || !key) return null;
  return { url: url.replace(/\/$/, ''), key: key };
}

/**
 * @param {object} [options] { env, fetchImpl, timeoutMs, now, dbProbe }
 *   dbProbe is a function returning {ok, ms, configured?} — tests use it instead
 *   of a socket; nothing in this module reaches the network when it is given.
 */
export function createHealthHandler(options) {
  const input = options || {};
  const env = input.env || process.env;
  const fetchImpl = input.fetchImpl || function () { return globalThis.fetch.apply(null, arguments); };
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_TIMEOUT_MS;
  const clock = typeof input.now === 'function' ? input.now : function () { return Date.now(); };

  async function probeDatabase() {
    if (typeof input.dbProbe === 'function') return input.dbProbe();

    const config = supabaseConfig(env);
    if (!config) return { ok: false, configured: false, ms: 0, code: 'SUPABASE_NOT_CONFIGURED' };
    if (String(env.KORUAL_HEALTH_DB || '').toLowerCase() === 'off') {
      return { ok: false, configured: true, skipped: true, ms: 0, code: 'HEALTH_DB_CHECK_OFF' };
    }

    const started = clock();
    let response;
    try {
      const timeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(timeoutMs)
        : undefined;
      response = await fetchImpl(`${config.url}/rest/v1/${PROBE_PATH}`, {
        method: 'GET',
        headers: { apikey: config.key, Authorization: `Bearer ${config.key}`, Accept: 'application/json' },
        redirect: 'error',
        signal: timeout,
      });
    } catch (error) {
      const name = String(error?.name || '');
      const code = name === 'TimeoutError' || name === 'AbortError' ? 'DB_TIMEOUT' : 'DB_UNREACHABLE';
      return { ok: false, configured: true, ms: Math.max(0, clock() - started), code: code };
    }
    const ms = Math.max(0, clock() - started);
    if (!response || !response.ok) {
      return { ok: false, configured: true, ms: ms, code: 'DB_' + (response ? response.status : 'NO_RESPONSE') };
    }
    return { ok: true, configured: true, ms: ms };
  }

  async function handle(_req, res) {
    const configured = upstreamConfigured(env);
    res.setHeader?.('Cache-Control', 'no-store');

    const db = await probeDatabase();
    const dbBreaksHealth = db.configured === true && db.ok !== true && db.skipped !== true;
    const healthy = configured && !dbBreaksHealth;

    const payload = {
      ok: healthy,
      service: 'korual-platform',
      region: String(env.VERCEL_REGION || '').trim() || null,
      upstream: configured ? 'ready' : 'not-configured',
      db: db,
    };
    if (db.configured === false) payload.degraded = true;

    return res.status(healthy ? 200 : 503).json(payload);
  }

  return { handle: handle };
}

export default function handler(req, res) {
  return createHealthHandler().handle(req, res);
}
