/* POST /api/b2b-quote — B2B 타월 견적 요청.
 *
 * Flagged off by default (`KORUAL_B2B_QUOTE_ENABLED`), the same way the operator
 * BFF is. The reason is not caution for its own sake: this endpoint collects a
 * company, a name and a phone number, and the privacy text and retention period
 * for those have to be published before a form may collect them. Until that is
 * done the endpoint says 503 and no PII is written.
 *
 * When it is on, it behaves like the rest of the platform: server-side price
 * authority (catalog.mjs), a per-IP rate limit shared across instances
 * (platform/lib/api-rate-limit.mjs), fail-closed storage, and a response that
 * never echoes the contact details back. Failure bodies follow
 * platform/lib/api-contract.mjs — the same shape /api/quote uses.
 */

import {
  apiError,
  clientIp,
  contentTypeProblem,
  fail,
  readJsonBody,
  validationFailure
} from '../lib/api-contract.mjs';
import { createApiRateLimiter } from '../lib/api-rate-limit.mjs';
import { validateB2BQuote, buildB2BQuote, publicB2BQuote, requestCode } from '../lib/b2b-quote.mjs';
import { createSupabaseQuoteStore } from '../lib/quote-store.mjs';

const DEFAULT_LIMIT = 5;
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;

/** Which form field each validation rule is about — the 422 body names it. */
const FIELD_OF = Object.freeze({
  INVALID_COMPANY: 'company',
  INVALID_CONTACT_NAME: 'contact_name',
  INVALID_PHONE: 'phone',
  INVALID_REGION: 'region',
  INVALID_QUANTITY: 'quantity',
  QUANTITY_NOT_PRICED: 'quantity',
  QUANTITY_NOT_B2B: 'quantity',
  INVALID_DESIRED_DATE: 'desired_date',
  DESIRED_DATE_IN_PAST: 'desired_date',
  CONSENT_REQUIRED: 'consent'
});

/**
 * @param {object} [options] { env, store, now, limit, windowMs, random, limiter, rateLimitMode, fetchImpl, log }
 */
export function createB2BQuoteHandler(options) {
  const input = options || {};
  const env = input.env || process.env;
  const store = input.store || createSupabaseQuoteStore({ env: env });
  const clock = typeof input.now === 'function' ? input.now : function () { return new Date(); };
  const limit = Number.isSafeInteger(input.limit) ? input.limit : DEFAULT_LIMIT;
  const windowMs = Number.isSafeInteger(input.windowMs) ? input.windowMs : DEFAULT_WINDOW_MS;
  const random = input.random;
  const limiter = input.limiter || createApiRateLimiter({
    env: env,
    surface: 'b2b',
    mode: input.rateLimitMode,
    max: limit,
    windowMs: windowMs,
    fetchImpl: input.rateFetchImpl,
    log: input.log,
    now: function () { return clock().getTime(); }
  });

  async function handle(req, res) {
    res.setHeader?.('Cache-Control', 'no-store');

    if (!String(env.KORUAL_B2B_QUOTE_ENABLED || '').toLowerCase().startsWith('true')) {
      return fail(res, 503, apiError('FEATURE_DISABLED'));
    }
    if (req.method !== 'POST') {
      return fail(res, 405, apiError('METHOD_NOT_ALLOWED'), { Allow: 'POST' });
    }
    if (!store.configured) {
      return fail(res, 503, apiError('QUOTE_STORE_NOT_CONFIGURED'));
    }

    const mediaType = contentTypeProblem(req);
    if (mediaType) return fail(res, 415, apiError(mediaType));

    const verdict = await limiter.hit('b2b:' + clientIp(req), 1);
    if (!verdict.allowed) {
      return fail(res, 429, apiError('RATE_LIMITED', { retry_after: verdict.retryAfterSeconds }), {
        'Retry-After': verdict.retryAfterSeconds,
      });
    }

    const body = readJsonBody(req);
    if (body.code) return fail(res, body.code === 'BODY_TOO_LARGE' ? 413 : 400, apiError(body.code));

    const now = clock();
    const validated = validateB2BQuote(body.value, { now: now });
    if (validated.error) {
      const extra = validated.accepted ? { accepted: validated.accepted } : undefined;
      const field = FIELD_OF[validated.error] || 'request';
      return fail(res, 422, validationFailure(validated.error, [{ field: field, code: validated.error }], extra));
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
    if (!stored.ok) return fail(res, 503, apiError(stored.code || 'QUOTE_STORE_UNAVAILABLE'));

    return res.status(201).json(publicB2BQuote(built.quote));
  }

  return { handle: handle, store: store, limiter: limiter };
}

let defaultHandler = null;

/** Built on first request: one limiter per instance, built with the live env. */
export default function handler(req, res) {
  if (!defaultHandler) defaultHandler = createB2BQuoteHandler();
  return defaultHandler.handle(req, res);
}
