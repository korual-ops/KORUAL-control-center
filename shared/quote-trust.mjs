/* KORUAL quote provenance, fee completeness and expiry gates.
 * Single source of truth for browser, Node (BFF/tests) and Deno (edge function).
 * No imports. ESM canonical; platform/build.mjs derives the browser artifact.
 *
 * Rules:
 *  - Unknown is never zero. A missing mandatory fee is `null`, not 0.
 *  - Comparison and booking use `total_amount` = base_amount + mandatory fees.
 *  - A quote may be requested while it is an estimate, but never paid.
 *  - Demo/sample quotes are never requestable.
 */

export const FLAG = Object.freeze({
  INVALID_AMOUNT: 'INVALID_AMOUNT',
  TOTAL_AMOUNT_MISMATCH: 'TOTAL_AMOUNT_MISMATCH',
  LINE_ITEMS_MISMATCH: 'LINE_ITEMS_MISMATCH',
  INVALID_BASE: 'INVALID_BASE',
  INVALID_FEES: 'INVALID_FEES',
  FEE_TOTAL_MISMATCH: 'FEE_TOTAL_MISMATCH',
  FEES_NOT_ITEMIZED: 'FEES_NOT_ITEMIZED',
  FEES_UNKNOWN: 'FEES_UNKNOWN',
  INVALID_EXPIRY: 'INVALID_EXPIRY',
  EXPIRED: 'EXPIRED',
  DEMO: 'DEMO',
  UNVERIFIED_PROVIDER: 'UNVERIFIED_PROVIDER',
  TOKEN_MISSING: 'TOKEN_MISSING',
  DATE_NOT_CONFIRMED: 'DATE_NOT_CONFIRMED',
  SCOPE_MISSING: 'SCOPE_MISSING',
  CANCELLATION_MISSING: 'CANCELLATION_MISSING',
  ESTIMATED_NOT_FINAL: 'ESTIMATED_NOT_FINAL'
});

const BASIS_ESTIMATE = new Set([
  'database_benchmark_profiles', 'code_fallback', 'benchmark', 'estimated', 'estimate'
]);

// A quote whose amount cannot be trusted is never shown as a candidate.
const BLOCKING = new Set([
  FLAG.INVALID_AMOUNT, FLAG.TOTAL_AMOUNT_MISMATCH, FLAG.LINE_ITEMS_MISMATCH,
  FLAG.INVALID_BASE, FLAG.INVALID_FEES, FLAG.FEE_TOTAL_MISMATCH,
  FLAG.INVALID_EXPIRY, FLAG.EXPIRED, FLAG.DEMO,
  FLAG.UNVERIFIED_PROVIDER, FLAG.TOKEN_MISSING, FLAG.DATE_NOT_CONFIRMED
]);

export function present(value) {
  return value !== undefined && value !== null && !(typeof value === 'string' && !value.trim());
}

/** Integer KRW amount, or null when the value is absent or unusable. */
export function money(value) {
  if (!present(value) || typeof value === 'boolean') return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function timestamp(value) {
  if (!present(value)) return null;
  const n = typeof value === 'number' ? value : Date.parse(String(value));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function isPlainArray(value) {
  return Array.isArray(value);
}

/**
 * Mandatory fee composition.
 * known=false means at least one mandatory component is unknown, so the total
 * is unknown too. Fees explicitly declared as an empty list or 0 are known.
 */
export function feeSummary(quote) {
  const q = quote && typeof quote === 'object' ? quote : {};
  const declared = present(q.mandatory_fees) || isPlainArray(q.fee_breakdown);
  const breakdown = isPlainArray(q.fee_breakdown) ? q.fee_breakdown : [];
  const items = breakdown
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      code: String(item.code || '').slice(0, 40),
      label: String(item.label || '').slice(0, 60),
      amount: money(item.amount),
      mandatory: item.mandatory !== false,
      taxIncluded: item.tax_included === true
    }))
    .filter((item) => item.mandatory);
  const broken = items.some((item) => item.amount === null);
  const declaredTotal = money(q.mandatory_fees);
  const itemSum = items.reduce((sum, item) => sum + (item.amount || 0), 0);
  let mismatch = false;
  let total = declaredTotal;
  if (items.length) {
    if (broken) mismatch = true;
    else if (declaredTotal !== null && itemSum !== declaredTotal) mismatch = true;
    else if (declaredTotal === null) total = itemSum;
  }
  if (present(q.mandatory_fees) && declaredTotal === null) mismatch = true;
  return {
    declared,
    known: declared && total !== null && !broken && !mismatch,
    mismatch,
    total: mismatch ? null : total,
    items
  };
}

export function evaluate(quote, context) {
  const q = quote && typeof quote === 'object' ? quote : {};
  const ctx = context && typeof context === 'object' ? context : {};
  const now = Number.isFinite(ctx.now) ? ctx.now : Date.now();
  const receivedAt = Number.isFinite(ctx.receivedAt) ? ctx.receivedAt : now;
  const flags = [];
  const add = (code) => { if (!flags.includes(code)) flags.push(code); };

  // 1) Total amount
  const rawTotal = present(q.total_amount) ? q.total_amount : (present(q.amount) ? q.amount : q.quotedPrice);
  const amount = money(rawTotal);
  if (amount === null || amount <= 0) add(FLAG.INVALID_AMOUNT);
  if (present(q.amount) && present(q.total_amount) && money(q.amount) !== money(q.total_amount)) {
    add(FLAG.TOTAL_AMOUNT_MISMATCH);
  }

  // 2) Fee composition
  const base = money(q.base_amount);
  if (present(q.base_amount) && base === null) add(FLAG.INVALID_BASE);
  const fees = feeSummary(q);
  if (present(q.mandatory_fees) && money(q.mandatory_fees) === null) add(FLAG.INVALID_FEES);
  if (fees.mismatch) add(FLAG.FEE_TOTAL_MISMATCH);
  if (base !== null && fees.total !== null && amount !== null && amount !== base + fees.total) {
    add(FLAG.FEE_TOTAL_MISMATCH);
  }
  if (!fees.known) add(FLAG.FEES_UNKNOWN);
  if (!isPlainArray(q.fee_breakdown) && fees.known && fees.total > 0) {
    add(FLAG.FEES_NOT_ITEMIZED);
  }

  // 3) Line items must reconcile with the total.
  const items = isPlainArray(q.line_items) ? q.line_items : [];
  if (items.length) {
    const values = items.map((item) => money(item && item.amount));
    if (values.some((value) => value === null) || values.reduce((sum, value) => sum + value, 0) !== amount) {
      add(FLAG.LINE_ITEMS_MISMATCH);
    }
  }

  // 4) Provenance
  if (q.demo === true || q.is_demo === true || String(q.source_type || '').toLowerCase() === 'sample') {
    add(FLAG.DEMO);
  }
  const sourceType = String(q.source_type || '').toLowerCase();
  const basis = String(q.pricing_basis || ctx.pricingBasis || '').toLowerCase();
  const confirmedAt = timestamp(q.provider_confirmed_at || q.confirmed_at || q.last_confirmed_at);
  const providerConfirmed = sourceType === 'provider_confirmed' && confirmedAt !== null;
  const kind = flags.includes(FLAG.DEMO) ? 'sample'
    : providerConfirmed ? 'confirmed'
      : (BASIS_ESTIMATE.has(basis) || sourceType === 'estimate' || sourceType === '') ? 'estimate'
        : 'unknown';
  if (kind === 'estimate') add(FLAG.ESTIMATED_NOT_FINAL);

  // 5) Expiry: shortest of explicit validity and the server response TTL.
  const rawExpiry = present(q.valid_until) ? q.valid_until : q.expires_at;
  const explicitExpiry = timestamp(rawExpiry);
  if (present(rawExpiry) && explicitExpiry === null) add(FLAG.INVALID_EXPIRY);
  const ttl = money(ctx.ttlSeconds);
  const ttlExpiry = ttl !== null && ttl > 0 ? receivedAt + ttl * 1000 : null;
  const candidates = [explicitExpiry, ttlExpiry].filter((value) => Number.isFinite(value));
  const expiresAt = candidates.length ? Math.min(...candidates) : null;
  if (expiresAt !== null && expiresAt <= now) add(FLAG.EXPIRED);

  // 6) Evidence and scope
  if (q.verified !== true) add(FLAG.UNVERIFIED_PROVIDER);
  if (typeof q.quote_token !== 'string' || !q.quote_token.trim()) add(FLAG.TOKEN_MISSING);
  if (ctx.desiredDate && (!q.availability || q.availability.status !== 'available')) {
    add(FLAG.DATE_NOT_CONFIRMED);
  }
  const scope = isPlainArray(q.included_scope) ? q.included_scope.filter((value) => present(value)) : null;
  if (scope !== null && scope.length === 0) add(FLAG.SCOPE_MISSING);
  const cancellation = typeof q.cancellation_policy === 'string' ? q.cancellation_policy.trim() : '';
  if (kind === 'confirmed' && !cancellation) add(FLAG.CANCELLATION_MISSING);

  const requestable = !flags.some((flag) => BLOCKING.has(flag));
  const paymentReady = requestable
    && kind === 'confirmed'
    && fees.known
    && !flags.includes(FLAG.FEES_NOT_ITEMIZED)
    && scope !== null && scope.length > 0
    && cancellation.length > 0;

  return {
    amount,
    base,
    mandatoryFees: fees.total,
    fees,
    currency: String(q.currency || 'KRW').toUpperCase(),
    kind,
    flags,
    requestable,
    paymentReady,
    expiresAt,
    label: kind === 'sample' ? '예시 · 예약 불가'
      : kind === 'confirmed' ? '업체 확인 견적'
        : kind === 'unknown' ? '출처 미확인 견적'
          : '서버 계산 예상가',
    disclaimer: kind === 'confirmed'
      ? '서비스 범위와 취소 조건을 확인한 후 진행하세요.'
      : '업체가 최종 확정한 가격이 아닙니다. 추가 비용·서비스 범위는 예약 전 확인이 필요합니다.'
  };
}

/** Total used for comparison/ranking. Null never becomes 0. */
export function comparableTotal(quote, context) {
  const assessed = evaluate(quote, context);
  if (assessed.amount === null) return null;
  return assessed.fees.known ? assessed.amount : null;
}

/**
 * Reject duplicate providers and any candidate whose amount, fee composition
 * or expiry cannot be trusted.
 */
export function validateUnique(quotes, context) {
  const seen = new Set();
  const list = isPlainArray(quotes) ? quotes : [];
  return list.filter((quote) => {
    const key = typeof quote?.provider_key === 'string' ? quote.provider_key.trim() : '';
    if (!key || seen.has(key)) return false;
    const assessed = evaluate(quote, context);
    const reject = assessed.flags.some((flag) => [
      FLAG.INVALID_AMOUNT, FLAG.TOTAL_AMOUNT_MISMATCH, FLAG.LINE_ITEMS_MISMATCH,
      FLAG.INVALID_BASE, FLAG.INVALID_FEES, FLAG.FEE_TOTAL_MISMATCH,
      FLAG.INVALID_EXPIRY, FLAG.EXPIRED
    ].includes(flag));
    if (reject) return false;
    seen.add(key);
    return true;
  });
}

/** Sort by disclosed total first, then by base amount; groups never mix. */
export function rankByTotal(quotes, context) {
  const list = isPlainArray(quotes) ? quotes : [];
  return list
    .map((quote) => ({ quote, assessed: evaluate(quote, context) }))
    .sort((a, b) => {
      const ak = a.assessed.fees.known && a.assessed.amount !== null;
      const bk = b.assessed.fees.known && b.assessed.amount !== null;
      if (ak !== bk) return ak ? -1 : 1;
      const at = ak ? a.assessed.amount : (a.assessed.base !== null ? a.assessed.base : a.assessed.amount);
      const bt = bk ? b.assessed.amount : (b.assessed.base !== null ? b.assessed.base : b.assessed.amount);
      if (at === null && bt === null) return 0;
      if (at === null) return 1;
      if (bt === null) return -1;
      return at - bt;
    })
    .map((entry) => entry.quote);
}

/** Which comparison basis a quote can honestly use. */
export function comparisonGroup(quote, context) {
  const assessed = evaluate(quote, context);
  return assessed.fees.known && assessed.amount !== null ? 'total' : 'base_only';
}

function won(value) {
  return '\u20a9' + Number(value).toLocaleString('ko-KR');
}

/**
 * One human-readable line for the fee composition under a price.
 * Returns '' when there is nothing to add, and never turns unknown into 0.
 */
export function feeLineText(quote) {
  const q = quote && typeof quote === 'object' ? quote : {};
  const fees = feeSummary(q);
  if (fees.mismatch) return '비용 구성 확인 필요';
  if (!fees.declared || !fees.known) return '총액 미확인 · 추가 비용 확인 필요';
  const total = money(present(q.total_amount) ? q.total_amount : q.amount);
  const base = money(q.base_amount);
  if (!fees.items.length) return fees.total === 0 ? '기본가 외 필수 추가비용 없음' : '';
  if (total === null) return '비용 구성 확인 필요';
  const effectiveBase = base === null ? total - fees.total : base;
  const parts = fees.items.map(function (item) {
    const label = item.label || item.code || '추가비용';
    return label + ' ' + won(item.amount);
  });
  return '기본 ' + won(effectiveBase) + ' + ' + parts.join(' + ') + ' = ' + won(total);
}

/**
 * Everything a quote card needs to say about a price, in one place so the
 * wording is tested once and shared by the browser, Node and Deno.
 */
export function cardCopy(quote, context) {
  const assessed = evaluate(quote, context);
  const feeLine = assessed.kind === 'sample' ? '예시 가격 · 실제 예약 불가' : feeLineText(quote);
  return {
    label: assessed.label,
    feeLine: feeLine,
    requestable: assessed.requestable,
    kind: assessed.kind,
    flags: assessed.flags
  };
}
