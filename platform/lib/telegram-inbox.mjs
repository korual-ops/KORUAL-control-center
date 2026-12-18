/* 텔레그램 수신 큐(tg_inbox) — PostgREST만 사용한다.
 *
 * Why a queue instead of answering inside the webhook: the answer needs the
 * router in `work/korual.py` (sheet reads, 마진 계산, Gemini fallback). That
 * router takes seconds and sometimes a minute; Telegram gives up on a webhook
 * call after seconds and retries, so answering in-line would duplicate work and
 * time out. The webhook therefore only writes the update down and returns; the
 * existing worker drains the queue and answers.
 *
 * The same table is what makes polling and webhook modes interchangeable: in
 * polling mode `getUpdates` is the source, in webhook mode `tg_inbox` is, and
 * the worker only cares about "what has not been handled yet".
 *
 * `update_id` is the primary key, so a Telegram retry (same update) cannot
 * create a second row: the insert uses PostgREST's
 * `resolution=ignore-duplicates` and asks for the affected rows back, which
 * tells the caller whether this update was new.
 */

const TABLE = 'tg_inbox';
const DEFAULT_TIMEOUT_MS = 5000;

export const INBOX_TABLE = TABLE;

export function createTelegramInboxStore(options) {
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

    /**
     * 저장: 새 행이면 `inserted: true`, 이미 있던 update면 `inserted: false`.
     * @returns {Promise<{ok:true, inserted:boolean}|{ok:false, code:string}>}
     */
    async insert(record) {
      if (!endpoint || !key) return { ok: false, code: 'INBOX_NOT_CONFIGURED' };
      // Without a ceiling an unresponsive PostgREST held the webhook until the
      // platform killed it: no row, no 503, and Telegram waited for an answer
      // that never came. Fail at 5s so the handler can answer 503 and let the
      // retry land the row (update_id is the primary key).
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
          signal: signal
        });
      } catch (error) {
        const name = String(error?.name || '');
        if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, code: 'INBOX_TIMEOUT' };
        return { ok: false, code: 'INBOX_UNAVAILABLE' };
      }
      if (!response.ok) {
        return { ok: false, code: 'INBOX_UNAVAILABLE', status: response.status };
      }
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
