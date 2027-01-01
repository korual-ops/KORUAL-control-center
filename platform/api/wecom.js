/* /api/wecom — WeCom smart-robot callback (URL callback mode).
 *
 * GET  : URL verification (msg_signature + encrypted echostr) -> plaintext.
 * POST : decrypt {encrypt}, keep the owner's text message in wecom_inbox.
 *
 * The reply is sent later by work/wecom_inbox.py through the response_url
 * attached to the message. The callback itself does not call response_url,
 * because WeCom allows one use per message and the router may take minutes.
 */
import { createWeComInboxStore } from '../lib/wecom-inbox.mjs';
import { decodeAesKey, verifySignature, decryptWeCom } from '../lib/wecom-crypto.mjs';

const MAX_TEXT = 4000;
const MAX_BODY = 64 * 1024;

function readParams(req) {
  const rawUrl = String(req?.url || '');
  let search = null;
  try {
    search = new URL(rawUrl, 'https://local.test').searchParams;
  } catch (error) {
    search = null;
  }
  const q = req?.query && typeof req.query === 'object' ? req.query : {};
  const pick = (key) => {
    if (q[key] !== undefined && q[key] !== null) return String(q[key]);
    return search ? String(search.get(key) || '') : '';
  };
  return {
    msgSignature: pick('msg_signature'),
    timestamp: pick('timestamp'),
    nonce: pick('nonce'),
    echostr: pick('echostr')
  };
}

function readBody(req) {
  let body;
  try {
    body = req?.body;
  } catch (error) {
    return { error: 'INVALID_JSON' };
  }
  if (typeof body === 'string') {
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

function extractText(message) {
  if (message.msgtype === 'text') return String(message.text?.content || '');
  if (message.msgtype === 'mixed') {
    const items = Array.isArray(message.mixed?.msg_item) ? message.mixed.msg_item : [];
    return items
      .filter((item) => item && item.msgtype === 'text')
      .map((item) => String(item.text?.content || ''))
      .join('\n');
  }
  if (message.msgtype === 'voice') return String(message.voice?.content || '');
  return '';
}

function allowedUserIds(env) {
  const raw = String((env || {}).WECOM_ALLOWED_USERID || '');
  return new Set(raw.split(',').map((part) => part.trim()).filter(Boolean));
}

/**
 * @param {object} [options] { env, store, now }
 */
export function createWeComWebhookHandler(options) {
  const input = options || {};
  const env = input.env || process.env;
  const store = input.store || createWeComInboxStore({ env });
  const clock = typeof input.now === 'function' ? input.now : () => new Date();

  function cryptoConfig() {
    const token = String(env.WECOM_CALLBACK_TOKEN || '');
    const aesKey = decodeAesKey(String(env.WECOM_ENCODING_AES_KEY || ''));
    return { token, aesKey };
  }

  async function handle(req, res) {
    res.setHeader?.('Cache-Control', 'no-store');
    const { token, aesKey } = cryptoConfig();
    if (!token || !aesKey) return res.status(503).json({ ok: false, error: 'NOT_CONFIGURED' });

    const params = readParams(req);
    if (req.method === 'GET') {
      if (!params.msgSignature || !params.timestamp || !params.nonce || !params.echostr) {
        return res.status(400).json({ ok: false, error: 'MISSING_PARAMS' });
      }
      if (!verifySignature({
        token,
        msgSignature: params.msgSignature,
        timestamp: params.timestamp,
        nonce: params.nonce,
        encrypt: params.echostr
      })) {
        return res.status(401).json({ ok: false, error: 'BAD_SIGNATURE' });
      }
      try {
        const plain = decryptWeCom({ encrypt: params.echostr, aesKey, receiveId: '' });
        res.setHeader?.('Content-Type', 'text/plain; charset=utf-8');
        return res.status(200).send(plain);
      } catch (error) {
        return res.status(400).json({ ok: false, error: 'BAD_ENCRYPT' });
      }
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
    }

    const parsed = readBody(req);
    if (parsed.error) return res.status(400).json({ ok: false, error: parsed.error });
    const encrypt = typeof parsed.value?.encrypt === 'string' ? parsed.value.encrypt : '';
    if (!encrypt) return res.status(400).json({ ok: false, error: 'MISSING_ENCRYPT' });
    if (!params.msgSignature || !params.timestamp || !params.nonce) {
      return res.status(400).json({ ok: false, error: 'MISSING_PARAMS' });
    }
    if (!verifySignature({
      token,
      msgSignature: params.msgSignature,
      timestamp: params.timestamp,
      nonce: params.nonce,
      encrypt
    })) {
      return res.status(401).json({ ok: false, error: 'BAD_SIGNATURE' });
    }

    let plain;
    try {
      plain = decryptWeCom({ encrypt, aesKey, receiveId: '' });
    } catch (error) {
      return res.status(400).json({ ok: false, error: 'BAD_ENCRYPT' });
    }
    let message;
    try {
      message = JSON.parse(plain);
    } catch (error) {
      return res.status(400).json({ ok: false, error: 'INVALID_MESSAGE' });
    }
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return res.status(400).json({ ok: false, error: 'INVALID_MESSAGE' });
    }
    if (message.msgtype === 'event') return res.status(200).send('');

    const userid = String(message.from?.userid || '');
    const allowed = allowedUserIds(env);
    if (!allowed.size) return res.status(503).json({ ok: false, error: 'USER_NOT_CONFIGURED' });
    if (!userid || !allowed.has(userid)) return res.status(200).send('');

    const text = extractText(message).trim().slice(0, MAX_TEXT);
    const msgid = String(message.msgid || '');
    const responseUrl = String(message.response_url || '');
    if (!text || !msgid || !responseUrl) return res.status(200).send('');

    const record = {
      msgid,
      userid,
      chattype: String(message.chattype || ''),
      chatid: message.chatid ? String(message.chatid) : null,
      text,
      response_url: responseUrl,
      received_at: clock().toISOString()
    };
    const stored = await store.insert(record);
    if (!stored.ok) {
      console.error('wecom webhook: inbox write failed', stored.code, msgid);
      return res.status(503).json({ ok: false, error: stored.code });
    }
    // Empty 200 means "received; no passive reply". The worker answers later.
    return res.status(200).send('');
  }

  return { handle };
}

const defaultHandler = createWeComWebhookHandler();

export default function wecom(req, res) {
  return defaultHandler.handle(req, res);
}
