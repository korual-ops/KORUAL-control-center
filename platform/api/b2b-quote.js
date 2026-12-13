/* POST /api/b2b-quote — B2B 타월 견적 요청.
 *
 * Flagged off by default (`KORUAL_B2B_QUOTE_ENABLED`), the same way the operator
 * BFF is. The reason is not caution for its own sake: this endpoint collects a
 * company, a name and a phone number, and the privacy text and retention period
 * for those have to be published before a form may collect them. Until that is
 * done the endpoint says 503 and no PII is written.
 *
 * When it is on, it behaves like the rest of the platform: server-side price
 * authority (catalog.mjs), a per-IP rate limit, fail-closed storage, and a
 * response that never echoes the contact details back.
 */

import { validateB2BQuote, buildB2BQuote, publicB2BQuote, requestCode } from '../lib/b2b-quote.mjs';
import { createSupabaseQuoteStore } from '../lib/quote-store.mjs';

const DEFAULT_LIMIT = 5;
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;

function clientIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length) return forwarded.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function readBody(req) {
  const body = req.body;
  if (typeof body === 'string') {
    if (body.length > 8 * 1024) return { error: 'BODY_TOO_LARGE' };
    try {
      return { value: JSON.parse(body || '{}') };
    } catch (error) {
      return { error: 'INVALID_JSON' };
    }
  }
  if (body === undefined || body === null) return { value: {} };
  if (typeof body !== 'object' || Array.isArray(body)) return { error: 'INVALID_BODY' };
  try {
    if (JSON.stringify(body).length > 8 * 1024) return { error: 'BODY_TOO_LARGE' };
  } catch (error) {
    return { error: 'INVALID_BODY' };
  }
  return { value: body };
}

/**
 * @param {object} [options] { env, store, now, limit, windowMs, random }
 */
export function createB2BQuoteHandler(options) {
  const input = options || {};
  const env = input.env || process.env;
  const store = input.store || createSupabaseQuoteStore({ env: env });
  const clock = typeof input.now === 'function' ? input.now : function () { return new Date(); };
  const limit = Number.isSafeInteger(input.limit) ? input.limit : DEFAULT_LIMIT;
  const windowMs = Number.isSafeInteger(input.windowMs) ? input.windowMs : DEFAULT_WINDOW_MS;
  const buckets = new Map();
  const random = input.random;

  function rateLimited(ip) {
    const now = clock().getTime();
    if (buckets.size >= 1024) {
      for (const [key, value] of buckets) if (now - value.started >= windowMs) buckets.delete(key);
    }
    const bucket = buckets.get(ip);
    if (!bucket || now - bucket.started >= windowMs) {
      buckets.set(ip, { started: now, count: 1 });
      return false;
    }
    bucket.count += 1;
    return bucket.count > limit;
  }

  async function handle(req, res) {
    res.setHeader?.('Cache-Control', 'no-store');

    const enabled = String(env.KORUAL_B2B_QUOTE_ENABLED || '').trim().toLowerCase() === 'true';
    if (req.method === 'GET' && req.query?.availability === '1') {
      return res.status(200).json({ accepting: enabled && Boolean(store.configured) });
    }
    if (!enabled) {
      return res.status(503).json({ ok: false, error: 'FEATURE_DISABLED' });
    }
    if (req.method !== 'POST') {
      return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
    }
    if (!store.configured) {
      return res.status(503).json({ ok: false, error: 'QUOTE_STORE_NOT_CONFIGURED' });
    }
    if (rateLimited(clientIp(req))) {
      return res.status(429).json({ ok: false, error: 'RATE_LIMITED' });
    }

    const body = readBody(req);
    if (body.error) return res.status(400).json({ ok: false, error: body.error });

    const now = clock();
    const validated = validateB2BQuote(body.value, { now: now });
    if (validated.error) {
      const payload = { ok: false, error: validated.error };
      if (validated.accepted) payload.accepted = validated.accepted;
      return res.status(400).json(payload);
    }

    // A collision is astronomically unlikely but a duplicate code would merge two
    // hotels' requests; retry once with a fresh suffix.
    let built = buildB2BQuote(validated.value, { now: now, random: random });
    let stored = await store.insert(built.record);
    if (!stored.ok && stored.code === 'QUOTE_CODE_CONFLICT') {
      built = buildB2BQuote(validated.value, { now: now, code: requestCode(now), random: random });
      stored = await store.insert(built.record);
    }

    // Never hand out a quote that was not recorded: the operator could not honour it.
    if (!stored.ok) return res.status(503).json({ ok: false, error: stored.code });

    return res.status(201).json(publicB2BQuote(built.quote));
  }

  return { handle: handle, store: store };
}

let instance;
export default function handler(req, res) {
  if (!instance) instance = createB2BQuoteHandler();
  return instance.handle(req, res);
}
