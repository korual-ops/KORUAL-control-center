/* /cc 재입고 알림 대기 — 순수 변환 (DOM·네트워크·저장소 없음)
 *
 * `GET /api/operator/restock-waitlist`가 돌려준 대기 현황(대기·알림 보냄·취소 건수,
 * SKU별 대기 인원, 최근 신청 목록 — 연락처는 서버가 이미 마스킹)을 02 주문·물류·재고의
 * 「재입고 알림 대기」 블록이 그대로 그릴 수 있는 값으로 바꾼다.
 * 행의 「처리」 버튼(알림 보냄·취소 후 즉시 삭제)이 쓰는 `restockRowActions`와
 * `restockActionOutcome`도 여기 있다 — 버튼을 누를 수 있는 상태와 결과 문구는 서버 규칙과 같다.
 * 처리방침: "알림 발송을 마치거나 신청을 취소하면 그때 바로 삭제합니다" — 두 버튼 모두 행을 즉시 삭제한다.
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
  notified: '알림 보냄',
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

/* ---- 운영자 상태 변경 (PATCH /api/operator/restock-waitlist/:id) ------------
 * 행의 「처리」 버튼은 이 두 함수만 쓴다. 서버(restock-waitlist.mjs의
 * planRestockTransition)와 같은 전이만 열고, 응답은 같은 문구로 바꾼다.
 */

/**
 * 행 상태별로 운영자가 누를 수 있는 처리 버튼. 두 버튼 모두 누르면 연락처를 즉시 삭제하므로
 * destructive(확인 상자 뒤 실행)다.
 *  - waiting  : 알림 보냄(notified — 발송 처리와 동시에 즉시 삭제) · 취소·삭제(cancelled — 즉시 삭제)
 *  - notified : 취소·삭제(cancelled) — 이전 코드가 남긴 notified 행의 정리
 *  - cancelled: 취소·삭제(cancelled) — 이전 코드가 남긴 cancelled 행의 정리
 * 모르는 상태에는 버튼을 열지 않는다.
 * @returns {Array<{status:string, label:string, destructive:boolean, confirm:string}>}
 */
export function restockRowActions(status) {
  var s = text(status, 20).toLowerCase();
  var cancel = {
    status: 'cancelled', label: '취소·삭제', destructive: true,
    confirm: '이 신청을 취소하고 연락처를 즉시 삭제할까요? 되돌릴 수 없습니다.'
  };
  if (s === 'waiting') {
    return [
      {
        status: 'notified', label: '알림 보냄', destructive: true,
        confirm: '알림을 보낸 것으로 처리하고 연락처를 즉시 삭제할까요? 되돌릴 수 없습니다.'
      },
      cancel
    ];
  }
  if (s === 'notified' || s === 'cancelled') {
    return [cancel];
  }
  return [];
}

/**
 * `PATCH /api/operator/restock-waitlist/:id` 응답을 운영자가 읽을 문구로 바꾼다.
 * 200이라도 ok:true가 아니면 성공으로 보지 않는다. 두 처리(알림 보냄·취소) 모두
 * 서버가 행을 지우므로 성공 응답은 deleted:true를 싣는다.
 * @returns {{ok:boolean, kind:'notified'|'cancelled'|'unchanged'|'auth'|'error', message:string}}
 */
export function restockActionOutcome(statusCode, body) {
  var b = isPlainObject(body) ? body : {};
  if (statusCode === 200 && b.ok === true) {
    if (b.notified === true || b.status === 'notified') {
      return {
        ok: true, kind: 'notified',
        message: b.deleted === true
          ? '알림 보냄으로 처리하고 연락처를 즉시 삭제했습니다.'
          : '알림 보냄으로 처리했습니다.'
      };
    }
    if (b.deleted === true || b.status === 'cancelled') {
      return { ok: true, kind: 'cancelled', message: '신청을 취소하고 연락처를 즉시 삭제했습니다.' };
    }
    if (b.changed === false) {
      return { ok: true, kind: 'unchanged', message: '이미 처리된 신청입니다. 새로고침해 주세요.' };
    }
    return { ok: true, kind: 'unchanged', message: '처리했습니다. 새로고침해 주세요.' };
  }
  if (statusCode === 401) return { ok: false, kind: 'auth', message: '로그인이 만료되었습니다. 다시 로그인해 주세요.' };
  if (statusCode === 403) return { ok: false, kind: 'error', message: '이 계정 권한으로는 상태를 바꿀 수 없습니다(ADMIN·MANAGER 전용).' };
  if (statusCode === 404) return { ok: false, kind: 'error', message: '이미 삭제되었거나 없는 신청입니다. 새로고침해 주세요.' };
  if (statusCode === 409) return { ok: false, kind: 'error', message: '지금 상태에서는 바꿀 수 없습니다. 새로고침 후 다시 시도해 주세요.' };
  var code = text(b.error, 60) || ('HTTP_' + statusCode);
  if (statusCode === 503) {
    return { ok: false, kind: 'error', message: '서버가 처리하지 못했습니다(' + code + '). 반영됐는지 새로고침해 확인해 주세요.' };
  }
  return { ok: false, kind: 'error', message: '처리하지 못했습니다 (' + code + ').' };
}
