/* /cc Shopify 스토어 연동 현황 — 순수 변환 (DOM·네트워크·저장소 없음)
 *
 * `GET /api/operator/shopify-status`가 돌려준 스냅샷(상품 수·공개 상품·위탁
 * 대기열 pending·마진 가드 마지막 실행·마지막 주문 폴링 시각)을 화면이 그대로
 * 그릴 수 있는 값으로 바꾼다.
 *
 * 원칙:
 * - 값이 없으면(null) 0으로 채우지 않고 그대로 null로 둔다. 화면이 '—'로 그린다.
 *   스냅샷이 실제로 0을 말하면(예: 위탁 대기 0건) 그 0은 숫자로 남긴다.
 * - API가 오류를 냈을 때(응답 없음·ok !== true)는 '불러오지 못했습니다'로 구분한다.
 * - `source`·`reason`은 왜 값이 없는지 한 줄 메모로 남긴다.
 */

export const SHOPIFY_UNAVAILABLE_MESSAGE = 'Shopify 연동 현황을 불러오지 못했습니다.';
export const SHOPIFY_EMPTY_NOTE = '아직 동기화된 Shopify 상태 스냅샷이 없습니다.';

function text(value, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (!max || s.length <= max) return s;
  return s.slice(0, max);
}

function countOrNull(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && Number.isInteger(value)) return value;
  return null;
}

function boolOrNull(value) {
  return typeof value === 'boolean' ? value : null;
}

function marginOrNull(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) return null;
  return value;
}

/** 실패·빈 상태의 이유 코드를 사람이 읽는 메모로 바꾼다. 모르는 코드는 빈 문자열. */
export function shopifyReasonNote(reason) {
  switch (text(reason)) {
    case 'SHOPIFY_STATUS_TABLE_MISSING':
      return 'Supabase shopify_status 테이블이 아직 없습니다 — 마이그레이션 SQL 적용·동기화 후 표시됩니다.';
    case 'SHOPIFY_STATUS_NOT_CONFIGURED':
      return 'Supabase 환경변수가 없어 Shopify 연동 현황을 읽지 못했습니다.';
    case 'SHOPIFY_STATUS_TIMEOUT':
      return 'Supabase 응답이 늦어 Shopify 연동 현황을 읽지 못했습니다.';
    case 'SHOPIFY_STATUS_UNAVAILABLE':
      return 'Supabase에 연결하지 못해 Shopify 연동 현황을 읽지 못했습니다.';
    case 'SHOPIFY_STATUS_INVALID':
      return 'Shopify 연동 현황 응답을 해석하지 못했습니다.';
    case 'SHOPIFY_STATUS_EMPTY':
      return SHOPIFY_EMPTY_NOTE;
    default:
      return '';
  }
}

function emptyView(available, note) {
  return {
    available: available,
    hasData: false,
    message: SHOPIFY_UNAVAILABLE_MESSAGE,
    note: note,
    checkedAt: '',
    syncedAt: '',
    shop: '',
    products: { total: null, published: null },
    orders: { pending: null, lastPollAt: '' },
    marginGuard: null
  };
}

/**
 * @param {object|null|undefined} body `/api/operator/shopify-status` 응답
 * @returns {{available:boolean, hasData:boolean, message:string, note:string,
 *            checkedAt:string, syncedAt:string, shop:string,
 *            products:{total:number|null, published:number|null},
 *            orders:{pending:number|null, lastPollAt:string},
 *            marginGuard:{at:string, ok:boolean|null, apply:boolean|null,
 *                         changes:number|null, skipped:number|null, minMargin:number|null}|null}}
 */
export function shopifyStatusView(body) {
  const unusable = !body || typeof body !== 'object' || body.ok !== true;
  if (unusable) {
    return emptyView(false, shopifyReasonNote(body && typeof body === 'object' ? body.reason : ''));
  }

  const productsIn = body.products && typeof body.products === 'object' ? body.products : {};
  const ordersIn = body.orders && typeof body.orders === 'object' ? body.orders : {};
  const marginIn = body.margin_guard && typeof body.margin_guard === 'object' ? body.margin_guard : null;

  const products = {
    total: countOrNull(productsIn.total),
    published: countOrNull(productsIn.published)
  };
  const orders = {
    pending: countOrNull(ordersIn.queue_pending),
    lastPollAt: text(ordersIn.last_poll_at)
  };
  const marginGuard = marginIn ? {
    at: text(marginIn.at),
    ok: boolOrNull(marginIn.ok),
    apply: boolOrNull(marginIn.apply),
    changes: countOrNull(marginIn.changes),
    skipped: countOrNull(marginIn.skipped),
    minMargin: marginOrNull(marginIn.min_margin)
  } : null;

  const hasData = products.total !== null || products.published !== null || orders.pending !== null
    || orders.lastPollAt !== '' || (marginGuard !== null && (
      marginGuard.at !== '' || marginGuard.changes !== null || marginGuard.skipped !== null
    ));

  return {
    available: true,
    hasData: hasData,
    message: '',
    note: hasData ? '' : (shopifyReasonNote(body.reason) || SHOPIFY_EMPTY_NOTE),
    checkedAt: text(body.checked_at),
    syncedAt: text(body.synced_at),
    shop: text(body.shop, 120),
    products: products,
    orders: orders,
    marginGuard: marginGuard
  };
}
