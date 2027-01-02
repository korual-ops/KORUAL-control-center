/* 재입고 알림 대기(waitlist) — 품절 SKU의 방문자를 리드로 남기는 한 경로.
 *
 * Why this exists: KORUAL BATH TOWEL의 B2C 구성 3종(P000000N, P000000N-2,
 * P000000N-4)이 모두 품절(sold_out)이라 상품 페이지 방문자가 구매 대신 이탈한다.
 * 품절 중에 「재입고 알림 신청」을 받아 두면 입고되는 날 연락할 리드가 남는다.
 *
 * 세 표면이 이 모듈 하나를 공유한다:
 *   - 공개 신청 `POST /api/restock-waitlist` (platform/api/restock-waitlist.js)
 *   - 운영자 조회 `GET /api/operator/restock-waitlist` (operator-router.mjs)
 *   - 운영자 상태 변경 `PATCH /api/operator/restock-waitlist/:id` (operator-router.mjs)
 *     — `waiting` → `notified`(상태 변경, 180일 파기까지 보관) 또는
 *     → `cancelled`(행을 즉시 삭제 — 처리방침: 신청을 취소하면 그때 바로 삭제).
 *     허용된 전이만 받고, 응답에는 마스킹된 연락처만 싣는다.
 *
 * 이 모듈이 지키는 것
 *  - 허용 SKU는 카탈로그의 B2C 구성 3종뿐이다(B2B 견적 SKU·모르는 값은 거부).
 *  - 이메일은 소문자로, 휴대폰은 숫자만 남겨 정규화하고, 형식이 틀리면 거부한다.
 *  - 개인정보 동의(`consent: true`) 없이는 한 행도 저장하지 않는다.
 *  - 공개 응답은 연락처를 절대 되돌려 주지 않는다. 중복 신청도 새 신청과 똑같은
 *    성공 응답을 준다 — 이미 신청한 연락처인지 밖에서 알아낼 수 없어야 한다.
 *  - 운영자 목록의 연락처는 서버에서 마스킹한 뒤에만 응답에 싣는다.
 *  - Fail-safe: 환경이 없거나, 테이블이 아직 없거나(마이그레이션 전), DB가 느리거나
 *    오류를 내면 운영자 조회는 available:false 빈 상태와 이유 코드로 답한다.
 *
 * Pure functions plus two small PostgREST clients (fetchImpl injected in tests).
 */

import { VARIANTS } from './catalog.mjs';

export const RESTOCK_WAITLIST_TABLE = 'restock_waitlist';
/** 응답에 허용하는 컬럼만 고른다. */
export const RESTOCK_WAITLIST_SELECT = 'id,sku,contact,contact_type,consent_version,consent_at,status,created_at';
/** 운영자 조회가 한 번에 읽는 최대 행 수(대기 집계의 상한). */
export const RESTOCK_WAITLIST_LIMIT = 200;
/** 응답에 싣는 최근 신청 수. */
export const RESTOCK_WAITLIST_RECENT = 20;
/** 운영자 조회의 짧은 타임아웃 — 이 값이 지나면 빈 상태와 이유 코드로 답한다. */
export const DEFAULT_RESTOCK_WAITLIST_TIMEOUT_MS = 800;
/** 공개 신청의 저장 타임아웃 — 견적 접수(quote-store)와 같은 5초. */
export const DEFAULT_RESTOCK_STORE_TIMEOUT_MS = 5000;

/** 저장·동의 정책 버전. 문구가 바뀌면 값을 올린다(기존 행은 옛 버전으로 남는다). */
export const CONSENT_VERSION = '2026-12-27';
export const CONSENT_PURPOSE = '재입고 알림 안내';
export const RETENTION_DAYS = 180;

export const RESTOCK_WAITLIST_STATUSES = Object.freeze(['waiting', 'notified', 'cancelled']);
export const RESTOCK_WAITLIST_CONTACT_TYPES = Object.freeze(['email', 'phone']);

/** 운영자 상태 변경(PATCH)이 받는 목표 상태 — `waiting`으로 되돌리거나 새 행을 만드는 값은 받지 않는다. */
export const RESTOCK_ACTION_STATUSES = Object.freeze(['notified', 'cancelled']);
/** PATCH 본문에서 허용하는 유일한 필드. 다른 필드를 이름으로 보내면 조용히 무시하지 않고 거부한다. */
export const RESTOCK_ACTION_FIELDS = Object.freeze(['status']);
/**
 * 현재 상태별로 409 응답의 `allowed`에 싣는 목표 상태.
 *  - waiting   → notified(알림 발송 표시) | cancelled(즉시 삭제)
 *  - notified  → cancelled(즉시 삭제). notified→notified는 전이가 아니라 변경 없는 재시도(noop)다.
 *  - cancelled → cancelled(남아 있는 취소 행을 지우는 정리)
 */
export const RESTOCK_ALLOWED_TRANSITIONS = Object.freeze({
  waiting: Object.freeze(['notified', 'cancelled']),
  notified: Object.freeze(['cancelled']),
  cancelled: Object.freeze(['cancelled'])
});

/** 허용 SKU — 카탈로그의 B2C 구성(quote_only가 아닌 variant) 3종. */
export const RESTOCK_WAITLIST_SKUS = Object.freeze(
  VARIANTS.filter(function (variant) { return variant.availability !== 'quote_only'; })
    .map(function (variant) { return variant.sku; })
);

/** SKU → 화면에 쓰는 구성 이름. */
export const RESTOCK_SKU_NAMES = Object.freeze(
  VARIANTS.reduce(function (acc, variant) {
    acc[variant.sku] = variant.name;
    return acc;
  }, {})
);

const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const PHONE_DIGITS = /^01[016789]\d{7,8}$/;
const CONSENT_VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** 줄바꿈·제어문자를 정리하고 길이를 자른다(개행은 공백으로, 나머지 제어문자는 제거). */
function cleanRaw(value, max) {
  const cleaned = String(value === undefined || value === null ? '' : value)
    .replace(/[\t\n\v\f\r]/g, ' ')
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.slice(0, max).trim();
}

function text(value, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (!s) return '';
  return s.length > max ? s.slice(0, max) : s;
}

/**
 * 이메일 정규화 — 앞뒤 공백 제거, 소문자, 254자 이하, 한 `@`, local 1~64자.
 * 형식이 아니면 빈 문자열.
 */
export function normalizeEmail(value) {
  const raw = cleanRaw(value, 254).toLowerCase();
  if (!raw || raw.length > 254) return '';
  const at = raw.indexOf('@');
  if (at < 1 || at > 64) return '';
  if (raw.indexOf('@', at + 1) !== -1) return '';
  if (!EMAIL.test(raw)) return '';
  return raw;
}

/**
 * 휴대폰 정규화 — 숫자만 남긴다(하이픈·공백·괄호 제거). 01[016789]로 시작하는
 * 10~11자리만 받는다. 형식이 아니면 빈 문자열.
 */
export function normalizePhone(value) {
  const digits = cleanRaw(value, 40).replace(/[^0-9]/g, '');
  if (!PHONE_DIGITS.test(digits)) return '';
  return digits;
}

/** `@`가 있으면 이메일, 아니면 휴대폰으로 본다. 빈 값은 ''. */
export function detectContactType(value) {
  const raw = cleanRaw(value, 254);
  if (!raw) return '';
  return raw.indexOf('@') !== -1 ? 'email' : 'phone';
}

/**
 * 신청 본문 검증. 필드 이름은 `platform/api/restock-waitlist.js`의 422 본문이 쓴다.
 * @returns {{error:string, accepted?:string[]} | {value:{sku:string, contact:string, contactType:string, consentVersion:string}}}
 */
export function validateRestockWaitlist(body) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};

  const sku = cleanRaw(input.sku, 40);
  if (!sku || RESTOCK_WAITLIST_SKUS.indexOf(sku) === -1) {
    return { error: 'INVALID_SKU', accepted: RESTOCK_WAITLIST_SKUS.slice() };
  }

  const emailIn = cleanRaw(input.email, 254);
  const phoneIn = cleanRaw(input.phone, 40);
  const contactIn = cleanRaw(input.contact, 254);
  const declared = text(input.contact_type, 20).toLowerCase();

  // 이메일과 휴대폰을 동시에 보내면 어느 쪽으로 연락할지 서버가 고르지 않는다.
  const provided = [emailIn, phoneIn, contactIn].filter(Boolean).length;
  if (provided === 0) return { error: 'INVALID_CONTACT' };
  if (emailIn && phoneIn) return { error: 'INVALID_CONTACT' };

  let type;
  let raw;
  if (emailIn) {
    type = 'email';
    raw = emailIn;
  } else if (phoneIn) {
    type = 'phone';
    raw = phoneIn;
  } else {
    type = declared === 'email' || declared === 'phone' ? declared : detectContactType(contactIn);
    raw = contactIn;
    if (declared && declared !== 'email' && declared !== 'phone') return { error: 'INVALID_CONTACT_TYPE' };
  }

  let contact;
  if (type === 'email') {
    contact = normalizeEmail(raw);
    if (!contact) return { error: 'INVALID_EMAIL' };
  } else {
    contact = normalizePhone(raw);
    if (!contact) return { error: 'INVALID_PHONE' };
  }

  if (input.consent !== true) return { error: 'CONSENT_REQUIRED' };
  const version = cleanRaw(input.consent_version, 40);
  const consentVersion = CONSENT_VERSION_PATTERN.test(version) ? version : CONSENT_VERSION;
  return { value: { sku: sku, contact: contact, contactType: type, consentVersion: consentVersion } };
}

/**
 * 저장할 한 행을 만든다.
 * @returns {{record:object, answer:object}}
 */
export function buildRestockWaitlist(value, options) {
  const now = options && options.now instanceof Date ? options.now : new Date();
  const iso = now.toISOString();
  const record = {
    sku: value.sku,
    contact: value.contact,
    contact_type: value.contactType,
    consent_version: value.consentVersion,
    consent_at: iso,
    status: 'waiting',
    created_at: iso
  };
  return { record: record, answer: publicRestockAnswer(value) };
}

/** 공개 응답 — 연락처도, 이미 신청했는지 여부도 드러내지 않는다. */
export function publicRestockAnswer(value) {
  return {
    ok: true,
    status: 'waiting',
    sku: value.sku,
    message: '재입고 알림 신청을 접수했습니다. 재입고되면 남겨 주신 연락처로 알려드립니다.',
    consent: { purpose: CONSENT_PURPOSE, version: CONSENT_VERSION, retention_days: RETENTION_DAYS }
  };
}

/* ---- 마스킹 ---------------------------------------------------------------- */

/** `ab***@gmail.com` — local 앞 2자만 남기고 나머지는 가린다. 도메인은 그대로 둔다. */
export function maskEmail(value) {
  const raw = text(value, 254).toLowerCase();
  if (!raw) return '';
  const at = raw.indexOf('@');
  if (at < 1 || at === raw.length - 1) return '***';
  const local = raw.slice(0, at);
  const domain = raw.slice(at + 1);
  const keep = local.length <= 2 ? 1 : 2;
  return local.slice(0, keep) + '***@' + domain;
}

/** `010-****-5678` — 앞 3자리와 끝 4자리만 남긴다. 숫자가 모자라면 `***`. */
export function maskPhone(value) {
  const raw = text(value, 40);
  if (!raw) return '';
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits.length >= 8) return digits.slice(0, 3) + '-****-' + digits.slice(-4);
  if (raw.length <= 2) return '***';
  return raw.slice(0, 2) + '***';
}

function maskContact(contact, contactType) {
  return contactType === 'email' ? maskEmail(contact) : maskPhone(contact);
}

/* ---- 공개 신청 저장소 (PostgREST INSERT) ----------------------------------- */

function supabaseInsertConfig(env) {
  const rawUrl = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const key = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY || '').trim();
  if (!rawUrl || !key) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    return { endpoint: new URL('/rest/v1/' + RESTOCK_WAITLIST_TABLE, parsed).toString(), key: key };
  } catch (error) {
    return null;
  }
}

/**
 * @param {object} [options] { env, fetchImpl, timeoutMs }
 * @returns {{configured:boolean, endpoint:string|null, insert:Function}}
 */
export function createRestockWaitlistStore(options) {
  const input = options || {};
  const env = input.env || process.env;
  const fetchImpl = input.fetchImpl || function () { return globalThis.fetch.apply(null, arguments); };
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
    ? input.timeoutMs : DEFAULT_RESTOCK_STORE_TIMEOUT_MS;
  const config = supabaseInsertConfig(env);

  return {
    configured: Boolean(config),
    endpoint: config ? config.endpoint : null,

    /**
     * 409는 같은 (sku, contact)의 'waiting' 행이 이미 있다는 뜻(부분 유니크 인덱스)이라
     * 중복 신청으로 보고 성공으로 돌려준다.
     * @returns {Promise<{ok:true, duplicate:boolean}|{ok:false, code:string}>}
     */
    async insert(record) {
      if (!config) return { ok: false, code: 'WAITLIST_STORE_NOT_CONFIGURED' };
      let response;
      try {
        const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(timeoutMs)
          : undefined;
        response = await fetchImpl(config.endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: config.key,
            Authorization: 'Bearer ' + config.key,
            Prefer: 'return=minimal'
          },
          body: JSON.stringify(record),
          redirect: 'error',
          signal: signal
        });
      } catch (error) {
        const name = String(error && error.name || '');
        if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, code: 'WAITLIST_STORE_TIMEOUT' };
        return { ok: false, code: 'WAITLIST_STORE_UNAVAILABLE' };
      }
      if (response && response.status === 409) return { ok: true, duplicate: true };
      if (!response || !response.ok) {
        const status = response ? response.status : 0;
        return { ok: false, code: status === 400 ? 'WAITLIST_STORE_REJECTED' : 'WAITLIST_STORE_UNAVAILABLE' };
      }
      return { ok: true, duplicate: false };
    }
  };
}

/* ---- 운영자 조회 (PostgREST SELECT) ---------------------------------------- */

function supabaseSelectConfig(env) {
  const rawUrl = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const key = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY || '').trim();
  if (!rawUrl || !key) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    const endpoint = new URL(
      '/rest/v1/' + RESTOCK_WAITLIST_TABLE
        + '?select=' + RESTOCK_WAITLIST_SELECT
        + '&order=created_at.desc,id.desc&limit=' + RESTOCK_WAITLIST_LIMIT,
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
export function createRestockWaitlistReader(options) {
  const input = options || {};
  const env = input.env || process.env;
  const fetchImpl = input.fetchImpl || function () { return globalThis.fetch.apply(null, arguments); };
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
    ? input.timeoutMs : DEFAULT_RESTOCK_WAITLIST_TIMEOUT_MS;
  const config = supabaseSelectConfig(env);

  return {
    configured: Boolean(config),
    endpoint: config ? config.endpoint : null,

    /** @returns {Promise<{ok:true, rows:Array}|{ok:false, code:string, rows:Array, status?:number|null}>} */
    async read() {
      if (!config) return { ok: false, code: 'RESTOCK_WAITLIST_NOT_CONFIGURED', rows: [] };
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
        const code = name === 'TimeoutError' || name === 'AbortError'
          ? 'RESTOCK_WAITLIST_TIMEOUT' : 'RESTOCK_WAITLIST_UNAVAILABLE';
        return { ok: false, code: code, rows: [] };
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
          return { ok: false, code: 'RESTOCK_WAITLIST_TABLE_MISSING', status: response ? response.status : null, rows: [] };
        }
        return { ok: false, code: 'RESTOCK_WAITLIST_UNAVAILABLE', status: response ? response.status : null, rows: [] };
      }
      let rows;
      try {
        rows = await response.json();
      } catch (error) {
        return { ok: false, code: 'RESTOCK_WAITLIST_INVALID', rows: [] };
      }
      if (!Array.isArray(rows)) return { ok: false, code: 'RESTOCK_WAITLIST_INVALID', rows: [] };
      return { ok: true, rows: rows };
    }
  };
}

function toIso(value) {
  const raw = text(value, 64);
  if (!raw) return '';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toISOString();
}

function toInt(value, max) {
  if (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0 && value <= max) return value;
  if (typeof value === 'string' && /^\d{1,12}$/.test(value.trim())) {
    const n = Number(value.trim());
    return n <= max ? n : null;
  }
  return null;
}

/**
 * DB 행을 화면이 쓰는 모양으로 줄인다. 모르는 SKU·상태·연락처 종류나 시각이 없는 행은
 * 버리고, 연락처는 **여기서 마스킹**한다(원문 연락처는 이 함수 밖으로 나가지 않는다).
 */
export function normalizeRestockRows(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const sku = text(row.sku, 40);
    if (RESTOCK_WAITLIST_SKUS.indexOf(sku) === -1) continue;
    const contactType = text(row.contact_type, 10).toLowerCase();
    if (RESTOCK_WAITLIST_CONTACT_TYPES.indexOf(contactType) === -1) continue;
    const contactRaw = text(row.contact, 254);
    if (!contactRaw) continue;
    const status = text(row.status, 20).toLowerCase();
    if (RESTOCK_WAITLIST_STATUSES.indexOf(status) === -1) continue;
    const createdAt = toIso(row.created_at);
    if (!createdAt) continue;
    out.push({
      id: toInt(row.id, 999999999999),
      sku: sku,
      name: RESTOCK_SKU_NAMES[sku] || sku,
      contact: maskContact(contactRaw, contactType),
      contact_type: contactType,
      status: status,
      consent_version: text(row.consent_version, 40) || null,
      consent_at: toIso(row.consent_at) || null,
      created_at: createdAt
    });
    if (out.length >= RESTOCK_WAITLIST_LIMIT) break;
  }
  return out;
}

/* ---- 운영자 상태 변경 (PATCH /api/operator/restock-waitlist/:id) ---------- */

/**
 * 경로의 행 id — 1부터 12자리 정수만 받는다(bigserial). 0·음수·소수·문자·빈 값은 null.
 * @returns {number|null}
 */
export function parseRestockId(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 1 && value <= 999999999999 ? value : null;
  }
  const raw = text(value, 20);
  if (!/^[1-9]\d{0,11}$/.test(raw)) return null;
  return Number(raw);
}

/**
 * PATCH 본문 검증 — `{ status: 'notified' | 'cancelled' }`만 받는다.
 * 연락처·SKU 같은 다른 필드를 이름으로 보내면 조용히 버리지 않고 FIELD_NOT_ALLOWED로 거부한다.
 * @returns {{ok:true, status:string} | {ok:false, code:string, accepted?:string[], fields?:string[], allowed?:string[]}}
 */
export function parseRestockActionBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, code: 'INVALID_BODY' };
  const unknown = Object.keys(body).filter(function (key) { return RESTOCK_ACTION_FIELDS.indexOf(key) === -1; });
  if (unknown.length) {
    return {
      ok: false, code: 'FIELD_NOT_ALLOWED',
      fields: unknown.slice(0, 10).map(function (key) { return text(key, 40); }),
      allowed: RESTOCK_ACTION_FIELDS.slice()
    };
  }
  const status = text(body.status, 20).toLowerCase();
  if (RESTOCK_ACTION_STATUSES.indexOf(status) === -1) {
    return { ok: false, code: 'INVALID_STATUS', accepted: RESTOCK_ACTION_STATUSES.slice() };
  }
  return { ok: true, status: status };
}

/**
 * 현재 행 상태(currentStatus)와 목표(targetStatus)로 무엇을 할지 정한다 — DB를 건드리지 않는 순수 함수.
 *  - waiting  → notified : update (status='notified', 180일 파기까지 보관)
 *  - (waiting|notified|cancelled) → cancelled : delete (행을 즉시 삭제 — 처리방침의 즉시 파기)
 *  - notified → notified : noop (변경 없음 — 같은 버튼을 두 번 눌러도 한 번만 바뀐다)
 *  - cancelled → notified : 거부(409, allowed: ['cancelled'])
 *  - 모르는 현재 상태나 허용 밖 전이 : 거부(409)
 * @returns {{ok:true, action:'update'|'delete'|'noop', changed:boolean, status:string}
 *         | {ok:false, code:'INVALID_STATUS'|'INVALID_STATUS_TRANSITION', from:string, to:string, allowed?:string[], accepted?:string[]}}
 */
export function planRestockTransition(currentStatus, targetStatus) {
  const from = text(currentStatus, 20).toLowerCase();
  const to = text(targetStatus, 20).toLowerCase();
  if (RESTOCK_ACTION_STATUSES.indexOf(to) === -1) {
    return { ok: false, code: 'INVALID_STATUS', from: from, to: to, accepted: RESTOCK_ACTION_STATUSES.slice() };
  }
  // 같은 상태로 다시 "알림 발송" — 두 번째 클릭은 아무것도 바꾸지 않는다.
  if (from === 'notified' && to === 'notified') {
    return { ok: true, action: 'noop', changed: false, status: 'notified' };
  }
  const allowed = Object.prototype.hasOwnProperty.call(RESTOCK_ALLOWED_TRANSITIONS, from)
    ? RESTOCK_ALLOWED_TRANSITIONS[from] : [];
  if (allowed.indexOf(to) === -1) {
    return { ok: false, code: 'INVALID_STATUS_TRANSITION', from: from, to: to, allowed: allowed.slice() };
  }
  // 취소는 상태만 바꾸지 않고 행을 지운다. 남아 있는 cancelled 행도 같은 방식으로 정리한다.
  if (to === 'cancelled') return { ok: true, action: 'delete', changed: true, status: 'cancelled' };
  return { ok: true, action: 'update', changed: true, status: 'notified' };
}

function unavailable(reason, checkedAt) {
  return {
    ok: true,
    available: false,
    source: 'unavailable',
    reason: reason,
    checked_at: checkedAt,
    truncated: false,
    count: { waiting: 0, notified: 0, cancelled: 0, total: 0 },
    skus: [],
    items: []
  };
}

/**
 * `GET /api/operator/restock-waitlist` 응답을 만든다. 어떤 실패도 던지지 않고
 * available:false 빈 상태와 이유 코드로 답한다.
 * @param {object} [options] { env, fetchImpl, timeoutMs, now }
 */
export async function loadRestockWaitlistView(options) {
  const input = options || {};
  const clock = typeof input.now === 'function' ? input.now : function () { return Date.now(); };
  const checkedAt = new Date(clock()).toISOString();
  let reader;
  try {
    reader = createRestockWaitlistReader(input);
  } catch (error) {
    return unavailable('RESTOCK_WAITLIST_UNAVAILABLE', checkedAt);
  }
  const result = await reader.read();
  if (result.ok !== true) {
    return unavailable(result.code || 'RESTOCK_WAITLIST_UNAVAILABLE', checkedAt);
  }
  const all = normalizeRestockRows(result.rows);
  const count = { waiting: 0, notified: 0, cancelled: 0, total: all.length };
  for (const item of all) count[item.status] += 1;
  const skus = RESTOCK_WAITLIST_SKUS.map(function (sku) {
    let waiting = 0;
    for (const item of all) {
      if (item.sku === sku && item.status === 'waiting') waiting += 1;
    }
    return { sku: sku, name: RESTOCK_SKU_NAMES[sku] || sku, waiting: waiting };
  });
  return {
    ok: true,
    available: true,
    source: RESTOCK_WAITLIST_TABLE,
    reason: all.length ? null : 'RESTOCK_WAITLIST_EMPTY',
    checked_at: checkedAt,
    truncated: result.rows.length >= RESTOCK_WAITLIST_LIMIT,
    count: count,
    skus: skus,
    items: all.slice(0, RESTOCK_WAITLIST_RECENT)
  };
}

/** 로더가 없거나 실패했을 때 라우터가 그대로 내는 빈 상태. */
export function emptyRestockWaitlistView(reason, nowMs) {
  const at = typeof nowMs === 'number' ? new Date(nowMs) : new Date();
  return unavailable(reason || 'RESTOCK_WAITLIST_NOT_CONFIGURED', at.toISOString());
}
