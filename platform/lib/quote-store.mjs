/* 견적 요청 저장소 — PostgREST만 사용한다.
 *
 * The platform's serverless project (`platform/`) has no Supabase SDK in its
 * dependencies, and adding one for a single INSERT would pull the SDK into the
 * Vercel function bundle for no benefit. One POST to PostgREST does the job, and
 * the same store works in the Express host and in tests (fetch is injected).
 *
 * The service-role key never leaves the server: this module is imported only by
 * API handlers.
 */

const TABLE = 'b2b_quote_requests';
const DEFAULT_TIMEOUT_MS = 5000;

export function createSupabaseQuoteStore(options) {
  const input = options || {};
  const env = input.env || process.env;
  const fetchImpl = input.fetchImpl || fetch;
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_TIMEOUT_MS;

  const rawUrl = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const key = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY || '').trim();

  let endpoint = null;
  if (rawUrl && key) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'https:') {
        endpoint = new URL('/rest/v1/' + TABLE, parsed).toString();
      }
    } catch (error) {
      endpoint = null;
    }
  }

  return {
    configured: Boolean(endpoint && key),
    endpoint: endpoint,

    /** @returns {Promise<{ok:true}|{ok:false,code:string}>} */
    async insert(record) {
      if (!endpoint || !key) return { ok: false, code: 'QUOTE_STORE_NOT_CONFIGURED' };
      let response;
      try {
        const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(timeoutMs)
          : undefined;
        response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: key,
            Authorization: 'Bearer ' + key,
            Prefer: 'return=minimal'
          },
          body: JSON.stringify(record),
          redirect: 'error',
          signal: signal
        });
      } catch (error) {
        const name = String(error?.name || '');
        if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, code: 'QUOTE_STORE_TIMEOUT' };
        return { ok: false, code: 'QUOTE_STORE_UNAVAILABLE' };
      }
      if (!response.ok) {
        return { ok: false, code: response.status === 409 ? 'QUOTE_CODE_CONFLICT' : 'QUOTE_STORE_UNAVAILABLE' };
      }
      return { ok: true };
    }
  };
}
