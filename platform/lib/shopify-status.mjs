/* Shopify 연동 현황 — `/cc` 04 채널·마케팅의 'Shopify 스토어' 블록이 보는 한 경로.
 *
 * 값은 두 곳에서 나온다: Shopify Admin API(상품 수·공개 상품)와 워크스페이스
 * state 파일(위탁 대기열 pending·마진 가드 마지막 실행·마지막 주문 폴링 시각).
 * Vercel 함수는 워크스페이스 파일을 읽을 수 없고 Shopify Admin API 토큰은
 * 하루가 지나면 만료된다(client_credentials). 그래서 워크스페이스의
 * `work/sync_shopify_status.py`가 토큰을 갱신해 두 곳을 읽어 Supabase
 * `shopify_status`의 한 행(id = 1)에 스냅샷을 upsert하고, 이 모듈은 그 행을
 * 짧게(800 ms) 읽어 화면 모양으로 바꾼다.
 *
 * Fail-safe: 환경이 없거나, 테이블이 아직 없거나(마이그레이션 전), DB가 느리거나
 * 오류를 내면 **숫자 없음(null)** 과 이유 코드를 돌려준다. 화면은 null을 '—'로
 * 그리고 0으로 채우지 않는다. Shopify 현황은 부가적인 카드라 DB 장애로 /cc
 * 전체가 깨지면 안 된다. `source`·`reason`이 왜 값이 없는지 말해 준다.
 *
 * 서비스 키는 서버에서만 쓰고 응답에 싣지 않는다. 테스트는 fetchImpl/env/
 * timeoutMs/now를 주입한다 — 네트워크 없이 모든 분기를 지나간다.
 */

export const SHOPIFY_STATUS_TABLE = 'shopify_status';
export const SHOPIFY_STATUS_SELECT = [
  'id', 'shop', 'products_total', 'products_published', 'queue_pending', 'last_order_poll_at',
  'margin_guard_at', 'margin_guard_ok', 'margin_guard_apply', 'margin_guard_changes',
  'margin_guard_skipped', 'margin_guard_min_margin', 'synced_at'
].join(',');
/** 단일 행 고정 키. 마이그레이션의 check (id = 1)과 같다. */
export const SHOPIFY_STATUS_ROW_ID = 1;
/** 짧게 기다린다: 이 값이 지나면 숫자 없이 이유 코드로 답한다. */
export const DEFAULT_SHOPIFY_STATUS_TIMEOUT_MS = 800;

function supabaseConfig(env) {
  const rawUrl = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const key = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY || '').trim();
  if (!rawUrl || !key) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    const endpoint = new URL(
      '/rest/v1/' + SHOPIFY_STATUS_TABLE
        + '?select=' + SHOPIFY_STATUS_SELECT
        + '&id=eq.' + SHOPIFY_STATUS_ROW_ID
        + '&limit=1',
      parsed
    ).toString();
    return { endpoint: endpoint, key: key };
  } catch (error) {
    return null;
  }
}

function text(value, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (!s) return '';
  return max && s.length > max ? s.slice(0, max) : s;
}

/** 0 이상의 정수만 숫자로 본다. 그 밖(음수·소수·문자·null)은 null. */
function toCount(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^\d{1,9}$/.test(value.trim())) return Number(value.trim());
  return null;
}

/** `0.3`·`0.8000` 같은 마진율(0~1)만 숫자로 본다. */
function toMargin(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1) return null;
  return n;
}

/** `at`을 UTC ISO-8601 문자열로 맞춘다. 시각을 읽을 수 없으면 null. */
function toIso(value) {
  const raw = text(value);
  if (!raw) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function toBool(value) {
  return typeof value === 'boolean' ? value : null;
}

/**
 * DB 행(또는 같은 모양의 객체)을 화면이 쓰는 모양으로 줄인다. 숫자·시각·불리언
 * 칸은 각각 검사해 잘못된 값은 null로 두고(0으로 바꾸지 않는다), 아무 값도 없으면
 * null을 돌려준다.
 */
export function normalizeShopifyStatusRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;

  const shop = text(row.shop, 120) || null;
  const productsTotal = toCount(row.products_total);
  const productsPublished = toCount(row.products_published);
  const queuePending = toCount(row.queue_pending);
  const lastPollAt = toIso(row.last_order_poll_at);

  const marginAt = toIso(row.margin_guard_at);
  const marginOk = toBool(row.margin_guard_ok);
  const marginApply = toBool(row.margin_guard_apply);
  const marginChanges = toCount(row.margin_guard_changes);
  const marginSkipped = toCount(row.margin_guard_skipped);
  const marginMinMargin = toMargin(row.margin_guard_min_margin);
  const hasMargin = marginAt !== null || marginOk !== null || marginApply !== null
    || marginChanges !== null || marginSkipped !== null || marginMinMargin !== null;
  const marginGuard = hasMargin ? {
    at: marginAt,
    ok: marginOk,
    apply: marginApply,
    changes: marginChanges,
    skipped: marginSkipped,
    min_margin: marginMinMargin
  } : null;

  const hasAny = productsTotal !== null || productsPublished !== null || queuePending !== null
    || lastPollAt !== null || marginGuard !== null;
  if (!hasAny) return null;

  return {
    shop: shop,
    products: { total: productsTotal, published: productsPublished },
    orders: { queue_pending: queuePending, last_poll_at: lastPollAt },
    margin_guard: marginGuard,
    synced_at: toIso(row.synced_at)
  };
}

/**
 * @param {object} [options] { env, fetchImpl, timeoutMs }
 * @returns {{configured:boolean, endpoint:string|null, read:Function}}
 */
export function createShopifyStatusReader(options) {
  const input = options || {};
  const env = input.env || process.env;
  const fetchImpl = input.fetchImpl || function () { return globalThis.fetch.apply(null, arguments); };
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_SHOPIFY_STATUS_TIMEOUT_MS;
  const config = supabaseConfig(env);

  return {
    configured: Boolean(config),
    endpoint: config ? config.endpoint : null,

    /** @returns {Promise<{ok:true, rows:Array}|{ok:false, code:string, status?:number|null}>} */
    async read() {
      if (!config) return { ok: false, code: 'SHOPIFY_STATUS_NOT_CONFIGURED' };
      let response;
      try {
        const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(timeoutMs)
          : undefined;
        response = await fetchImpl(config.endpoint, {
          method: 'GET',
          headers: {
            apikey: config.key,
            Authorization: 'Bearer ' + config.key,
            Accept: 'application/json'
          },
          redirect: 'error',
          signal: signal
        });
      } catch (error) {
        const name = String(error && error.name || '');
        const code = name === 'TimeoutError' || name === 'AbortError' ? 'SHOPIFY_STATUS_TIMEOUT' : 'SHOPIFY_STATUS_UNAVAILABLE';
        return { ok: false, code: code };
      }
      if (!response || !response.ok) {
        let body = null;
        try {
          if (response && typeof response.json === 'function') body = await response.json();
        } catch (error) {
          body = null;
        }
        const tableMissing = Boolean(
          body && typeof body === 'object' &&
          (body.code === 'PGRST205' || /schema cache/i.test(String(body.message || '')))
        );
        if (tableMissing || (response && response.status === 404)) {
          return { ok: false, code: 'SHOPIFY_STATUS_TABLE_MISSING', status: response ? response.status : null };
        }
        return { ok: false, code: 'SHOPIFY_STATUS_UNAVAILABLE', status: response ? response.status : null };
      }
      let rows;
      try {
        rows = await response.json();
      } catch (error) {
        return { ok: false, code: 'SHOPIFY_STATUS_INVALID' };
      }
      if (!Array.isArray(rows)) return { ok: false, code: 'SHOPIFY_STATUS_INVALID' };
      return { ok: true, rows: rows };
    }
  };
}

/** 값이 없을 때의 빈 응답. 모든 숫자·시각은 null이고 화면은 '—'로 그린다. */
export function emptyShopifyStatusView(reason, nowMs) {
  const at = typeof nowMs === 'number' ? new Date(nowMs) : new Date();
  return {
    ok: true,
    source: 'unavailable',
    reason: reason || 'SHOPIFY_STATUS_NOT_CONFIGURED',
    checked_at: at.toISOString(),
    shop: null,
    products: { total: null, published: null },
    orders: { queue_pending: null, last_poll_at: null },
    margin_guard: null,
    synced_at: null
  };
}

/**
 * `/api/operator/shopify-status` 응답을 만든다. 어떤 실패도 던지지 않고
 * 숫자 없는 응답과 이유 코드로 답한다.
 * @param {object} [options] { env, fetchImpl, timeoutMs, now }
 */
export async function loadShopifyStatusView(options) {
  const input = options || {};
  const clock = typeof input.now === 'function' ? input.now : function () { return Date.now(); };
  const checkedAt = new Date(clock()).toISOString();
  const reader = createShopifyStatusReader(input);
  const result = await reader.read();
  if (result.ok !== true) {
    return emptyShopifyStatusView(result.code || 'SHOPIFY_STATUS_UNAVAILABLE', clock());
  }
  const row = normalizeShopifyStatusRow(result.rows[0]);
  if (!row) return emptyShopifyStatusView('SHOPIFY_STATUS_EMPTY', clock());
  return {
    ok: true,
    source: 'shopify_status',
    reason: null,
    checked_at: checkedAt,
    shop: row.shop,
    products: row.products,
    orders: row.orders,
    margin_guard: row.margin_guard,
    synced_at: row.synced_at
  };
}
