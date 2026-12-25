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

export const CATALOG_VERSION = '2026-12-25';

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
    sheet_status: '품절',
    availability: 'sold_out',
    flags: Object.freeze([])
  }),
  Object.freeze({
    sku: 'P000000N-2',
    name: 'KORUAL BATH TOWEL 2장 세트',
    quantity: 2,
    price: 75600,
    unit_cost: 13900,
    commission: 0.033,
    sheet_status: '품절',
    availability: 'sold_out',
    flags: Object.freeze([])
  }),
  Object.freeze({
    sku: 'P000000N-4',
    name: 'KORUAL BATH TOWEL 4장 세트',
    quantity: 4,
    price: 142800,
    unit_cost: 24100,
    commission: 0.033,
    sheet_status: '품절',
    availability: 'sold_out',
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

/* Where a B2C price may actually be bought (draft 08).
 *
 * Only a channel that was opened and checked is listed here: a link on the
 * product page is a promise that a card can be paid there, and a link to a shop
 * that has no 상품 13 (or does not exist) costs a customer at the last step.
 * `verified_at` is the day `url` was fetched and the product, its price and its
 * options were read back; a stale entry has to be re-checked, not trusted.
 * Adding a channel is a one-line change here — never in `product.html`, which
 * holds no number and no shop URL of its own.
 */
export const BUY_CHANNELS = Object.freeze([
  Object.freeze({
    id: 'cafe24',
    name: '코루알 공식 스토어',
    url: 'https://korual.cafe24.com/product/detail.html?product_no=13',
    product_no: 13,
    verified_at: '2026-12-12',
    verified_how: 'GET 200 · 상품명 KORUAL BATH TOWEL · 판매가·배송비·단품/세트 옵션 확인'
  })
]);

/** Channels the operating sheet records orders under (`Orders!C`). */
export const ORDER_CHANNELS = Object.freeze(['자사몰', '스마트스토어', '그립', 'G마켓', '옥션', '판판대로', 'B2B']);

/** Shipping states used by the sheet (`Orders!H`). */
export const ORDER_STATES = Object.freeze(['견적', '결제완료', '출고준비', '배송중', '배송완료', '취소']);

/** The writable columns of `KORUAL_Operations!Orders` (A..K). */
export const ORDER_COLUMNS = Object.freeze([
  '주문ID', '주문일', '채널', 'SKU', '상품명', '수량', '결제금액', '배송상태', '송장번호', '고객연락처', '메모'
]);

/* The domestic 50-set pilot (A안, measured 2026-12-10). It is the only stock
 * figure anyone has actually counted, so the operator console measures sales
 * against it instead of inventing a warehouse number. When more stock is
 * ordered, this constant moves and the console follows — one place.
 */
export const PILOT_STOCK = Object.freeze({
  sets: 50,
  low_stock_threshold: 10,
  basis: '국내 50세트 A안 실측(2026-12-10)',
  as_of: '2026-12-12'
});

const BY_SKU = new Map(VARIANTS.map(function (variant) { return [variant.sku, variant]; }));
const TIER_BY_QUANTITY = new Map(B2B_TIERS.map(function (tier) { return [tier.quantity, tier]; }));

export function variantBySku(sku) {
  return BY_SKU.get(String(sku || '').trim()) || null;
}

/** Availability values the operating sheet's `Inventory` tab may drive through
 * the `catalog_inventory` overlay. `quote_only` (B2B) is never driven by stock:
 * a hotel 단가 is quoted by hand. */
export const INVENTORY_AVAILABILITIES = Object.freeze(['on_sale', 'preparing', 'sold_out']);

/** The operator-facing label each availability is shown with. It matches the
 * `sheet_status` values the catalogue carried before the overlay existed. */
export const SHEET_STATUS_BY_AVAILABILITY = Object.freeze({
  on_sale: '판매중',
  preparing: '판매준비',
  sold_out: '품절'
});

const ALL_SOLD_OUT_NOTE = '현재 재고가 모두 소진되어 세 구성 모두 품절이며, 입고되면 다시 판매합니다.';
const PACKAGING_NOTE = '4장 세트는 현재 박스 규격으로 포장할 수 없습니다.';

function stockLabel(variant) {
  return variant.quantity === 1 ? '1장 단품' : variant.quantity + '장 세트';
}

/**
 * The one catalogue note that depends on stock. It is built from the same
 * availability values the variants carry, so the sheet overlay can recompute
 * it without a second sentence to keep in sync.
 */
export function stockNote(variants) {
  const list = Array.isArray(variants) ? variants : VARIANTS;
  const b2c = list.filter(function (variant) { return variant && variant.availability !== 'quote_only'; });
  if (b2c.length === 0) return '';
  if (b2c.every(function (variant) { return variant.availability === 'sold_out'; })) {
    return ALL_SOLD_OUT_NOTE + ' ' + PACKAGING_NOTE;
  }
  const words = { on_sale: '판매 중', preparing: '판매 준비 중', sold_out: '품절' };
  const parts = b2c.map(function (variant) {
    return stockLabel(variant) + ' ' + (words[variant.availability] || words.sold_out);
  });
  return '현재 재고 상태 — ' + parts.join(' · ') + '. ' + PACKAGING_NOTE;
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

/**
 * What one quantity saves against buying single towels — computed from the
 * catalogue, never from a number in a page.
 *
 * The baseline is the 1장 price (자수·케이스 포함). A B2B tier is 흰색·무자수, a
 * different 구성, so the caller must say so next to the number; the comparison
 * is still the honest one a hotel makes ("what does a towel cost me at 10, at
 * 100"), and 42,000 is what a single embroidered towel is listed at.
 *
 * @returns {{baseline_unit_price:number, unit_price:number, savings_per_unit:number,
 *            savings_total:number, savings_pct:number} | null}
 */
export function savingsAgainstSingle(amount, quantity) {
  const single = VARIANTS.find(function (variant) { return variant.quantity === 1; });
  const baseline = single ? krw(single.price) : null;
  if (baseline === null || baseline <= 0) return null;
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;
  if (!Number.isSafeInteger(quantity) || quantity <= 1) return null;
  const unit = Math.round(amount / quantity);
  const listTotal = baseline * quantity;
  const saved = listTotal - amount;
  if (saved <= 0) return null;
  return {
    baseline_unit_price: baseline,
    unit_price: unit,
    savings_per_unit: baseline - unit,
    savings_total: saved,
    savings_pct: Number(((saved / listTotal) * 100).toFixed(1))
  };
}

/** How a variant can be bought today: 지금 구매 / 옵션 확인 / 품절 / 판매 전. */
function buyState(variant) {
  if (variant.availability === 'on_sale') return 'buy_now';
  if (variant.availability === 'preparing') return 'option_pending';
  if (variant.availability === 'sold_out') return 'sold_out';
  return 'not_for_sale';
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
    // The shops a B2C price can be paid in. Empty means "no verified channel":
    // the page then shows no link rather than a guessed one.
    buy_channels: BUY_CHANNELS.map(function (channel) {
      return {
        id: channel.id,
        name: channel.name,
        url: channel.url,
        product_no: channel.product_no,
        verified_at: channel.verified_at
      };
    }),
    variants: VARIANTS.filter(function (variant) { return variant.availability !== 'quote_only'; }).map(function (variant) {
      return {
        sku: variant.sku,
        name: variant.name,
        quantity: variant.quantity,
        price: variant.price,
        unit_price: Math.round(variant.price / variant.quantity),
        availability: variant.availability,
        // on_sale is bought in a channel; sold_out keeps the channel so the
        // store's own 품절 state can be checked there; anything else is not
        // for sale yet.
        buy_path: variant.availability === 'on_sale' ? 'channel'
          : (variant.availability === 'sold_out' ? 'sold_out' : 'not_yet_on_sale'),
        buy: {
          state: buyState(variant),
          // not_for_sale has nowhere to send a buyer; sold_out keeps the
          // channel id so the store page can show the out-of-stock state.
          channel_id: buyState(variant) === 'not_for_sale' ? null : (BUY_CHANNELS[0] ? BUY_CHANNELS[0].id : null)
        },
        savings: savingsAgainstSingle(variant.price, variant.quantity)
      };
    }),
    b2b: {
      tiers: B2B_TIERS.map(function (tier) {
        return {
          quantity: tier.quantity,
          amount: tier.amount,
          unit_price: Math.round(tier.amount / tier.quantity),
          // 흰색·무자수 — 단품(자수·케이스)과 구성이 다르다는 사실을 숫자와 함께 말한다.
          sku: tier.sku,
          name: tier.name,
          spec: '흰색·무자수',
          savings: savingsAgainstSingle(tier.amount, tier.quantity)
        };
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
      stockNote(VARIANTS)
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
    // Only the operator needs these: the sales form's lists and the stock alarm.
    order_channels: ORDER_CHANNELS.slice(),
    order_states: ORDER_STATES.slice(),
    pilot: {
      sets: PILOT_STOCK.sets,
      low_stock_threshold: PILOT_STOCK.low_stock_threshold,
      basis: PILOT_STOCK.basis,
      as_of: PILOT_STOCK.as_of
    },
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
          margin_pct: economics.margin_pct,
          sku: tier.sku,
          name: tier.name
        };
      })
    }),
    flags: collectFlags()
  });
}

function collectFlags(availabilityBySku) {
  const flags = [];
  VARIANTS.forEach(function (variant) {
    // The sheet overlay may change availability; the packaging and price flags
    // are facts about the product itself and never move.
    const availability = availabilityBySku && availabilityBySku.has(variant.sku)
      ? availabilityBySku.get(variant.sku)
      : variant.availability;
    variant.flags.forEach(function (flag) { flags.push(variant.sku + ':' + flag); });
    if (availability !== 'on_sale') flags.push(variant.sku + ':NOT_ON_SALE');
    if (!variant.price) flags.push(variant.sku + ':PRICE_MISSING');
  });
  B2B_TIERS.forEach(function (tier) {
    if (tier.unit_cost === null) flags.push(tier.sku + ':COST_UNKNOWN');
  });
  return flags;
}

/**
 * What the `catalog_inventory` overlay rows actually justify changing.
 *
 * Only a B2C variant this module knows can be updated, and only with one of the
 * three stock-derived availability values. Everything else (an unknown SKU, a
 * `quote_only` B2B row, a typo or a null) is dropped: a bad row must never make
 * a price sellable or hide it. The sheet's own label is not trusted for that
 * decision — the label is derived from the validated availability instead.
 *
 * @returns {Map<string, {sku:string, availability:string, sheet_status:string}>}
 */
export function inventoryOverlayMap(rows) {
  const updates = new Map();
  if (!Array.isArray(rows)) return updates;
  rows.forEach(function (row) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return;
    const sku = typeof row.sku === 'string' ? row.sku.trim() : '';
    const base = BY_SKU.get(sku);
    if (!base || base.availability === 'quote_only') return;
    const availability = typeof row.availability === 'string' ? row.availability.trim() : '';
    if (INVENTORY_AVAILABILITIES.indexOf(availability) === -1) return;
    updates.set(sku, {
      sku: sku,
      availability: availability,
      sheet_status: SHEET_STATUS_BY_AVAILABILITY[availability]
    });
  });
  return updates;
}

/** Newest `updated_at` among the rows, as an ISO instant, or null. */
export function overlaySyncedAt(rows) {
  let latest = null;
  if (!Array.isArray(rows)) return null;
  rows.forEach(function (row) {
    if (!row || typeof row !== 'object' || typeof row.updated_at !== 'string') return;
    const time = Date.parse(row.updated_at);
    if (!Number.isFinite(time)) return;
    if (latest === null || time > latest) latest = time;
  });
  return latest === null ? null : new Date(latest).toISOString();
}

function overlayVariant(variant, update) {
  if (!variant || !update) return variant;
  const next = Object.assign({}, variant, { availability: update.availability });
  // Public variants carry no sheet_status (the public payload must never show
  // internal fields); operator variants do, so only those are relabelled.
  if (Object.prototype.hasOwnProperty.call(variant, 'sheet_status')) next.sheet_status = update.sheet_status;
  if (variant.buy && typeof variant.buy === 'object') {
    const state = buyState({ availability: update.availability });
    next.buy_path = update.availability === 'on_sale' ? 'channel'
      : (update.availability === 'sold_out' ? 'sold_out' : 'not_yet_on_sale');
    next.buy = Object.assign({}, variant.buy, {
      state: state,
      channel_id: state === 'not_for_sale' ? null : (BUY_CHANNELS[0] ? BUY_CHANNELS[0].id : null)
    });
  }
  return next;
}

/**
 * Apply `catalog_inventory` rows to a catalogue payload (public or operator).
 *
 * The overlay only touches stock-derived fields: availability, buy state/path,
 * the operator sheet_status and NOT_ON_SALE flag, and the stock note. Prices,
 * B2B tiers, buy_channels and the product facts are copied through untouched.
 * With no usable row the payload comes back as the static catalogue (only an
 * `inventory` meta object is added for observability).
 */
export function applyInventoryOverlay(payload, rows) {
  const base = payload && typeof payload === 'object' ? payload : publicCatalog();
  const updates = inventoryOverlayMap(rows);
  const inventory = updates.size
    ? { source: 'catalog_inventory', synced_at: overlaySyncedAt(rows) }
    : { source: 'static_catalog', synced_at: null };
  if (updates.size === 0) return Object.assign({}, base, { inventory: inventory });

  const effective = VARIANTS.map(function (variant) {
    return updates.has(variant.sku)
      ? { quantity: variant.quantity, availability: updates.get(variant.sku).availability }
      : { quantity: variant.quantity, availability: variant.availability };
  });
  const variants = Array.isArray(base.variants)
    ? base.variants.map(function (variant) { return overlayVariant(variant, updates.get(variant.sku)); })
    : base.variants;
  const notes = Array.isArray(base.notes)
    ? base.notes.filter(function (note) { return note !== stockNote(VARIANTS); }).concat([stockNote(effective)])
    : base.notes;
  const next = Object.assign({}, base, { variants: variants, notes: notes, inventory: inventory });
  if (Array.isArray(base.flags)) {
    const availabilityBySku = new Map();
    updates.forEach(function (update, sku) { availabilityBySku.set(sku, update.availability); });
    next.flags = collectFlags(availabilityBySku);
  }
  return next;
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
