/* KORUAL 운영자 콘솔 (초안 06) — the screen the operator BFF never had.
 *
 * The BFF (platform/lib/operator/operator-router.mjs) was finished in #28 but
 * `platform/build.mjs` shipped no page that called it, so every operator action
 * still meant curl. This page is that screen, kept deliberately thin:
 *
 *  - it calls only `/operator/api/*`. It never sees the internal gateway token,
 *    never talks to Apps Script or Supabase directly, and holds no price.
 *  - everything it shows is behind the same gate as the API: with
 *    KORUAL_OPERATOR_BFF_ENABLED unset every call is 503 BFF_DISABLED and the
 *    page says so instead of showing an empty console.
 *  - reads only. Writing a sale to the sheet is `POST /operator/api/orders`
 *    (tested in test/operator-sales.test.js); this draft does not put a
 *    one-click sheet write in front of an operator until the 대표 has used the
 *    API form once.
 *  - role matters: GUEST is refused 실원가 by the server (403 ROLE_FORBIDDEN) and
 *    the page shows the refusal, it does not hide the section and pretend.
 */

(function () {
  'use strict';

  const API_BASE = '/operator/api';
  const OPERATOR_HEADER = 'x-korual-operator';

  const ENDPOINTS = Object.freeze({
    session: API_BASE + '/session',
    capabilities: API_BASE + '/capabilities',
    catalog: API_BASE + '/catalog',
    quotes: API_BASE + '/b2b-quotes',
    orders: API_BASE + '/records/orders',
    sales: API_BASE + '/orders'
  });

  function money(value) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) return '확인 중';
    return value.toLocaleString('ko-KR') + '원';
  }

  function percent(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '확인 중';
    return value.toFixed(1) + '%';
  }

  function text(value) {
    if (value === null || value === undefined || value === '') return '—';
    return String(value);
  }

  function readCookie(name) {
    const doc = typeof globalThis.document !== 'undefined' ? globalThis.document : null;
    if (!doc || !doc.cookie) return '';
    const parts = String(doc.cookie).split(';');
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i].replace(/^\s+/, '');
      if (part.indexOf(name + '=') === 0) {
        try { return decodeURIComponent(part.slice(name.length + 1)); } catch (error) { return part.slice(name.length + 1); }
      }
    }
    return '';
  }

  /** The CSRF cookie is JS-readable (double submit). After a page reload the
   *  session is restored with GET /session, which does not repeat the token, so
   *  writes read the same cookie /cc already uses instead of sending no token. */
  function csrfToken() {
    return readCookie('__Host-korual_csrf') || readCookie('korual_csrf_dev');
  }

  /** Operator catalogue rows: cost, commission, contribution and the flags that
   * still block a clean sale. A null cost is "확인 중", never 0. */
  function catalogRows(payload) {
    if (!payload || payload.ok !== true || !Array.isArray(payload.variants)) return [];
    return payload.variants.map(function (variant) {
      const flags = Array.isArray(variant.flags) ? variant.flags : [];
      return {
        sku: variant.sku,
        name: variant.name,
        quantity: variant.quantity,
        price: variant.price,
        priceText: money(variant.price),
        unitCostText: money(variant.unit_cost),
        commissionText: typeof variant.commission === 'number' ? (variant.commission * 100).toFixed(1) + '%' : '확인 중',
        contributionText: money(variant.contribution),
        marginText: percent(variant.margin_pct),
        sheetStatus: text(variant.sheet_status),
        availability: variant.availability,
        flags: flags,
        flagText: flags.length ? flags.join(', ') : '—'
      };
    });
  }

  function tierRows(payload) {
    if (!payload || payload.ok !== true || !payload.b2b || !Array.isArray(payload.b2b.tiers)) return [];
    return payload.b2b.tiers.map(function (tier) {
      return {
        quantity: tier.quantity,
        amountText: money(tier.amount),
        unitCostText: money(tier.unit_cost),
        contributionText: money(tier.contribution),
        marginText: percent(tier.margin_pct)
      };
    });
  }

  /* ---- B2B 견적 회신 (2026-12-16) ------------------------------------------
   * The status table and limits mirror platform/lib/operator/quote-reply.mjs;
   * the server checks every one of them again (the console only keeps the
   * operator from sending a value the server would refuse).
   */
  const QUOTE_STATUSES = Object.freeze(['REQUESTED', 'CONTACTED', 'QUOTED', 'ORDERED', 'CLOSED', 'CANCELLED']);
  const QUOTE_TRANSITIONS = Object.freeze({
    REQUESTED: Object.freeze(['CONTACTED', 'QUOTED', 'CLOSED', 'CANCELLED']),
    CONTACTED: Object.freeze(['QUOTED', 'CLOSED', 'CANCELLED']),
    QUOTED: Object.freeze(['ORDERED', 'CLOSED', 'CANCELLED']),
    ORDERED: Object.freeze(['CLOSED', 'CANCELLED']),
    CLOSED: Object.freeze([]),
    CANCELLED: Object.freeze([])
  });
  const QUOTE_MEMO_MAX = 300;
  const QUOTE_STATUS_LABELS = Object.freeze({
    REQUESTED: '접수', CONTACTED: '연락함', QUOTED: '견적 발송',
    ORDERED: '주문', CLOSED: '종료', CANCELLED: '취소'
  });

  function quoteStatusLabel(status) {
    const key = String(status || '').toUpperCase();
    return QUOTE_STATUS_LABELS[key] || key || '—';
  }

  function quoteStatusOptions(current) {
    const status = String(current || '').toUpperCase();
    const list = [status];
    const next = Object.prototype.hasOwnProperty.call(QUOTE_TRANSITIONS, status) ? QUOTE_TRANSITIONS[status] : [];
    next.forEach(function (item) { if (list.indexOf(item) === -1) list.push(item); });
    return list;
  }

  function quoteRows(payload) {
    if (!payload || payload.ok !== true || !Array.isArray(payload.quotes)) return [];
    return payload.quotes.map(function (quote) {
      const created = String(quote.created_at || '').slice(0, 10);
      const status = String(quote.status || '').toUpperCase();
      return {
        requestCode: String(quote.request_code || ''),
        code: quote.request_code,
        created: created || '—',
        company: text(quote.company),
        contact: text(quote.contact_name),
        phone: text(quote.phone),
        quantity: quote.quantity,
        amountText: money(quote.total_amount),
        status: status || '—',
        statusLabel: quoteStatusLabel(status),
        validUntil: text(quote.valid_until),
        desiredDate: text(quote.desired_date),
        memo: text(quote.memo),
        memoValue: typeof quote.memo === 'string' ? quote.memo : '',
        vat: quote.vat ? String(quote.vat) : '',
        shipping: quote.shipping ? String(quote.shipping) : ''
      };
    });
  }

  /** Only ADMIN holds the quote reply route (operator-router.mjs). */
  function canUpdateQuote(capabilities) {
    if (!capabilities || capabilities.ok === false) return false;
    return String(capabilities.role || '').toUpperCase() === 'ADMIN';
  }

  /** Validate one reply before sending it, the same rules as quote-reply.mjs. */
  function quoteUpdatePayload(input) {
    const source = input && typeof input === 'object' ? input : {};
    const status = String(source.status || '').trim().toUpperCase();
    if (QUOTE_STATUSES.indexOf(status) === -1) {
      return { ok: false, code: 'INVALID_STATUS', message: QUOTE_ERRORS.INVALID_STATUS };
    }
    const rawMemo = source.memo === null || source.memo === undefined ? '' : String(source.memo);
    const memo = rawMemo.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
    if (Array.from(memo).length > QUOTE_MEMO_MAX) {
      return { ok: false, code: 'MEMO_TOO_LONG', message: QUOTE_ERRORS.MEMO_TOO_LONG };
    }
    return { ok: true, body: { status: status, memo: memo } };
  }

  const QUOTE_ERRORS = Object.freeze({
    INVALID_STATUS: '상태는 접수·연락함·견적 발송·주문·종료·취소 중 하나만 고를 수 있습니다.',
    MEMO_TOO_LONG: '메모는 300자까지 입력할 수 있습니다.',
    FIELD_NOT_ALLOWED: '상태와 메모만 바꿀 수 있습니다. 다른 항목은 저장 요청에 보내지 않습니다.',
    EMPTY_UPDATE: '바꿀 상태나 메모가 없습니다.',
    INVALID_UPDATE: '저장 요청 형식이 올바르지 않습니다.',
    INVALID_MEMO: '메모 형식이 올바르지 않습니다.',
    INVALID_REQUEST_CODE: '요청번호 형식이 올바르지 않습니다.',
    QUOTE_NOT_FOUND: '요청번호에 해당하는 견적을 찾지 못했습니다. 이미 파기되었을 수 있으니 새로고침해 확인하세요.',
    INVALID_STATUS_TRANSITION: '지금 상태에서는 그 상태로 바꿀 수 없습니다. 허용된 다음 상태 중에서 고르세요.',
    ROLE_FORBIDDEN: 'ADMIN만 견적 상태와 메모를 바꿀 수 있습니다.',
    ACTION_FORBIDDEN: '이 역할에는 견적 회신 권한이 없습니다.',
    CSRF_INVALID: '보안 토큰이 맞지 않습니다. 새로고침 후 다시 시도하세요.',
    RATE_LIMITED: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
    B2B_QUOTE_UPDATE_FAILED: '견적을 저장하지 못했습니다. 변경 내용이 적용되지 않았거나 확인되지 않았습니다.',
    B2B_QUOTE_UPDATE_UNCONFIRMED: '저장 결과를 확인하지 못했습니다. 새로고침해 실제 상태를 확인하세요.',
    QUOTE_STORE_NOT_CONFIGURED: '견적 저장소(Supabase)가 연결되지 않았습니다.',
    B2B_QUOTES_UNAVAILABLE: '견적 테이블을 읽지 못했습니다.'
  });

  /** What came back from PATCH /b2b-quotes/:code, in words an operator can act on.
   *  A 200 without the updated row is not shown as success. */
  function quoteOutcome(httpStatus, body) {
    const code = body && typeof body === 'object' ? String(body.error || '') : '';
    if (httpStatus === 200 && body && body.ok === true) {
      const quote = body.quote;
      if (!quote || typeof quote !== 'object' || !quote.request_code) {
        return { ok: false, code: 'UNCONFIRMED', message: '서버가 저장했다고 답했지만 갱신된 견적 내용이 없습니다. 새로고침해 실제 상태를 확인하세요.' };
      }
      if (body.changed === false) {
        return { ok: true, changed: false, quote: quote, message: '변경된 내용이 없습니다. 이미 같은 상태·메모입니다.' };
      }
      const keys = Array.isArray(body.changed_keys) ? body.changed_keys : [];
      const parts = [];
      if (keys.indexOf('status') !== -1) parts.push('상태 ' + quoteStatusLabel(quote.status));
      if (keys.indexOf('memo') !== -1) parts.push('메모');
      return {
        ok: true,
        changed: true,
        quote: quote,
        message: '견적 ' + quote.request_code + '을(를) 저장했습니다' + (parts.length ? ' — ' + parts.join(' · ') : '') + '.'
      };
    }
    if (httpStatus === 409 && code === 'INVALID_STATUS_TRANSITION') {
      const from = body ? quoteStatusLabel(body.from) : '';
      const to = body ? quoteStatusLabel(body.to) : '';
      const allowed = Array.isArray(body && body.allowed) ? body.allowed.map(quoteStatusLabel).join(' · ') : '';
      return {
        ok: false,
        code: code,
        message: '현재 상태(' + from + ')에서는 ' + to + '(으)로 바꿀 수 없습니다.' + (allowed ? ' 가능한 다음 상태: ' + allowed + '.' : '')
      };
    }
    if (code && QUOTE_ERRORS[code]) return { ok: false, code: code, message: QUOTE_ERRORS[code] };
    if (!body) return { ok: false, code: 'BAD_RESPONSE', message: '서버가 JSON이 아닌 응답을 돌려줬습니다. 저장되었는지 확실하지 않으니 새로고침해 확인하세요.' };
    if (httpStatus === 401) return { ok: false, code: code || 'UNAUTHENTICATED', message: '로그인이 필요합니다. 다시 로그인하세요.' };
    if (httpStatus === 403) return { ok: false, code: code || 'FORBIDDEN', message: '권한이 없습니다. (' + (code || 'FORBIDDEN') + ')' };
    if (httpStatus === 429) return { ok: false, code: code || 'RATE_LIMITED', message: QUOTE_ERRORS.RATE_LIMITED };
    if (httpStatus === 502 || httpStatus === 503) {
      return { ok: false, code: code || 'UNAVAILABLE', message: '저장 결과를 확인하지 못했습니다. 새로고침해 실제 상태를 확인하세요. (' + (code || 'HTTP ' + httpStatus) + ')' };
    }
    return { ok: false, code: code || 'HTTP_' + httpStatus, message: '저장하지 못했습니다. (' + (code || 'HTTP ' + httpStatus) + ')' };
  }

  /** VAT·배송 조건 as stored in the quote snapshot, in words. */
  function quoteTermsText(row) {
    const parts = [];
    const vat = String((row && row.vat) || '').toLowerCase();
    const shipping = String((row && row.shipping) || '').toLowerCase();
    if (vat === 'excluded') parts.push('VAT 별도');
    else if (vat === 'included') parts.push('VAT 포함');
    if (shipping === 'included') parts.push('배송비 포함');
    else if (shipping === 'excluded') parts.push('배송비 별도');
    return parts.join(' · ');
  }

  /** Copy-ready reply text for one quote row (request code, quantity, amount,
   *  validity). Internal memo is deliberately left out. */
  function quoteReplyText(row) {
    const quote = row && typeof row === 'object' ? row : {};
    const code = quote.code || quote.requestCode || '—';
    const lines = [];
    lines.push('안녕하세요, KORUAL입니다.');
    lines.push('B2B 타월 견적 요청에 대해 회신드립니다.');
    lines.push('');
    lines.push('· 요청번호: ' + code);
    if (quote.company && quote.company !== '—') lines.push('· 업체명: ' + quote.company);
    if (quote.contact && quote.contact !== '—') lines.push('· 담당자: ' + quote.contact);
    if (quote.quantity !== undefined && quote.quantity !== null && quote.quantity !== '—') lines.push('· 수량: ' + quote.quantity + '장');
    if (quote.amountText && quote.amountText !== '확인 중' && quote.amountText !== '—') {
      const terms = quoteTermsText(quote);
      lines.push('· 금액: ' + quote.amountText + (terms ? ' (' + terms + ')' : ''));
    }
    if (quote.desiredDate && quote.desiredDate !== '—') lines.push('· 희망 납품일: ' + quote.desiredDate);
    if (quote.validUntil && quote.validUntil !== '—') lines.push('· 견적 유효기간: ' + quote.validUntil);
    lines.push('');
    lines.push('문의·주문은 전화 또는 메일로 회신 부탁드립니다.');
    return lines.join('\n');
  }

  /** Copy text to the clipboard; falls back to execCommand and reports failure
   *  instead of pretending the text was copied. */
  function copyText(value, environment) {
    const env = environment || {};
    const nav = env.navigator || (typeof globalThis.navigator !== 'undefined' ? globalThis.navigator : null);
    const doc = env.document || (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
    const fallback = function () {
      try {
        if (!doc || typeof doc.createElement !== 'function' || typeof doc.execCommand !== 'function' || !doc.body) {
          return { ok: false, method: 'none' };
        }
        const area = doc.createElement('textarea');
        area.value = String(value);
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.top = '-1000px';
        doc.body.appendChild(area);
        if (typeof area.select === 'function') area.select();
        const copied = doc.execCommand('copy');
        doc.body.removeChild(area);
        return { ok: !!copied, method: 'execCommand' };
      } catch (error) {
        return { ok: false, method: 'none' };
      }
    };
    if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
      return Promise.resolve()
        .then(function () { return nav.clipboard.writeText(String(value)); })
        .then(function () { return { ok: true, method: 'clipboard' }; }, function () { return fallback(); });
    }
    return Promise.resolve(fallback());
  }

  function orderRows(payload) {
    if (!payload || payload.ok !== true || !Array.isArray(payload.records)) return [];
    return payload.records.map(function (record) {
      return {
        orderId: text(record['주문ID']),
        orderedAt: text(record['주문일']),
        channel: text(record['채널']),
        sku: text(record['SKU']),
        product: text(record['상품명']),
        quantity: text(record['수량']),
        amountText: money(Number(record['결제금액'])),
        state: text(record['배송상태']),
        tracking: text(record['송장번호']),
        contact: text(record['고객연락처'])
      };
    });
  }

  /** POST /session returns the action list; GET /session returns the full
   * capability object. One shape for the page either way. */
  function normalizeCapabilities(user) {
    if (!user) return null;
    const caps = user.capabilities;
    if (caps && typeof caps === 'object' && !Array.isArray(caps)) return caps;
    return { ok: true, role: user.role, actions: Array.isArray(caps) ? caps : [], entities: {} };
  }

  /** The session answer may carry the capability object beside `user` (GET) or
   * only the action list inside it. Prefer the object: an ADMIN whose answer
   * has no entity list was shown the sales form as if it were someone else's
   * ("조회 없음 · 쓰기 가능" above a disabled ADMIN 전용 form, 2026-12-15). */
  function withCapabilities(user, sessionCapabilities) {
    if (!sessionCapabilities || typeof sessionCapabilities !== 'object' || Array.isArray(sessionCapabilities)) return user;
    return Object.assign({}, user || {}, { capabilities: sessionCapabilities });
  }

  /** What a role may do, in a sentence an operator can act on. */
  function capabilityText(capabilities) {
    if (!capabilities || capabilities.ok === false) return '권한 정보를 확인하지 못했습니다.';
    const actions = Array.isArray(capabilities.actions) ? capabilities.actions : [];
    const entities = capabilities.entities && typeof capabilities.entities === 'object' ? Object.keys(capabilities.entities) : [];
    const writes = actions.indexOf('createRecord') !== -1;
    return '역할 ' + String(capabilities.role || '—') + ' · 조회 ' + (entities.length ? entities.join('·') : '없음') + (writes ? ' · 쓰기 가능' : ' · 쓰기 없음');
  }

  /** Every failure code the console can meet, in words. Never "알 수 없는 오류". */
  function errorText(status, body) {
    const code = body && typeof body === 'object' ? String(body.error || '') : '';
    const known = {
      BFF_DISABLED: '운영자 BFF가 꺼져 있습니다. 배포 환경의 KORUAL_OPERATOR_BFF_ENABLED=true 와 마이그레이션을 확인하세요.',
      SERVICE_NOT_CONFIGURED: '운영자 서비스 설정(SUPABASE_URL · SUPABASE_SECRET_KEY · JWT_SECRET)이 없습니다.',
      UNAUTHENTICATED: '로그인이 필요합니다.',
      SESSION_EXPIRED: '세션이 만료되었습니다. 다시 로그인하세요.',
      SESSION_REVOKED: '세션이 종료되었습니다. 다시 로그인하세요.',
      INVALID_CREDENTIALS: '아이디 또는 비밀번호가 맞지 않습니다.',
      ACCOUNT_INACTIVE: '비활성 계정입니다.',
      ROLE_NOT_OPERATOR: '운영자 역할이 아닙니다.',
      ROLE_FORBIDDEN: '이 역할은 원가·마진을 볼 수 없습니다.',
      ENTITY_FORBIDDEN: '이 역할은 해당 업무함에 접근할 수 없습니다.',
      QUOTE_STORE_NOT_CONFIGURED: '견적 저장소(Supabase)가 연결되지 않았습니다.',
      B2B_QUOTES_UNAVAILABLE: '견적 테이블을 읽지 못했습니다. 20261211_b2b_quote_requests_v1.sql 적용 여부를 확인하세요.',
      INTERNAL_AUTH_NOT_CONFIGURED: '서버의 GAS 내부 토큰이 설정되지 않았습니다. 배포 환경변수를 확인하세요.',
      GATEWAY_UNAUTHORIZED: 'GAS가 내부 토큰을 거절했습니다. 서버와 GAS의 시크릿이 같은지 확인하세요.',
      UPSTREAM_TIMEOUT: 'GAS 응답이 시간 안에 오지 않았습니다.',
      UPSTREAM_UNAVAILABLE: 'GAS에 연결하지 못했습니다.',
      RATE_LIMITED: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
      CSRF_INVALID: '보안 토큰이 맞지 않습니다. 새로고침 후 다시 시도하세요.',
      ORIGIN_NOT_ALLOWED: '허용되지 않은 출처에서 호출했습니다. ALLOWED_ORIGINS를 확인하세요.',
      OPERATOR_HEADER_REQUIRED: '운영자 클라이언트 헤더가 없습니다.'
    };
    if (known[code]) return known[code];
    if (status === 401) return '로그인이 필요합니다. (UNAUTHENTICATED)';
    if (status === 403) return '권한이 없습니다. (' + (code || 'FORBIDDEN') + ')';
    if (status === 503) return '서비스가 준비되지 않았습니다. (' + (code || 'UNAVAILABLE') + ')';
    if (!body) return '서버가 JSON이 아닌 응답을 돌려줬습니다. 배포 경로(/operator/api)와 rewrite를 확인하세요.';
    return '요청을 처리하지 못했습니다. (' + (code || 'HTTP ' + status) + ')';
  }

  /* ---- 확정 판매 기록 (draft 08) ------------------------------------------
   * The write the console was missing. Everything here is shaped by the rules of
   * `POST /operator/api/orders`: the amount can only be the catalogue amount, a
   * B2B SKU may only travel under the B2B channel, and the sheet columns are
   * the sheet's own. The page cannot submit a sale the server would refuse for
   * a reason the operator could have been told before clicking.
   */

  /** Rows the sale form can pick from: retail variants and B2B tiers, one entry
   * per SKU (the 10장 tier is a variant row too — it is listed once, as a tier). */
  function orderOptions(catalog) {
    if (!catalog || catalog.ok !== true) return [];
    const options = [];
    const variants = Array.isArray(catalog.variants) ? catalog.variants : [];
    variants.forEach(function (variant) {
      if (variant.availability === 'quote_only') return;
      if (typeof variant.price !== 'number' || !Number.isSafeInteger(variant.price)) return;
      options.push({
        sku: variant.sku,
        label: variant.name,
        quantity: variant.quantity,
        amount: variant.price,
        amountText: money(variant.price),
        kind: 'b2c',
        channel: '자사몰'
      });
    });
    const tiers = catalog.b2b && Array.isArray(catalog.b2b.tiers) ? catalog.b2b.tiers : [];
    tiers.forEach(function (tier) {
      if (typeof tier.amount !== 'number' || !Number.isSafeInteger(tier.amount)) return;
      options.push({
        sku: tier.sku,
        label: 'KORUAL BATH TOWEL B2B ' + tier.quantity + '장',
        quantity: tier.quantity,
        amount: tier.amount,
        amountText: money(tier.amount),
        kind: 'b2b',
        channel: 'B2B'
      });
    });
    return options;
  }

  function optionBySku(catalog, sku) {
    const wanted = String(sku || '').trim();
    if (!wanted) return null;
    return orderOptions(catalog).find(function (option) { return option.sku === wanted; }) || null;
  }

  /** A channel's own KST date — the 주문일 column is a KST calendar date. */
  function todayKst(now) {
    const base = now instanceof Date ? now.getTime() : Number(now || Date.now());
    const kst = new Date(base + 9 * 60 * 60 * 1000);
    return kst.getUTCFullYear() + '-' + String(kst.getUTCMonth() + 1).padStart(2, '0') + '-' + String(kst.getUTCDate()).padStart(2, '0');
  }

  const ORDER_ERRORS = Object.freeze({
    UNKNOWN_SKU: '카탈로그에 있는 SKU를 고르세요.',
    INVALID_CHANNEL: '채널은 시트가 아는 채널 중에서 고르세요.',
    INVALID_SHIPPING_STATE: '배송상태는 시트의 상태 중에서 고르세요.',
    INVALID_ORDER_DATE: '주문일을 YYYY-MM-DD로 입력하세요.',
    INVALID_CONTACT: '연락처를 숫자와 -로 입력하세요(비워도 됩니다).',
    INVALID_TRACKING: '송장번호는 영문·숫자·-로 입력하세요(비워도 됩니다).',
    CHANNEL_SKU_MISMATCH: 'B2B 단가 SKU는 B2B 채널에만, 소매 SKU는 B2B가 아닌 채널에만 기록할 수 있습니다.',
    AMOUNT_MISMATCH: '금액이 카탈로그 금액과 다릅니다. 카탈로그에서 SKU를 다시 고르세요.',
    QUANTITY_NOT_PRICED: '카탈로그에 없는 수량입니다.',
    QUANTITY_MISMATCH: '수량이 SKU와 맞지 않습니다.',
    INVALID_AMOUNT: '금액을 카탈로그에서 가져오지 못했습니다.',
    INVALID_ORDER_ID: '주문ID 형식이 올바르지 않습니다.',
    COLUMN_NOT_IN_SHEET: '시트에 없는 열이 포함되어 거절되었습니다.',
    ENTITY_FORBIDDEN: 'ADMIN만 판매를 시트에 기록할 수 있습니다. (MANAGER는 주문 쓰기 권한이 없습니다)',
    ACTION_FORBIDDEN: '이 역할에는 판매 기록 권한이 없습니다.',
    ROLE_FORBIDDEN: '이 역할에는 판매 기록 권한이 없습니다.',
    IDEMPOTENCY_KEY_REUSED: '같은 멱등키로 다른 내용을 보냈습니다. 키를 새로 발급받으세요(새로고침).',
    IDEMPOTENCY_IN_PROGRESS: '같은 요청이 처리 중입니다. 잠시 뒤 결과를 확인하세요 — 다시 누르지 마세요.',
    IDEMPOTENCY_INVALID: '멱등키 형식이 올바르지 않습니다.',
    IDEMPOTENCY_UNAVAILABLE: '멱등 저장소를 사용할 수 없어 기록하지 않았습니다.',
    AUDIT_UNAVAILABLE: '감사 로그를 쓸 수 없어 기록하지 않았습니다.',
    RATE_LIMITED: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.'
  });

  /**
   * Validate the sale form against the catalogue before it is sent, so the
   * operator is not told after a round trip what the page could see.
   * @returns {{ok:true, body:object, option:object} | {ok:false, code:string, message:string}}
   */
  function salePayload(form, catalog, options) {
    const input = form || {};
    const config = options || {};
    const channels = catalog && Array.isArray(catalog.order_channels) ? catalog.order_channels : [];
    const states = catalog && Array.isArray(catalog.order_states) ? catalog.order_states : [];
    if (!channels.length || !states.length) {
      return { ok: false, code: 'CATALOG_UNAVAILABLE', message: '카탈로그를 먼저 불러와야 판매를 기록할 수 있습니다.' };
    }

    const option = optionBySku(catalog, input.sku);
    if (!option) return { ok: false, code: 'UNKNOWN_SKU', message: ORDER_ERRORS.UNKNOWN_SKU };

    const channel = String(input.channel || option.channel || '').trim();
    if (channels.indexOf(channel) === -1) return { ok: false, code: 'INVALID_CHANNEL', message: ORDER_ERRORS.INVALID_CHANNEL };
    if (option.kind === 'b2b' && channel !== 'B2B') return { ok: false, code: 'CHANNEL_SKU_MISMATCH', message: ORDER_ERRORS.CHANNEL_SKU_MISMATCH };
    if (channel === 'B2B' && option.kind !== 'b2b') return { ok: false, code: 'CHANNEL_SKU_MISMATCH', message: ORDER_ERRORS.CHANNEL_SKU_MISMATCH };

    const state = String(input.shipping_state || '결제완료').trim();
    if (states.indexOf(state) === -1) return { ok: false, code: 'INVALID_SHIPPING_STATE', message: ORDER_ERRORS.INVALID_SHIPPING_STATE };

    const orderedAt = String(input.ordered_at || '').trim() || todayKst(config.now);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(orderedAt)) return { ok: false, code: 'INVALID_ORDER_DATE', message: ORDER_ERRORS.INVALID_ORDER_DATE };

    const contact = String(input.contact || '').trim();
    if (contact && !/^[0-9+\-()\s]{7,40}$/.test(contact)) return { ok: false, code: 'INVALID_CONTACT', message: ORDER_ERRORS.INVALID_CONTACT };
    const tracking = String(input.tracking || '').trim();
    if (tracking && !/^[0-9A-Za-z-]{4,40}$/.test(tracking)) return { ok: false, code: 'INVALID_TRACKING', message: ORDER_ERRORS.INVALID_TRACKING };

    // The amount is the catalogue's, never the field's: a readonly input is a
    // convenience, not a boundary, and the server checks the same number again.
    const typed = input.amount === undefined || input.amount === null || input.amount === '' ? null : Number(input.amount);
    if (typed !== null && typed !== option.amount) {
      return { ok: false, code: 'AMOUNT_MISMATCH', message: ORDER_ERRORS.AMOUNT_MISMATCH };
    }

    return {
      ok: true,
      option: option,
      body: {
        ordered_at: orderedAt,
        channel: channel,
        sku: option.sku,
        quantity: option.quantity,
        amount: option.amount,
        shipping_state: state,
        contact: contact || undefined,
        tracking_number: tracking || undefined,
        external_id: String(input.external_id || '').trim().slice(0, 60) || undefined,
        memo: String(input.memo || '').trim().slice(0, 200) || undefined
      }
    };
  }

  /**
   * One key per attempt, carried by the browser so a double click or a flaky
   * network becomes one sheet row. Generated client-side (a UUID) and rotated
   * only after the server has answered — a retry must reuse the same key, which
   * is the whole point of it.
   */
  function newIdempotencyKey(randomUUID) {
    const raw = typeof randomUUID === 'function' ? String(randomUUID() || '') : '';
    const cleaned = raw.toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (cleaned.length >= 8) return ('sale-' + cleaned).slice(0, 80);
    const fallback = 'sale-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    return fallback.replace(/[^a-z0-9_-]/g, '').slice(0, 80);
  }

  /** Only ADMIN holds orders:write (operator-policy.mjs), so only ADMIN sees an
   * enabled form. The server refuses everyone else anyway. */
  function canRecordSale(capabilities) {
    if (!capabilities || capabilities.ok === false) return false;
    if (String(capabilities.role || '').toUpperCase() !== 'ADMIN') return false;
    const entities = capabilities.entities;
    if (!entities || typeof entities !== 'object') return false;
    const orders = entities.orders;
    return Array.isArray(orders) && orders.indexOf('write') !== -1;
  }

  /** What came back from POST /orders, in words an operator can act on. */
  function orderOutcome(status, body, options) {
    const config = options || {};
    const replay = config.replay === true;
    if (status === 200 && body && body.ok === true) {
      if (!body.order_id) {
        return {
          ok: false,
          code: 'NO_ORDER_ID',
          message: '서버가 기록했다고 답했지만 주문ID가 없습니다. 시트의 Orders 탭을 직접 확인하세요 — 기록되었는지 확실하지 않습니다.'
        };
      }
      return {
        ok: true,
        orderId: body.order_id,
        message: '판매 1건을 시트에 기록했습니다. 주문ID ' + body.order_id +
          (replay ? ' · 재시도 응답을 재생했습니다(시트에는 1건만 기록됨).' : '.')
      };
    }
    const code = body && typeof body === 'object' ? String(body.error || '') : '';
    if (code && ORDER_ERRORS[code]) return { ok: false, code: code, message: ORDER_ERRORS[code] };
    if (!body) return { ok: false, code: 'BAD_RESPONSE', message: '서버가 JSON이 아닌 응답을 돌려줬습니다. 기록되었는지 확실하지 않으니 시트를 확인하세요.' };
    if (status === 401) return { ok: false, code: code || 'UNAUTHENTICATED', message: '로그인이 필요합니다. 다시 로그인하세요.' };
    if (status === 403) return { ok: false, code: code || 'FORBIDDEN', message: '권한이 없습니다. (' + (code || 'FORBIDDEN') + ')' };
    if (status === 409) return { ok: false, code: code || 'IN_PROGRESS', message: '같은 요청이 처리 중입니다. 다시 누르지 말고 잠시 뒤 목록을 확인하세요.' };
    if (status === 422) return { ok: false, code: code || 'KEY_REUSED', message: '같은 멱등키로 다른 내용을 보냈습니다. 새로고침으로 키를 새로 발급받으세요.' };
    if (status === 502 || status === 503) return { ok: false, code: code || 'UNAVAILABLE', message: '기록 경로가 응답하지 않았습니다. 기록되지 않았을 수 있으니 시트를 확인하세요. (' + (code || 'HTTP ' + status) + ')' };
    return { ok: false, code: code || 'HTTP_' + status, message: '기록하지 못했습니다. (' + (code || 'HTTP ' + status) + ')' };
  }

  /**
   * 파일럿 재고 경보 — 50세트 파일럿 기준 누적 판매·잔여.
   * 취소 행은 팔린 것으로 세지 않고, 수량을 읽을 수 없는 행은 따로 보고한다
   * (모르는 숫자를 0으로 더하지 않는다).
   */
  function inventoryStatus(ordersPayload, pilot) {
    const config = pilot || {};
    const capacity = Number.isSafeInteger(config.sets) && config.sets > 0 ? config.sets : null;
    const threshold = Number.isSafeInteger(config.low_stock_threshold) ? config.low_stock_threshold : null;
    const records = ordersPayload && ordersPayload.ok === true && Array.isArray(ordersPayload.records) ? ordersPayload.records : [];

    let sold = 0;
    let revenue = 0;
    let cancelled = 0;
    let unreadable = 0;
    records.forEach(function (record) {
      const quantity = Number(record && record['수량']);
      const amount = Number(record && record['결제금액']);
      const state = String((record && record['배송상태']) || '');
      if (!Number.isSafeInteger(quantity) || quantity <= 0) { unreadable += 1; return; }
      if (state === '취소') { cancelled += quantity; return; }
      sold += quantity;
      if (Number.isSafeInteger(amount) && amount >= 0) revenue += amount;
    });

    const remaining = capacity === null ? null : capacity - sold;
    let level = 'unknown';
    if (capacity === null) level = 'unknown';
    else if (remaining <= 0) level = 'out';
    else if (threshold !== null && remaining <= threshold) level = 'low';
    else level = 'ok';

    const badge = { ok: '재고 정상', low: '재고 경보', out: '파일럿 소진', unknown: '재고 확인 중' }[level];
    const parts = [];
    if (capacity === null) {
      parts.push('파일럿 재고 기준을 불러오지 못했습니다.');
    } else {
      parts.push('파일럿 ' + capacity + '세트 중 판매 ' + sold + '세트 · 잔여 ' + remaining + '세트');
      if (level === 'out') parts.push('파일럿 수량을 모두 소진했습니다. 재발주 여부를 결정해야 합니다.');
      if (level === 'low') parts.push('잔여가 ' + threshold + '세트 이하입니다. 재발주를 검토하세요.');
    }
    if (cancelled) parts.push('취소 ' + cancelled + '세트는 판매에서 제외');
    if (unreadable) parts.push('수량을 읽지 못한 행 ' + unreadable + '건 — 시트 확인 필요');
    parts.push('매출 합계 ' + money(revenue) + ' (취소 제외)');

    return {
      capacity: capacity,
      threshold: threshold,
      sold: sold,
      remaining: remaining,
      cancelled: cancelled,
      unreadable: unreadable,
      revenue: revenue,
      level: level,
      badge: badge,
      text: parts.join(' · ')
    };
  }

  /** The three panels' summary lines, computed once so the DOM stays dumb. */
  function summary(catalog, quotes, orders) {
    const variants = catalogRows(catalog);
    const quoteList = quoteRows(quotes);
    const orderList = orderRows(orders);
    const openQuotes = quoteList.filter(function (quote) { return quote.status === 'REQUESTED' || quote.status === 'CONTACTED' || quote.status === 'QUOTED'; }).length;
    const inTransit = orderList.filter(function (order) { return order.state === '출고준비' || order.state === '배송중'; }).length;
    return {
      variants: variants.length,
      // 지금 팔 수 없는 B2C 구성(준비 중·품절)과 그 구성이 가진 차단 플래그를 나눠 센다.
      notOnSale: variants.filter(function (row) { return row.availability === 'preparing' || row.availability === 'sold_out'; }).length,
      blockingFlags: variants.filter(function (row) { return row.flags.length > 0; }).length,
      quotes: quoteList.length,
      openQuotes: openQuotes,
      orders: orderList.length,
      inTransit: inTransit
    };
  }

  /* ---- DOM wiring ------------------------------------------------------- */

  function mount(doc) {
    const document = doc || globalThis.document;
    if (!document) return null;
    const root = document.querySelector('[data-korual-operator]');
    if (!root) return null;

    const loginPanel = document.getElementById('loginPanel');
    const loginForm = document.getElementById('loginForm');
    const loginStatus = document.getElementById('loginStatus');
    const consolePanel = document.getElementById('consolePanel');
    const sessionLine = document.getElementById('sessionLine');
    const catalogStatus = document.getElementById('catalogStatus');
    const catalogBody = document.getElementById('catalogRows');
    const tierBody = document.getElementById('tierRows');
    const flagLine = document.getElementById('catalogFlags');
    const quoteStatus = document.getElementById('quoteStatus');
    const quoteBody = document.getElementById('quoteRows');
    const quoteActionStatus = document.getElementById('quoteActionStatus');
    const orderStatus = document.getElementById('orderStatus');
    const orderBody = document.getElementById('orderRows');
    const summaryLine = document.getElementById('summaryLine');
    const inventoryBadge = document.getElementById('inventoryBadge');
    const inventoryLine = document.getElementById('inventoryLine');
    const saleForm = document.getElementById('saleForm');
    const saleSku = document.getElementById('saleSku');
    const saleChannel = document.getElementById('saleChannel');
    const saleState = document.getElementById('saleState');
    const saleAmount = document.getElementById('saleAmount');
    const saleQuantity = document.getElementById('saleQuantity');
    const saleSubmit = document.getElementById('saleSubmit');
    const saleStatus = document.getElementById('saleStatus');
    const saleKeyLine = document.getElementById('saleKeyLine');
    const saleGate = document.getElementById('saleGate');

    let csrf = '';
    let catalogPayload = null;
    let ordersPayload = null;
    let capabilities = null;
    let submittingSale = false;
    let savingQuote = null;
    // One key per sale attempt. Kept until the server answers, so a double click
    // and a retry of the same attempt are the same write.
    let saleKey = newIdempotencyKey(globalThis.crypto && globalThis.crypto.randomUUID ? function () { return globalThis.crypto.randomUUID(); } : null);

    function request(path, options) {
      const config = options || {};
      const headers = Object.assign({}, config.headers || {});
      headers.Accept = 'application/json';
      headers[OPERATOR_HEADER] = '1';
      if (config.body !== undefined) headers['Content-Type'] = 'application/json';
      if (config.csrf) {
        const token = csrf || csrfToken();
        if (token) headers['x-korual-csrf'] = token;
      }
      return fetch(path, {
        method: config.method || 'GET',
        headers: headers,
        credentials: 'same-origin',
        body: config.body === undefined ? undefined : JSON.stringify(config.body)
      }).then(function (response) {
        return response.text().then(function (raw) {
          let body;
          try { body = JSON.parse(raw); } catch (error) { body = null; }
          return {
            status: response.status,
            body: body,
            replay: response.headers && response.headers.get ? response.headers.get('idempotency-control') === 'replay' : false
          };
        });
      });
    }

    function setStatus(node, state, message) {
      if (!node) return;
      node.textContent = message;
      node.setAttribute('data-state', state);
      node.hidden = false;
    }

    function cell(tag, value) {
      const node = document.createElement(tag);
      node.textContent = value;
      return node;
    }

    function fillTable(body, rows, columns) {
      if (!body) return;
      body.innerHTML = '';
      rows.forEach(function (row) {
        const line = document.createElement('tr');
        columns.forEach(function (column) { line.appendChild(cell('td', row[column])); });
        body.appendChild(line);
      });
    }

    function signedIn(user, sessionCapabilities) {
      if (loginPanel) loginPanel.hidden = true;
      if (consolePanel) consolePanel.hidden = false;
      capabilities = normalizeCapabilities(withCapabilities(user, sessionCapabilities));
      if (sessionLine) sessionLine.textContent = '로그인 ' + (user && user.username ? user.username : '') + ' · ' + capabilityText(capabilities);
      applySaleGate();
      loadAll();
    }

    /* ---- B2B 견적 회신 ----------------------------------------------------- */

    /** One row spanning all 11 columns of the quote table, so a table with no
     *  data never looks like a broken header-only table (D14). */
    function renderQuoteEmpty(message) {
      if (!quoteBody) return;
      quoteBody.innerHTML = '';
      const columnCount = 11;
      const line = document.createElement('tr');
      const empty = document.createElement('td');
      empty.colSpan = columnCount;
      empty.className = 'empty';
      empty.textContent = message;
      line.appendChild(empty);
      quoteBody.appendChild(line);
    }

    /** The quote table. With 0 rows it keeps an explicit empty-state row (D14),
     *  and only an ADMIN gets the status select, memo input and save button. */
    function renderQuoteTable(payload) {
      if (!quoteBody) return;
      quoteBody.innerHTML = '';
      const rows = quoteRows(payload);
      if (!rows.length) {
        renderQuoteEmpty('접수된 B2B 견적 요청이 없습니다.');
        return;
      }
      const editable = canUpdateQuote(capabilities);
      rows.forEach(function (row) {
        const line = document.createElement('tr');
        line.setAttribute('data-quote-code', row.code);
        [row.code, row.created, row.company, row.contact, row.phone, String(row.quantity), row.amountText].forEach(function (value) {
          line.appendChild(cell('td', value === undefined || value === null ? '—' : value));
        });

        const statusCell = document.createElement('td');
        if (editable) {
          const select = document.createElement('select');
          select.setAttribute('data-quote-status', row.code);
          select.setAttribute('aria-label', row.code + ' 상태');
          quoteStatusOptions(row.status).forEach(function (status) {
            const option = document.createElement('option');
            option.value = status;
            option.textContent = quoteStatusLabel(status) + ' (' + status + ')';
            if (status === row.status) option.selected = true;
            select.appendChild(option);
          });
          select.value = row.status;
          statusCell.appendChild(select);
        } else {
          statusCell.textContent = quoteStatusLabel(row.status) + ' (' + row.status + ')';
        }
        line.appendChild(statusCell);

        const memoCell = document.createElement('td');
        if (editable) {
          const input = document.createElement('input');
          input.type = 'text';
          input.maxLength = QUOTE_MEMO_MAX;
          input.value = row.memoValue;
          input.placeholder = '회신 메모 (300자)';
          input.setAttribute('data-quote-memo', row.code);
          input.setAttribute('aria-label', row.code + ' 회신 메모');
          memoCell.appendChild(input);
        } else {
          memoCell.textContent = row.memo;
        }
        line.appendChild(memoCell);

        line.appendChild(cell('td', row.validUntil));

        const actionCell = document.createElement('td');
        const copyButton = document.createElement('button');
        copyButton.type = 'button';
        copyButton.className = 'ghost';
        copyButton.textContent = '문구 복사';
        copyButton.setAttribute('data-quote-copy', row.code);
        copyButton.setAttribute('aria-label', row.code + ' 회신 문구 복사');
        copyButton.addEventListener('click', function () { copyReply(row); });
        actionCell.appendChild(copyButton);
        if (editable) {
          const saveButton = document.createElement('button');
          saveButton.type = 'button';
          saveButton.textContent = '저장';
          saveButton.setAttribute('data-quote-save', row.code);
          saveButton.setAttribute('aria-label', row.code + ' 저장');
          saveButton.addEventListener('click', function () { submitQuote(row, line, saveButton); });
          actionCell.appendChild(saveButton);
        }
        line.appendChild(actionCell);
        quoteBody.appendChild(line);
      });
    }

    function setQuoteControls(line, enabled, button, label) {
      if (button) { button.disabled = !enabled; button.textContent = label; }
      if (!line || typeof line.querySelectorAll !== 'function') return;
      Array.prototype.forEach.call(line.querySelectorAll('select, input'), function (element) {
        element.disabled = !enabled;
      });
    }

    function submitQuote(row, line, button) {
      if (!canUpdateQuote(capabilities)) return setStatus(quoteActionStatus, 'error', QUOTE_ERRORS.ROLE_FORBIDDEN);
      if (savingQuote) return;
      const select = line && typeof line.querySelector === 'function' ? line.querySelector('select[data-quote-status]') : null;
      const memoInput = line && typeof line.querySelector === 'function' ? line.querySelector('input[data-quote-memo]') : null;
      const prepared = quoteUpdatePayload({
        status: select ? select.value : row.status,
        memo: memoInput ? memoInput.value : row.memoValue
      });
      if (!prepared.ok) {
        setStatus(quoteActionStatus, 'error', prepared.message);
        return;
      }
      savingQuote = row.code;
      setQuoteControls(line, false, button, '저장 중…');
      setStatus(quoteActionStatus, 'info', row.code + ' 저장 중…');
      return request(ENDPOINTS.quotes + '/' + encodeURIComponent(row.code), { method: 'PATCH', csrf: true, body: prepared.body })
        .then(function (result) {
          const outcome = quoteOutcome(result.status, result.body);
          savingQuote = null;
          if (outcome.ok) {
            setStatus(quoteActionStatus, 'ready', outcome.message);
            return loadAll();
          }
          setQuoteControls(line, true, button, '저장');
          setStatus(quoteActionStatus, 'error', outcome.message);
          return null;
        })
        .catch(function () {
          savingQuote = null;
          setQuoteControls(line, true, button, '저장');
          setStatus(quoteActionStatus, 'error', '네트워크 오류입니다. 저장되었는지 확실하지 않으니 새로고침해 상태를 확인하세요.');
        });
    }

    function copyReply(row) {
      const reply = quoteReplyText(row);
      return copyText(reply, { navigator: globalThis.navigator, document: document }).then(function (result) {
        if (result && result.ok) setStatus(quoteActionStatus, 'ready', '견적 ' + row.code + ' 회신 문구를 복사했습니다.');
        else setStatus(quoteActionStatus, 'error', '클립보드에 복사하지 못했습니다. 브라우저 권한을 확인하거나 문구를 직접 선택해 복사하세요.');
        return result;
      });
    }

    /* ---- 확정 판매 기록 --------------------------------------------------- */

    function selectedOption() {
      return optionBySku(catalogPayload, saleSku ? saleSku.value : '');
    }

    /** Amount and quantity are read off the catalogue, never typed. */
    function showSelected() {
      const option = selectedOption();
      if (saleAmount) saleAmount.value = option ? option.amountText : '';
      if (saleQuantity) saleQuantity.value = option ? option.quantity + '장' : '';
      if (saleChannel && option && option.channel) saleChannel.value = option.channel;
    }

    function fillSelect(select, values, labelFor) {
      if (!select) return;
      select.innerHTML = '';
      values.forEach(function (value) {
        const option = document.createElement('option');
        option.value = String(value);
        option.textContent = labelFor ? labelFor(value) : String(value);
        select.appendChild(option);
      });
    }

    /** The form is ADMIN-only, and stays visibly disabled for anyone else. */
    function applySaleGate() {
      const allowed = canRecordSale(capabilities);
      if (saleGate) {
        saleGate.textContent = allowed
          ? 'ADMIN 권한입니다. 기록한 판매는 운영 시트 Orders 탭에 한 행으로 들어갑니다. 금액은 카탈로그가 정합니다.'
          : '이 화면에서 판매를 기록할 수 있는 권한이 없습니다(ADMIN 전용). 목록은 계속 볼 수 있습니다.';
        saleGate.setAttribute('data-state', allowed ? 'ready' : 'error');
      }
      if (saleForm) {
        Array.prototype.forEach.call(saleForm.elements, function (element) {
          if (element === saleSubmit) return;
          element.disabled = !allowed;
        });
      }
      if (saleSubmit) {
        saleSubmit.disabled = !allowed;
        saleSubmit.textContent = allowed ? '시트에 기록' : 'ADMIN 전용';
      }
      if (saleKeyLine) saleKeyLine.textContent = allowed ? '멱등키 ' + saleKey + ' — 재시도해도 시트에는 1건만 기록됩니다.' : '';
    }

    function renderSaleForm(payload) {
      catalogPayload = payload;
      const options = orderOptions(payload);
      if (saleSku) {
        saleSku.innerHTML = '';
        options.forEach(function (option) {
          const node = document.createElement('option');
          node.value = option.sku;
          node.textContent = option.label + ' · ' + option.amountText;
          saleSku.appendChild(node);
        });
      }
      const channels = payload && Array.isArray(payload.order_channels) ? payload.order_channels : [];
      fillSelect(saleChannel, channels);
      const states = payload && Array.isArray(payload.order_states) ? payload.order_states : [];
      fillSelect(saleState, states);
      if (saleSku && options.length && !saleSku.value) saleSku.value = options[0].sku;
      if (saleForm && saleForm.elements.ordered_at && !saleForm.elements.ordered_at.value) {
        saleForm.elements.ordered_at.value = todayKst();
      }
      showSelected();
      applySaleGate();
      renderInventory();
    }

    /** 누적 판매·잔여 재고 — shown only once both the catalogue (the pilot
     * capacity) and the order list have arrived, so a half-loaded screen never
     * reports "0 sold". */
    function renderInventory() {
      if (!inventoryBadge || !inventoryLine) return;
      if (!catalogPayload || !ordersPayload) {
        inventoryBadge.textContent = '재고 확인 중';
        inventoryBadge.setAttribute('data-level', 'unknown');
        inventoryBadge.hidden = false;
        inventoryLine.textContent = '카탈로그와 주문 목록을 불러오면 파일럿 잔여 재고를 계산합니다.';
        inventoryLine.setAttribute('data-level', 'unknown');
        return;
      }
      const status = inventoryStatus(ordersPayload, catalogPayload.pilot);
      inventoryBadge.textContent = status.badge;
      inventoryBadge.setAttribute('data-level', status.level);
      inventoryBadge.hidden = false;
      inventoryLine.textContent = status.text;
      inventoryLine.setAttribute('data-level', status.level);
    }

    function submitSale() {
      if (!saleForm) return;
      if (!canRecordSale(capabilities)) return setStatus(saleStatus, 'error', ORDER_ERRORS.ENTITY_FORBIDDEN);
      if (submittingSale) return;
      const values = {};
      Array.prototype.forEach.call(saleForm.elements, function (element) {
        if (!element.name) return;
        values[element.name] = element.value;
      });
      const prepared = salePayload(values, catalogPayload);
      if (!prepared.ok) {
        setStatus(saleStatus, 'error', prepared.message);
        return;
      }
      if (saleSubmit) { saleSubmit.disabled = true; saleSubmit.textContent = '기록 중…'; }
      submittingSale = true;
      const key = saleKey;
      request(ENDPOINTS.sales, { method: 'POST', csrf: true, body: prepared.body, headers: { 'idempotency-key': key } })
        .then(function (result) {
          const outcome = orderOutcome(result.status, result.body, { replay: result.replay });
          setStatus(saleStatus, outcome.ok ? 'ready' : 'error', outcome.message);
          if (outcome.ok) {
            // A new sale needs a new key; the old one belongs to the row just written.
            saleKey = newIdempotencyKey(globalThis.crypto && globalThis.crypto.randomUUID ? function () { return globalThis.crypto.randomUUID(); } : null);
            saleForm.reset();
            renderSaleForm(catalogPayload);
            if (saleSku && prepared.option) saleSku.value = prepared.option.sku;
            showSelected();
            loadAll();
          }
          submittingSale = false;
          applySaleGate();
        })
        .catch(function () {
          submittingSale = false;
          setStatus(saleStatus, 'error', '네트워크 오류입니다. 기록되었는지 확실하지 않으니 같은 멱등키로 다시 시도하거나 시트를 확인하세요.');
          applySaleGate();
        });
    }

    function loadAll() {
      const results = { catalog: null, quotes: null, orders: null };

      const catalogPromise = request(ENDPOINTS.catalog).then(function (result) {
        if (result.status !== 200 || !result.body) {
          setStatus(catalogStatus, 'error', errorText(result.status, result.body));
          fillTable(catalogBody, [], []);
          fillTable(tierBody, [], []);
          return;
        }
        const rows = catalogRows(result.body);
        setStatus(catalogStatus, 'ready', '가격 기준일 ' + text(result.body.catalog_version) + ' · 구성 ' + rows.length + '개');
        fillTable(catalogBody, rows, ['sku', 'name', 'priceText', 'unitCostText', 'contributionText', 'marginText', 'sheetStatus', 'flagText']);
        fillTable(tierBody, tierRows(result.body), ['quantity', 'amountText', 'unitCostText', 'contributionText', 'marginText']);
        if (flagLine) {
          const flags = Array.isArray(result.body.flags) ? result.body.flags : [];
          flagLine.textContent = flags.length ? '차단 플래그 ' + flags.join(' · ') : '차단 플래그 없음';
        }
        results.catalog = result.body;
        renderSaleForm(result.body);
        refreshSummary();
      });

      const quotePromise = request(ENDPOINTS.quotes + '?limit=50').then(function (result) {
        if (result.status !== 200 || !result.body) {
          setStatus(quoteStatus, 'error', errorText(result.status, result.body));
          renderQuoteEmpty('견적 요청을 불러오지 못했습니다. 위 오류를 확인하세요.');
          return;
        }
        const rows = quoteRows(result.body);
        setStatus(quoteStatus, 'ready', '최근 ' + rows.length + '건 · 열린 견적 ' + summary(null, result.body, null).openQuotes + '건');
        renderQuoteTable(result.body);
        results.quotes = result.body;
        refreshSummary();
      });

      const orderPromise = request(ENDPOINTS.orders).then(function (result) {
        if (result.status !== 200 || !result.body) {
          setStatus(orderStatus, 'error', errorText(result.status, result.body));
          fillTable(orderBody, [], []);
          return;
        }
        const rows = orderRows(result.body);
        setStatus(orderStatus, 'ready', '최근 ' + rows.length + '건 · 출고 전/배송중 ' + summary(null, null, result.body).inTransit + '건');
        fillTable(orderBody, rows, ['orderId', 'orderedAt', 'channel', 'sku', 'quantity', 'amountText', 'state', 'tracking', 'contact']);
        results.orders = result.body;
        ordersPayload = result.body;
        renderInventory();
        refreshSummary();
      });

      function refreshSummary() {
        if (!summaryLine) return;
        const totals = summary(results.catalog, results.quotes, results.orders);
        summaryLine.textContent = '구성 ' + totals.variants + '개(판매 불가 ' + totals.notOnSale + ' · 차단 플래그 ' + totals.blockingFlags + ') · 열린 견적 ' + totals.openQuotes + '건 · 출고 전/배송중 ' + totals.inTransit + '건';
      }

      return Promise.all([catalogPromise, quotePromise, orderPromise]);
    }

    function restoreSession() {
      return request(ENDPOINTS.session).then(function (result) {
        if (result.status === 200 && result.body && result.body.ok) return signedIn(result.body.user, result.body.capabilities);
        setStatus(loginStatus, 'info', errorText(result.status, result.body));
        if (loginPanel) loginPanel.hidden = false;
        return null;
      });
    }

    if (loginForm) {
      loginForm.addEventListener('submit', function (event) {
        event.preventDefault();
        const username = String((loginForm.elements.username && loginForm.elements.username.value) || '').trim();
        const password = String((loginForm.elements.password && loginForm.elements.password.value) || '');
        if (!username || !password) return setStatus(loginStatus, 'error', '아이디와 비밀번호를 입력하세요.');
        setStatus(loginStatus, 'info', '확인 중…');
        request(ENDPOINTS.session, { method: 'POST', body: { username: username, password: password } }).then(function (result) {
          if (result.status !== 200 || !result.body || !result.body.ok) return setStatus(loginStatus, 'error', errorText(result.status, result.body));
          csrf = String(result.body.csrf_token || '');
          if (loginForm.elements.password) loginForm.elements.password.value = '';
          setStatus(loginStatus, 'info', '로그인했습니다.');
          return signedIn(result.body.user, result.body.capabilities);
        }).catch(function () {
          setStatus(loginStatus, 'error', '네트워크 오류로 로그인하지 못했습니다.');
        });
      });
    }

    const refreshButton = document.getElementById('refreshAll');
    if (refreshButton) refreshButton.addEventListener('click', function () { loadAll(); });

    if (saleForm) {
      saleForm.addEventListener('submit', function (event) {
        event.preventDefault();
        submitSale();
      });
      saleForm.addEventListener('change', function (event) {
        if (event.target && (event.target.name === 'sku' || event.target.name === 'channel')) showSelected();
      });
    }

    return restoreSession();
  }

  globalThis.KorualOperator = Object.freeze({
    API_BASE: API_BASE,
    ENDPOINTS: ENDPOINTS,
    money: money,
    percent: percent,
    catalogRows: catalogRows,
    tierRows: tierRows,
    quoteRows: quoteRows,
    quoteStatusLabel: quoteStatusLabel,
    quoteStatusOptions: quoteStatusOptions,
    canUpdateQuote: canUpdateQuote,
    quoteUpdatePayload: quoteUpdatePayload,
    quoteOutcome: quoteOutcome,
    quoteTermsText: quoteTermsText,
    quoteReplyText: quoteReplyText,
    copyText: copyText,
    csrfToken: csrfToken,
    QUOTE_STATUSES: QUOTE_STATUSES,
    QUOTE_TRANSITIONS: QUOTE_TRANSITIONS,
    QUOTE_MEMO_MAX: QUOTE_MEMO_MAX,
    QUOTE_ERRORS: QUOTE_ERRORS,
    orderRows: orderRows,
    capabilityText: capabilityText,
    normalizeCapabilities: normalizeCapabilities,
    withCapabilities: withCapabilities,
    canRecordSale: canRecordSale,
    errorText: errorText,
    summary: summary,
    orderOptions: orderOptions,
    optionBySku: optionBySku,
    todayKst: todayKst,
    salePayload: salePayload,
    newIdempotencyKey: newIdempotencyKey,
    canRecordSale: canRecordSale,
    orderOutcome: orderOutcome,
    inventoryStatus: inventoryStatus,
    ORDER_ERRORS: ORDER_ERRORS,
    mount: mount
  });

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { mount(document); });
    else mount(document);
  }
})();
