/* KORUAL Superapp — unified service discovery, comparison and request flow layer.
 * Reads public metadata from meta.js. Does not perform payments, bookings or refunds.
 * All sample offers are explicitly labelled; real actions go through the existing
 * request flow and remain subject to user approval and server verification.
 */
(function () {
  'use strict';

  var META = window.KORUAL_META;
  if (!META) return;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(v) { return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function read(key, fallback) { try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } }
  function write(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {} }

  var root = document.getElementById('ksSuperapp');
  if (!root) return;

  var state = {
    lang: read('ks_lang', META.regional.defaultLang),
    role: read('ks_role', 'user'),
    query: '',
    domain: 'all',
    sort: 'recommended',
    favorites: read('ks_favorites', []),
    compare: read('ks_compare', []),
    recent: read('ks_recent', []),
    notifications: read('ks_notifications', []),
    drafts: read('ks_requests', []),
    promoIndex: 0,
    compareOpen: false,
    notifOpen: false,
    api: { status: 'checking', detail: '확인 중', at: '' },
  };
  if (!META.locales[state.lang]) state.lang = 'ko';
  var apiAttempts = 0;
  var apiTimer = null;

  function t(key) {
    var d = META.locales[state.lang] || META.locales.ko;
    return (d.strings && d.strings[key]) || META.locales.ko.strings[key] || key;
  }
  function loc(obj) {
    if (!obj) return '';
    if (typeof obj === 'string') return obj;
    return obj[state.lang] || obj.ko || obj.en || '';
  }
  function svcName(s) {
    if (state.lang === 'ko') return s.ko;
    return s.en || s.ko;
  }
  function category(id) { return META.categories.filter(function (c) { return c.id === id; })[0] || null; }
  function service(id) {
    var found = null;
    META.categories.forEach(function (c) { (c.services || []).forEach(function (s) { if (s.id === id) found = s; }); });
    return found;
  }
  function badge(status, text) {
    var cls = status === 'available' ? 'available' : (status === 'inquiry' ? 'inquiry' : 'planned');
    var label = text || (status === 'available' ? t('available') : (status === 'inquiry' ? t('inquiry') : t('planned')));
    return '<span class="ks-badge ks-badge-' + cls + '">' + esc(label) + '</span>';
  }
  function won(n) { return Number(n || 0).toLocaleString('ko-KR') + '원'; }
  function nowLabel() {
    try { return new Intl.DateTimeFormat(META.locales[state.lang].locale || 'ko-KR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date()); } catch (e) { return new Date().toISOString().slice(0, 16); }
  }
  function toast(msg) {
    var stack = document.getElementById('ksToastStack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'ksToastStack';
      stack.className = 'ks-toast-stack';
      stack.setAttribute('aria-live', 'polite');
      document.body.appendChild(stack);
    }
    var el = document.createElement('div');
    el.className = 'ks-toast';
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 3200);
  }
  function notify(text) {
    state.notifications.unshift({ id: 'n' + Date.now() + Math.random().toString(16).slice(2, 5), text: text, at: nowLabel(), read: false });
    state.notifications = state.notifications.slice(0, 20);
    write('ks_notifications', state.notifications);
    var badgeEl = document.getElementById('ksNotifCount');
    if (badgeEl) { var c = state.notifications.filter(function (n) { return !n.read; }).length; badgeEl.textContent = String(c); badgeEl.hidden = !c; }
  }
  function getOffers() {
    return META.sampleOffers.filter(function (o) { return state.domain === 'all' || o.category === state.domain; }).sort(function (a, b) {
      if (state.sort === 'price') return (a.price + (a.extraFee || 0)) - (b.price + (b.extraFee || 0));
      if (state.sort === 'rating') return b.rating - a.rating;
      if (state.sort === 'distance') return a.distanceKm - b.distanceKm;
      if (state.sort === 'schedule') return String(a.schedule).localeCompare(String(b.schedule));
      var order = { life: 1, travel: 2, shopping: 3, business: 4 };
      return (order[a.category] || 9) - (order[b.category] || 9);
    });
  }
  function openScreen(name) {
    var tab = document.querySelector('.tabbar [data-tab="' + name + '"]');
    if (tab) { tab.click(); return; }
    var target = document.querySelector('[data-screen="' + name + '"]');
    if (target) { location.hash = '#' + name; }
  }
  function fillRequest(text) {
    var input = document.getElementById('homeRequestInput');
    if (!input) { toast(t('requestPrefill')); return; }
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
    input.scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast(t('requestPrefill'));
  }
  function addRecent(q) {
    q = String(q || '').trim();
    if (!q) return;
    state.recent = [q].concat(state.recent.filter(function (x) { return x !== q; })).slice(0, 8);
    write('ks_recent', state.recent);
  }
  function toggleFavorite(id) {
    var i = state.favorites.indexOf(id);
    if (i >= 0) { state.favorites.splice(i, 1); toast(t('removedFavorite')); }
    else { state.favorites.push(id); toast(t('savedFavorite')); notify(t('savedFavorite') + ' · ' + (service(id) ? svcName(service(id)) : id)); }
    write('ks_favorites', state.favorites);
    renderAll();
  }
  function toggleCompare(id) {
    var i = state.compare.indexOf(id);
    if (i >= 0) { state.compare.splice(i, 1); toast(t('removedCompare')); }
    else if (state.compare.length >= 3) { toast(t('compareFull')); return; }
    else { state.compare.push(id); toast(t('addedCompare')); notify(t('addedCompare') + ' · ' + id); }
    write('ks_compare', state.compare);
    renderAll();
  }
  function saveDraft(text) {
    var title = String(text || '').trim().slice(0, 80);
    state.drafts = [{ id: 'd' + Date.now(), title: title || '요청 초안', status: '작성 중', at: nowLabel() }].concat(state.drafts).slice(0, 10);
    write('ks_requests', state.drafts);
  }

  function suggestions(q) {
    q = String(q || '').trim().toLowerCase();
    if (!q) return [];
    var out = [];
    META.categories.forEach(function (c) {
      if (loc(c.name).toLowerCase().indexOf(q) >= 0 || c.id.indexOf(q) >= 0) out.push({ label: loc(c.name), meta: t('categories'), action: function () { state.domain = c.id; state.query = ''; renderAll(); } });
      (c.services || []).forEach(function (s) {
        if (svcName(s).toLowerCase().indexOf(q) >= 0) out.push({ label: svcName(s), meta: loc(c.name) + ' · ' + (s.status === 'planned' ? t('planned') : (s.status === 'inquiry' ? t('inquiry') : t('available'))), service: s, category: c });
      });
    });
    META.sampleOffers.forEach(function (o) { if (String(o.title).toLowerCase().indexOf(q) >= 0) out.push({ label: o.title, meta: t('sampleNote'), offer: o }); });
    return out.slice(0, 8);
  }
  function pickSuggestion(s) {
    if (s.service) {
      addRecent(svcName(s.service));
      if (s.service.status === 'planned') { toast(t('plannedToast')); return; }
      fillRequest(s.service.prompt || svcName(s.service));
    } else if (s.offer) {
      addRecent(s.offer.title);
      state.query = s.offer.title;
      state.domain = 'all';
      renderAll();
    } else if (s.action) {
      addRecent(s.label);
      s.action();
    }
  }

  function checkApi() {
    state.api = { status: 'checking', detail: t('checking'), at: '' };
    renderApi();
    if (apiTimer) clearTimeout(apiTimer);
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, META.api.timeoutMs || 8000);
    fetch(META.api.health, { method: 'GET', headers: { Accept: 'application/json' }, signal: ctrl ? ctrl.signal : undefined })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        clearTimeout(timer);
        state.api = { status: 'ok', detail: (data && (data.status || data.ok || t('statusOk'))) + ' · ' + (META.api.health), at: nowLabel() };
        renderApi();
      })
      .catch(function (err) {
        clearTimeout(timer);
        state.api = { status: 'error', detail: err && err.name === 'AbortError' ? t('apiTimeout') : t('needsCheck'), at: nowLabel() };
        renderApi();
      });
  }
  function renderApi() {
    var box = document.getElementById('ksApiStatus');
    if (!box) return;
    var ok = state.api.status === 'ok';
    var checking = state.api.status === 'checking';
    if (checking) { box.innerHTML = '<div class="ks-skeleton" style="height:44px"></div>'; return; }
    box.innerHTML = '<div class="ks-status-row"><span class="ks-dot ' + (ok ? 'is-ok' : 'is-error') + '"></span><strong>' + esc(t('apiStatus')) + ' · ' + (ok ? t('connected') : t('needsCheck')) + '</strong><span class="ks-muted">' + esc(state.api.detail) + (state.api.at ? ' · ' + esc(state.api.at) : '') + '</span><button class="ks-btn ks-btn-ghost ks-btn-sm" type="button" data-ks="retry-api">' + esc(t('retry')) + '</button></div>';
  }

  function searchHtml() {
    return '<div class="ks-top" role="banner">' +
      '<div class="ks-brand-wrap"><span class="ks-mark" aria-hidden="true">K</span><div><div class="ks-brand">KORUAL</div><div class="ks-tagline">' + esc(META.brand.tagline) + '</div></div></div>' +
      '<div class="ks-top-actions">' +
      '<label class="ks-sr-only" for="ksLang">' + esc(t('langLabel')) + '</label><select id="ksLang" class="ks-select" aria-label="' + esc(t('langLabel')) + '">' + Object.keys(META.locales).map(function (l) { return '<option value="' + l + '"' + (l === state.lang ? ' selected' : '') + '>' + esc(META.locales[l].label) + '</option>'; }).join('') + '</select>' +
      '<button id="ksNotifBtn" class="ks-icon-btn" type="button" aria-label="' + esc(t('notifications')) + '" aria-expanded="' + (state.notifOpen ? 'true' : 'false') + '">🔔<span id="ksNotifCount" class="ks-badge-count"' + (state.notifications.filter(function (n) { return !n.read; }).length ? '' : ' hidden') + '>' + state.notifications.filter(function (n) { return !n.read; }).length + '</span></button>' +
      '</div></div>' +
      '<div class="ks-search-area"><form id="ksSearchForm" class="ks-search-form" role="search" autocomplete="off">' +
      '<label class="ks-sr-only" for="ksSearchInput">' + esc(t('searchPlaceholder')) + '</label>' +
      '<input id="ksSearchInput" class="ks-search-input" type="search" inputmode="search" placeholder="' + esc(t('searchPlaceholder')) + '" value="' + esc(state.query) + '" aria-autocomplete="list" aria-controls="ksSuggest" />' +
      '<button class="ks-btn ks-search-submit" type="submit">' + esc(t('searchButton')) + '</button></form>' +
      '<div id="ksSuggest" class="ks-suggest" hidden></div></div>';
  }
  function promoHtml() {
    var p = META.promotions[state.promoIndex % META.promotions.length];
    return '<section class="ks-promo" aria-label="' + esc(t('promotion')) + '">' +
      '<div class="ks-promo-copy"><span class="ks-promo-kicker">' + esc(t('promotion')) + '</span><h2>' + esc(p.title) + '</h2><p>' + esc(p.caption) + '</p>' +
      '<div class="ks-promo-actions"><button class="ks-btn ks-btn-sm" type="button" data-ks="promo-go">' + esc(p.action) + '</button>' +
      '<span class="ks-promo-nav"><button type="button" data-ks="promo-prev" aria-label="이전 프로모션">‹</button><button type="button" data-ks="promo-next" aria-label="다음 프로모션">›</button></span></div></div>' +
      '<div class="ks-promo-image"><img src="' + esc(p.image) + '" alt="' + esc(p.title) + '" loading="lazy" decoding="async" /></div></section>';
  }
  function categoriesHtml() {
    return '<section class="ks-section" aria-labelledby="ksCatTitle"><div class="ks-section-head"><h3 id="ksCatTitle">' + esc(t('categories')) + '</h3><span class="ks-section-note">' + esc(t('available')) + ' / ' + esc(t('inquiry')) + ' / ' + esc(t('planned')) + '</span></div>' +
      '<div class="ks-cat-grid">' + META.categories.map(function (c) {
        return '<article class="ks-cat-card" data-cat="' + esc(c.id) + '"><div class="ks-cat-media"><img src="' + esc(c.image) + '" alt="' + esc(loc(c.name)) + '" loading="lazy" decoding="async" width="640" height="480" /></div>' +
          '<div class="ks-cat-body"><div class="ks-cat-title"><h4>' + esc(loc(c.name)) + '</h4>' + badge(c.status) + '</div><p class="ks-cat-desc">' + esc(loc(c.description)) + '</p><div class="ks-chips">' +
          (c.services || []).map(function (s) {
            return '<button type="button" class="ks-chip' + (s.status === 'planned' ? ' is-planned' : '') + (state.domain === c.id ? '' : '') + '" data-ks="service" data-service="' + esc(s.id) + '" data-cat="' + esc(c.id) + '" title="' + esc(s.status === 'planned' ? t('plannedToast') : (s.status === 'inquiry' ? t('inquiry') : t('available'))) + '">' + esc(svcName(s)) + '<span class="ks-badge ks-badge-' + (s.status === 'planned' ? 'planned' : (s.status === 'inquiry' ? 'inquiry' : 'available')) + '">' + esc(s.status === 'planned' ? t('planned') : (s.status === 'inquiry' ? t('inquiry') : t('available'))) + '</span></button>';
          }).join('') + '</div></div></article>';
      }).join('') + '</div></section>';
  }
  function offersHtml() {
    var offers = getOffers();
    return '<section class="ks-section" aria-labelledby="ksOfferTitle"><div class="ks-section-head"><h3 id="ksOfferTitle">' + esc(t('compare')) + '</h3><span class="ks-section-note">' + esc(t('sampleNote')) + '</span></div>' +
      '<div class="ks-filter-bar"><div class="ks-filter-chips">' +
      [['all', '전체'], ['life', '생활'], ['travel', '여행'], ['shopping', '쇼핑'], ['business', '비즈니스']].map(function (x) { return '<button type="button" class="ks-chip' + (state.domain === x[0] ? ' is-active' : '') + '" data-ks="domain" data-domain="' + x[0] + '">' + esc(x[0] === 'all' ? '전체' : loc(category(x[0]) && category(x[0]).name)) + '</button>'; }).join('') +
      '</div><label><span class="ks-sr-only">' + esc(t('compare')) + ' 정렬</span><select id="ksSort" class="ks-select" aria-label="정렬"><option value="recommended"' + (state.sort === 'recommended' ? ' selected' : '') + '>' + esc(t('sortRecommended')) + '</option><option value="price"' + (state.sort === 'price' ? ' selected' : '') + '>' + esc(t('sortPrice')) + '</option><option value="rating"' + (state.sort === 'rating' ? ' selected' : '') + '>' + esc(t('sortRating')) + '</option><option value="distance"' + (state.sort === 'distance' ? ' selected' : '') + '>' + esc(t('sortDistance')) + '</option><option value="schedule"' + (state.sort === 'schedule' ? ' selected' : '') + '>' + esc(t('sortSchedule')) + '</option></select></label></div>' +
      (offers.length ? '<div class="ks-offer-grid">' + offers.map(function (o) {
        var selected = state.compare.indexOf(o.id) >= 0;
        var fav = state.favorites.indexOf(o.id) >= 0;
        return '<article class="ks-offer' + (selected ? ' is-selected' : '') + '" data-offer="' + esc(o.id) + '"><div class="ks-offer-head"><h4>' + esc(o.title) + '</h4><span class="ks-badge ks-badge-sample">' + esc(t('sampleNote')) + '</span></div>' +
          '<div class="ks-offer-price">' + esc(won(o.price)) + ' <span class="ks-muted" style="font-weight:400">+ ' + esc(t('extra')) + ' ' + esc(won(o.extraFee || 0)) + '</span></div>' +
          '<div class="ks-offer-facts"><span>★ ' + o.rating + '</span><span>' + esc(o.distanceKm) + 'km</span><span>' + esc(o.schedule) + '</span></div>' +
          '<div class="ks-offer-actions"><button class="ks-btn ks-btn-sm" type="button" data-ks="compare" data-offer="' + esc(o.id) + '">' + esc(selected ? t('inCompare') : t('addCompare')) + '</button>' +
          '<button class="ks-btn ks-btn-ghost ks-btn-sm ks-fav' + (fav ? ' is-active' : '') + '" type="button" data-ks="fav" data-offer="' + esc(o.id) + '" aria-pressed="' + (fav ? 'true' : 'false') + '">' + (fav ? '♥' : '♡') + ' ' + esc(t('favorites')) + '</button>' +
          '<button class="ks-btn ks-btn-ghost ks-btn-sm" type="button" data-ks="offer-request" data-offer="' + esc(o.id) + '">' + esc(t('request')) + '</button></div></article>';
      }).join('') + '</div>' : '<div class="ks-empty">' + esc(t('sampleNote')) + '</div>') +
      '</section>';
  }
  function memoryHtml() {
    return '<section class="ks-section ks-two-col" aria-label="' + esc(t('recent')) + '">' +
      '<div class="ks-panel"><h3>' + esc(t('recent')) + '</h3>' + (state.recent.length ? '<div class="ks-chips">' + state.recent.map(function (q) { return '<button type="button" class="ks-chip" data-ks="recent" data-q="' + esc(q) + '">' + esc(q) + '</button>'; }).join('') + '</div>' : '<div class="ks-empty">' + esc(t('emptyRecent')) + '</div>') + '</div>' +
      '<div class="ks-panel"><h3>' + esc(t('favorites')) + '</h3>' + (state.favorites.length ? '<ul class="ks-list">' + state.favorites.map(function (id) { var svc = service(id); var offer = META.sampleOffers.filter(function (o) { return o.id === id; })[0]; var label = offer ? offer.title : (svc ? svcName(svc) : id); return '<li><span>' + esc(label) + '</span><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="fav" data-offer="' + esc(id) + '">' + esc(t('remove')) + '</button></li>'; }).join('') + '</ul>' : '<div class="ks-empty">' + esc(t('emptyFavorites')) + '</div>') + '</div></section>';
  }
  function requestsHtml() {
    return '<section class="ks-section ks-two-col"><div class="ks-panel"><h3>' + esc(t('myRequests')) + '</h3>' +
      (state.drafts.length ? '<ul class="ks-list">' + state.drafts.map(function (d) { return '<li><span>' + esc(d.title) + ' <span class="ks-muted">· ' + esc(d.status) + ' · ' + esc(d.at) + '</span></span><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="open-screen" data-screen="bookings">' + esc(t('myRequests')) + '</button></li>'; }).join('') + '</ul>' : '<div class="ks-empty">' + esc(t('emptyRequests')) + '</div>') +
      '<div style="margin-top:10px"><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="open-screen" data-screen="bookings">' + esc(t('myRequests')) + '</button></div></div>' +
      '<div class="ks-panel"><h3>' + esc(t('membership')) + '</h3><div class="ks-membership-grid">' + META.membership.tiers.map(function (tier) { return '<div class="ks-tier"><strong>' + esc(tier.name) + '</strong><p>' + esc(tier.discountPct + '% · ' + tier.benefit) + '</p></div>'; }).join('') + '</div>' +
      '<p class="ks-notice" style="margin-top:10px">' + esc(t('membershipNote')) + ' · ' + esc(t('serverVerify')) + '</p></div></section>';
  }
  function statusHtml() {
    return '<section class="ks-section ks-two-col"><div class="ks-panel"><h3>' + esc(t('apiStatus')) + '</h3><div id="ksApiStatus"></div>' +
      '<div class="ks-section-note" style="margin-top:10px">' + esc(t('integrations')) + '</div><div class="ks-integration-list">' +
      META.integrations.map(function (it) { return '<div class="ks-integration"><span>' + esc(it.name) + '</span><span class="ks-badge ' + (it.status === 'not_connected' ? 'ks-badge-planned' : 'ks-badge-inquiry') + '" title="' + esc(it.note || '') + '">' + esc(it.status === 'not_connected' ? t('notConnected') : (it.status === 'auth_required' ? t('authRequired') : t('needsCheck'))) + '</span></div>'; }).join('') + '</div></div>' +
      '<div class="ks-panel"><h3>' + esc(t('business')) + '</h3><div class="ks-entry-grid">' +
      META.menus.business.map(function (m) { return '<a class="ks-entry" href="' + esc(m.href) + '"><strong>' + esc(m.label) + '</strong><span>' + esc(m.href) + '</span></a>'; }).join('') + '</div>' +
      '<div style="margin-top:12px"><label class="ks-muted" for="ksRole">' + esc(t('role')) + '</label><select id="ksRole" class="ks-select" style="margin-top:6px;width:100%">' + META.roles.map(function (r) { return '<option value="' + r.id + '"' + (state.role === r.id ? ' selected' : '') + '>' + esc(r.id === 'user' ? t('roleUser') : (r.id === 'business' ? t('roleBusiness') : t('roleAdmin'))) + '</option>'; }).join('') + '</select></div>' +
      (state.role === 'admin' ? '<div class="ks-admin-layout" style="margin-top:12px"><nav class="ks-sidebar" aria-label="관리자 메뉴"><a href="/cc/">대시보드</a><a href="/operator.html">운영 콘솔</a><a href="/product.html">상품 페이지</a></nav><div class="ks-notice">관리자 화면은 실제 권한이 있는 계정에서만 열립니다. 이 화면은 진입 경로 안내입니다.</div></div>' : '') +
      '</div></section>';
  }
  function compareIds() { return state.compare.map(function (id) { return META.sampleOffers.filter(function (o) { return o.id === id; })[0]; }).filter(Boolean); }
  function compareHtml() {
    var items = compareIds();
    if (!items.length) return '';
    return '<div class="ks-compare-bar" role="region" aria-label="' + esc(t('compareTitle')) + '"><strong>' + esc(t('compareTitle')) + ' · ' + items.length + '/3</strong><div class="ks-compare-actions"><button class="ks-btn ks-btn-sm" type="button" data-ks="open-compare">' + esc(t('compare')) + '</button><button class="ks-btn ks-btn-ghost ks-btn-sm" type="button" data-ks="clear-compare">' + esc(t('clear')) + '</button></div></div>';
  }
  function compareModalHtml() {
    if (!state.compareOpen) return '';
    var items = compareIds();
    var rows = [
      [t('base'), function (o) { return won(o.price); }],
      [t('extra'), function (o) { return won(o.extraFee || 0); }],
      [t('total'), function (o) { return '<strong>' + won(o.price + (o.extraFee || 0)) + '</strong>'; }],
      [t('sortRating'), function (o) { return '★ ' + o.rating; }],
      [t('sortDistance'), function (o) { return o.distanceKm + 'km'; }],
      [t('sortSchedule'), function (o) { return o.schedule; }],
    ];
    return '<div class="ks-modal-backdrop" id="ksCompareModal" role="dialog" aria-modal="true" aria-labelledby="ksCompareTitle"><div class="ks-modal"><div class="ks-modal-head"><h3 id="ksCompareTitle">' + esc(t('compareTitle')) + '</h3><button type="button" class="ks-icon-btn" data-ks="close-compare" aria-label="' + esc(t('close')) + '">×</button></div>' +
      (items.length ? '<div class="ks-table-wrap"><table class="ks-compare-table"><thead><tr><th>항목</th>' + items.map(function (o) { return '<th>' + esc(o.title) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        rows.map(function (r) { return '<tr><th>' + esc(r[0]) + '</th>' + items.map(function (o) { return '<td>' + r[1](o) + '</td>'; }).join('') + '</tr>'; }).join('') +
        '<tr><th>' + esc(t('sampleNote')) + '</th>' + items.map(function (o) { return '<td><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="compare" data-offer="' + esc(o.id) + '">' + esc(t('remove')) + '</button></td>'; }).join('') + '</tr></tbody></table></div>' +
        '<p class="ks-notice" style="margin-top:12px">' + esc(t('sampleNote')) + ' · ' + esc(t('serverNote')) + '</p>' +
        '<div class="ks-promo-actions" style="margin-top:12px"><button type="button" class="ks-btn" data-ks="compare-request">' + esc(t('compareAction')) + '</button><button type="button" class="ks-btn ks-btn-ghost" data-ks="close-compare">' + esc(t('close')) + '</button></div>' : '<div class="ks-empty">' + esc(t('compareEmpty')) + '</div>') +
      '</div></div>';
  }
  function notifHtml() {
    if (!state.notifOpen) return '';
    return '<div id="ksNotifPanel" class="ks-notif-panel" role="dialog" aria-label="' + esc(t('notifications')) + '">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><strong>' + esc(t('notifications')) + '</strong><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="read-all">' + esc(t('markAllRead')) + '</button></div>' +
      (state.notifications.length ? '<ul class="ks-list" style="margin-top:8px">' + state.notifications.map(function (n) { return '<li><span>' + esc(n.text) + '</span><span class="ks-muted">' + esc(n.at) + '</span></li>'; }).join('') + '</ul>' : '<div class="ks-empty" style="margin-top:8px">' + esc(t('emptyNotifications')) + '</div>') + '</div>';
  }

  function renderAll() {
    var focusId = document.activeElement && document.activeElement.id;
    root.innerHTML = searchHtml() + notifHtml() + promoHtml() + categoriesHtml() + offersHtml() + memoryHtml() + requestsHtml() + statusHtml() + compareHtml() + compareModalHtml();
    renderApi();
    bind();
    if (focusId === 'ksSearchInput') { var inp = document.getElementById('ksSearchInput'); if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } }
  }
  function bind() {
    var lang = document.getElementById('ksLang');
    if (lang) lang.addEventListener('change', function () { state.lang = lang.value; write('ks_lang', state.lang); document.documentElement.lang = state.lang; renderAll(); });
    var role = document.getElementById('ksRole');
    if (role) role.addEventListener('change', function () { state.role = role.value; write('ks_role', state.role); renderAll(); });
    var sort = document.getElementById('ksSort');
    if (sort) sort.addEventListener('change', function () { state.sort = sort.value; renderAll(); });
    var form = document.getElementById('ksSearchForm');
    var input = document.getElementById('ksSearchInput');
    var sug = document.getElementById('ksSuggest');
    if (input && sug) {
      input.addEventListener('input', function () {
        state.query = input.value;
        var items = suggestions(input.value);
        if (!items.length) { sug.hidden = true; sug.innerHTML = ''; return; }
        sug.hidden = false;
        sug.innerHTML = items.map(function (s, i) { return '<button type="button" class="ks-suggest-btn" data-ks="suggest" data-idx="' + i + '"><span>' + esc(s.label) + '</span><span class="ks-suggest-meta">' + esc(s.meta) + '</span></button>'; }).join('');
        sug._items = items;
      });
      input.addEventListener('keydown', function (e) { if (e.key === 'Escape') { sug.hidden = true; } });
    }
    if (form && input) form.addEventListener('submit', function (e) {
      e.preventDefault();
      var q = input.value.trim();
      if (!q) { input.focus(); return; }
      state.query = q; addRecent(q);
      var items = suggestions(q);
      var exact = items.filter(function (s) { return s.service || s.offer; })[0];
      if (exact) { pickSuggestion(exact); return; }
      fillRequest(q);
      if (sug) sug.hidden = true;
    });
    $$('[data-ks]', root).forEach(function (el) {
      el.addEventListener('click', function (e) {
        var act = el.getAttribute('data-ks');
        if (act === 'promo-next') { state.promoIndex = (state.promoIndex + 1) % META.promotions.length; renderAll(); }
        if (act === 'promo-prev') { state.promoIndex = (state.promoIndex - 1 + META.promotions.length) % META.promotions.length; renderAll(); }
        if (act === 'promo-go') {
          var p = META.promotions[state.promoIndex % META.promotions.length];
          if (p.query) fillRequest(p.query);
          if (p.screen) openScreen(p.screen);
        }
        if (act === 'domain') { state.domain = el.getAttribute('data-domain'); renderAll(); }
        if (act === 'service') {
          var sid = el.getAttribute('data-service');
          var svc = service(sid);
          if (!svc) return;
          if (svc.status === 'planned') { toast(t('plannedToast')); notify(t('plannedToast') + ' · ' + svcName(svc)); return; }
          addRecent(svcName(svc));
          if (svc.href) { window.location.href = svc.href; return; }
          fillRequest(svc.prompt || svcName(svc));
        }
        if (act === 'compare') { toggleCompare(el.getAttribute('data-offer')); }
        if (act === 'fav') { toggleFavorite(el.getAttribute('data-offer')); }
        if (act === 'offer-request') {
          var offer = META.sampleOffers.filter(function (o) { return o.id === el.getAttribute('data-offer'); })[0];
          if (offer) { fillRequest('[' + t('sampleNote') + '] ' + offer.title + ' 조건으로 견적을 요청합니다.'); saveDraft(offer.title); }
        }
        if (act === 'recent') { state.query = el.getAttribute('data-q'); state.domain = 'all'; renderAll(); }
        if (act === 'retry-api') { apiAttempts += 1; checkApi(); }
        if (act === 'open-screen') { openScreen(el.getAttribute('data-screen')); }
        if (act === 'open-compare') { state.compareOpen = true; renderAll(); }
        if (act === 'close-compare') { state.compareOpen = false; renderAll(); }
        if (act === 'clear-compare') { state.compare = []; write('ks_compare', state.compare); renderAll(); }
        if (act === 'compare-request') {
          var items = compareIds();
          if (items.length) {
            var text = items.map(function (o) { return o.title + ' (' + won(o.price + (o.extraFee || 0)) + ')'; }).join(' / ');
            fillRequest('[' + t('sampleNote') + '] 다음 항목을 비교 중입니다: ' + text);
            saveDraft(text);
          }
          state.compareOpen = false;
          renderAll();
        }
        if (act === 'read-all') { state.notifications = state.notifications.map(function (n) { n.read = true; return n; }); write('ks_notifications', state.notifications); renderAll(); }
        if (act === 'suggest') {
          var list = document.getElementById('ksSuggest')._items || [];
          var item = list[Number(el.getAttribute('data-idx'))];
          if (item) pickSuggestion(item);
        }
      });
    });
    var notifBtn = document.getElementById('ksNotifBtn');
    if (notifBtn) notifBtn.addEventListener('click', function () { state.notifOpen = !state.notifOpen; renderAll(); });
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && (state.compareOpen || state.notifOpen)) { state.compareOpen = false; state.notifOpen = false; renderAll(); } });

  // First paint skeleton, then hydrate with real config/state.
  root.innerHTML = '<div class="ks-skeleton" style="height:44px;margin:16px 0"></div><div class="ks-skeleton" style="height:150px;margin-bottom:20px"></div><div class="ks-skeleton" style="height:220px"></div>';
  setTimeout(function () { renderAll(); checkApi(); }, 0);
})();
