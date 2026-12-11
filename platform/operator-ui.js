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
    orders: API_BASE + '/records/orders'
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

    let csrf = '';

    function request(path, options) {
      const config = options || {};
      const headers = { Accept: 'application/json' };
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
          return { status: response.status, body: body };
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

    function signedIn(user) {
      if (loginPanel) loginPanel.hidden = true;
      if (consolePanel) consolePanel.hidden = false;
      if (sessionLine) sessionLine.textContent = '로그인 ' + (user && user.username ? user.username : '') + ' · ' + capabilityText(normalizeCapabilities(user));
      loadAll();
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
        refreshSummary();
      });

      const quotePromise = request(ENDPOINTS.quotes + '?limit=50').then(function (result) {
        if (result.status !== 200 || !result.body) {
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
        if (result.status !== 200 || !result.body) {
          setStatus(orderStatus, 'error', errorText(result.status, result.body));
          fillTable(orderBody, [], []);
          return;
        }
        const rows = orderRows(result.body);
        setStatus(orderStatus, 'ready', '최근 ' + rows.length + '건 · 출고 전/배송중 ' + summary(null, null, result.body).inTransit + '건');
        fillTable(orderBody, rows, ['orderId', 'orderedAt', 'channel', 'sku', 'quantity', 'amountText', 'state', 'tracking', 'contact']);
        results.orders = result.body;
        refreshSummary();
      });

      function refreshSummary() {
        if (!summaryLine) return;
        const totals = summary(results.catalog, results.quotes, results.orders);
        summaryLine.textContent = '구성 ' + totals.variants + '개(준비 중 ' + totals.notOnSale + ' · 차단 플래그 ' + totals.blockingFlags + ') · 열린 견적 ' + totals.openQuotes + '건 · 출고 전/배송중 ' + totals.inTransit + '건';
      }

      return Promise.all([catalogPromise, quotePromise, orderPromise]);
    }

    function restoreSession() {
      return request(ENDPOINTS.session).then(function (result) {
        if (result.status === 200 && result.body && result.body.ok) return signedIn(result.body.user);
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
          return signedIn(result.body.user);
        }).catch(function () {
          setStatus(loginStatus, 'error', '네트워크 오류로 로그인하지 못했습니다.');
        });
      });
    }

    const refreshButton = document.getElementById('refreshAll');
    if (refreshButton) refreshButton.addEventListener('click', function () { loadAll(); });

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
    orderRows: orderRows,
    capabilityText: capabilityText,
    normalizeCapabilities: normalizeCapabilities,
    errorText: errorText,
    summary: summary,
    mount: mount
  });

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { mount(document); });
    else mount(document);
  }
})();
