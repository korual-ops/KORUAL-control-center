/* 공개 상품 피드 — `/api/catalog/feed`.
 *
 * `/api/catalog`은 상품 페이지가 그리는 원본 카탈로그(가격 근거·B2B 단가표·재고
 * 메모 포함)다. 이 피드는 같은 카탈로그를 외부 피드 소비자(가격 비교·쇼핑 채널·
 * 정산 도구)가 바로 읽는 표준 JSON 모양으로 줄인다: 상품·옵션별 sku, title, price,
 * currency, availability, stock, url, updated_at.
 *
 * 소스는 `/api/catalog`와 한 곳이다 — `catalog.mjs`(가격) + `catalog-inventory.mjs`
 * (catalog_inventory 재고 오버레이, 800ms 타임아웃 fail-safe). DB가 느리거나 오류를
 * 내면 정적 카탈로그 기준으로 200을 돌려준다.
 *
 * 원칙
 *  - 공개 필드만 싣는다. 원가(unit_cost)·수수료·공헌이익·마진·내부 플래그·
 *    sheet_status는 피드에 들어가지 않는다(허용 목록으로만 조립한다).
 *  - 모르는 값은 0으로 채우지 않는다. `catalog_inventory`는 재고 상태(availability)만
 *    가지고 재고 수량 열이 없으므로 `stock`은 null이다.
 *  - `availability`는 `in_stock` 또는 `sold_out` 둘 중 하나다. 판매 준비 중(preparing)인
 *    옵션은 지금 살 수 없으므로 `sold_out`으로 내고, 원래 값은 `catalog_availability`에
 *    남긴다.
 *  - B2B 단가표(견적 전용)는 피드에 넣지 않는다. 견적 가격은 사람이 회신한다.
 *  - `inventory.synced_at`은 재고 **값이 마지막으로 바뀐** 시각(`catalog_inventory.updated_at`),
 *    `inventory.checked_at`은 2시간 주기 통합 점검(`pilot_dryrun.py`가 `pilot_log`에
 *    남기는 성공 기록)이 재고 동기화를 **마지막으로 확인한** 시각이다.
 *    `sync_catalog_inventory.py`는 값이 바뀐 SKU만 upsert하므로 `synced_at`은 멈춰 있을
 *    수 있고, 30분마다 도는 실제 동기화는 `pilot_log`에 기록하지 않으므로 `checked_at`은
 *    최대 2시간까지 늦을 수 있다. `checked_at`은 최신 성공 기록의 `at`(UTC ISO)이다 —
 *    조회는 피드 오버레이와 **병렬로** 돌고 800ms 타임아웃 fail-safe라,
 *    실패·미설정·기록 없음이면 `null`이며 피드의 나머지는 그대로 200이다.
 */

import { loadPublicCatalogWithRows } from './catalog-inventory.mjs';
import { loadLatestPilotOkAt } from './pilot-log.mjs';

export const FEED_VERSION = '1';
export const FEED_CURRENCY = 'KRW';
export const FEED_SUPPORTED_FORMATS = Object.freeze(['json']);
/** catalog_inventory에는 재고 수량 열이 없다 — 모르는 수량을 0으로 적지 않는다. */
export const FEED_STOCK_UNKNOWN = null;

export const FEED_NOTES = Object.freeze([
  '가격은 원화(KRW) 기준의 B2C 옵션만 싣습니다. B2B 단가는 견적 전용이라 피드에 넣지 않습니다.',
  'availability는 in_stock 또는 sold_out입니다. 판매 준비 중(preparing)인 옵션은 지금 살 수 없어 sold_out이며 catalog_availability에 원래 값을 남깁니다.',
  'stock은 catalog_inventory에 재고 수량이 없어 알 수 없는 값(null)으로 둡니다 — 확인하지 않은 수량을 0으로 채우지 않습니다.',
  'inventory.synced_at은 재고 값이 마지막으로 바뀐 시각, inventory.checked_at은 2시간 주기 통합 점검(pilot_log)이 재고 동기화를 마지막으로 확인한 시각입니다. 30분 재고 동기화는 값이 바뀔 때만 기록되므로 checked_at은 최대 2시간 늦을 수 있으며, 확인 시각을 몰라도 null로 표시합니다.'
]);

/** 카탈로그 availability → 피드 표준 availability. */
export function feedAvailability(availability) {
  return availability === 'on_sale' ? 'in_stock' : 'sold_out';
}

function isoOrNull(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  const time = Date.parse(raw);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/** SKU → 가장 최신 updated_at(ms). 쓸 수 없는 행은 버린다. */
function rowUpdatedAt(rows) {
  const map = new Map();
  if (!Array.isArray(rows)) return map;
  rows.forEach(function (row) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return;
    const sku = typeof row.sku === 'string' ? row.sku.trim() : '';
    if (!sku) return;
    const iso = isoOrNull(row.updated_at);
    if (!iso) return;
    const time = Date.parse(iso);
    const prev = map.get(sku);
    if (prev === undefined || time > prev) map.set(sku, time);
  });
  return map;
}

function inventoryView(inventory, checkedAt) {
  const src = inventory && typeof inventory === 'object' && !Array.isArray(inventory) ? inventory : {};
  const view = {
    source: typeof src.source === 'string' && src.source ? src.source : 'static_catalog',
    synced_at: isoOrNull(src.synced_at),
    checked_at: isoOrNull(checkedAt)
  };
  if (typeof src.reason === 'string' && src.reason) view.reason = src.reason;
  return view;
}

function storeUrl(channels) {
  if (!Array.isArray(channels)) return null;
  const channel = channels.find(function (item) {
    return item && typeof item === 'object' && typeof item.url === 'string' && /^https:\/\/\S+/.test(item.url.trim());
  });
  return channel ? channel.url.trim() : null;
}

function feedItem(variant, url, updatedAt) {
  if (!variant || typeof variant !== 'object' || Array.isArray(variant)) return null;
  const sku = typeof variant.sku === 'string' ? variant.sku.trim() : '';
  if (!sku) return null;
  const title = typeof variant.name === 'string' && variant.name.trim() ? variant.name.trim() : sku;
  const price = Number.isSafeInteger(variant.price) && variant.price >= 0 ? variant.price : null;
  return {
    sku: sku,
    title: title,
    price: price,
    currency: FEED_CURRENCY,
    availability: feedAvailability(variant.availability),
    catalog_availability: typeof variant.availability === 'string' ? variant.availability : null,
    stock: FEED_STOCK_UNKNOWN,
    url: url,
    updated_at: updatedAt
  };
}

/**
 * 공개 카탈로그 응답(또는 같은 모양)을 표준 피드로 바꾼다. 순수 함수.
 * @param {object} catalog `/api/catalog` 공개 응답
 * @param {object} [options] { rows: catalog_inventory 행, now: Date|number|string, checkedAt: ISO }
 */
export function buildCatalogFeed(catalog, options) {
  const input = options || {};
  const source = catalog && typeof catalog === 'object' && !Array.isArray(catalog) ? catalog : {};
  const variants = Array.isArray(source.variants) ? source.variants : [];
  const url = storeUrl(source.buy_channels);
  const inventory = inventoryView(source.inventory, input.checkedAt);
  const syncedAt = inventory.synced_at;
  const updated = rowUpdatedAt(input.rows);
  const clock = input.now instanceof Date ? input.now : new Date(input.now === undefined ? Date.now() : input.now);
  const generatedAt = Number.isFinite(clock.getTime()) ? clock.toISOString() : null;

  const items = variants.map(function (variant) {
    const sku = variant && typeof variant === 'object' && typeof variant.sku === 'string' ? variant.sku.trim() : '';
    const rowTime = updated.has(sku) ? new Date(updated.get(sku)).toISOString() : null;
    return feedItem(variant, url, rowTime || syncedAt || null);
  }).filter(Boolean);

  return {
    ok: true,
    feed_version: FEED_VERSION,
    catalog_version: typeof source.catalog_version === 'string' ? source.catalog_version : null,
    generated_at: generatedAt,
    currency: FEED_CURRENCY,
    store: { name: 'KORUAL', url: url },
    inventory: inventory,
    items: items,
    notes: FEED_NOTES.slice()
  };
}

/**
 * `/api/catalog/feed` 응답 — 오버레이(800ms)와 확인 시각(`pilot_log`, 800ms)을
 * 병렬로 읽어 피드로 바꾼다. 확인 시각 조회가 실패해도 피드는 그대로 나간다.
 * @param {object} [options] { env, fetchImpl, timeoutMs, checkedAtTimeoutMs, now }
 */
export async function loadCatalogFeed(options) {
  const input = options || {};
  const probe = loadLatestPilotOkAt({
    env: input.env,
    fetchImpl: input.fetchImpl,
    timeoutMs: input.checkedAtTimeoutMs !== undefined ? input.checkedAtTimeoutMs : input.timeoutMs
  }).catch(function () { return null; });
  const results = await Promise.all([loadPublicCatalogWithRows(input), probe]);
  const out = results[0];
  return buildCatalogFeed(out.payload, { rows: out.rows, now: input.now, checkedAt: results[1] });
}
