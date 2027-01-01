/* WeCom smart-robot callback inbox (wecom_inbox) — PostgREST only.
 *
 * The callback must answer WeCom quickly, so it only verifies the encrypted
 * payload, stores a message row and returns. The existing 5-minute worker
 * answers through the one-hour response_url that WeCom attaches to each
 * message. msgid is the primary key so a retry cannot create a second row.
 */
const TABLE = 'wecom_inbox';
const DEFAULT_TIMEOUT_MS = 5000;

export const INBOX_TABLE = TABLE;

export function createWeComInboxStore(options) {
  const input = options || {};
  const env = input.env || process.env;
  const fetchImpl = input.fetchImpl || fetch;
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_TIMEOUT_MS;

  const rawUrl = String(env.SUPABASE_URL || '').trim();
  const key = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY || '').trim();

  let endpoint = null;
  if (rawUrl && key) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'https:') endpoint = new URL('/rest/v1/' + TABLE, parsed).toString();
    } catch (error) {
      endpoint = null;
    }
  }

  return {
    configured: Boolean(endpoint && key),
    endpoint,

    async insert(record) {
      if (!endpoint || !key) return { ok: false, code: 'INBOX_NOT_CONFIGURED' };
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(timeoutMs)
        : undefined;
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: key,
            Authorization: 'Bearer ' + key,
            Prefer: 'return=representation,resolution=ignore-duplicates'
          },
          body: JSON.stringify(record),
          redirect: 'error',
          signal
        });
      } catch (error) {
        const name = String(error?.name || '');
        if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, code: 'INBOX_TIMEOUT' };
        return { ok: false, code: 'INBOX_UNAVAILABLE' };
      }
      if (!response.ok) return { ok: false, code: 'INBOX_UNAVAILABLE', status: response.status };
      let rows = null;
      try {
        rows = await response.json();
      } catch (error) {
        rows = null;
      }
      return { ok: true, inserted: Array.isArray(rows) && rows.length > 0 };
    }
  };
}
