/* ==========================================================================
   KORUAL CATALOG — the one place a domain, a category and a service are named.

   Before this file, the same five categories and thirteen service rows were
   written three times: as static markup in index.html, as prompts in
   success-layer.js (missions) and ui-v3.js (moments), and as labels in
   i18n.js. The screens now read from here:

     domains    3   (living · journey · commerce)     — navigation / routing
     categories 5   (life · travel · wellness · charter · business)
     services   13  (the rows on the 서비스 screen)

   Everything the old markup carried is kept field by field, because the
   scripts and the translator read it:
     data-category, data-service, data-preparing, id="openCharter",
     [data-service-category], [data-open-category], .service-scene.scene-*.

   Loading order: this file is the first deferred script on the page, so the
   rows, cards and chips exist before site.js (behaviour), i18n.js (labels)
   and ui-v3.js (moments) run. index.html keeps only the empty containers;
   the drift guard in platform/test/category-navigation.test.js checks the
   structure contract (ids, 3 domains / 5 categories / 13 services, data-*
   counts) and that every name and scope matches the i18n dictionary.
   ========================================================================== */

(function (global) {
  'use strict';

  var CATALOG = {
    version: '2026-12-13',

    /* 1. Domains ---------------------------------------------------------- */
    domains: [
      { id: 'living',   ko: '생활·웰니스', en: 'Living & wellness', categories: ['life', 'wellness'] },
      { id: 'journey',  ko: '여행·이동',   en: 'Travel & charter',  categories: ['travel', 'charter'] },
      { id: 'commerce', ko: '비즈니스',    en: 'Business',          categories: ['business'] }
    ],

    /* 2. Categories ------------------------------------------------------- */
    categories: [
      {
        id: 'life', domain: 'living', order: 1,
        ko: '생활', en: 'Lifestyle', kicker: '01 · LIFESTYLE',
        brief: '이사 · 청소 · 설치 · 공간', briefEn: 'Moving · cleaning · installation · space',
        chip: { ko: '생활', en: 'Life' },
        symbol: '⌂', scene: 'life'
      },
      {
        id: 'travel', domain: 'journey', order: 2,
        ko: '여행', en: 'Travel', kicker: '02 · TRAVEL',
        brief: '항공 · 숙박 · 공항 이동', briefEn: 'Flights · stays · airport transfer',
        chip: { ko: '여행', en: 'Travel' },
        symbol: '✈', scene: 'travel'
      },
      {
        id: 'wellness', domain: 'living', order: 3,
        ko: '웰니스', en: 'Wellness', kicker: '03 · WELLNESS',
        brief: '휴식 · 케어 · 일상 회복', briefEn: 'Rest · care · recovery',
        chip: { ko: '웰니스', en: 'Wellness' },
        symbol: '✺', scene: 'wellness'
      },
      {
        id: 'charter', domain: 'journey', order: 4,
        ko: '전세기', en: 'Charter', kicker: '04 · CHARTER',
        brief: '맞춤 항공 · 전세기 운항', briefEn: 'Private aviation · charter flights',
        chip: { ko: '전세기', en: 'Charter' },
        symbol: '✧', status: 'preparing', statusLabel: '예약 준비 중', scene: 'charter'
      },
      {
        id: 'business', domain: 'commerce', order: 5,
        ko: '비즈니스', en: 'Business', kicker: '05 · BUSINESS',
        brief: '커머스 운영 · AI 조건 분석', briefEn: 'Commerce operations · AI analysis',
        chip: { ko: '비즈니스', en: 'Business' },
        symbol: '◈', scene: 'business'
      }
    ],

    /* 3. Services --------------------------------------------------------- */
    /* `dataService` / `dataPreparing` are the intent ids site.js and i18n.js
       match on; `ko` is what a person reads. They differ on purpose for
       청소 / KORUAL Travel / KORUAL Commerce / KORUAL AI. */
    services: [
      { id: 'moving', category: 'life', order: 1, icon: 'MV', kicker: 'MOVING', ko: '이사', en: 'Moving', scope: '가정 · 원룸 · 사무실 이사', scopeEn: 'Home · studio · office moves', dataService: '이사' },
      { id: 'cleaning', category: 'life', order: 2, icon: 'CL', kicker: 'CLEANING', ko: '청소', en: 'Cleaning', scope: '입주 · 정기 · 에어컨 세척', scopeEn: 'Move-in · regular · AC cleaning', dataService: '입주청소' },
      { id: 'internet', category: 'life', order: 3, icon: 'NW', kicker: 'NETWORK', ko: '인터넷·설치', en: 'Internet & install', scope: '인터넷 · 가전 설치', scopeEn: 'Internet · appliance install', dataService: '인터넷 설치' },
      { id: 'interior', category: 'life', order: 4, icon: 'IN', kicker: 'INTERIOR', ko: '인테리어', en: 'Interior', scope: '공간 · 가구 · 수리·시공', scopeEn: 'Space · furniture · build', dataService: '인테리어' },
      { id: 'aircon', category: 'life', order: 5, icon: 'AC', kicker: 'AIR CONDITIONING', ko: '에어컨 청소', en: 'AC cleaning', scope: '벽걸이 · 스탠드 · 시스템 에어컨', scopeEn: 'Wall · stand · system units', dataService: '에어컨 청소' },
      { id: 'repair', category: 'life', order: 6, icon: 'RP', kicker: 'HOME REPAIR', ko: '집수리', en: 'Home repair', scope: '수리 범위 · 현장 조건', scopeEn: 'Repair scope · site conditions', dataPreparing: '집수리', status: 'preparing' },
      { id: 'travel', category: 'travel', order: 7, icon: 'TR', kicker: 'TRAVEL', ko: 'KORUAL Travel', en: 'KORUAL Travel', scope: '항공 · 숙박 · 공항 이동', scopeEn: 'Flights · stays · transfer', dataService: '여행' },
      { id: 'stay', category: 'travel', order: 8, icon: 'HT', kicker: 'STAYS', ko: '숙소 예약', en: 'Stays', scope: '호텔 · 리조트 · 객실', scopeEn: 'Hotels · resorts · rooms', dataPreparing: '숙소 예약', status: 'preparing' },
      { id: 'airport-transfer', category: 'travel', order: 9, icon: 'AT', kicker: 'AIRPORT TRANSFER', ko: '공항 이동', en: 'Airport transfer', scope: '출발 공항 · 인원 · 일정', scopeEn: 'Departure airport · passengers · schedule', dataPreparing: '공항 이동', status: 'preparing' },
      { id: 'wellness', category: 'wellness', order: 10, icon: 'WL', kicker: 'WELLNESS', ko: '웰니스 케어', en: 'Wellness care', scope: '휴식 · 운동 · 생활 케어', scopeEn: 'Rest · exercise · daily care', dataService: '웰니스' },
      { id: 'charter', category: 'charter', order: 11, icon: 'PV', kicker: 'PRIVATE CHARTER', ko: '전세기 전용기', en: 'Private jet', scope: '맞춤 노선 · 기종 · 인원', scopeEn: 'Custom route · aircraft · passengers', domId: 'openCharter', status: 'preparing' },
      { id: 'commerce', category: 'business', order: 12, icon: 'CM', kicker: 'COMMERCE', ko: 'KORUAL Commerce', en: 'KORUAL Commerce', scope: '상품 · 주문 · 공급처 · 배송', scopeEn: 'Products · orders · supply', dataService: '커머스 운영' },
      { id: 'ai', category: 'business', order: 13, icon: 'AI', kicker: 'INTELLIGENCE', ko: 'KORUAL AI', en: 'KORUAL AI', scope: '조건 분석 · 추천 · 자동화', scopeEn: 'Analysis · match · automation', dataService: 'AI 추천' }
    ],

    /* Filter chips, in the order the 서비스 screen shows them. */
    filters: ['all', 'life', 'travel', 'wellness', 'charter', 'business'],

    /* 4. Moment cards (situation-first entry points) ---------------------- */
    moments: [
      { no: '01', kicker: 'MOVING', title: '이사 준비', detail: '이사 · 청소 · 인터넷을 한 흐름으로', categories: ['life'], prompt: '다음 달 이사를 준비 중이야. 이사, 입주청소, 인터넷 설치를 일정과 예산 기준으로 한 번에 비교해줘' },
      { no: '02', kicker: 'HOME CARE', title: '집 관리', detail: '청소 · 에어컨 · 수리·시공', categories: ['life'], prompt: '집 관리에 필요한 청소, 에어컨, 수리 서비스를 우선순위와 예산에 맞춰 정리해줘' },
      { no: '03', kicker: 'TRAVEL', title: '여행 준비', detail: '항공 · 숙박 · 공항 이동', categories: ['travel'], prompt: '여행을 준비 중이야. 항공, 숙박, 공항 이동을 일정과 비용 기준으로 정리해줘' },
      { no: '04', kicker: 'WELLNESS', title: '일상 회복', detail: '휴식 · 운동 · 생활 케어', categories: ['wellness'], prompt: '일상 회복을 위한 웰니스 서비스를 시간과 예산 기준으로 추천해줘' }
    ],

    /* 5. Mission tiles (success layer quick start) ------------------------ */
    missions: [
      { icon: '⌂', title: '이사 올인원', sub: '이사 · 입주청소 · 인터넷 설치', categories: ['life'], text: '다음 달 이사, 입주청소, 인터넷 설치를 일정과 예산에 맞춰 한 번에 비교해줘' },
      { icon: '✦', title: '집 관리', sub: '청소 · 에어컨 · 집수리', categories: ['life'], text: '집 청소와 에어컨 세척, 필요한 집수리를 가격과 신뢰 기준으로 비교해줘' },
      { icon: '✈', title: '여행 준비', sub: '항공 · 숙박 · 공항 이동', categories: ['travel'], text: '여행 항공과 숙박, 공항 이동을 예산과 일정에 맞춰 비교해줘' },
      { icon: 'AI', title: 'AI에게 맡기기', sub: '조건 정리부터 견적 비교까지', categories: [], text: '내 상황에 맞는 서비스를 찾아서 가격, 신뢰, 속도 기준으로 비교해줘' }
    ]
  };

  /* --- lookups ------------------------------------------------------------ */

  function byOrder(a, b) { return a.order - b.order; }

  function categories() {
    return CATALOG.categories.slice().sort(byOrder);
  }

  function category(id) {
    for (var i = 0; i < CATALOG.categories.length; i++) {
      if (CATALOG.categories[i].id === id) return CATALOG.categories[i];
    }
    return null;
  }

  function domain(id) {
    for (var i = 0; i < CATALOG.domains.length; i++) {
      if (CATALOG.domains[i].id === id) return CATALOG.domains[i];
    }
    return null;
  }

  function services(categoryId) {
    var list = CATALOG.services.slice().sort(byOrder);
    if (!categoryId) return list;
    return list.filter(function (service) { return service.category === categoryId; });
  }

  function service(id) {
    for (var i = 0; i < CATALOG.services.length; i++) {
      if (CATALOG.services[i].id === id) return CATALOG.services[i];
    }
    return null;
  }

  /* The category a service row filters under, resolved from either the
     display name, the intent id or the row id — what site.js and the
     search box work with. */
  function categoryOfServiceRow(value) {
    var service = null;
    for (var i = 0; i < CATALOG.services.length; i++) {
      var row = CATALOG.services[i];
      if (row.id === value || row.dataService === value || row.dataPreparing === value || row.ko === value) {
        service = row;
        break;
      }
    }
    return service ? service.category : null;
  }

  /* --- markup ------------------------------------------------------------- */

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c];
    });
  }

  function categoryCardHtml(item) {
    var symbol = item.symbol
      ? '<span class="new-category-symbol">' + escapeHtml(item.symbol) + '</span>'
      : '';
    /* A preparing category (charter) says so on the card itself; the brief
       line is hidden by the home layout, so it gets its own statusLabel tag. */
    var preparing = item.status === 'preparing' && item.statusLabel
      ? '<i class="new-category-status">' + escapeHtml(item.statusLabel) + '</i>'
      : '';
    return '<button type="button" class="new-category new-category-' + item.id + '" data-open-category="' + item.id + '">' +
      '<span class="service-scene scene-' + item.scene + '" aria-hidden="true"></span>' + symbol +
      '<span><small>' + escapeHtml(item.kicker) + '</small><strong>' + escapeHtml(item.ko) + '</strong>' + preparing + '<em>' + escapeHtml(item.brief) + '</em></span>' +
      '<b>↗</b></button>';
  }

  /* The five categories are rendered under the three domains they belong to
     (living: life + wellness, journey: travel + charter, commerce: business),
     so the domain is visible instead of being only a lookup. Keeping each
     domain to two cards also stops the home layout's "4th card and later"
     hide rule from dropping charter and business. */
  function categoryCardsHtml() {
    return CATALOG.domains.map(function (group) {
      var cards = categories().filter(function (item) { return item.domain === group.id; });
      if (!cards.length) return '';
      return '<div class="new-category-domain" data-domain="' + escapeHtml(group.id) + '">' +
        '<p class="new-category-domain-label"><small>' + escapeHtml(group.en) + '</small><strong>' + escapeHtml(group.ko) + '</strong></p>' +
        '<div class="new-category-domain-list">' + cards.map(categoryCardHtml).join('') + '</div>' +
        '</div>';
    }).join('');
  }

  function serviceRowHtml(row) {
    var filterAttr = row.dataService
      ? ' data-service="' + escapeHtml(row.dataService) + '"'
      : (row.dataPreparing ? ' data-preparing="' + escapeHtml(row.dataPreparing) + '"' : '');
    var idAttr = row.domId ? ' id="' + escapeHtml(row.domId) + '"' : '';
    /* A service still in preparation says so on its own row, the same way a
       preparing category carries its status tag. */
    var preparing = row.status === 'preparing'
      ? '<i class="service-status">준비 중</i>'
      : '';
    return '<button type="button" class="service-row" data-category="' + row.category + '"' + filterAttr + idAttr + '>' +
      '<span class="service-icon">' + escapeHtml(row.icon) + '</span>' +
      '<span><small>' + escapeHtml(row.kicker) + '</small><strong>' + escapeHtml(row.ko) + '</strong>' + preparing + '<em>' + escapeHtml(row.scope) + '</em></span>' +
      '<b>→</b></button>';
  }

  function serviceRowsHtml(categoryId) {
    return services(categoryId).map(serviceRowHtml).join('');
  }

  function filterChipHtml(id) {
    if (id === 'all') {
      return '<button type="button" data-service-category="all" aria-pressed="true">전체</button>';
    }
    var item = category(id);
    if (!item) return '';
    var pressed = 'false';
    return '<button type="button" data-service-category="' + item.id + '" aria-pressed="' + pressed + '">' +
      escapeHtml(item.chip.ko) + '</button>';
  }

  function filterChipsHtml() {
    return CATALOG.filters.map(filterChipHtml).join('');
  }

  function momentHtml(moment) {
    return '<button class="uxv3-moment" type="button" data-v3-prompt="' + escapeHtml(moment.prompt) + '">' +
      '<b>' + escapeHtml(moment.no) + '</b><small>' + escapeHtml(moment.kicker) + '</small>' +
      '<strong>' + escapeHtml(moment.title) + '</strong><em>' + escapeHtml(moment.detail) + '</em></button>';
  }

  function momentsHtml() {
    return CATALOG.moments.map(momentHtml).join('');
  }

  function missionHtml(mission, index) {
    return '<button type="button" class="success-mission" data-success-mission="' + index + '">' +
      '<span class="success-mission__icon">' + escapeHtml(mission.icon) + '</span>' +
      '<span><strong>' + escapeHtml(mission.title) + '</strong><small>' + escapeHtml(mission.sub) + '</small></span>' +
      '<b>→</b></button>';
  }

  function missionsHtml() {
    return CATALOG.missions.map(missionHtml).join('');
  }

  /* --- mounting ----------------------------------------------------------- */

  function replaceChildren(container, html) {
    if (!container) return false;
    container.innerHTML = html;
    return true;
  }

  function mountFilterChips() {
    var controls = document.querySelector('.service-category-controls');
    if (!controls) return false;
    var existing = controls.querySelectorAll('[data-service-category]');
    /* Fall back to the container itself: the page may ship with no chips,
       because this file is what puts them there. */
    var anchor = existing.length ? existing[0] : controls.firstChild;
    var holder = document.createElement('div');
    holder.innerHTML = filterChipsHtml();
    while (holder.firstChild) controls.insertBefore(holder.firstChild, anchor);
    for (var i = 0; i < existing.length; i++) existing[i].remove();
    holder.remove();
    return true;
  }

  function render() {
    var mounted = false;
    mounted = replaceChildren(document.querySelector('.new-category-grid'), categoryCardsHtml()) || mounted;
    mounted = replaceChildren(document.querySelector('.service-list'), serviceRowsHtml()) || mounted;
    mounted = mountFilterChips() || mounted;
    return mounted;
  }

  var KorualCatalog = {
    version: CATALOG.version,
    domains: CATALOG.domains,
    categories: CATALOG.categories,
    services: CATALOG.services,
    moments: CATALOG.moments,
    missions: CATALOG.missions,
    filters: CATALOG.filters,

    category: category,
    domain: domain,
    service: service,
    servicesOf: services,
    categoryOfServiceRow: categoryOfServiceRow,
    categoriesByOrder: categories,

    html: {
      categoryCards: categoryCardsHtml,
      serviceRows: serviceRowsHtml,
      filterChips: filterChipsHtml,
      moments: momentsHtml,
      missions: missionsHtml,
      serviceRow: function (id) { var row = service(id); return row ? serviceRowHtml(row) : ''; }
    },

    escapeHtml: escapeHtml,
    render: render
  };

  global.KorualCatalog = KorualCatalog;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', render, { once: true });
  } else {
    render();
  }
})(window);
