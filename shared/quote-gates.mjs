/* KORUAL quote gates (#29).
 * Pure decisions shared by the edge function (issuance and booking) and the
 * tests. No imports beyond quote-trust, no I/O: the caller supplies the row it
 * read from the database, so the same rules can be replayed offline.
 *
 * Nothing here creates a booking. It only answers "may this quote be shown?"
 * and "may this token be turned into a booking, and with which amount?".
 */

import { evaluate, money, present, timestamp } from './quote-trust.mjs';

const ISSUANCE_BLOCKING = Object.freeze([
  'INVALID_AMOUNT', 'TOTAL_AMOUNT_MISMATCH', 'LINE_ITEMS_MISMATCH',
  'INVALID_BASE', 'INVALID_FEES', 'FEE_TOTAL_MISMATCH',
  'INVALID_EXPIRY', 'EXPIRED'
]);

/**
 * Turn a benchmark-generated candidate into an explicit estimate quote.
 * Unknown mandatory fees stay `null` (never 0) and the total is the estimate
 * itself, so comparison keeps it in the "base only" group until a partner
 * itemises its fees.
 *
 * @param {object} candidate quote as produced by the quotes action
 * @param {{issuedAt:number, ttlSeconds:number, currency?:string}} context
 */
export function annotateEstimateQuote(candidate, context) {
  const input = candidate && typeof candidate === 'object' ? candidate : {};
  const ctx = context || {};
  const issuedAt = Number.isFinite(ctx.issuedAt) ? ctx.issuedAt : Date.now();
  const ttl = Number.isFinite(ctx.ttlSeconds) && ctx.ttlSeconds > 0 ? ctx.ttlSeconds : 30 * 60;
  const amount = money(input.amount);
  const currency = String(ctx.currency || 'KRW').toUpperCase();
  const quote = Object.assign({}, input, {
    currency: currency,
    source_type: 'estimate',
    base_amount: amount,
    mandatory_fees: null,
    total_amount: amount,
    fee_breakdown: Array.isArray(input.fee_breakdown) ? input.fee_breakdown : [],
    optional_fees: Array.isArray(input.optional_fees) ? input.optional_fees : [],
    tax_included: null,
    included_scope: Array.isArray(input.included_scope) ? input.included_scope : [],
    excluded_scope: Array.isArray(input.excluded_scope) ? input.excluded_scope : [],
    cancellation_policy: typeof input.cancellation_policy === 'string' ? input.cancellation_policy : null,
    provider_confirmed_at: null,
    valid_until: new Date(issuedAt + ttl * 1000).toISOString(),
    eligibility: buildEligibility(input, ctx)
  });
  const assessed = evaluate(quote, {
    now: issuedAt,
    receivedAt: issuedAt,
    ttlSeconds: ttl,
    desiredDate: ctx.desiredDate || null
  });
  quote.trust_flags = assessed.flags;
  quote.quote_label = assessed.label;
  quote.requestable = assessed.requestable;
  quote.comparison_basis = assessed.fees.known ? 'total' : 'base_only_with_unknown_fees';
  return quote;
}

function buildEligibility(candidate, context) {
  const ctx = context || {};
  const excluded = [];
  if (candidate.verified !== true) excluded.push('UNVERIFIED_PROVIDER');
  if (candidate.demo === true) excluded.push('DEMO_PROVIDER');
  const coverage = ['full', 'partial'].indexOf(ctx.serviceCoverage) !== -1 ? ctx.serviceCoverage : 'unknown';
  return {
    verified: candidate.verified === true,
    active: candidate.active !== false,
    region_match: ctx.regionMatch === undefined ? true : ctx.regionMatch === true,
    service_coverage: coverage,
    desired_date: candidate.availability && candidate.availability.status ? candidate.availability.status : 'not_requested',
    max_quote_age_minutes: Math.round((Number.isFinite(ctx.ttlSeconds) ? ctx.ttlSeconds : 1800) / 60),
    excluded_reasons: excluded
  };
}

/**
 * Should this candidate be shown at all?
 * Only untrustworthy amounts and expiry are dropped; demo quotes stay visible
 * (labelled) because the issue asks for them to be clearly labelled, not hidden.
 */
export function issuanceDecision(quote, context) {
  const assessed = evaluate(quote, context);
  const blocking = assessed.flags.filter(function (flag) { return ISSUANCE_BLOCKING.indexOf(flag) !== -1; });
  return { keep: blocking.length === 0, flags: assessed.flags, blocking: blocking };
}

/**
 * Decide what to do with a verified quote token at booking time.
 *
 * @param {object} input
 * @param {object|null} input.token    verified token payload (null when the signature did not verify)
 * @param {number} input.now           ms
 * @param {object|null} [input.row]     provider_quotes row when the token carries a quote id
 * @param {object|null} [input.provider] resolved provider row {id, provider_key}
 * @param {number|null} [input.claimedTotal] amount the booking request states
 * @returns {{decision:'allow'|'reject', code:string|null, amount:number|null, sourceType:string}}
 */
export function bookingDecision(input) {
  const source = input || {};
  const now = Number.isFinite(source.now) ? source.now : Date.now();
  const reject = function (code) {
    return { decision: 'reject', code: code, amount: null, sourceType: source.token ? String(source.token.source_type || '') : '' };
  };

  const token = source.token && typeof source.token === 'object' ? source.token : null;
  if (!token) return reject('QUOTE_TOKEN_INVALID');

  const expiresAt = timestamp(token.exp);
  if (expiresAt === null || expiresAt <= now) return reject('QUOTE_TOKEN_EXPIRED');

  const sourceType = String(token.source_type || 'estimate').toLowerCase();
  if (sourceType === 'sample' || token.demo === true) return reject('DEMO_BOOKING_DISABLED');
  if (sourceType !== 'estimate' && sourceType !== 'provider_confirmed') return reject('QUOTE_SOURCE_UNKNOWN');

  const tokenTotal = money(present(token.total) ? token.total : token.amount);
  const claimed = money(source.claimedTotal);
  if (tokenTotal === null) return reject('QUOTE_TOTAL_INVALID');
  if (claimed !== null && claimed !== tokenTotal) return reject('QUOTE_TOTAL_MISMATCH');

  if (source.row) {
    const row = source.row;    const rowStatus = String(row.status || '').toLowerCase();
    if (rowStatus && rowStatus !== 'submitted') return reject('QUOTE_STATE_INVALID');
    const rowExpiry = timestamp(row.quote_expires_at);
    if (rowExpiry === null) return reject('QUOTE_STATE_INVALID');
    if (rowExpiry <= now) return reject('QUOTE_EXPIRED');
    const rowTotal = money(row.total_amount);
    if (rowTotal !== null && rowTotal !== tokenTotal) return reject('QUOTE_TOTAL_MISMATCH');
    if (source.provider) {
      const sameId = row.provider_id && source.provider.id && String(row.provider_id) === String(source.provider.id);
      const sameKey = row.provider_key && source.provider.provider_key && String(row.provider_key) === String(source.provider.provider_key);
      if (!sameId && !sameKey) return reject('QUOTE_PROVIDER_MISMATCH');
    }
    if (sourceType === 'provider_confirmed') {
      const confirmedAt = timestamp(row.provider_confirmed_at);
      if (confirmedAt === null) return reject('QUOTE_STATE_INVALID');
    }
  } else if (token.qid) {
    // The token claims a stored quote that the database does not have.
    return reject('QUOTE_STATE_INVALID');
  } else if (sourceType === 'provider_confirmed') {
    // A confirmed quote must be bound to a stored row; a bare token cannot prove it.
    return reject('QUOTE_STATE_INVALID');
  }

  return { decision: 'allow', code: null, amount: tokenTotal, sourceType: sourceType };
}

/**
 * Fields recorded in the booking snapshot so a later dispute can be answered
 * without trusting a mutable provider row.
 */
export function bookingSnapshot(token, booking) {
  const t = token && typeof token === 'object' ? token : {};
  const b = booking && typeof booking === 'object' ? booking : {};
  return {
    quote_id: b.quote_id || t.qid || null,
    provider_key: t.provider_key || b.provider_key || null,
    currency: String(t.currency || 'KRW').toUpperCase(),
    base_amount: money(t.base) === null ? null : money(t.base),
    mandatory_fees: money(t.fees_total) === null ? null : money(t.fees_total),
    total_amount: money(present(t.total) ? t.total : t.amount),
    source_type: String(t.source_type || 'estimate'),
    provider_confirmed_at: t.confirmed_at || null,
    booking_mode: String(b.booking_mode || 'standard'),
    captured_at: new Date().toISOString()
  };
}
