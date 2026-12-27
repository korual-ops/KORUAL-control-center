/* POST /api/restock-waitlist — 품절 SKU 재입고 알림 신청(대기 명단).
 *
 * Flagged off by default (`KORUAL_RESTOCK_WAITLIST_ENABLED`), the same way the
 * B2B quote endpoint and the operator BFF are: this endpoint collects a contact
 * (email or mobile number), and the privacy text and retention period for those
 * have to be published before the form may collect them. Until the flag is on
 * the endpoint says 503 and no PII is written.
 *
 * When it is on, it behaves like the rest of the platform: allowed-SKU check
 * against the catalogue (catalog.mjs), contact normalization (email lowercase,
 * phone digits only), required consent, a per-IP rate limit shared across
 * instances (platform/lib/api-rate-limit.mjs), fail-closed storage, and a
 * response that never echoes the contact back. A duplicate signup (the partial
 * unique index answered 409) gets the same success answer as a new one, so the
 * endpoint cannot be used to find out who signed up. Failure bodies follow
 * platform/lib/api-contract.mjs — the same shape /api/b2b-quote uses.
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
import {
  validateRestockWaitlist,
  buildRestockWaitlist,
  createRestockWaitlistStore
} from '../lib/restock-waitlist.mjs';

const DEFAULT_LIMIT = 5;
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;

/** Which form field each validation rule is about — the 422 body names it. */
const FIELD_OF = Object.freeze({
  INVALID_SKU: 'sku',
  INVALID_CONTACT: 'contact',
  INVALID_CONTACT_TYPE: 'contact_type',
  INVALID_EMAIL: 'email',
  INVALID_PHONE: 'phone',
  CONSENT_REQUIRED: 'consent'
});

/**
 * @param {object} [options] { env, store, now, limit, windowMs, limiter, rateLimitMode, rateFetchImpl, log }
 */
export function createRestockWaitlistHandler(options) {
  const input = options || {};
  const env = input.env || process.env;
  const store = input.store || createRestockWaitlistStore({ env: env });
  const clock = typeof input.now === 'function' ? input.now : function () { return new Date(); };
  const limit = Number.isSafeInteger(input.limit) ? input.limit : DEFAULT_LIMIT;
  const windowMs = Number.isSafeInteger(input.windowMs) ? input.windowMs : DEFAULT_WINDOW_MS;
  const limiter = input.limiter || createApiRateLimiter({
    env: env,
    surface: 'restock',
    mode: input.rateLimitMode,
    max: limit,
    windowMs: windowMs,
    fetchImpl: input.rateFetchImpl,
    log: input.log,
    now: function () { return clock().getTime(); }
  });

  async function handle(req, res) {
    res.setHeader?.('Cache-Control', 'no-store');

    if (String(env.KORUAL_RESTOCK_WAITLIST_ENABLED || '') !== 'true') {
      return fail(res, 503, apiError('FEATURE_DISABLED'));
    }
    if (req.method !== 'POST') {
      return fail(res, 405, apiError('METHOD_NOT_ALLOWED'), { Allow: 'POST' });
    }
    if (!store.configured) {
      return fail(res, 503, apiError('WAITLIST_STORE_NOT_CONFIGURED'));
    }

    const mediaType = contentTypeProblem(req);
    if (mediaType) return fail(res, 415, apiError(mediaType));

    const verdict = await limiter.hit('restock:' + clientIp(req), 1);
    if (!verdict.allowed) {
      return fail(res, 429, apiError('RATE_LIMITED', { retry_after: verdict.retryAfterSeconds }), {
        'Retry-After': verdict.retryAfterSeconds,
      });
    }

    const body = readJsonBody(req);
    if (body.code) return fail(res, body.code === 'BODY_TOO_LARGE' ? 413 : 400, apiError(body.code));

    const now = clock();
    const validated = validateRestockWaitlist(body.value);
    if (validated.error) {
      const extra = validated.accepted ? { accepted: validated.accepted } : undefined;
      const field = FIELD_OF[validated.error] || 'request';
      return fail(res, 422, validationFailure(validated.error, [{ field: field, code: validated.error }], extra));
    }

    const built = buildRestockWaitlist(validated.value, { now: now });
    const stored = await store.insert(built.record);

    // Never claim a signup that was not recorded: the operator could not notify them.
    if (!stored.ok) return fail(res, 503, apiError(stored.code || 'WAITLIST_STORE_UNAVAILABLE'));

    // stored.duplicate === true means the same (sku, contact) is already waiting.
    // The answer is deliberately identical — no hint that the contact is known.
    return res.status(201).json(built.answer);
  }

  return { handle: handle, store: store, limiter: limiter };
}

let defaultHandler = null;

/** Built on first request: one limiter per instance, built with the live env. */
export default function handler(req, res) {
  if (!defaultHandler) defaultHandler = createRestockWaitlistHandler();
  return defaultHandler.handle(req, res);
}
