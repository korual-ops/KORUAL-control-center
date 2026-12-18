/* POST /api/telegram — 텔레그램 웹훅 (즉답 접수).
 *
 * Why this exists: the only path today is polling. A scheduled action checks
 * `getUpdates` every 5 minutes, so 5 minutes is the fastest possible answer,
 * and the interval cannot be shortened (the scheduler's floor). A webhook is
 * the only way to answer in about a second.
 *
 * What this endpoint does, in order — and nothing else:
 *   1. checks the secret Telegram put in `X-Telegram-Bot-Api-Secret-Token`;
 *   2. keeps only the owner's chat (`TELEGRAM_CHAT_ID`), everything else is
 *      acknowledged with 200 and dropped;
 *   3. writes the update into `tg_inbox` (idempotent by `update_id`);
 *   4. sends one short acknowledgement so 대표 sees a reply inside a second;
 *   5. answers 200 so Telegram does not retry.
 *
 * What it deliberately does NOT do: answer the message. The router lives in
 * `work/korual.py` (sheet reads, 마진 계산, Gemini fallback) and takes seconds;
 * Telegram times out a webhook call long before that. The existing 5-minute
 * worker switches its input from `getUpdates` to `tg_inbox` and answers there —
 * see platform/docs/telegram-webhook.md.
 *
 * Order matters for honesty: the row is written BEFORE the ack is sent, so
 * "받았어요" is only said for a message that is really queued. If the write
 * fails, no ack is sent and the endpoint answers 503 so Telegram retries: the
 * retry can land the row, and because `update_id` is the primary key it cannot
 * create a second one.
 */

import { createTelegramInboxStore } from '../lib/telegram-inbox.mjs';

export const ACK_TEXT = '받았어요 — 확인하고 바로 답할게요';

const ACK_TIMEOUT_MS = 2500;
const MAX_TEXT = 4000;
const MAX_BODY = 32 * 1024;

function secretMatches(provided, expected) {
  const a = Buffer.from(String(provided || ''), 'utf8');
  const b = Buffer.from(String(expected || ''), 'utf8');
  if (!b.length) return false;
  if (a.length !== b.length) {
    // 같은 비용을 치르게 해 길이 차이로 값이 새지 않게 한다.
    Buffer.compare(b, b);
    return false;
  }
  return Buffer.compare(a, b) === 0;
}

function readBody(req) {
  let body;
  try {
    // Vercel runtime's req.body getter throws on malformed JSON.
    body = req?.body;
  } catch (error) {
    return { error: 'INVALID_JSON' };
  }
  if (typeof body === 'string') {
    // MAX_BODY is bytes; measuring characters let a 3× larger Hangul body in.
    if (Buffer.byteLength(body, 'utf8') > MAX_BODY) return { error: 'BODY_TOO_LARGE' };
    try {
      return { value: JSON.parse(body || '{}') };
    } catch (error) {
      return { error: 'INVALID_JSON' };
    }
  }
  if (body === undefined || body === null) return { value: {} };
  if (typeof body !== 'object' || Array.isArray(body)) return { error: 'INVALID_BODY' };
  try {
    if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_BODY) return { error: 'BODY_TOO_LARGE' };
  } catch (error) {
    return { error: 'INVALID_BODY' };
  }
  return { value: body };
}

/**
 * getUpdates에서 보던 것과 같은 두 가지 모양만 다룬다: `message`, `callback_query`.
 * 그 밖(edited_message, 채널 글 등)은 손대지 않고 200으로 흘려보낸다.
 */
function readUpdate(body) {
  if (!body || typeof body !== 'object') return null;
  const updateId = Number(body.update_id);
  if (!Number.isSafeInteger(updateId) || updateId <= 0) return null;

  const message = body.message && typeof body.message === 'object' ? body.message : null;
  if (message) {
    const chatId = Number((message.chat || {}).id);
    const text = typeof message.text === 'string' ? message.text : '';
    const messageId = Number(message.message_id);
    return {
      updateId: updateId,
      kind: 'message',
      chatId: Number.isFinite(chatId) ? chatId : null,
      text: text,
      messageId: Number.isSafeInteger(messageId) ? messageId : null,
      callbackId: null
    };
  }

  const callback = body.callback_query && typeof body.callback_query === 'object' ? body.callback_query : null;
  if (callback) {
    const original = callback.message && typeof callback.message === 'object' ? callback.message : null;
    const chatId = Number(((original || {}).chat || {}).id);
    const messageId = Number((original || {}).message_id);
    return {
      updateId: updateId,
      kind: 'callback',
      chatId: Number.isFinite(chatId) ? chatId : null,
      text: typeof callback.data === 'string' ? callback.data : '',
      messageId: Number.isSafeInteger(messageId) ? messageId : null,
      callbackId: typeof callback.id === 'string' && callback.id ? callback.id : null
    };
  }

  return { updateId: updateId, kind: 'other', chatId: null, text: '', messageId: null, callbackId: null };
}

function allowedChatIds(env) {
  const set = new Set();
  for (const key of ['TELEGRAM_ALLOWED_CHAT_IDS', 'TELEGRAM_SCHEDULE_CHAT_ID']) {
    const raw = String((env || {})[key] || '');
    for (const part of raw.split(',')) {
      const id = part.trim();
      if (id) set.add(id);
    }
  }
  return set;
}

/**
 * @param {object} [options] { env, store, fetchImpl, now, ackText }
 */
export function createTelegramWebhookHandler(options) {
  const input = options || {};
  const env = input.env || process.env;
  const store = input.store || createTelegramInboxStore({ env: env });
  const fetchImpl = input.fetchImpl || fetch;
  const clock = typeof input.now === 'function' ? input.now : function () { return new Date(); };
  const ackText = input.ackText || ACK_TEXT;

  function ackPayload(chatId, messageId) {
    const payload = { chat_id: chatId, text: ackText, parse_mode: 'HTML' };
    if (Number.isSafeInteger(messageId) && messageId > 0) {
      // 대표가 보낸 그 메시지에 붙여, 어느 문장에 대한 접수인지 보이게 한다.
      payload.reply_to_message_id = messageId;
      payload.allow_sending_without_reply = true;
    }
    return payload;
  }

  async function sendAck(chatId, messageId) {
    const token = String(env.TELEGRAM_BOT_TOKEN || '').trim();
    if (!token) return { ok: false, code: 'BOT_TOKEN_MISSING' };

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(function () { controller.abort(); }, ACK_TIMEOUT_MS) : null;
    try {
      const response = await fetchImpl('https://api.telegram.org/bot' + token + '/sendMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ackPayload(chatId, messageId)),
        redirect: 'error',
        signal: controller ? controller.signal : undefined
      });
      if (!response || !response.ok) {
        return { ok: false, code: 'ACK_REJECTED', status: response ? response.status : null };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, code: 'ACK_UNAVAILABLE' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function handle(req, res) {
    res.setHeader?.('Cache-Control', 'no-store');

    if (req.method !== 'POST') {
      return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
    }

    const expected = String(env.TELEGRAM_WEBHOOK_SECRET || '');
    const provided = String((req.headers || {})['x-telegram-bot-api-secret-token'] || '');
    if (!secretMatches(provided, expected)) {
      // 설정이 비어 있어도 통과시키지 않는다(fail closed).
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED' });
    }

    const parsed = readBody(req);
    if (parsed.error) {
      return res.status(400).json({ ok: false, error: parsed.error });
    }

    const update = readUpdate(parsed.value);
    if (!update) {
      return res.status(400).json({ ok: false, error: 'INVALID_UPDATE' });
    }

    if (update.kind === 'other') {
      return res.status(200).json({ ok: true, ignored: 'unsupported_update' });
    }

    const owner = String(env.TELEGRAM_CHAT_ID || '').trim();
    if (!owner) {
      // 받는 사람이 누구인지 모르면 아무것도 저장하지 않는다.
      return res.status(200).json({ ok: false, error: 'CHAT_NOT_CONFIGURED' });
    }
    const allowed = allowedChatIds(env);
    if (update.chatId === null || (String(update.chatId) !== owner && !allowed.has(String(update.chatId)))) {
      return res.status(200).json({ ok: true, ignored: 'foreign_chat' });
    }

    const record = {
      update_id: update.updateId,
      chat_id: update.chatId,
      kind: update.kind,
      text: update.text.slice(0, MAX_TEXT),
      callback_id: update.callbackId,
      received_at: clock().toISOString()
    };

    const stored = await store.insert(record);
    if (!stored.ok) {
      // 저장 실패는 접수 실패다. ack를 보내지 않고 503으로 재시도를 받는다.
      console.error('tg webhook: inbox write failed', stored.code, update.updateId);
      return res.status(503).json({ ok: false, error: stored.code });
    }

    if (!stored.inserted) {
      // 텔레그램이 같은 업데이트를 다시 보낸 경우 — 두 번 ack하지 않는다.
      return res.status(200).json({ ok: true, queued: false, duplicate: true });
    }

    const acked = await sendAck(update.chatId, update.messageId);
    if (!acked.ok) {
      // 행은 이미 큐에 있으니 답은 나간다. ack 실패로 200을 깨지 않는다.
      console.error('tg webhook: ack failed', acked.code, update.updateId);
    }

    return res.status(200).json({ ok: true, queued: true, acked: acked.ok });
  }

  return { handle: handle };
}

const defaultHandler = createTelegramWebhookHandler();

export default function telegram(req, res) {
  return defaultHandler.handle(req, res);
}
