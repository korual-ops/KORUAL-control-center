/* /cc 재입고 알림 대기 — 순수 변환 (DOM·네트워크·저장소 없음)
 *
 * `GET /api/operator/restock-waitlist`가 돌려준 대기 현황(대기·알림 발송·취소 건수,
 * SKU별 대기 인원, 최근 신청 목록 — 연락처는 서버가 이미 마스킹)을 02 주문·물류·재고의
 * 「재입고 알림 대기」 블록이 그대로 그릴 수 있는 값으로 바꾼다.
 *
 * 원칙:
 * - 응답이 없거나 ok !== true면 '불러오지 못했습니다'로 구분한다.
 * - available:false(테이블 미적용·DB 미연결)이면 0을 채우지 않고 KPI는 null('—'),
 *   이유 코드 메모를 낸다.
 * - 신청이 0건이면 빈 상태 문구를 낸다.
 * - 모르는 SKU·상태는 버리고, 연락처는 응답이 이미 마스킹한 문자열만 그대로 싣는다
 *   (이 화면은 원문 연락처를 받지도, 만들지도 않는다).
 */

export const RESTOCK_UNAVAILABLE_MESSAGE = '재입고 알림 대기를 불러오지 못했습니다.';
export const RESTOCK_EMPTY_MESSAGE = '아직 재입고 알림 신청이 없습니다.';
export const RESTOCK_ROWS_LIMIT = 20;

/** 품절 SKU 3종의 구성 이름 — platform/lib/catalog.mjs VARIANTS와 같다(테스트가 대조). */
export const RESTOCK_SKUS = Object.freeze([
  Object.freeze({ sku: 'P000000N', label: '1장(케이스 포함)' }),
  Object.freeze({ sku: 'P000000N-2', label: '2장 세트' }),
  Object.freeze({ sku: 'P000000N-4', label: '4장 세트' })
]);

export const RESTOCK_STATUS_LABELS = Object.freeze({
  waiting: '대기',
  notified: '알림 발송',
  cancelled: '취소'
});

export const RESTOCK_CONTACT_LABELS = Object.freeze({
  email: '이메일',
  phone: '휴대폰'
});

function text(value, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (!max || s.length <= max) return s;
  return s.slice(0, max);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isoOrEmpty(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw || raw.length > 40) return '';
  const time = Date.parse(raw);
  if (!Number.isFinite(time)) return '';
  return new Date(time).toISOString();
}

function countOrNull(value) {
  if (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0 && value <= 1000000) return value;
  return null;
}

/** 실패·빈 상태의 이유 코드를 사람이 읽는 메모로 바꾼다. 모르는 코드는 빈 문자열. */
export function restockReasonNote(reason) {
  switch (text(reason, 60)) {
    case 'RESTOCK_WAITLIST_TABLE_MISSING':
      return 'Supabase restock_waitlist 테이블이 아직 없습니다 — 마이그레이션 20261227_restock_waitlist_v1.sql 적용 후 표시됩니다.';
    case 'RESTOCK_WAITLIST_NOT_CONFIGURED':
      return 'Supabase 환경변수가 없어 재입고 알림 대기를 읽지 못했습니다.';
    case 'RESTOCK_WAITLIST_TIMEOUT':
      return 'Supabase 응답이 늦어 재입고 알림 대기를 읽지 못했습니다.';
    case 'RESTOCK_WAITLIST_UNAVAILABLE':
      return 'Supabase에 연결하지 못해 재입고 알림 대기를 읽지 못했습니다.';
    case 'RESTOCK_WAITLIST_INVALID':
      return '재입고 알림 대기 응답을 해석하지 못했습니다.';
    case 'RESTOCK_WAITLIST_EMPTY':
      return '아직 재입고 알림 신청이 없습니다.';
    case 'ROLE_FORBIDDEN':
      return '이 계정 권한으로는 재입고 알림 대기를 볼 수 없습니다(ADMIN·MANAGER 전용).';
    default:
      return '';
  }
}

function skuLabel(sku) {
  const known = RESTOCK_SKUS.find(function (row) { return row.sku === sku; });
  return known ? known.label : sku;
}

function itemView(raw) {
  if (!isPlainObject(raw)) return null;
  const sku = text(raw.sku, 40);
  const known = RESTOCK_SKUS.some(function (row) { return row.sku === sku; });
  if (!known) return null;
  const status = text(raw.status, 20).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(RESTOCK_STATUS_LABELS, status)) return null;
  const createdAt = isoOrEmpty(raw.created_at);
  if (!createdAt) return null;
  const contactType = text(raw.contact_type, 10).toLowerCase();
  const contact = text(raw.contact, 120);
  return {
    id: countOrNull(raw.id),
    sku: sku,
    label: skuLabel(sku),
    contact: contact,
    contactLabel: Object.prototype.hasOwnProperty.call(RESTOCK_CONTACT_LABELS, contactType)
      ? RESTOCK_CONTACT_LABELS[contactType] : '',
    status: status,
    statusLabel: RESTOCK_STATUS_LABELS[status],
    createdAt: createdAt
  };
}

function emptyView(available, message, note) {
  return {
    available: available,
    hasData: false,
    message: message,
    note: note,
    checkedAt: '',
    truncated: false,
    kpis: { waiting: null, notified: null, cancelled: null, total: null },
    skus: RESTOCK_SKUS.map(function (row) { return { sku: row.sku, label: row.label, waiting: null }; }),
    items: [],
    stats: null
  };
}

/**
 * @param {object|null|undefined} body `GET /api/operator/restock-waitlist` 응답
 * @returns {{available:boolean, hasData:boolean, message:string, note:string, checkedAt:string,
 *            truncated:boolean,
 *            kpis:{waiting:number|null, notified:number|null, cancelled:number|null, total:number|null},
 *            skus:Array<{sku:string, label:string, waiting:number|null}>,
 *            items:Array<object>, stats:object|null}}
 */
export function restockWaitlistView(body) {
  const unusable = !isPlainObject(body) || body.ok !== true || !Array.isArray(body.items);
  if (unusable) {
    const reason = isPlainObject(body) ? body.reason : '';
    return emptyView(false, RESTOCK_UNAVAILABLE_MESSAGE, restockReasonNote(reason));
  }
  if (body.available !== true) {
    const note = restockReasonNote(body.reason) || RESTOCK_UNAVAILABLE_MESSAGE;
    const view = emptyView(false, RESTOCK_UNAVAILABLE_MESSAGE, note);
    view.checkedAt = isoOrEmpty(body.checked_at);
    return view;
  }

  const items = [];
  for (const raw of body.items) {
    const view = itemView(raw);
    if (view) items.push(view);
    if (items.length >= RESTOCK_ROWS_LIMIT) break;
  }

  const countIn = isPlainObject(body.count) ? body.count : {};
  const computed = { waiting: 0, notified: 0, cancelled: 0 };
  for (const item of items) computed[item.status] += 1;
  const waiting = countOrNull(countIn.waiting);
  const notified = countOrNull(countIn.notified);
  const cancelled = countOrNull(countIn.cancelled);
  const total = countOrNull(countIn.total);

  const serverSkus = Array.isArray(body.skus) ? body.skus : [];
  const skus = RESTOCK_SKUS.map(function (row) {
    const found = serverSkus.find(function (entry) { return isPlainObject(entry) && entry.sku === row.sku; });
    if (found) return { sku: row.sku, label: row.label, waiting: countOrNull(found.waiting) };
    // The server gave totals but no per-SKU rows: this SKU has nobody waiting.
    if (waiting !== null) return { sku: row.sku, label: row.label, waiting: 0 };
    if (!items.length) return { sku: row.sku, label: row.label, waiting: null };
    let n = 0;
    for (const item of items) {
      if (item.sku === row.sku && item.status === 'waiting') n += 1;
    }
    return { sku: row.sku, label: row.label, waiting: n };
  });

  const kpis = {
    waiting: waiting === null ? (items.length ? computed.waiting : null) : waiting,
    notified: notified === null ? (items.length ? computed.notified : null) : notified,
    cancelled: cancelled === null ? (items.length ? computed.cancelled : null) : cancelled,
    total: total === null ? (items.length ? items.length : null) : total
  };
  const hasData = items.length > 0 || (kpis.total !== null && kpis.total > 0) || (kpis.waiting !== null && kpis.waiting > 0);

  return {
    available: true,
    hasData: hasData,
    message: hasData ? '' : RESTOCK_EMPTY_MESSAGE,
    note: hasData ? '' : (restockReasonNote(body.reason) || RESTOCK_EMPTY_MESSAGE),
    checkedAt: isoOrEmpty(body.checked_at),
    truncated: body.truncated === true,
    kpis: kpis,
    skus: skus,
    items: items,
    stats: { shown: items.length }
  };
}
