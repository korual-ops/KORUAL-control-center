/* KORUAL product catalogue — one price source for the only product that sells.
 *
 * Until now the platform knew no product at all: every screen showed sample
 * quotes for life services (`KORUAL Demo Recommended`, ₩142,000) while the real
 * business sells `KORUAL BATH TOWEL` (상품 13). The prices below are copied from
 * the operating sheet `KORUAL_Operations!Products` (rows verified 2026-12-11),
 * which was written from the domestic 50-set pilot measured on 2026-12-10.
 * Nothing here is invented; where a number is not known it stays
 * `null`, because unknown is never zero (the rule the quote-trust engine uses).
 *
 * Two audiences read this module:
 *  - the public catalogue (`publicCatalog`) — price, availability, how to buy;
 *    it must never carry cost, commission or margin.
 *  - the operator (`operatorCatalog`) — the same rows plus 실원가, 공헌이익
 *    and the operational flags that still block a clean sale.
 *
 * No I/O, no environment: the API handlers, the Express host and the tests all
 * call these functions so a price can only be wrong in one place.
 */

import { kstStamp } from './kst.mjs';

export const CATALOG_VERSION = '2026-12-11';

/** Where the numbers come from — printed next to the price, never implied. */
export const PRICE_SOURCE = Object.freeze({
  sheet: 'KORUAL_Operations/Products',
  sheet_verified_at: '2026-12-11',
  cost_basis: '국내 50세트 A안 실측(2026-12-10): 송월샵 코마 40수 180g 백색 + KORUAL 자수 + 상상패키지 5호 박스 + 마블 스티커'
});

export const PRODUCT = Object.freeze({
  code: 'P000000N',
  id: 13,
  name: 'KORUAL BATH TOWEL',
  korean_name: '코루알 호텔 타월',
  category: '리빙/타월',
  spec: '코마 40수 무지 180g, 백색, 텍스트 KORUAL 자수',
  packaging: '상상패키지 5호 박스(24×18×6) + 와우프레스 마블 스티커 90×130mm',
  supplier: '송월샵 + 상상패키지'
});

/* B2C variants. `price` is what the customer pays, `unit_cost` the measured
 * cost of goods, `commission` the channel fee rate used in the sheet. */
export const VARIANTS = Object.freeze([
  Object.freeze({
    sku: 'P000000N',
    name: 'KORUAL BATH TOWEL 1장(케이스 포함)',
    quantity: 1,
    price: 42000,
    unit_cost: 8800,
    commission: 0.033,
    sheet_status: '판매중',
    availability: 'on_sale',
    flags: Object.freeze([])
  }),
  Object.freeze({
    sku: 'P000000N-2',
    name: 'KORUAL BATH TOWEL 2장 세트',
    quantity: 2,
    price: 75600,
    unit_cost: 13900,
    commission: 0.033,
    sheet_status: '판매준비',
    availability: 'preparing',
    flags: Object.freeze([])
  }),
  Object.freeze({
    sku: 'P000000N-4',
    name: 'KORUAL BATH TOWEL 4장 세트',
    quantity: 4,
    price: 142800,
    unit_cost: 24100,
    commission: 0.033,
    sheet_status: '판매준비',
    availability: 'preparing',
    // 4 towels are 3,840 cm³; the 5호 box inner volume is 2,592 cm³, so this
    // variant cannot ship in the box the other variants use.
    flags: Object.freeze(['PACKAGING_VOLUME_EXCEEDED'])
  }),
  Object.freeze({
    sku: 'P000000N-B2B10',
    name: 'KORUAL BATH TOWEL B2B 10장(흰색·무자수)',
    quantity: 10,
    price: 85000,
    unit_cost: 51000,
    commission: 0,
    sheet_status: '견적중',
    availability: 'quote_only',
    flags: Object.freeze([])
  })
]);

/* B2B 단가표 from `KORUAL_영종도_B2B_호텔타월_제안서.pdf` (2026-12-10):
 * VAT 별도, 배송 포함, 결제 후 3영업일 출고. Only the 10장 row has a measured
 * cost; a margin for the larger tiers would be a guess, so it is null. */
export const B2B_TERMS = Object.freeze({
  vat: 'excluded',
  shipping: 'included',
  lead_time_business_days: 3,
  payment: '결제 후 3영업일 출고',
  quote_valid_days: 7,
  forbidden_claims: Object.freeze(['무료 샘플', '타사보다 저렴', '세탁 50회 검증'])
});

export const B2B_TIERS = Object.freeze([
  Object.freeze({ quantity: 10, amount: 85000, unit_cost: 51000, sku: 'P000000N-B2B10', name: 'KORUAL BATH TOWEL B2B 10장(흰색·무자수)' }),
  Object.freeze({ quantity: 30, amount: 249000, unit_cost: null, sku: 'P000000N-B2B30', name: 'KORUAL BATH TOWEL B2B 30장(흰색·무자수)' }),
  Object.freeze({ quantity: 50, amount: 405000, unit_cost: null, sku: 'P000000N-B2B50', name: 'KORUAL BATH TOWEL B2B 50장(흰색·무자수)' }),
  Object.freeze({ quantity: 100, amount: 800000, unit_cost: null, sku: 'P000000N-B2B100', name: 'KORUAL BATH TOWEL B2B 100장(흰색·무자수)' })
]);

/** Channels the operating sheet records orders under (`Orders!C`). */
export const ORDER_CHANNELS = Object.freeze(['자사몰', '스마트스토어', '그립', 'G마켓', '옥션', '판판대로', 'B2B']);

/** Shipping states used by the sheet (`Orders!H`). */
export const ORDER_STATES = Object.freeze(['견적', '결제완료', '출고준비', '배송중', '배송완료', '취소']);

/** The writable columns of `KORUAL_Operations!Orders` (A..K). */
export const ORDER_COLUMNS = Object.freeze([
  '주문ID', '주문일', '채널', 'SKU', '상품명', '수량', '결제금액', '배송상태', '송장번호', '고객연락처', '메모'
]);

const BY_SKU = new Map(VARIANTS.map(function (variant) { return [variant.sku, variant]; }));
const TIER_BY_QUANTITY = new Map(B2B_TIERS.map(function (tier) { return [tier.quantity, tier]; }));

export function variantBySku(sku) {
  return BY_SKU.get(String(sku || '').trim()) || null;
}

function krw(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function percent(part, whole) {
  if (!(whole > 0) || !(part !== null) || !Number.isFinite(part)) return null;
  return Number(((part / whole) * 100).toFixed(1));
}

/**
 * Contribution margin for one variant: price − cost − channel fee.
 * Commission is rounded to the nearest won the same way the sheet's
 * `=F-E-(F*G)` formula does, so the operator screen and the sheet agree.
 */
export function variantEconomics(variant) {
  const price = krw(variant.price);
  const cost = krw(variant.unit_cost);
  if (price === null || cost === null) return { contribution: null, margin_pct: null };
  const fee = Math.round(price * Number(variant.commission || 0));
  const contribution = price - cost - fee;
  return { contribution: contribution, margin_pct: percent(contribution, price) };
}

/**
 * Price one quantity. Only exact variants and exact B2B tiers are priced: a
 * quantity that is neither (3장, 25장) needs a human decision, and returning a
 * guessed number here would put an unauthorised price in front of a hotel.
 *
 * @returns {{ok:true, sku:string, kind:'b2c'|'b2b', quantity:number, amount:number,
 *            unit_price:number, availability:string, vat:string|null,
 *            shipping:string|null, lead_time_business_days:number|null}
 *          | {ok:false, code:string, accepted:number[]}}
 */
export function quoteFor(quantity) {
  // Only a number is a quantity. '4' from a form is coerced by the caller, so it
  // cannot reach a price by accident here.
  const qty = typeof quantity === 'number' ? quantity : NaN;
  if (!Number.isSafeInteger(qty) || qty <= 0) return { ok: false, code: 'INVALID_QUANTITY', accepted: acceptedQuantities() };

  const variant = VARIANTS.find(function (item) { return item.quantity === qty && item.availability !== 'quote_only'; });
  if (variant) {
    return {
      ok: true,
      sku: variant.sku,
      kind: 'b2c',
      quantity: qty,
      amount: variant.price,
      unit_price: Math.round(variant.price / qty),
      availability: variant.availability,
      vat: null,            // B2C 가격의 부가세 포함 여부는 아직 확인되지 않았다
      shipping: null,       // 채널별 배송비 정책이 확정되지 않았다
      lead_time_business_days: null
    };
  }

  const tier = TIER_BY_QUANTITY.get(qty);
  if (tier) {
    return {
      ok: true,
      sku: tier.sku,
      kind: 'b2b',
      quantity: qty,
      amount: tier.amount,
      unit_price: Math.round(tier.amount / qty),
      availability: 'quote_only',
      vat: B2B_TERMS.vat,
      shipping: B2B_TERMS.shipping,
      lead_time_business_days: B2B_TERMS.lead_time_business_days
    };
  }

  return { ok: false, code: 'QUANTITY_NOT_PRICED', accepted: acceptedQuantities() };
}

export function acceptedQuantities() {
  return VARIANTS.filter(function (variant) { return variant.availability !== 'quote_only'; })
    .map(function (variant) { return variant.quantity; })
    .concat(B2B_TIERS.map(function (tier) { return tier.quantity; }))
    .sort(function (a, b) { return a - b; });
}

/** What anyone may see. No cost, no commission, no margin, no internal flags. */
export function publicCatalog() {
  return {
    ok: true,
    catalog_version: CATALOG_VERSION,
    price_source: { sheet: PRICE_SOURCE.sheet, verified_at: PRICE_SOURCE.sheet_verified_at },
    product: {
      id: PRODUCT.id,
      code: PRODUCT.code,
      name: PRODUCT.name,
      korean_name: PRODUCT.korean_name,
      category: PRODUCT.category,
      spec: PRODUCT.spec,
      packaging: PRODUCT.packaging
    },
    variants: VARIANTS.filter(function (variant) { return variant.availability !== 'quote_only'; }).map(function (variant) {
      return {
        sku: variant.sku,
        name: variant.name,
        quantity: variant.quantity,
        price: variant.price,
        unit_price: Math.round(variant.price / variant.quantity),
        availability: variant.availability,
        buy_path: variant.availability === 'on_sale' ? 'channel' : 'not_yet_on_sale'
      };
    }),
    b2b: {
      tiers: B2B_TIERS.map(function (tier) {
        return { quantity: tier.quantity, amount: tier.amount, unit_price: Math.round(tier.amount / tier.quantity) };
      }),
      terms: {
        vat: B2B_TERMS.vat,
        shipping: B2B_TERMS.shipping,
        lead_time_business_days: B2B_TERMS.lead_time_business_days,
        payment: B2B_TERMS.payment,
        quote_valid_days: B2B_TERMS.quote_valid_days
      }
    },
    // Said out loud because the alternative is a customer discovering it later.
    notes: [
      'B2B 단가는 VAT 별도·배송 포함이며 결제 후 3영업일 출고입니다.',
      'B2C 가격의 부가세 포함 여부는 채널별로 확정되지 않아 표기하지 않습니다.',
      '2장·4장 세트는 판매 준비 중이며 4장 세트는 현재 박스 규격으로 포장할 수 없습니다.'
    ]
  };
}

/** Operator view: the same rows with 실원가, 공헌이익 and blocking flags. */
export function operatorCatalog() {
  const base = publicCatalog();
  return Object.assign({}, base, {
    variants: VARIANTS.map(function (variant) {
      const economics = variantEconomics(variant);
      return {
        sku: variant.sku,
        name: variant.name,
        quantity: variant.quantity,
        price: variant.price,
        unit_cost: variant.unit_cost,
        commission: variant.commission,
        contribution: economics.contribution,
        margin_pct: economics.margin_pct,
        sheet_status: variant.sheet_status,
        availability: variant.availability,
        flags: variant.flags.slice()
      };
    }),
    b2b: Object.assign({}, base.b2b, {
      tiers: B2B_TIERS.map(function (tier) {
        const economics = tier.unit_cost === null
          ? { contribution: null, margin_pct: null }
          : variantEconomics({ price: tier.amount, unit_cost: tier.unit_cost, commission: 0 });
        return {
          quantity: tier.quantity,
          amount: tier.amount,
          unit_cost: tier.unit_cost,
          contribution: economics.contribution,
          margin_pct: economics.margin_pct
        };
      })
    }),
    flags: collectFlags()
  });
}

function collectFlags() {
  const flags = [];
  VARIANTS.forEach(function (variant) {
    variant.flags.forEach(function (flag) { flags.push(variant.sku + ':' + flag); });
    if (variant.availability !== 'on_sale') flags.push(variant.sku + ':NOT_ON_SALE');
    if (!variant.price) flags.push(variant.sku + ':PRICE_MISSING');
  });
  B2B_TIERS.forEach(function (tier) {
    if (tier.unit_cost === null) flags.push(tier.sku + ':COST_UNKNOWN');
  });
  return flags;
}

/** `ORD-20261212-8F3A21` / `B2B-20261212-8F3A21` — sortable and unique enough.
 * The date part is the KST calendar date, so it matches the 주문일 column the
 * same row is written with. */
export function orderId(options) {
  const input = options || {};
  const now = input.now instanceof Date ? input.now : new Date(input.now || Date.now());
  const random = String(input.random || Math.random().toString(16).slice(2, 8)).toUpperCase().slice(0, 6);
  return (input.kind === 'b2b' ? 'B2B-' : 'ORD-') + kstStamp(now) + '-' + random;
}

function cleanText(value, max) {
  const text = String(value === undefined || value === null ? '' : value).trim();
  if (!text) return null;
  if (/[\u0000-\u001f\u007f]/.test(text)) return null;
  return text.slice(0, max);
}

/**
 * Turn a confirmed sale into exactly one row of `KORUAL_Operations!Orders`.
 *
 * This is the missing link between a sale and the operating sheet: the operator
 * BFF can only send `orders` records whose keys are in its allowlist, so the
 * mapping has to happen here, once, where a test can check every key against the
 * real headers.
 *
 * Rules:
 *  - the amount must be the catalogue amount for that SKU and quantity. A
 *    discount is a new SKU decision, not a free-text field.
 *  - B2B amounts are VAT 별도, so the memo says so; the sheet's 결제금액 column
 *    stays the number that was quoted.
 *  - no field is written that the sheet does not have.
 *
 * @returns {{ok:true, record:object} | {ok:false, code:string}}
 */
export function orderRecord(input) {
  const body = input && typeof input === 'object' ? input : {};

  const id = cleanText(body.order_id, 40);
  if (!id || !/^[A-Z0-9][A-Z0-9-]{5,39}$/.test(id)) return { ok: false, code: 'INVALID_ORDER_ID' };

  const orderedAt = cleanText(body.ordered_at, 30);
  if (!orderedAt || !/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(orderedAt)) return { ok: false, code: 'INVALID_ORDER_DATE' };
  const date = orderedAt.slice(0, 10);

  const channel = cleanText(body.channel, 20);
  if (!ORDER_CHANNELS.includes(channel)) return { ok: false, code: 'INVALID_CHANNEL' };

  const state = cleanText(body.shipping_state, 20) || '결제완료';
  if (!ORDER_STATES.includes(state)) return { ok: false, code: 'INVALID_SHIPPING_STATE' };

  const quantity = Number(body.quantity);
  const priced = quoteFor(quantity);
  if (!priced.ok) return { ok: false, code: priced.code };

  const sku = cleanText(body.sku, 40) || priced.sku;
  const variant = variantBySku(sku) || B2B_TIERS.find(function (tier) { return tier.sku === sku; }) || null;
  if (!variant) return { ok: false, code: 'UNKNOWN_SKU' };
  if (variant.quantity !== quantity) return { ok: false, code: 'QUANTITY_MISMATCH' };

  // A B2B 단가 is a wholesale price: it may only be recorded under the B2B
  // channel, and the B2B channel may only carry a B2B SKU. Otherwise a hotel
  // price would appear as a retail sale in the channel the sheet reports on.
  if (priced.kind === 'b2b' && channel !== 'B2B') return { ok: false, code: 'CHANNEL_SKU_MISMATCH' };
  if (channel === 'B2B' && priced.kind !== 'b2b') return { ok: false, code: 'CHANNEL_SKU_MISMATCH' };

  const amount = body.amount;
  const expected = priced.amount;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount)) return { ok: false, code: 'INVALID_AMOUNT' };
  if (amount !== expected) return { ok: false, code: 'AMOUNT_MISMATCH', expected: expected };

  const contact = cleanText(body.contact, 40);
  if (contact && !/^[0-9+\-()\s]{7,40}$/.test(contact)) return { ok: false, code: 'INVALID_CONTACT' };

  const tracking = cleanText(body.tracking_number, 40);
  if (tracking && !/^[0-9A-Za-z-]{4,40}$/.test(tracking)) return { ok: false, code: 'INVALID_TRACKING' };

  const memoParts = [];
  const memo = cleanText(body.memo, 200);
  if (memo) memoParts.push(memo);
  if (priced.kind === 'b2b') memoParts.push('VAT 별도·배송 포함');
  const externalId = cleanText(body.external_id, 60);
  if (externalId) memoParts.push('채널주문 ' + externalId);

  const record = {
    '주문ID': id,
    '주문일': date,
    '채널': channel,
    'SKU': sku,
    '상품명': cleanText(variant.name, 80) || variant.name,
    '수량': String(quantity),
    '결제금액': String(amount),
    '배송상태': state,
    '송장번호': tracking || '',
    '고객연락처': contact || '',
    '메모': memoParts.join(' · ').slice(0, 300)
  };

  const extra = Object.keys(record).filter(function (key) { return !ORDER_COLUMNS.includes(key); });
  if (extra.length) return { ok: false, code: 'COLUMN_NOT_IN_SHEET', columns: extra };

  return { ok: true, record: record, sku: sku, kind: priced.kind };
}
