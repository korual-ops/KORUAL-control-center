/* /cc Cafe24 자사몰 현황 — 순수 변환 (DOM·네트워크·저장소 없음)
 *
 * `GET /api/catalog`(공개 카탈로그 · Supabase catalog_inventory 30분 동기화)
 * 응답을 /cc 04 채널·마케팅의 「Cafe24 자사몰」 블록이 그대로 그릴 수 있는 값으로
 * 바꾼다.
 *
 * 원칙:
 * - 응답이 없거나 ok !== true면 '불러오지 못했습니다'로 구분한다.
 * - 상품·옵션이 비어 있으면 0을 채우지 않고 빈 상태 문구를 낸다.
 * - 재고 상태(availability)는 아는 값만 한글 라벨로 옮기고, 모르는 값은 원문을
 *   화면에 내보내지 않고 안전한 안내 문구('상태 확인 필요')로 대신한다.
 * - 자사몰 링크는 https URL만 허용한다. http·javascript·상대 주소 등은 버린다.
 * - 재고 동기화 출처·시각과 이유 코드는 왜 그렇게 보이는지 한 줄 메모로 남긴다.
 */

export const CAFE24_UNAVAILABLE_MESSAGE = 'Cafe24 자사몰 현황을 불러오지 못했습니다.';
export const CAFE24_EMPTY_MESSAGE = '아직 동기화된 Cafe24 자사몰 상품 정보가 없습니다.';
export const CAFE24_UNKNOWN_AVAILABILITY = '상태 확인 필요';
export const CAFE24_PRICE_UNKNOWN = '가격 확인 필요';
export const CAFE24_UNKNOWN_SOURCE = '동기화 출처 확인 불가';
export const CAFE24_EMPTY_VARIANTS_NOTE = '등록된 판매 옵션이 없습니다.';
export const CAFE24_NO_LINK_NOTE = '등록된 자사몰 링크가 없어 링크를 표시하지 않습니다.';
export const CAFE24_BAD_LINK_NOTE = '자사몰 링크가 https 주소가 아니어서 링크를 표시하지 않습니다.';
export const CAFE24_INVENTORY_MISSING_NOTE = '재고 동기화 정보(inventory)가 응답에 없습니다.';
export const CAFE24_STATIC_NOTE = '재고 오버레이 없이 정적 카탈로그 기준으로 표시합니다.';
export const CAFE24_BAD_SOURCE_NOTE = '재고 동기화 출처를 해석하지 못했습니다.';

/** availability → 한글 라벨. 아는 값만 옮기고, 나머지는 CAFE24_UNKNOWN_AVAILABILITY. */
export const CAFE24_AVAILABILITY_LABELS = Object.freeze({
  on_sale: '판매중',
  in_stock: '판매중',
  preparing: '판매준비',
  sold_out: '품절'
});

const AVAILABILITY_TONES = Object.freeze({
  on_sale: 'ok',
  in_stock: 'ok',
  preparing: 'info',
  sold_out: 'warn'
});

/** inventory.source → 화면에 쓰는 출처 라벨. 모르는 값은 CAFE24_UNKNOWN_SOURCE. */
export const CAFE24_INVENTORY_SOURCE_LABELS = Object.freeze({
  catalog_inventory: 'catalog_inventory (30분 동기화)',
  static_catalog: '정적 카탈로그(재고 오버레이 없음)'
});

function text(value, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  return s.length > max ? s.slice(0, max) : s;
}

function formatWon(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '원';
}

function isoTimestamp(value) {
  const raw = text(value, 40);
  if (!raw) return '';
  const time = Date.parse(raw);
  if (!Number.isFinite(time)) return '';
  return new Date(time).toISOString();
}

/** 실패·정적 폴백의 이유 코드를 사람이 읽는 메모로 바꾼다. 모르는 코드는 빈 문자열. */
export function cafe24InventoryNote(reason) {
  switch (text(reason, 60)) {
    case 'OVERLAY_NOT_CONFIGURED':
      return 'Supabase 환경변수가 없어 재고 오버레이를 읽지 못했습니다 — 정적 카탈로그 기준입니다.';
    case 'OVERLAY_TIMEOUT':
      return 'Supabase 응답이 늦어 재고 오버레이 없이 정적 카탈로그 기준으로 표시합니다.';
    case 'OVERLAY_UNAVAILABLE':
      return 'Supabase에 연결하지 못해 재고 오버레이 없이 정적 카탈로그 기준으로 표시합니다.';
    case 'OVERLAY_INVALID':
      return '재고 오버레이 응답을 해석하지 못해 정적 카탈로그 기준으로 표시합니다.';
    case 'OVERLAY_EMPTY':
      return 'catalog_inventory에 동기화된 재고 행이 없어 정적 카탈로그 기준으로 표시합니다.';
    case 'OVERLAY_NO_USABLE_ROWS':
      return 'catalog_inventory 행 중 반영할 수 있는 재고가 없어 정적 카탈로그 기준으로 표시합니다.';
    default:
      return '';
  }
}

/** https URL만 통과시킨다. 그 밖의 값(http·javascript·상대 경로·공백/제어문자·인증정보 포함)은 빈 문자열. */
export function cafe24HttpsUrl(value) {
  const raw = text(value, 500);
  if (!raw || !/^https:\/\//i.test(raw) || /[\u0000-\u001f\u007f\s]/.test(raw)) return '';
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (error) {
    return '';
  }
  if (parsed.username || parsed.password) return '';
  return parsed.toString();
}

function pickChannel(channels) {
  if (!Array.isArray(channels)) return null;
  const list = channels.filter(function (c) { return c && typeof c === 'object' && !Array.isArray(c); });
  const cafe24 = list.find(function (c) { return text(c.id, 40).toLowerCase() === 'cafe24'; });
  return cafe24 || list[0] || null;
}

function variantView(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const sku = text(row.sku, 40);
  if (!sku) return null;
  const price = Number.isSafeInteger(row.price) && row.price >= 0 ? row.price : null;
  const key = text(row.availability, 40).toLowerCase();
  const known = Object.prototype.hasOwnProperty.call(CAFE24_AVAILABILITY_LABELS, key);
  return {
    sku: sku,
    name: text(row.name, 120),
    quantity: Number.isSafeInteger(row.quantity) && row.quantity > 0 ? row.quantity : null,
    price: price,
    priceLabel: price === null ? CAFE24_PRICE_UNKNOWN : formatWon(price),
    availability: known ? key : '',
    availabilityLabel: known ? CAFE24_AVAILABILITY_LABELS[key] : CAFE24_UNKNOWN_AVAILABILITY,
    tone: known ? AVAILABILITY_TONES[key] : 'muted'
  };
}

function countVariants(variants) {
  const counts = { total: variants.length, onSale: 0, soldOut: 0, preparing: 0, other: 0 };
  for (const variant of variants) {
    if (variant.availability === 'on_sale' || variant.availability === 'in_stock') counts.onSale += 1;
    else if (variant.availability === 'sold_out') counts.soldOut += 1;
    else if (variant.availability === 'preparing') counts.preparing += 1;
    else counts.other += 1;
  }
  return counts;
}

function emptyView(available, message, note) {
  return {
    available: available,
    hasData: false,
    message: message,
    note: note,
    catalogVersion: '',
    productName: '',
    productCode: '',
    productId: null,
    storeName: '',
    storeUrl: '',
    storeLinkNote: '',
    inventorySource: '',
    inventorySourceLabel: '',
    syncedAt: '',
    inventoryNote: '',
    variantsNote: '',
    variants: [],
    counts: { total: 0, onSale: 0, soldOut: 0, preparing: 0, other: 0 }
  };
}

/**
 * @param {object|null|undefined} body `GET /api/catalog` 응답
 * @returns {{available:boolean, hasData:boolean, message:string, note:string,
 *            catalogVersion:string, productName:string, productCode:string, productId:number|null,
 *            storeName:string, storeUrl:string, storeLinkNote:string,
 *            inventorySource:string, inventorySourceLabel:string, syncedAt:string,
 *            inventoryNote:string, variantsNote:string,
 *            variants:Array<{sku:string, name:string, quantity:number|null, price:number|null,
 *                             priceLabel:string, availability:string, availabilityLabel:string, tone:string}>,
 *            counts:{total:number, onSale:number, soldOut:number, preparing:number, other:number}}}
 */
export function cafe24StoreView(body) {
  const usable = body && typeof body === 'object' && !Array.isArray(body) && body.ok === true;
  if (!usable) {
    const reason = body && typeof body === 'object' ? body.reason : '';
    return emptyView(false, CAFE24_UNAVAILABLE_MESSAGE, cafe24InventoryNote(reason));
  }

  const productIn = body.product && typeof body.product === 'object' && !Array.isArray(body.product) ? body.product : {};
  const productName = text(productIn.korean_name, 120) || text(productIn.name, 120);
  const productCode = text(productIn.code, 40);
  const productId = typeof productIn.id === 'number' && Number.isSafeInteger(productIn.id) && productIn.id > 0
    ? productIn.id : null;

  const variantsIn = Array.isArray(body.variants) ? body.variants : [];
  const variants = [];
  for (const row of variantsIn) {
    const view = variantView(row);
    if (view) variants.push(view);
  }

  const channel = pickChannel(body.buy_channels);
  const storeUrl = channel ? cafe24HttpsUrl(channel.url) : '';
  const storeName = channel ? (text(channel.name, 80) || 'Cafe24 자사몰') : '';
  const storeLinkNote = !channel ? CAFE24_NO_LINK_NOTE : (storeUrl ? '' : CAFE24_BAD_LINK_NOTE);

  const invIn = body.inventory && typeof body.inventory === 'object' && !Array.isArray(body.inventory)
    ? body.inventory : null;
  const sourceRaw = invIn ? text(invIn.source, 40).toLowerCase() : '';
  const inventorySource = Object.prototype.hasOwnProperty.call(CAFE24_INVENTORY_SOURCE_LABELS, sourceRaw)
    ? sourceRaw : '';
  const inventorySourceLabel = inventorySource ? CAFE24_INVENTORY_SOURCE_LABELS[inventorySource] : CAFE24_UNKNOWN_SOURCE;
  const syncedAt = invIn ? isoTimestamp(invIn.synced_at) : '';
  let inventoryNote = '';
  if (!invIn) inventoryNote = CAFE24_INVENTORY_MISSING_NOTE;
  else if (inventorySource === 'static_catalog') inventoryNote = cafe24InventoryNote(invIn.reason) || CAFE24_STATIC_NOTE;
  else if (inventorySource !== 'catalog_inventory') inventoryNote = CAFE24_BAD_SOURCE_NOTE;

  const catalogVersion = text(body.catalog_version, 40);
  const hasData = Boolean(productName || productCode || productId !== null || variants.length || catalogVersion || storeUrl);
  if (!hasData) {
    const empty = emptyView(true, CAFE24_EMPTY_MESSAGE, '');
    empty.inventorySource = inventorySource;
    empty.inventorySourceLabel = inventorySourceLabel;
    empty.syncedAt = syncedAt;
    empty.inventoryNote = inventoryNote;
    empty.storeLinkNote = storeLinkNote;
    return empty;
  }

  return {
    available: true,
    hasData: true,
    message: '',
    note: '',
    catalogVersion: catalogVersion,
    productName: productName,
    productCode: productCode,
    productId: productId,
    storeName: storeName,
    storeUrl: storeUrl,
    storeLinkNote: storeLinkNote,
    inventorySource: inventorySource,
    inventorySourceLabel: inventorySourceLabel,
    syncedAt: syncedAt,
    inventoryNote: inventoryNote,
    variantsNote: variants.length ? '' : CAFE24_EMPTY_VARIANTS_NOTE,
    variants: variants,
    counts: countVariants(variants)
  };
}
