/* /cc B2B 견적서 원클릭 출력 — 순수 모델 (DOM·네트워크·저장소 없음)
 *
 * `GET /api/operator/b2b-quotes`가 돌려준 견적 행(b2b_quote_requests) 하나를
 * 「견적서 출력」 화면(quote-sheet.js)이 그대로 그릴 수 있는 견적서 값으로 바꾼다.
 *
 * 원칙:
 * - 금액·단가·유효기간은 행에 저장된 스냅샷을 먼저 쓴다. 저장된 값이 없을 때만
 *   계산할 수 있는 것(단가 = 금액 ÷ 수량, 금액 = 단가 × 수량)을 계산하고, 계산할 수
 *   없으면 지어내지 않고 `미기재`로 둔다.
 * - 조건(부가세 별도·배송비 포함·결제 후 3영업일·견적 유효 7일)은
 *   platform/lib/catalog.mjs의 B2B_TERMS와 같은 값이다(테스트가 대조한다).
 * - 공급자 정보는 저장소에 이미 공개 표기된 값(platform/storefront.js ISSUER,
 *   platform/product.html 푸터)만 쓴다. 입금 계좌처럼 저장소에 없는 값은
 *   지어내지 않고 `미기재 — 담당자 확인 후 안내`로 적는다.
 * - 모든 문자열은 DOM에 textContent로만 들어가며(quote-sheet.js), 이 모델은
 *   HTML을 만들지 않는다.
 */

/** B2B_TERMS(platform/lib/catalog.mjs)의 견적서용 사본 — 테스트가 원본과 대조한다. */
export const QUOTE_PRINT_TERMS = Object.freeze({
  vat: 'excluded',
  shipping: 'included',
  lead_time_business_days: 3,
  payment: '결제 후 3영업일 출고',
  quote_valid_days: 7
});

/** B2B_TIERS(platform/lib/catalog.mjs)의 견적서용 사본 — 품목 이름을 SKU로 찾는다. */
export const QUOTE_PRINT_TIERS = Object.freeze([
  Object.freeze({ quantity: 10, sku: 'P000000N-B2B10', name: 'KORUAL BATH TOWEL B2B 10장(흰색·무자수)' }),
  Object.freeze({ quantity: 30, sku: 'P000000N-B2B30', name: 'KORUAL BATH TOWEL B2B 30장(흰색·무자수)' }),
  Object.freeze({ quantity: 50, sku: 'P000000N-B2B50', name: 'KORUAL BATH TOWEL B2B 50장(흰색·무자수)' }),
  Object.freeze({ quantity: 100, sku: 'P000000N-B2B100', name: 'KORUAL BATH TOWEL B2B 100장(흰색·무자수)' })
]);

/** PRODUCT(platform/lib/catalog.mjs)의 이름·규격. */
export const QUOTE_PRINT_PRODUCT = Object.freeze({
  name: 'KORUAL BATH TOWEL',
  spec: '코마 40수 무지 180g, 백색, 텍스트 KORUAL 자수'
});

/** 공급자 표기 — platform/storefront.js ISSUER와 같은 값(테스트가 대조한다). */
export const QUOTE_ISSUER = Object.freeze({
  name: '코루알 (KORUAL)',
  representative: '김양수',
  business_number: '769-46-00621',
  mail_order_number: '제2020-전남순천-3267호',
  address: '전남 순천시 해룡면 좌야로 101',
  contact: '0507-1342-7713',
  email: 'korual@naver.com'
});

/** b2b_quote_requests.status — /cc 대기 견적 표의 상태 이름과 같다. */
export const QUOTE_STATUS_LABELS = Object.freeze({
  REQUESTED: '접수',
  CONTACTED: '연락함',
  QUOTED: '견적 발송',
  ORDERED: '주문',
  CLOSED: '종료',
  CANCELLED: '취소'
});

/** 값이 없을 때의 표시. 0이나 추정값으로 채우지 않는다. */
export const QUOTE_MISSING = '미기재';

/** 저장소에 확정된 입금 계좌 상수가 없다 — 계좌를 지어내지 않고 이 문구를 쓴다. */
export const QUOTE_ACCOUNT_NOTE = '미기재 — 담당자 확인 후 안내';

export const QUOTE_NOTE = '본 견적서는 확정 주문이 아니며, 결제와 납품 일정은 담당자 확인 후 진행됩니다. 금액은 접수 시점의 단가표 기준입니다.';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value, max) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const cleaned = String(value)
    .replace(/[\t\n\v\f\r]/g, ' ')
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return max && cleaned.length > max ? cleaned.slice(0, max).trim() : cleaned;
}

function positiveInt(value) {
  let n = NaN;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && /^\d+$/.test(value.trim())) n = Number(value.trim());
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return n;
}

function isoOrEmpty(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw || raw.length > 40) return '';
  const time = Date.parse(raw);
  if (!Number.isFinite(time)) return '';
  return new Date(time).toISOString();
}

function dateOnly(value) {
  if (typeof value !== 'string') return '';
  const s = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const parts = s.split('-').map(Number);
  const parsed = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getUTCFullYear() !== parts[0] ||
    parsed.getUTCMonth() !== parts[1] - 1 ||
    parsed.getUTCDate() !== parts[2]
  ) return '';
  return s;
}

/** ISO 시각을 한국 시간(KST) 날짜 `YYYY-MM-DD`로 바꾼다. 잘못된 값은 빈 문자열. */
export function kstDateText(value) {
  const iso = isoOrEmpty(value);
  if (!iso) return '';
  const kst = new Date(Date.parse(iso) + 9 * 60 * 60 * 1000);
  const month = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const day = String(kst.getUTCDate()).padStart(2, '0');
  return kst.getUTCFullYear() + '-' + month + '-' + day;
}

/** `YYYY-MM-DD`에 일수를 더한 날짜. 잘못된 값은 빈 문자열. */
export function addDaysToDate(dateText, days) {
  if (!dateOnly(dateText) || !Number.isInteger(days)) return '';
  const parts = dateText.split('-').map(Number);
  const next = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  const month = String(next.getUTCMonth() + 1).padStart(2, '0');
  const day = String(next.getUTCDate()).padStart(2, '0');
  return next.getUTCFullYear() + '-' + month + '-' + day;
}

/** 두 `YYYY-MM-DD` 사이의 일수. 둘 중 하나라도 날짜가 아니면 null. */
export function daysBetweenDates(fromText, toText) {
  const from = dateOnly(fromText);
  const to = dateOnly(toText);
  if (!from || !to) return null;
  const diff = Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
  return Number.isFinite(diff) ? diff : null;
}

/** 양의 정수 금액을 `249,000원`으로. 숫자가 아니면 `미기재`. */
export function wonText(value) {
  const n = positiveInt(value);
  return n === null ? QUOTE_MISSING : n.toLocaleString('ko-KR') + '원';
}

function itemNameFor(sku, quantity) {
  const bySku = sku ? QUOTE_PRINT_TIERS.find(function (tier) { return tier.sku === sku; }) : null;
  if (bySku) return bySku.name;
  const byQuantity = quantity ? QUOTE_PRINT_TIERS.find(function (tier) { return tier.quantity === quantity; }) : null;
  if (byQuantity) return byQuantity.name;
  return QUOTE_PRINT_PRODUCT.name;
}

function vatOf(value) {
  if (value === 'included' || value === 'excluded') return value;
  return QUOTE_PRINT_TERMS.vat;
}

function shippingOf(value) {
  if (value === 'included' || value === 'excluded') return value;
  return QUOTE_PRINT_TERMS.shipping;
}

/**
 * 저장된 견적 행 하나 → KORUAL B2B 견적서 값.
 * 견적번호(request_code)가 없으면 견적서가 아니다 → null.
 *
 * @returns {{title:string, subtitle:string, code:string, statusLabel:string,
 *            issuer:object, meta:Array<{label:string, value:string}>,
 *            recipient:Array<{label:string, value:string}>,
 *            item:{sku:string, name:string, spec:string, quantityText:string, unitPriceText:string, amountText:string},
 *            totals:Array<{label:string, value:string, strong:boolean}>,
 *            delivery:Array<{label:string, value:string}>,
 *            terms:string[], note:string}|null}
 */
export function buildQuoteSheet(input) {
  if (!isPlainObject(input)) return null;
  const code = cleanText(input.request_code, 60);
  if (!code) return null;

  const issuedDate = kstDateText(input.created_at);
  const storedValidUntil = dateOnly(input.valid_until);
  const validUntil = storedValidUntil || (issuedDate ? addDaysToDate(issuedDate, QUOTE_PRINT_TERMS.quote_valid_days) : '');
  const validDays = issuedDate && validUntil ? daysBetweenDates(issuedDate, validUntil) : null;

  const quantity = positiveInt(input.quantity);
  let amount = positiveInt(input.total_amount);
  let unitAmount = positiveInt(input.unit_amount);
  if (unitAmount === null && amount !== null && quantity !== null) unitAmount = Math.round(amount / quantity);
  if (amount === null && unitAmount !== null && quantity !== null) amount = unitAmount * quantity;

  const sku = cleanText(input.sku, 60);
  const vat = vatOf(input.vat);
  const shipping = shippingOf(input.shipping);
  const leadDays = positiveInt(input.lead_time_business_days) || QUOTE_PRINT_TERMS.lead_time_business_days;

  const amountText = wonText(amount);
  const vatText = vat === 'excluded' ? '별도 (VAT 별도)' : '포함 (VAT 포함)';
  const totalText = wonText(amount) === QUOTE_MISSING
    ? QUOTE_MISSING
    : amountText + (vat === 'excluded' ? ' (VAT 별도)' : ' (VAT 포함)');

  const terms = [
    vat === 'excluded' ? '부가세(VAT) 별도' : '부가세(VAT) 포함',
    shipping === 'included' ? '배송비 포함' : '배송비 별도',
    '결제 후 ' + leadDays + '영업일 출고',
    validDays === null ? '견적 유효기간 확인 중' : '견적 유효 ' + validDays + '일 (' + validUntil + '까지)',
    '입금 계좌: ' + QUOTE_ACCOUNT_NOTE
  ];

  const status = cleanText(input.status, 20).toUpperCase();
  const statusLabel = status ? (QUOTE_STATUS_LABELS[status] || status) : QUOTE_MISSING;
  const desiredDate = dateOnly(input.desired_date);
  const memo = cleanText(input.memo, 300);

  return {
    title: '견적서',
    subtitle: vat === 'excluded' ? 'QUOTATION · VAT 별도' : 'QUOTATION · VAT 포함',
    code: code,
    statusLabel: statusLabel,
    issuer: Object.assign({}, QUOTE_ISSUER),
    meta: [
      { label: '견적번호', value: code },
      { label: '발행일', value: issuedDate || QUOTE_MISSING },
      { label: '유효기간', value: validUntil ? validUntil + (validDays === null ? '' : ' (' + validDays + '일)') : QUOTE_MISSING },
      { label: '상태', value: statusLabel }
    ],
    recipient: [
      { label: '공급받는 곳', value: cleanText(input.company, 60) || QUOTE_MISSING },
      { label: '담당자', value: cleanText(input.contact_name, 30) || QUOTE_MISSING },
      { label: '연락처', value: cleanText(input.phone, 24) || QUOTE_MISSING },
      { label: '납품 지역', value: cleanText(input.region, 100) || QUOTE_MISSING }
    ],
    item: {
      sku: sku || QUOTE_MISSING,
      name: itemNameFor(sku, quantity),
      spec: QUOTE_PRINT_PRODUCT.spec,
      quantityText: quantity === null ? QUOTE_MISSING : quantity + '장',
      unitPriceText: wonText(unitAmount),
      amountText: amountText
    },
    totals: [
      { label: '공급가액', value: amountText, strong: true },
      { label: '부가세', value: vatText, strong: false },
      { label: '합계', value: totalText, strong: true }
    ],
    delivery: [
      { label: '희망 납기일', value: desiredDate || cleanText(input.desired_date, 10) || QUOTE_MISSING },
      { label: '메모', value: memo || QUOTE_MISSING }
    ],
    terms: terms,
    note: QUOTE_NOTE
  };
}
