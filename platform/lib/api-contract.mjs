/* 공개 API의 요청·응답 계약 — 두 엔드포인트가 같은 실수를 같은 모양으로 답한다.
 *
 * Why one module: /api/quote and /api/b2b-quote answered the same mistakes
 * differently. A `text/plain` body reached the action router and came back as
 * `UNSUPPORTED_ACTION`; a body that was not JSON at all came back as a 400 with
 * zero bytes (the runtime's JSON getter threw and nobody caught it); a validation
 * failure said which rule broke but not which field. A client could not write one
 * error handler and a monitor could not count one code.
 *
 * Every failure from these two endpoints now looks the same:
 *
 *   { ok: false, code, error, ...extras }
 *
 * `code` is the machine-readable reason. `error` repeats it for older clients
 * (platform/storefront.js reads `error`); on a validation failure `code` is the
 * umbrella `VALIDATION_FAILED` while `error` keeps the specific rule.
 *
 *   400 INVALID_JSON            the body is not JSON at all
 *   400 INVALID_BODY            the body is JSON but not an object
 *   405 METHOD_NOT_ALLOWED      anything but POST
 *   413 BODY_TOO_LARGE          the body is above MAX_BODY_BYTES
 *   415 UNSUPPORTED_MEDIA_TYPE  a content type we do not parse
 *   422 VALIDATION_FAILED       fields[] names the field and the rule
 *   429 RATE_LIMITED            retry_after seconds, plus a Retry-After header
 *   503 FEATURE_DISABLED        the endpoint is switched off
 *
 * The body is read through `req.body` on purpose: that is what the Vercel Node
 * runtime populates, and it throws on malformed JSON — the throw is caught here
 * instead of escaping as an empty 400.
 */

export const MAX_BODY_BYTES = 8 * 1024;

/**
 * The size of a body in bytes, not in UTF-16 code units. The cap is published in
 * bytes (MAX_BODY_BYTES, and 413 BODY_TOO_LARGE when it is passed), but
 * `String.length` counted characters: an 8 KB cap let a Korean body of ~24 KB
 * through, because one Hangul syllable is three bytes. A caller that measures
 * the same request the same way gets the same answer.
 */
function byteLength(text) {
  const value = String(text);
  if (typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function') {
    return Buffer.byteLength(value, 'utf8');
  }
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value).length;
  return value.length;
}

/** The caller's address. `x-forwarded-for` is set by the platform, never by us. */
export function clientIp(req) {
  const forwarded = req?.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length) return forwarded.split(',')[0].trim();
  const real = req?.headers?.['x-real-ip'];
  if (typeof real === 'string' && real.length) return real.trim();
  return req?.socket?.remoteAddress || 'unknown';
}

/**
 * Null when the body may be parsed as JSON. A request without a content type is
 * allowed: a bare `curl -d` or a form post from a tool often omits it, and the
 * body is JSON-or-nothing anyway.
 */
export function contentTypeProblem(req) {
  const raw = req?.headers?.['content-type'];
  if (raw === undefined || raw === null) return null;
  const type = String(raw).split(';')[0].trim().toLowerCase();
  if (!type) return null;
  if (type === 'application/json' || type.endsWith('+json')) return null;
  return 'UNSUPPORTED_MEDIA_TYPE';
}

/**
 * @returns {{value:object} | {code:'INVALID_JSON'|'INVALID_BODY'|'BODY_TOO_LARGE'}}
 */
export function readJsonBody(req, maxBytes) {
  const cap = Number.isSafeInteger(maxBytes) ? maxBytes : MAX_BODY_BYTES;
  let body;
  try {
    // A getter on the Vercel runtime: malformed JSON throws here.
    body = req?.body;
  } catch (error) {
    return { code: 'INVALID_JSON' };
  }

  if (typeof body === 'string') {
    if (byteLength(body) > cap) return { code: 'BODY_TOO_LARGE' };
    const trimmed = body.trim();
    if (!trimmed) return { value: {} };
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      return { code: 'INVALID_JSON' };
    }
    body = parsed;
  }

  if (body === undefined || body === null) return { value: {} };
  if (typeof body !== 'object' || Array.isArray(body)) return { code: 'INVALID_BODY' };
  try {
    if (byteLength(JSON.stringify(body)) > cap) return { code: 'BODY_TOO_LARGE' };
  } catch (error) {
    return { code: 'INVALID_BODY' };
  }
  return { value: body };
}

/** The failure body. `error` mirrors `code` unless a specific reason is given. */
export function apiError(code, extra) {
  const payload = { ok: false, code: code, error: code };
  return extra ? Object.assign(payload, extra) : payload;
}

/**
 * 422: the request was understood and refused because a field broke a rule.
 * @param {string} reason  the specific rule, e.g. INVALID_PHONE
 * @param {Array<{field:string, code:string}>} fields
 */
export function validationFailure(reason, fields, extra) {
  const payload = {
    ok: false,
    code: 'VALIDATION_FAILED',
    error: reason,
    fields: Array.isArray(fields) && fields.length ? fields : [{ field: 'request', code: reason }],
  };
  return extra ? Object.assign(payload, extra) : payload;
}

/** Write one failure and return the response, so handlers stay flat. */
export function fail(res, status, payload, headers) {
  res.setHeader?.('Cache-Control', 'no-store');
  if (headers) {
    for (const name of Object.keys(headers)) {
      if (headers[name] !== undefined && headers[name] !== null) res.setHeader?.(name, String(headers[name]));
    }
  }
  return res.status(status).json(payload);
}
