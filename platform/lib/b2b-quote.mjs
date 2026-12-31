/* B2B 견적 요청 — 호텔이 장수를 말하면 서버가 단가표로 가격을 정한다.
 *
 * Why this exists: the B2B price list (10/30/50/100장) is the only sales channel
 * that is not waiting on a marketplace suspension or a PG review, and it had no
 * way in. A hotel had to be emailed, and the number in the reply depended on
 * whoever wrote it. Here the number comes from `catalog.mjs`, the same module
 * that prices the catalogue.
 *
 * Boundaries this module keeps:
 *  - a quantity that is not a tier is refused, never rounded to a nearby one;
 *  - `vat`, `shipping` and the lead time travel with the quote because the B2B
 *    단가표 is VAT 별도·배송 포함·3영업일 and a hotel needs all three in writing;
 *  - the quote is only returned once it has been stored. A price the operator
 *    cannot see is a price nobody will honour.
 *  - no payment, no card, no 계좌: 결제는 대표가 견적 확인 뒤에 정한다.
 *
 * Pure functions only. The handler (`platform/api/b2b-quote.js`) and the Express
 * host (`POST /api/b2b-quote` in server.js) share them, so both hosts answer the
 * same way.
 */

import { quoteFor, B2B_TERMS, B2B_TIERS, PRODUCT } from './catalog.mjs';
import { kstDate, kstStamp } from './kst.mjs';

/** 저장·동의 정책 버전. 문구가 바뀌면 값을 올린다(기존 행은 옛 버전으로 남는다). */
export const CONSENT_VERSION = '2026-12-20';
export const CONSENT_PURPOSE = 'B2B 타월 견적 안내 및 주문 상담';
export const RETENTION_DAYS = 180;

const PHONE = /^[0-9+()\-\s]{7,20}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FORMULA_PREFIX = /^[=+\-@]/;

// A spreadsheet cell written with USER_ENTERED runs a value that starts with
// =, +, - or @ as a formula. Mirror safe_text() in work/sync_b2b_quotes.py:
// prefix such a value with a single quote so it stays text in the stored row,
// in exports and in the 운영시트 Quotes tab. The characters themselves are kept
// (a memo bullet like "- 객실 88실" is not silently rewritten). Phone is never
// passed through here: a leading + (+82 10-1234-5678) is a valid number.
function neutralizeFormula(value) {
  return FORMULA_PREFIX.test(value) ? "'" + value : value;
}

function text(value, max) {
  // Control characters never enter a record: line breaks and tabs become a
  // space so words stay apart, every other control character is dropped.
  // Markup is removed rather than stored as text — a company name like
  // "(주)호텔&오라-인천." keeps its punctuation, while <script> and stray
  // angle brackets are stripped before the length check and truncation.
  const cleaned = String(value === undefined || value === null ? '' : value)
    .replace(/[\t\n\v\f\r]/g, ' ')
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\s*(script|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:\s[^<>]*)?\/?>/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.slice(0, max).trim();
}

/**
 * @returns {{error:string} | {value:object}}
 */
export function validateB2BQuote(body, options) {
  const input = body && typeof body === 'object' ? body : {};
  const now = (options && options.now) || new Date();

  const company = text(input.company, 60);
  const contactName = text(input.contact_name ?? input.name, 30);
  const phone = text(input.phone, 20).replace(/\s+/g, ' ');
  const region = text(input.region ?? input.delivery_region, 100);
  const memo = text(input.memo, 300);
  const desiredDate = text(input.desired_date ?? input.date, 10);

  if (company.length < 2) return { error: 'INVALID_COMPANY' };
  if (contactName.length < 2) return { error: 'INVALID_CONTACT_NAME' };
  if (!PHONE.test(phone)) return { error: 'INVALID_PHONE' };
  if (region.length < 2) return { error: 'INVALID_REGION' };

  const quantity = Number(input.quantity);
  const priced = quoteFor(quantity);
  if (!priced.ok || priced.kind !== 'b2b') {
    return {
      error: priced.ok ? 'QUANTITY_NOT_B2B' : priced.code,
      accepted: B2B_TIERS.map(function (tier) { return tier.quantity; })
    };
  }

  if (desiredDate) {
    if (!DATE.test(desiredDate)) return { error: 'INVALID_DESIRED_DATE' };
    const [year, month, day] = desiredDate.split('-').map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
      Number.isNaN(parsed.getTime()) ||
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      return { error: 'INVALID_DESIRED_DATE' };
    }
    if (desiredDate < kstDate(now)) return { error: 'DESIRED_DATE_IN_PAST' };
  }

  if (input.consent !== true) return { error: 'CONSENT_REQUIRED' };
  const consentVersion = text(input.consent_version, 40) || CONSENT_VERSION;

  return {
    value: {
      company: neutralizeFormula(company),
      contactName: neutralizeFormula(contactName),
      phone: phone,
      region: neutralizeFormula(region),
      quantity: quantity,
      desiredDate: desiredDate || null,
      memo: memo ? neutralizeFormula(memo) : null,
      consentVersion: consentVersion,
      priced: priced
    }
  };
}

/** `BQ-20261212-7C1F9A` — the code a hotel quotes back on the phone (KST date). */
export function requestCode(now, random) {
  const date = now instanceof Date ? now : new Date(now);
  const suffix = String(random || Math.random().toString(16).slice(2, 8)).toUpperCase().slice(0, 6);
  return 'BQ-' + kstStamp(date) + '-' + suffix;
}

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

export function addDays(date, days) {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

/**
 * Build the quote and the row that will be stored.
 * The stored row keeps the price snapshot: a later 단가표 change must not
 * rewrite what a hotel was told.
 *
 * @returns {{quote:object, record:object}}
 */
export function buildB2BQuote(value, options) {
  const input = options || {};
  const now = input.now instanceof Date ? input.now : new Date(input.now || Date.now());
  const code = input.code || requestCode(now, input.random);
  const priced = value.priced;

  const quote = {
    code: code,
    status: 'REQUESTED',
    product: { id: PRODUCT.id, name: PRODUCT.name, spec: PRODUCT.spec },
    sku: priced.sku,
    quantity: priced.quantity,
    amount: priced.amount,
    unit_price: priced.unit_price,
    vat: priced.vat,
    shipping: priced.shipping,
    lead_time_business_days: priced.lead_time_business_days,
    valid_until: isoDate(addDays(now, B2B_TERMS.quote_valid_days)),
    created_at: now.toISOString(),
    note: 'VAT 별도·배송 포함 단가입니다. 담당자가 납품 일정을 확인한 뒤 연락드립니다.'
  };

  const record = {
    request_code: code,
    status: 'REQUESTED',
    company: value.company,
    contact_name: value.contactName,
    phone: value.phone,
    region: value.region,
    quantity: priced.quantity,
    sku: priced.sku,
    unit_amount: priced.unit_price,
    total_amount: priced.amount,
    vat: priced.vat,
    shipping: priced.shipping,
    lead_time_business_days: priced.lead_time_business_days,
    desired_date: value.desiredDate,
    memo: value.memo,
    consent_version: value.consentVersion,
    consented_at: now.toISOString(),
    valid_until: isoDate(addDays(now, B2B_TERMS.quote_valid_days)),
    purge_after: isoDate(addDays(now, RETENTION_DAYS)),
    created_at: now.toISOString()
  };

  return { quote: quote, record: record };
}

/** What the browser is allowed to see back. No company, no contact, no phone. */
export function publicB2BQuote(quote) {
  return {
    ok: true,
    quote: quote,
    consent: { purpose: CONSENT_PURPOSE, version: CONSENT_VERSION, retention_days: RETENTION_DAYS }
  };
}
