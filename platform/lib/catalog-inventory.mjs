/* 카탈로그 재고 오버레이 — 운영시트 `Inventory`가 Supabase `catalog_inventory`를
 * 거쳐 `/api/catalog`와 `/operator/api/catalog`에 반영되는 한 경로.
 *
 * Why an overlay and not edits to `catalog.mjs`: 2026-12-25에 재고 0을 맞추려고
 * 카탈로그 상태를 코드에서 손으로 고쳤고(PR #98), 재고가 들어오거나 다시
 * 떨어질 때마다 같은 PR이 필요했다. 가격·원가·B2B 단가표는 사람이 승인한
 * 사실이라 여전히 코드가 가진다. 오직 재고에서 나오는 값(availability, 구매
 * 상태, 재고 메모)만 테이블에서 읽어 덮어쓴다.
 *
 * Fail-safe: 환경이 없거나 테이블이 아직 없거나(마이그레이션 전) DB가 느리거나
 * 오류를 내면 **정적 카탈로그를 그대로** 돌려준다. 상품 페이지가 DB 장애로
 * 가격을 잃는 일은 없어야 한다. 응답의 `inventory.source`·`reason`이 어느
 * 쪽이 쓰였는지 말해 준다.
 *
 * 서비스 키는 서버에서만 쓰고 응답에 싣지 않는다. 테스트는 fetchImpl/env/
 * timeoutMs를 주입한다 — 네트워크 없이 모든 분기를 지나간다.
 */

import { publicCatalog, operatorCatalog, applyInventoryOverlay } from './catalog.mjs';

export const CATALOG_INVENTORY_TABLE = 'catalog_inventory';
export const CATALOG_INVENTORY_SELECT = 'sku,sheet_status,availability,updated_at';
/** 짧게 기다린다: 이 값이 지나면 오버레이 없이 정적 카탈로그를 낸다. */
export const DEFAULT_INVENTORY_TIMEOUT_MS = 800;

function supabaseConfig(env) {
  const rawUrl = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const key = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY || '').trim();
  if (!rawUrl || !key) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    const endpoint = new URL(
      '/rest/v1/' + CATALOG_INVENTORY_TABLE + '?select=' + CATALOG_INVENTORY_SELECT + '&order=sku.asc&limit=50',
      parsed
    ).toString();
    return { endpoint: endpoint, key: key };
  } catch (error) {
    return null;
  }
}

/**
 * @param {object} [options] { env, fetchImpl, timeoutMs }
 * @returns {{configured:boolean, endpoint:string|null, read:Function}}
 */
export function createInventoryOverlayReader(options) {
  const input = options || {};
  const env = input.env || process.env;
  const fetchImpl = input.fetchImpl || function () { return globalThis.fetch.apply(null, arguments); };
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_INVENTORY_TIMEOUT_MS;
  const config = supabaseConfig(env);

  return {
    configured: Boolean(config),
    endpoint: config ? config.endpoint : null,

    /** @returns {Promise<{ok:true, rows:Array}|{ok:false, code:string, rows:Array, status?:number|null}>} */
    async read() {
      if (!config) return { ok: false, code: 'OVERLAY_NOT_CONFIGURED', rows: [] };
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
        const code = name === 'TimeoutError' || name === 'AbortError' ? 'OVERLAY_TIMEOUT' : 'OVERLAY_UNAVAILABLE';
        return { ok: false, code: code, rows: [] };
      }
      if (!response || !response.ok) {
        return { ok: false, code: 'OVERLAY_UNAVAILABLE', status: response ? response.status : null, rows: [] };
      }
      let rows;
      try {
        rows = await response.json();
      } catch (error) {
        return { ok: false, code: 'OVERLAY_INVALID', rows: [] };
      }
      if (!Array.isArray(rows)) return { ok: false, code: 'OVERLAY_INVALID', rows: [] };
      return { ok: true, rows: rows };
    }
  };
}

function withFallback(base, result) {
  const code = result && typeof result.code === 'string' ? result.code : 'OVERLAY_UNAVAILABLE';
  return Object.assign({}, base, { inventory: { source: 'static_catalog', synced_at: null, reason: code } });
}

async function mergedWithRows(base, options) {
  const reader = createInventoryOverlayReader(options);
  // read() itself never rejects: every fetch/parse failure comes back as a code.
  const result = await reader.read();
  if (result.ok !== true) return { payload: withFallback(base, result), rows: [] };
  const payload = applyInventoryOverlay(base, result.rows);
  if (payload.inventory && payload.inventory.source === 'static_catalog') {
    payload.inventory = Object.assign({}, payload.inventory, {
      reason: result.rows.length === 0 ? 'OVERLAY_EMPTY' : 'OVERLAY_NO_USABLE_ROWS'
    });
  }
  return { payload: payload, rows: result.rows };
}

function merged(base, options) {
  return mergedWithRows(base, options).then(function (out) { return out.payload; });
}

/** Public catalogue for `/api/catalog` — overlay applied when available, static otherwise. */
export function loadPublicCatalog(options) {
  return merged(publicCatalog(), options);
}

/**
 * `/api/catalog/feed`용 — `loadPublicCatalog`와 같은 결과에 오버레이 행까지 돌려준다.
 * 행의 `updated_at`은 SKU별 `updated_at`에만 쓰고, 행이 없으면 빈 배열이다.
 * @returns {Promise<{payload:object, rows:Array}>}
 */
export function loadPublicCatalogWithRows(options) {
  return mergedWithRows(publicCatalog(), options);
}

/** Operator catalogue for `/operator/api/catalog` — same overlay, economics kept. */
export function loadOperatorCatalog(options) {
  return merged(operatorCatalog(), options);
}
