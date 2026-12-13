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

  function sheetInteger(value) {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    const raw = String(value).trim();
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw)) return null;
    const n = Number(raw.replace(/,/g,''));
    return Number.isSafeInteger(n) ? n : null;
  }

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

  function quoteRows(payload) {
    if (!payload || payload.ok !== true || !Array.isArray(payload.quotes)) return [];
    return payload.quotes.map(function (quote) {
      const created = String(quote.created_at || '').slice(0, 10);
      return {
        code: quote.request_code,
        created: created || '—',
        company: text(quote.company),
        contact: text(quote.contact_name),
        phone: text(quote.phone),
        quantity: quote.quantity,
        amountText: money(quote.total_amount),
        status: text(quote.status),
        validUntil: text(quote.valid_until),
        desiredDate: text(quote.desired_date),
        memo: text(quote.memo)
      };
    });
  }

  // KORUAL_Excel 주문!A6:G205 uses packages, while Orders counts individual towels.
  function excelOrders(payload) {
    const rows = payload?.ok === true && payload.records;
    if (!Array.isArray(rows) || !rows.length) return {error:'복사할 주문이 없습니다.'};
    if (rows.length > 200 || payload.hasMore || payload.has_more || payload.total > rows.length)
      return {error:'전체 주문을 한 번에 옮길 수 없습니다. 조회 범위와 엑셀의 200행 한도를 확인하세요.'};
    const channels = new Map([['자사몰','Cafe24'],['Cafe24 자사몰','Cafe24'],['G마켓','G마켓·옥션(ESM)'],['옥션','G마켓·옥션(ESM)']]);
    const units = new Map([['P000000N',1],['P000000N-2',2],['P000000N-4',4],['P000000N-B2B10',10]]);
    const seen = new Set(), lines = [];
    for (const row of rows) {
      const fail = field => ({error:(lines.length+1)+'번째 주문의 '+field+' 확인이 필요합니다. 복사하지 않았습니다.'});
      if (!row) return fail('원본');
      const id = String(row['주문ID'] ?? '');
      if (!/^[A-Za-z0-9가-힣][A-Za-z0-9가-힣._:/-]{0,79}$/.test(id)) return fail('주문번호');
      const raw = String(row['주문일'] ?? '');
      const date = /^\d{4}-\d\d-\d\d$/.test(raw) ? raw :
        /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(raw) && Number.isFinite(Date.parse(raw))
        ? new Date(Date.parse(raw)+32400000).toISOString().slice(0,10) : '';
      if (!date || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date) return fail('날짜');
      const channel = channels.get(row['채널']) || row['채널'];
      if (!['Cafe24','그립','판판대로','스마트스토어','쿠팡','G마켓·옥션(ESM)','B2B'].includes(channel)) return fail('채널');
      const sku = row.SKU, unit = units.get(sku);
      if (!unit || (unit===10)!==(channel==='B2B')) return fail('SKU 또는 판매 채널');
      const key = [channel,id.toUpperCase(),sku].join('|');
      if (seen.has(key)) return fail('중복 번호 및 상태');
      seen.add(key);
      const state = row['배송상태']==='출고준비'?'배송준비':row['배송상태'];
      const excluded = ['견적','입금대기','취소','환불완료'].includes(state);
      if (!excluded && !['결제완료','배송준비','배송중','배송완료','구매확정'].includes(state)) return fail('상태');
      const qty = sheetInteger(row['수량']), paid = sheetInteger(row['결제금액']);
      if (!qty || qty%unit) return fail('장수와 세트 구성');
      if (paid===null || (!paid && !excluded)) return fail('결제금액');
      lines.push([date,channel,id,sku,qty/unit,paid,state].join('\t'));
    }
    return {text:lines.join('\r\n'), count:lines.length};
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
        amountText: money(sheetInteger(record['결제금액'])),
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

  function sessionUser(body) {
    if (body?.ok !== true || !body.user || !body.user.role) return null;
    const user = body.user;
    const caps = body.capabilities || user.capabilities;
    if (!caps || Array.isArray(caps)) return {...user, capabilities: Array.isArray(caps) ? caps : []};
    if (caps.ok !== true || caps.role !== user.role) return {...user, capabilities: []};
    return {...user, capabilities: caps};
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
    if (code === 'duplicate_id') return { ok:false, code, message:'이미 등록된 주문번호입니다. 주문 내역을 확인하세요.' };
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
    let missingAmounts = 0;
    let estimates = 0;
    const loaded = ordersPayload?.ok === true && Array.isArray(ordersPayload.records);
    records.forEach(function (record) {
      const quantity = sheetInteger(record && record['수량']);
      const amount = sheetInteger(record && record['결제금액']);
      const state = String((record && record['배송상태']) || '');
      if (state === '견적') { estimates++; return; }
      if (!['결제완료','출고준비','배송중','배송완료','취소'].includes(state)) { unreadable++; return; }
      if (!Number.isSafeInteger(quantity) || quantity <= 0) { unreadable += 1; return; }
      if (state === '취소') { cancelled += quantity; return; }
      sold += quantity;
      if (amount === null) missingAmounts++; else revenue += amount;
    });

    const remaining = !loaded || unreadable || capacity === null ? null : capacity - sold;
    let level = 'unknown';
    if (remaining === null) level = 'unknown';
    else if (remaining <= 0) level = 'out';
    else if (threshold !== null && remaining <= threshold) level = 'low';
    else level = 'ok';

    const badge = { ok: '재고 정상', low: '재고 경보', out: '파일럿 소진', unknown: '재고 확인 중' }[level];
    const parts = [];
    if (!loaded) parts.push('주문 원장 미확인');
    else if (unreadable) parts.push('잔여 재고 미확인');
    else if (capacity === null) {
      parts.push('파일럿 재고 기준을 불러오지 못했습니다.');
    } else {
      parts.push('파일럿 ' + capacity + '세트 중 판매 ' + sold + '세트 · 잔여 ' + remaining + '세트');
      if (level === 'out') parts.push('파일럿 수량을 모두 소진했습니다. 재발주 여부를 결정해야 합니다.');
      if (level === 'low') parts.push('잔여가 ' + threshold + '세트 이하입니다. 재발주를 검토하세요.');
    }
    if (cancelled) parts.push('취소 ' + cancelled + '세트는 판매에서 제외');
    if (estimates) parts.push('견적 ' + estimates + '건 제외');
    if (unreadable) parts.push('수량 또는 상태를 읽지 못한 행 ' + unreadable + '건 — 시트 확인 필요');
    if (missingAmounts) parts.push('결제금액 미확인 ' + missingAmounts + '건');
    if (loaded) parts.push((missingAmounts || unreadable ? '확인된 금액 소계 ' : '상품 매출 합계 ') + money(revenue));

    return {
      capacity: capacity,
      threshold: threshold,
      sold: sold,
      remaining: remaining,
      cancelled: cancelled,
      estimates, missingAmounts, complete: Boolean(loaded && !unreadable && !missingAmounts),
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
      // 준비 중인 구성(아직 팔 수 없음)과 그 구성이 가진 차단 플래그를 나눠 센다.
      notOnSale: variants.filter(function (row) { return row.availability === 'preparing'; }).length,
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

    let csrf = String(document.cookie || '').split(';').map(s=>s.trim()).find(s=>s.startsWith('__Host-korual_csrf=') || s.startsWith('korual_csrf_dev='))?.split('=')[1] || '';
    let catalogPayload = null;
    let ordersPayload = null;
    let capabilities = null;
    let submittingSale = false;
    // One key per sale attempt. Kept until the server answers, so a double click
    // and a retry of the same attempt are the same write.
    let saleKey = newIdempotencyKey(globalThis.crypto && globalThis.crypto.randomUUID ? function () { return globalThis.crypto.randomUUID(); } : null);

    function request(path, options) {
      const config = options || {};
      const headers = Object.assign({}, config.headers || {});
      headers.Accept = 'application/json';
      headers[OPERATOR_HEADER] = '1';
      if (config.body !== undefined) headers['Content-Type'] = 'application/json';
      if (config.csrf && csrf) headers['x-korual-csrf'] = csrf;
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
      }).catch(function () { return {status: 0, body: null}; });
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
        columns.forEach(function (column, index) {
          const td = cell('td', row[column]);
          const table = body.closest && body.closest('table');
          if (table) td.setAttribute('data-label', table.tHead.rows[0].cells[index].textContent);
          line.appendChild(td);
        });
        body.appendChild(line);
      });
    }

    const byId = id => document.getElementById(id);
    const search = byId('findOrder'), filter = byId('filterOrder'), compare = byId('compareOrders');
    const categories = { orders: ['audit','orders','sale'], quotes: ['quotes'], catalog: ['catalog'] };
    function selectCategory() {
      if (!byId('mainNav')) return;
      const hash = window.location.hash.slice(1);
      const group = Object.keys(categories).find(key=>categories[key].includes(hash)) || 'orders';
      const active = categories[group].includes(hash) ? hash : 'audit';
      Object.values(categories).flat().forEach(id=>byId(id).hidden = id !== active);
      byId('subNav').hidden = group !== 'orders';
      document.querySelectorAll('#consolePanel nav a').forEach(link=>{
        const selected = link.dataset.group ? link.dataset.group === group : link.hash === '#' + active;
        if (selected) link.setAttribute('aria-current','page');
        else link.removeAttribute('aria-current');
      });
    }
    if (byId('mainNav')) {
      selectCategory();
      window.addEventListener('hashchange', () => {
        selectCategory();
        window.scrollTo(0,0);
      });
    }
    const excelButton = byId('copyExcel'), excelNote = byId('excelNote');
    if (excelButton) excelButton.addEventListener('click', async () => {
      const data = excelOrders(ordersPayload);
      if (data.error) { excelNote.textContent = data.error; return; }
      const current = sequence;
      try {
        await navigator.clipboard.writeText(data.text);
        if (current === sequence) excelNote.textContent = data.count+'행 복사 완료 · 빈 주문 시트 A6에 값만 붙여넣으세요. 기존 원장에 추가하면 취소가 누락될 수 있습니다.';
      } catch {
        if (current === sequence) excelNote.textContent = '복사 실패 · 보안 연결과 브라우저 클립보드 권한을 확인하세요.';
      }
    });
    function filterRows(reset) {
      if (excelButton) excelButton.disabled = !ordersPayload?.records?.length;
      if (!filter || !search) return;
      const rows = orderRows(ordersPayload);
      if (reset) {
        const chosen = filter.value;
        filter.replaceChildren(new Option('모든 상태',''));
        const states = new Set(rows.map(row => row.state));
        states.forEach(state => filter.add(new Option(state,state)));
        if (states.has(chosen)) filter.value = chosen;
      }
      const term = search.value.trim().toLowerCase();
      const visible = rows.filter(row => (!filter.value || filter.value === row.state) &&
        [row.orderId,row.channel,row.sku].some(value => String(value).toLowerCase().includes(term)));
      fillTable(orderBody, visible, ['orderId','orderedAt','channel','sku','quantity','amountText','state','tracking','contact']);
      byId('resultCount').textContent = !ordersPayload ? '목록 미확인' : !rows.length ? '원장에 등록된 주문이 없습니다.' :
        !visible.length ? '조건에 맞는 주문이 없습니다.' : visible.length + ' / ' + rows.length + '건';
    }
    if (search) search.addEventListener('input', () => filterRows(false));
    if (filter) filter.addEventListener('change', () => filterRows(false));
    if (compare) compare.addEventListener('click', async () => {
      const note = byId('auditNote');
      compare.disabled = true;
      compare.textContent = '대조 중…';
      note.dataset.level = '';
      note.textContent = '카페24와 운영 원장을 확인하고 있습니다.';
      ['remote','matched','missing','rate'].forEach(id => byId(id).textContent = '—');
      byId('matchRing').style.setProperty('--arc','0%');
      try {
        const result = await request(API_BASE + '/automation/syncOrders', {method:'POST',csrf:true,body:{payload:{}}});
        const r = result.body;
        if (result.status !== 200 || !r || !r.ok || r.mode !== 'compare_only' ||
            ![r.remoteOrders,r.matchedOrders,r.missingOrders,r.repeatedRemoteIds].every(n=>Number.isSafeInteger(n)&&n>=0) ||
            r.matchedOrders + r.missingOrders !== r.remoteOrders) {
          if (result.status === 401 || result.status === 403) throw new Error('session');
          throw new Error('invalid');
        }
        byId('remote').textContent = r.remoteOrders;
        byId('matched').textContent = r.matchedOrders;
        byId('missing').textContent = r.missingOrders;
        const pct = r.remoteOrders ? Math.floor(100*r.matchedOrders/r.remoteOrders)+'%' : '—';
        byId('rate').textContent = pct;
        if (r.remoteOrders) byId('matchRing').style.setProperty('--arc',pct);
        note.dataset.level = r.missingOrders || r.repeatedRemoteIds ? 'warn' : '';
        note.textContent = (r.start && r.end ? r.start + ' ~ ' + r.end + ' · ' : '') +
          (r.repeatedRemoteIds ? '중복 조회가 있습니다. 다시 대조하세요.' :
           r.missingOrders ? '누락 후보의 결제·취소 여부를 카페24에서 확인하세요.' :
           r.remoteOrders ? '모든 주문번호가 원장과 일치합니다.' : '해당 기간 카페24 주문이 없습니다.') +
           ' 원장 변경 없음';
      } catch (error) {
        note.dataset.level = 'error';
        note.textContent = error.message === 'session' ? '로그인 상태와 주문 대조 권한을 확인하세요.' :
          '대조할 수 없습니다. 연결 상태와 카페24 인증 설정을 확인하고 다시 시도하세요.';
      } finally {
        compare.disabled = false;
        compare.textContent = '다시 대조하기';
      }
    });

    function signedIn(user) {
      if (loginPanel) loginPanel.hidden = true;
      if (consolePanel) consolePanel.hidden = false;
      capabilities = normalizeCapabilities(user);
      if (sessionLine) sessionLine.textContent = '로그인 ' + (user && user.username ? user.username : '') + ' · ' + capabilityText(capabilities);
      applySaleGate();
      loadAll();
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
      if (saleChannel && option) {
        const wholesale = option.kind === 'b2b';
        Array.from(saleChannel.options).forEach(o => { o.disabled = (o.value === 'B2B') !== wholesale; });
        if (!saleChannel.value || (saleChannel.value === 'B2B') !== wholesale) saleChannel.value = option.channel;
      }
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
      const admin = canRecordSale(capabilities);
      const allowed = admin && Boolean(catalogPayload) && !submittingSale;
      if (saleGate) {
        saleGate.textContent = admin && !catalogPayload ? "상품 정보를 확인한 뒤 판매를 기록할 수 있습니다." : admin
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
        saleSubmit.textContent = !admin ? 'ADMIN 전용' : submittingSale ? '기록 중…' : !catalogPayload ? '상품 정보 대기' : '시트에 기록';
      }
      if (saleKeyLine) saleKeyLine.textContent = allowed ? '멱등키 ' + saleKey + ' — 재시도해도 시트에는 1건만 기록됩니다.' : '';
    }

    function renderSaleForm(payload) {
      const previous = [saleSku,saleChannel,saleState].map(el=>el?.value);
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
      fillSelect(saleState, states.filter(state=>state!=='견적'));
      if (saleState && states.includes('결제완료')) saleState.value='결제완료';
      [saleSku,saleChannel,saleState].forEach((el,i)=>{
        if (el && previous[i] && Array.from(el.options).some(o=>o.value===previous[i])) el.value=previous[i];
      });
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
      applySaleGate();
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

    let sequence = 0;
    function loadAll() {
      const generation = ++sequence;
      ordersPayload = null;
      if (excelButton) excelButton.disabled = true;
      if (excelNote) excelNote.textContent = '';
      const results = { catalog: null, quotes: null, orders: null };

      refreshSummary();
      const catalogPromise = request(ENDPOINTS.catalog).then(function (result) {
        if (generation !== sequence) return;
        if (result.status !== 200 || !result.body?.ok || !Array.isArray(result.body.variants) ||
            !result.body.order_states?.includes('결제완료') || !Array.isArray(result.body.order_channels)) {
          catalogPayload = null;
          applySaleGate();
          renderInventory();
          if (flagLine) flagLine.textContent = '';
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
        if (generation !== sequence) return;
        if (result.status !== 200 || !result.body?.ok || !Array.isArray(result.body.quotes)) {
          setStatus(quoteStatus, 'error', errorText(result.status, result.body));
          fillTable(quoteBody, [], []);
          return;
        }
        const rows = quoteRows(result.body);
        setStatus(quoteStatus, 'ready', '최근 ' + rows.length + '건 · 열린 견적 ' + summary(null, result.body, null).openQuotes + '건');
        fillTable(quoteBody, rows, ['code', 'created', 'company', 'contact', 'phone', 'quantity', 'amountText', 'status', 'validUntil']);
        results.quotes = result.body;
        refreshSummary();
      });

      const orderPromise = request(ENDPOINTS.orders).then(function (result) {
        if (generation !== sequence) return;
        if (result.status !== 200 || !result.body || result.body.ok !== true || !Array.isArray(result.body.records)) {
          setStatus(orderStatus, 'error', errorText(result.status, result.body));
          ordersPayload = null; filterRows(true); renderInventory();
          return;
        }
        const rows = orderRows(result.body);
        setStatus(orderStatus, 'ready', '최근 ' + rows.length + '건 · 출고 전/배송중 ' + summary(null, null, result.body).inTransit + '건');
        results.orders = result.body;
        ordersPayload = result.body;
        filterRows(true);
        renderInventory();
        refreshSummary();
      });

      function refreshSummary() {
        if (!summaryLine) return;
        const totals = summary(results.catalog, results.quotes, results.orders);
        summaryLine.textContent = '상품 구성 ' + (results.catalog ? totals.variants + '개' : '미확인') + '　·　열린 견적 ' + (results.quotes ? totals.openQuotes + '건' : '미확인') + '　·　출고 준비 및 배송 중 ' + (results.orders ? totals.inTransit + '건' : '미확인');
      }

      return Promise.all([catalogPromise, quotePromise, orderPromise]);
    }

    function restoreSession() {
      return request(ENDPOINTS.session).then(function (result) {
        const user = sessionUser(result.body);
        if (result.status === 200 && user) return signedIn(user);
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
          return restoreSession();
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
    excelOrders: excelOrders,
    orderRows: orderRows,
    capabilityText: capabilityText,
    normalizeCapabilities: normalizeCapabilities,
    sessionUser: sessionUser,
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
