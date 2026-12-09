/* KORUAL operator → automation gateway.
 * This is the ONLY module that reads KORUAL_INTERNAL_API_TOKEN. It rebuilds
 * the payload from an allowlist instead of forwarding the browser body, so
 * unknown fields, prototype keys and oversized values never reach Apps Script.
 */

export const ENTITY_FIELDS = Object.freeze({
  products: Object.freeze(['SKU', '상품명', '카테고리', '공급처', '원가', '판매가', '수수료율', '상태']),
  orders: Object.freeze(['주문ID', '주문일', '채널', 'SKU', '상품명', '수량', '결제금액', '배송상태', '송장번호', '고객연락처', '메모']),
  suppliers: Object.freeze(['공급처ID', '공급처명', '플랫폼', '담당자', '연락처', '결제조건', '평점', '상태'])
});

export const READ_ONLY_ACTIONS = Object.freeze(['summary', 'listRecords']);
export const ENTITY_ACTIONS = Object.freeze(['listRecords', 'createRecord', 'updateRecord', 'deleteRecord']);
export const SYNC_ACTIONS = Object.freeze(['syncProducts', 'syncOrders', 'syncShipping', 'dailyReport']);

const MAX_VALUE = 400;
const MAX_ID = 120;
const MAX_RECORD_FIELDS = 40;

function cleanId(value) {
  const text = String(value === undefined || value === null ? '' : value).trim();
  if (!text || text.length > MAX_ID) return null;
  if (/[\u0000-\u001f\u007f]/.test(text)) return null;
  return text;
}

function cleanRecord(entity, record) {
  const fields = ENTITY_FIELDS[entity];
  if (!fields || !record || typeof record !== 'object' || Array.isArray(record)) return null;
  const cleaned = {};
  let kept = 0;
  for (const field of fields) {
    if (kept >= MAX_RECORD_FIELDS) break;
    if (!Object.prototype.hasOwnProperty.call(record, field)) continue;
    const raw = record[field];
    if (raw === null || raw === undefined) continue;
    if (typeof raw === 'object') continue;
    cleaned[field] = String(raw).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, MAX_VALUE);
    kept += 1;
  }
  if (!kept) return null;
  return { value: cleaned, keys: Object.keys(cleaned), count: kept };
}

/**
 * @returns {{ok: true, payload: object, entity: string|null, recordId: string|null, changedKeys: string[]}
 *          | {ok: false, code: string}}
 */
export function sanitizeAutomationPayload(action, raw) {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  if (action === 'summary' || SYNC_ACTIONS.indexOf(action) !== -1) {
    return { ok: true, payload: {}, entity: null, recordId: null, changedKeys: [] };
  }
  if (ENTITY_ACTIONS.indexOf(action) === -1) return { ok: false, code: 'ACTION_UNKNOWN' };

  const entity = String(body.entity || '');
  if (!Object.prototype.hasOwnProperty.call(ENTITY_FIELDS, entity)) {
    return { ok: false, code: 'ENTITY_UNKNOWN' };
  }

  if (action === 'listRecords') {
    return { ok: true, payload: { entity: entity }, entity: entity, recordId: null, changedKeys: [] };
  }

  if (action === 'deleteRecord') {
    const id = cleanId(body.id);
    if (!id) return { ok: false, code: 'INVALID_ID' };
    return { ok: true, payload: { entity: entity, id: id }, entity: entity, recordId: id, changedKeys: [] };
  }

  const record = cleanRecord(entity, body.record);
  if (!record) return { ok: false, code: 'INVALID_RECORD' };

  if (action === 'createRecord') {
    const idField = ENTITY_FIELDS[entity][0];
    if (!Object.prototype.hasOwnProperty.call(record.value, idField)) return { ok: false, code: 'INVALID_ID' };
    return {
      ok: true,
      payload: { entity: entity, record: record.value },
      entity: entity,
      recordId: String(record.value[idField]),
      changedKeys: record.keys
    };
  }

  // updateRecord: the record id may travel in `id` or in the record itself.
  const id = cleanId(body.id) || cleanId(record.value[ENTITY_FIELDS[entity][0]]);
  if (!id) return { ok: false, code: 'INVALID_ID' };
  const patch = Object.assign({}, record.value);
  delete patch[ENTITY_FIELDS[entity][0]];
  if (!Object.keys(patch).length) return { ok: false, code: 'INVALID_RECORD' };
  return {
    ok: true,
    payload: { entity: entity, id: id, record: patch },
    entity: entity,
    recordId: id,
    changedKeys: Object.keys(patch)
  };
}

export function gatewayConfig(env) {
  const source = env || process.env;
  const token = source.KORUAL_INTERNAL_API_TOKEN;
  if (typeof token !== 'string' || Buffer.byteLength(token, 'utf8') < 32) {
    return { ok: false, code: 'INTERNAL_AUTH_NOT_CONFIGURED' };
  }
  const base = source.KORUAL_PLATFORM_BASE_URL;
  if (!base) return { ok: false, code: 'GATEWAY_BASE_NOT_CONFIGURED' };
  try {
    const parsed = new URL(base);
    if (parsed.protocol !== 'https:') return { ok: false, code: 'GATEWAY_BASE_INVALID' };
    return { ok: true, token: token, endpoint: new URL('/api/korual', parsed).toString() };
  } catch (error) {
    return { ok: false, code: 'GATEWAY_BASE_INVALID' };
  }
}

/**
 * @returns {{status: number, body: object, latencyMs: number}}
 */
export async function callAutomationGateway(action, payload, options) {
  const input = options || {};
  const config = gatewayConfig(input.env);
  if (!config.ok) {
    const error = new Error(config.code);
    error.code = config.code;
    throw error;
  }
  const fetchImpl = input.fetch || fetch;
  const started = Date.now();
  const controller = input.controller || new AbortController();
  const timeout = setTimeout(function () { controller.abort(); }, Number(input.timeoutMs) || 15000);
  try {
    const response = await fetchImpl(config.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + config.token
      },
      body: JSON.stringify({ action: action, payload: payload || {} }),
      redirect: 'error',
      signal: controller.signal
    });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch (error) {
      body = { ok: false, error: 'BAD_UPSTREAM_RESPONSE' };
    }
    return { status: response.status, body: body, latencyMs: Date.now() - started };
  } catch (error) {
    const aborted = error && (error.name === 'AbortError' || error.name === 'TimeoutError');
    const failure = new Error(aborted ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE');
    failure.code = failure.message;
    failure.latencyMs = Date.now() - started;
    throw failure;
  } finally {
    clearTimeout(timeout);
  }
}

/* Drop operational internals from an upstream body while keeping the business
 * payload the operator UI renders (the Apps Script response shape is not fixed,
 * so an allowlist of envelope keys would silently drop real data).
 */
const DENIED_KEYS = Object.freeze([
  'spreadsheetid', 'spreadsheet_id', 'secret', 'secret_key', 'service_role_key',
  'token', 'access_token', 'refresh_token', 'stack', 'env', 'internal', 'authorization'
]);
const MAX_RESPONSE_CHARS = 256 * 1024;
const MAX_DEPTH = 6;

function scrubValue(value, depth) {
  if (depth > MAX_DEPTH || value === undefined || typeof value === 'function') return null;
  if (Array.isArray(value)) return value.slice(0, 2000).map(function (item) { return scrubValue(item, depth + 1); });
  if (value && typeof value === 'object') {
    const out = {};
    Object.keys(value).forEach(function (key) {
      if (DENIED_KEYS.indexOf(key.toLowerCase()) !== -1) return;
      out[key] = scrubValue(value[key], depth + 1);
    });
    return out;
  }
  if (typeof value === 'string') return value.length > 4000 ? value.slice(0, 4000) : value;
  return value;
}

export function whitelistResponse(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'BAD_UPSTREAM_RESPONSE' };
  let clean;
  try {
    clean = scrubValue(body, 0);
  } catch (error) {
    return { ok: false, error: 'BAD_UPSTREAM_RESPONSE' };
  }
  if (!clean || typeof clean !== 'object') return { ok: false, error: 'BAD_UPSTREAM_RESPONSE' };
  if (JSON.stringify(clean).length > MAX_RESPONSE_CHARS) return { ok: false, error: 'UPSTREAM_RESPONSE_TOO_LARGE' };
  return clean;
}
