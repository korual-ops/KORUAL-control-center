/* KORUAL Superapp — P0 UI/UX and business logic layer.
 * Reads public configuration from meta.js (window.KORUAL_META / KORUAL_CONFIG).
 * No payment, booking, refund or external message is executed here: all real
 * transactions require user approval, server-side authorization and idempotency.
 */
(function () {
  'use strict';

  var META = window.KORUAL_META || window.KORUAL_SUPERAPP_META;
  if (!META) return;
  var CFG = window.KORUAL_CONFIG || META.config || {};
  var SCHEMA = window.KORUAL_SCHEMA || null;
  if (SCHEMA) { var configCheck = SCHEMA.validateConfig(META); if (!configCheck.ok && window.console) console.error('[KORUAL schema] config invalid:', configCheck.errors); }
  var root = document.getElementById('ksSuperapp');
  if (!root) return;

  function $(sel, ctx) { return (ctx || document).querySelector(sel); }
  function $$(sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); }
  function esc(v) { return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function read(key, fallback) { try { var raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; } }
  function write(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {} }

  var state = {
    lang: read('ks_lang', META.regional.defaultLang), role: read('ks_role', 'user'), currency: META.regional.defaultCurrency,
    query: '', domain: 'all', sort: 'recommended',
    filters: read('ks_filters', { minPrice: '', maxPrice: '', minRating: '', maxDistance: '' }),
    parsed: read('ks_parsed', null), parsedSource: 'idle',
    favorites: read('ks_favorites', []), compare: read('ks_compare', []), recent: read('ks_recent', []),
    notifications: read('ks_notifications', []), drafts: read('ks_requests', []), viewed: read('ks_viewed', []),
    savedConditions: read('ks_saved_conditions', []),
    promoIndex: 0, compareOpen: false, notifOpen: false, diffOnly: false,
    api: { status: 'checking', detail: '확인 중', at: '', version: '' },
  };
  if (SCHEMA) {
    var clean = SCHEMA.sanitizeStoredState(META, { lang: state.lang, role: state.role, filters: state.filters, favorites: state.favorites, compare: state.compare, recent: state.recent, savedConditions: state.savedConditions, parsed: state.parsed });
    state.lang = clean.value.lang; state.role = clean.value.role; state.filters = clean.value.filters;
    state.favorites = clean.value.favorites; state.compare = clean.value.compare; state.recent = clean.value.recent;
    state.savedConditions = clean.value.savedConditions; state.parsed = clean.value.parsed;
  }
  if (!META.locales[state.lang]) state.lang = 'ko';
  var suggestTimer = null;

  function t(key) {
    var d = META.locales[state.lang] || META.locales.ko;
    return (d.strings && d.strings[key]) || META.locales.ko.strings[key] || key;
  }
  function loc(obj) { return !obj ? '' : (typeof obj === 'string' ? obj : (obj[state.lang] || obj.ko || obj.en || '')); }
  function svcName(s) { return state.lang === 'ko' ? s.ko : (s.en || s.ko); }
  function category(id) { return META.categories.filter(function (c) { return c.id === id; })[0] || null; }
  function service(id) { var f = null; META.categories.forEach(function (c) { (c.services || []).forEach(function (s) { if (s.id === id) f = s; }); }); return f; }
  function statusLabel(status) { return CFG.STATUS_LABELS && CFG.STATUS_LABELS[status] ? CFG.STATUS_LABELS[status] : (status === 'available' ? t('available') : (status === 'inquiry' ? t('inquiry') : t('planned'))); }
  function badge(status, text) { var cls = status === 'available' ? 'available' : (status === 'inquiry' ? 'inquiry' : 'planned'); return '<span class="ks-badge ks-badge-' + cls + '">' + esc(text || statusLabel(status)) + '</span>'; }
  function won(n) { return Number(n || 0).toLocaleString('ko-KR') + '원'; }
  function nowLabel() { try { return new Intl.DateTimeFormat(META.locales[state.lang].locale || 'ko-KR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date()); } catch (e) { return new Date().toISOString().slice(0, 16); } }
  function toast(msg) {
    var stack = document.getElementById('ksToastStack');
    if (!stack) { stack = document.createElement('div'); stack.id = 'ksToastStack'; stack.className = 'ks-toast-stack'; stack.setAttribute('aria-live', 'polite'); document.body.appendChild(stack); }
    var el = document.createElement('div'); el.className = 'ks-toast'; el.textContent = msg; stack.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 3200);
  }
  function notify(text) {
    state.notifications.unshift({ id: 'n' + Date.now() + Math.random().toString(16).slice(2, 5), text: text, at: nowLabel(), read: false });
    state.notifications = state.notifications.slice(0, 20); write('ks_notifications', state.notifications);
  }
  function openScreen(name) {
    var tab = document.querySelector('.tabbar [data-tab="' + name + '"]');
    if (tab) { tab.click(); return; }
    if (document.querySelector('[data-screen="' + name + '"]')) location.hash = '#' + name;
  }
  function fillRequest(text, parsed) {
    var input = document.getElementById('homeRequestInput');
    if (!input) { toast(t('requestPrefill')); return; }
    input.value = text; input.dispatchEvent(new Event('input', { bubbles: true }));
    var p = parsed || state.parsed;
    if (p) {
      var region = document.getElementById('homeRequestRegion');
      var date = document.getElementById('homeRequestDate');
      var budget = document.getElementById('homeRequestBudget');
      if (region && p.location && !region.value) region.value = p.location;
      if (date && p.date) date.value = p.date;
      if (budget && p.maxBudget) budget.value = String(p.maxBudget);
    }
    input.focus(); input.scrollIntoView({ behavior: 'smooth', block: 'center' }); toast(t('requestPrefill'));
  }
  function addRecent(q) {
    q = String(q || '').trim(); if (!q) return;
    state.recent = [q].concat(state.recent.filter(function (x) { return x !== q; })).slice(0, 8); write('ks_recent', state.recent);
  }
  function saveDraft(text) {
    var title = String(text || '').trim().slice(0, 90) || '요청 초안';
    var now = nowLabel();
    if (META.validationRules && META.validationRules.duplicateProtection) {
      var existing = state.drafts.filter(function (d) { return d && d.title === title; })[0];
      if (existing) { existing.at = now; existing.status = 'DRAFT'; state.drafts = [existing].concat(state.drafts.filter(function (d) { return d !== existing; })).slice(0, 10); write('ks_requests', state.drafts); return; }
    }
    state.drafts = [{ id: 'd' + Date.now(), title: title, status: 'DRAFT', at: now }].concat(state.drafts).slice(0, 10);
    write('ks_requests', state.drafts);
  }

  /* ---------- Natural language → structured conditions (rule-based fallback) ---------- */
  function nextWeekday(target) {
    var now = new Date(); var day = now.getDay(); var diff = (target - day + 7) % 7; if (diff === 0) diff = 7;
    var d = new Date(now.getTime()); d.setDate(now.getDate() + diff);
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function parseQuery(text) {
    var q = String(text || '').trim();
    var out = { raw: q, category: null, serviceId: null, location: null, date: null, time: null, maxBudget: null, currency: 'KRW', intent: 'search', missing: [] };
    if (!q) { out.missing.push('query'); return out; }
    var low = q.toLowerCase();
    var dayMap = { '일요일': 0, '월요일': 1, '화요일': 2, '수요일': 3, '목요일': 4, '금요일': 5, '토요일': 6, 'sunday': 0, 'monday': 1, 'tuesday': 2, 'wednesday': 3, 'thursday': 4, 'friday': 5, 'saturday': 6 };
    Object.keys(dayMap).forEach(function (k) { if (low.indexOf(k) >= 0 && !out.date) out.date = nextWeekday(dayMap[k]); });
    var md = q.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
    if (!out.date && md) {
      var mm = Number(md[1]), dd = Number(md[2]); var nowD = new Date(); var yy = nowD.getFullYear();
      var cand = new Date(yy, mm - 1, dd);
      if (cand.getMonth() !== mm - 1 || cand.getDate() !== dd) { /* invalid date ignored */ }
      else { if (cand.getTime() < new Date(yy, nowD.getMonth(), nowD.getDate()).getTime()) cand = new Date(yy + 1, mm - 1, dd); out.date = cand.getFullYear() + '-' + ('0' + (cand.getMonth() + 1)).slice(-2) + '-' + ('0' + cand.getDate()).slice(-2); }
    }
    if (/오전|아침|am\b/i.test(q)) out.time = '오전';
    else if (/오후|낮|pm\b/i.test(q)) out.time = '오후';
    else if (/저녁|night/i.test(q)) out.time = '저녁';
    var m = q.match(/(\d[\d,]*)\s*만\s*원/); if (m) out.maxBudget = Number(m[1].replace(/,/g, '')) * 10000;
    if (!out.maxBudget && (m = q.match(/(\d[\d,]*)\s*원/))) out.maxBudget = Number(m[1].replace(/,/g, ''));
    var locs = ['영종도', '인천', '서울', '부산', '제주', '송도', '해운대', '운서동', '중산동', '영종동'];
    for (var i = 0; i < locs.length; i += 1) { if (q.indexOf(locs[i]) >= 0) { out.location = ['운서동', '중산동', '영종동', '영종도'].indexOf(locs[i]) >= 0 ? '인천 영종도' : locs[i]; break; } }
    if (!out.location) { var lm = q.match(/([가-힣A-Za-z]{2,8}(?:시|도|구|동))\s*(?:에서|근처|주변)?/); if (lm && !/서비스|가능한|토요일|일요일/.test(lm[1])) out.location = lm[1]; }
    var matchedService = null, bestScore = 0;
    META.categories.forEach(function (c) {
      (c.services || []).forEach(function (s) {
        var score = 0;
        if (q.indexOf(s.ko) >= 0) score += 100;
        if (s.en && low.indexOf(s.en.toLowerCase()) >= 0) score += 90;
        String(s.ko || '').split(/[·/()]/).forEach(function (part) { part = part.trim(); if (part.length >= 2 && q.indexOf(part) >= 0) score += part.length * 3; });
        if (score > bestScore) { bestScore = score; matchedService = { cat: c, svc: s }; }
      });
    });
    if (!matchedService) {
      var bestKw = 0;
      META.categories.forEach(function (cat) { var score = 0; if (q.indexOf(loc(cat.name)) >= 0) score += 50; (cat.keywords || []).forEach(function (k) { if (k && q.indexOf(k) >= 0) score += k.length; }); if (score > bestKw) { bestKw = score; matchedService = { cat: cat, svc: null }; } });
    }
    if (matchedService) { out.category = matchedService.cat.id; out.serviceId = matchedService.svc ? matchedService.svc.id : null; }
    if (/비교|견적|찾아|추천|알려|가능한/.test(q)) out.intent = 'compare';
    if (!out.category) out.missing.push('category');
    if (!out.location) out.missing.push('location');
    if (!out.date) out.missing.push('date');
    return out;
  }

  /* ---------- Recommendation scoring (configurable weights) ---------- */
  function totalOf(o) { return (o.extraFee === null || o.extraFee === undefined) ? null : Number(o.price || 0) + Number(o.extraFee || 0); }
  function scoreOffer(o, parsed) {
    var offers = META.sampleOffers.map(totalOf).filter(function (v) { return typeof v === 'number'; });
    var minT = offers.length ? Math.min.apply(null, offers) : 0, maxT = offers.length ? Math.max.apply(null, offers) : 0;
    var total = totalOf(o);
    var normalized = {
      totalCost: total === null ? 0 : (maxT === minT ? 1 : 1 - (total - minT) / (maxT - minT)),
      conditionMatch: (parsed && parsed.category ? (o.category === parsed.category ? 1 : 0) : 0.6) + (parsed && parsed.maxBudget && total !== null ? (total <= parsed.maxBudget ? 0.1 : -0.2) : 0),
      trust: Math.min(1, (o.rating / 5) * (0.6 + 0.4 * Math.min(1, Math.log((o.reviews || 0) + 1) / Math.log(100)))),
      schedule: parsed && parsed.time && String(o.schedule).indexOf(parsed.time) >= 0 ? 1 : (parsed && parsed.date ? 0.4 : 0.7),
      distance: Math.max(0, 1 - (o.distanceKm || 0) / 20),
      cancellation: o.cancellable ? 1 : 0,
      response: Math.max(0, 1 - (o.responseMinutes || 60) / 120),
      completeness: (o.completeness || 0) / 100,
    };
    normalized.conditionMatch = Math.max(0, Math.min(1, normalized.conditionMatch));
    var totalScore = 0; var reasons = [];
    META.recommendationWeights.forEach(function (w) { var v = normalized[w.id] || 0; totalScore += v * w.weight; if (v >= 0.75) reasons.push(w.label); });
    return { score: Math.round(totalScore), reasons: reasons.slice(0, 3), normalized: normalized };
  }

  function filteredOffers() {
    var parsed = state.parsed;
    var f = state.filters;
    var list = META.sampleOffers.filter(function (o) {
      if (SCHEMA && !SCHEMA.validateOffer(o).ok) return false;
      if (state.domain !== 'all' && o.category !== state.domain) return false;
      if (parsed && parsed.category && o.category !== parsed.category) return false;
      if (parsed && parsed.serviceId && o.serviceId && parsed.serviceId !== o.serviceId && o.serviceId !== 'hotelgoods') return false;
      if (f.minPrice !== '' && Number(o.price) < Number(f.minPrice)) return false;
      if (f.maxPrice !== '' && Number(o.price) > Number(f.maxPrice)) return false;
      if (f.minRating !== '' && Number(o.rating) < Number(f.minRating)) return false;
      if (f.maxDistance !== '' && Number(o.distanceKm) > Number(f.maxDistance)) return false;
      return true;
    }).map(function (o) { return Object.assign({}, o, { _score: scoreOffer(o, parsed) }); });
    return list.sort(function (a, b) {
      if (state.sort === 'price') return (totalOf(a) === null ? Infinity : totalOf(a)) - (totalOf(b) === null ? Infinity : totalOf(b));
      if (state.sort === 'rating') return b.rating - a.rating;
      if (state.sort === 'distance') return a.distanceKm - b.distanceKm;
      if (state.sort === 'schedule') return String(a.schedule).localeCompare(String(b.schedule));
      return b._score.score - a._score.score;
    });
  }
  function suggestions(q) {
    q = String(q || '').trim().toLowerCase(); if (!q) return [];
    var out = [];
    META.categories.forEach(function (c) {
      if (loc(c.name).toLowerCase().indexOf(q) >= 0 || c.id.indexOf(q) >= 0) out.push({ label: loc(c.name), meta: t('categories'), categoryId: c.id });
      (c.services || []).forEach(function (s) { if (svcName(s).toLowerCase().indexOf(q) >= 0) out.push({ label: svcName(s), meta: loc(c.name) + ' · ' + statusLabel(s.status), service: s, category: c }); });
    });
    META.sampleOffers.forEach(function (o) { if (String(o.title).toLowerCase().indexOf(q) >= 0) out.push({ label: o.title, meta: t('sampleNote'), offer: o }); });
    return out.slice(0, 8);
  }
  function pickSuggestion(s) {
    if (s.service) { addRecent(svcName(s.service)); if (s.service.status === 'planned') { toast(t('plannedToast')); return; } if (s.service.href) { location.href = s.service.href; return; } fillRequest(s.service.prompt || svcName(s.service)); renderAll(); }
    else if (s.offer) { state.query = s.offer.title; state.domain = 'all'; addRecent(s.offer.title); renderAll(); }
    else if (s.categoryId) { state.domain = s.categoryId; state.query = ''; renderAll(); }
  }

  /* ---------- API health ---------- */
  var apiTimer = null;
  function checkApi() {
    state.api = { status: 'checking', detail: t('checking'), at: '', version: '' }; renderApi();
    if (typeof fetch !== 'function') { state.api = { status: 'error', detail: t('needsCheck'), at: nowLabel(), version: '' }; renderApi(); return; }
    if (apiTimer) clearTimeout(apiTimer);
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    apiTimer = setTimeout(function () { if (ctrl) ctrl.abort(); }, META.api.timeoutMs || 8000);
    var opts = { method: 'GET', headers: { Accept: 'application/json' }, signal: ctrl ? ctrl.signal : undefined };
    fetch(META.api.health, opts)
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function () {
        return fetch(META.api.version, opts).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }).then(function (v) {
          clearTimeout(apiTimer);
          var ver = v && (v.version || v.commit || v.sha) ? ' · v' + String(v.version || v.commit || v.sha).slice(0, 12) : '';
          state.api = { status: 'ok', detail: 'HTTP 200 · ' + META.api.health + ver, at: nowLabel(), version: ver };
          renderApi();
        });
      })
      .catch(function (e) { clearTimeout(apiTimer); state.api = { status: 'error', detail: e && e.name === 'AbortError' ? t('apiTimeout') : t('needsCheck'), at: nowLabel(), version: '' }; renderApi(); });
  }
  function renderApi() {
    var box = document.getElementById('ksApiStatus'); if (!box) return;
    if (state.api.status === 'checking') { box.innerHTML = '<div class="ks-skeleton" style="height:44px"></div>'; return; }
    var ok = state.api.status === 'ok';
    box.innerHTML = '<div class="ks-status-row"><span class="ks-dot ' + (ok ? 'is-ok' : 'is-error') + '"></span><strong>' + esc(t('apiStatus')) + ' · ' + (ok ? t('connected') : t('needsCheck')) + '</strong><span class="ks-muted">' + esc(state.api.detail) + (state.api.at ? ' · ' + esc(state.api.at) : '') + '</span><button class="ks-btn ks-btn-ghost ks-btn-sm" type="button" data-ks="retry-api">' + esc(t('retry')) + '</button></div>';
  }

  /* ---------- Rendering ---------- */
  function headerHtml() {
    return '<div class="ks-top" role="banner"><div class="ks-brand-wrap"><span class="ks-mark" aria-hidden="true">K</span><div><div class="ks-brand">KORUAL</div><div class="ks-tagline">' + esc(META.brand.tagline) + '</div></div></div>' +
      '<div class="ks-top-actions"><label class="ks-sr-only" for="ksLang">' + esc(t('langLabel')) + '</label><select id="ksLang" class="ks-select" aria-label="' + esc(t('langLabel')) + '">' + Object.keys(META.locales).map(function (l) { return '<option value="' + l + '"' + (l === state.lang ? ' selected' : '') + '>' + esc(META.locales[l].label) + '</option>'; }).join('') + '</select>' +
      '<button id="ksFavJump" class="ks-icon-btn" type="button" aria-label="' + esc(t('favorites')) + '" data-ks="jump" data-target="ksFavoritesPanel">♡</button>' +
      '<button id="ksNotifBtn" class="ks-icon-btn" type="button" aria-label="' + esc(t('notifications')) + '" aria-expanded="' + (state.notifOpen ? 'true' : 'false') + '">🔔<span id="ksNotifCount" class="ks-badge-count"' + (state.notifications.filter(function (n) { return !n.read; }).length ? '' : ' hidden') + '>' + state.notifications.filter(function (n) { return !n.read; }).length + '</span></button>' +
      '<button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="open-screen" data-screen="profile">' + esc(t('guest')) + ' · MY</button></div></div>' +
      '<div class="ks-search-area"><form id="ksSearchForm" class="ks-search-form" role="search" autocomplete="off"><label class="ks-sr-only" for="ksSearchInput">' + esc(t('searchPlaceholder')) + '</label>' +
      '<input id="ksSearchInput" class="ks-search-input" type="search" maxlength="' + (META.validationRules.searchMaxLength || 240) + '" placeholder="' + esc(t('searchPlaceholder')) + '" value="' + esc(state.query) + '" aria-autocomplete="list" aria-controls="ksSuggest" />' +
      '<button class="ks-btn ks-search-submit" type="submit">' + esc(t('searchButton')) + '</button></form><div id="ksSuggest" class="ks-suggest" hidden></div>' +
      '<div class="ks-quick-search"><span class="ks-muted">' + esc(t('aiPrompt')) + ':</span> ' + ['영종도에서 토요일 오전에 가능한 10만원 이하 에어컨 청소 찾아줘', '호텔 타월', 'B2B 물류 견적'].map(function (q) { return '<button type="button" class="ks-chip" data-ks="quick-search" data-q="' + esc(q) + '">' + esc(q) + '</button>'; }).join(' ') + '</div></div>';
  }
  function quickCategoriesHtml() {
    return '<nav class="ks-quick-cats" aria-label="' + esc(t('sections')) + '">' + [['all', t('all')]].concat(META.categories.map(function (c) { return [c.id, loc(c.name)]; })).map(function (x) {
      return '<button type="button" class="ks-chip' + (state.domain === x[0] && !state.parsed ? ' is-active' : '') + '" data-ks="domain" data-domain="' + x[0] + '">' + esc(x[1]) + '</button>';
    }).join('') + '</nav>';
  }
  function parsedHtml() {
    if (!state.parsed) return '';
    var p = state.parsed;
    var rows = [
      [t('category'), p.serviceId ? (service(p.serviceId) ? svcName(service(p.serviceId)) : p.serviceId) : (p.category ? loc(category(p.category) && category(p.category).name) : t('confirmNeeded'))],
      [t('location'), p.location || t('confirmNeeded')], [t('date'), p.date || t('confirmNeeded')], [t('time'), p.time || t('confirmNeeded')],
      [t('budget'), p.maxBudget ? won(p.maxBudget) : t('confirmNeeded')], [t('intent'), p.intent],
    ];
    return '<section class="ks-panel ks-parsed" aria-label="' + esc(t('parsedConditions')) + '"><div class="ks-section-head"><h3>' + esc(t('parsedConditions')) + '</h3><span class="ks-badge ks-badge-neutral">' + esc(t('aiRuleBased')) + '</span></div>' +
      '<div class="ks-parsed-grid">' + rows.map(function (r) { return '<div><span class="ks-muted">' + esc(r[0]) + '</span><strong>' + esc(r[1]) + '</strong></div>'; }).join('') + '</div>' +
      (p.missing && p.missing.length ? '<p class="ks-notice">' + esc(t('confirmNeeded')) + ': ' + esc(p.missing.map(function (m) { return t(m === 'query' ? 'searchPlaceholder' : m); }).join(', ')) + '</p>' : '') + '<div class="ks-promo-actions" style="margin-top:10px"><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="save-condition">' + (state.lang === 'ko' ? '조건 저장' : 'Save condition') + '</button><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="clear-parsed">' + esc(t('reset')) + '</button></div></section>';
  }
  function promoHtml() {
    var p = META.banners[state.promoIndex % META.banners.length];
    return '<section class="ks-promo" aria-label="' + esc(t('promotion')) + '"><div class="ks-promo-copy"><span class="ks-promo-kicker">' + esc(t('promotion')) + '</span><h2>' + esc(p.title) + '</h2><p>' + esc(p.caption) + '</p>' +
      '<div class="ks-promo-actions"><button class="ks-btn ks-btn-sm" type="button" data-ks="promo-go">' + esc(p.action) + '</button><span class="ks-promo-nav"><button type="button" data-ks="promo-prev" aria-label="이전">‹</button><button type="button" data-ks="promo-next" aria-label="다음">›</button></span></div></div>' +
      '<div class="ks-promo-image"><img src="' + esc(p.image) + '" alt="' + esc(p.title) + '" loading="lazy" decoding="async" /></div></section>';
  }
  function categorySummary(c) {
    var list = c.services || []; var counts = { available: 0, inquiry: 0, planned: 0 };
    list.forEach(function (s) { if (counts[s.status] !== undefined) counts[s.status] += 1; });
    return '<div class="ks-cat-summary"><span>' + esc(t('available')) + ' ' + counts.available + '</span><span>' + esc(t('inquiry')) + ' ' + counts.inquiry + '</span><span>' + esc(t('planned')) + ' ' + counts.planned + '</span><span class="ks-muted">' + list.length + ' services</span></div>';
  }
  function categoriesHtml() {
    return '<section class="ks-section" aria-labelledby="ksCatTitle"><div class="ks-section-head"><h3 id="ksCatTitle">' + esc(t('categories')) + '</h3><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="domain" data-domain="all">' + esc(t('viewAll')) + '</button></div>' +
      '<div class="ks-cat-grid">' + META.categories.map(function (c) {
        return '<article class="ks-cat-card" data-cat="' + esc(c.id) + '"><div class="ks-cat-media"><img src="' + esc(c.image) + '" alt="' + esc(loc(c.name)) + '" loading="lazy" decoding="async" width="640" height="480" /></div><div class="ks-cat-body">' +
          '<div class="ks-cat-title"><h4>' + esc(loc(c.name)) + '</h4>' + badge(c.status) + '</div><p class="ks-cat-desc">' + esc(loc(c.description)) + '</p>' + categorySummary(c) + '<div class="ks-chips">' +
          (c.services || []).map(function (s) { return '<button type="button" class="ks-chip' + (s.status === 'planned' ? ' is-planned' : '') + '" data-ks="service" data-service="' + esc(s.id) + '" data-cat="' + esc(c.id) + '" title="' + esc(statusLabel(s.status)) + '">' + esc(svcName(s)) + ' ' + badge(s.status) + '</button>'; }).join('') + '</div></div></article>';
      }).join('') + '</div></section>';
  }
  function filtersHtml() {
    var f = state.filters;
    return '<div class="ks-filter-bar"><div class="ks-filter-chips"><span class="ks-muted">' + esc(t('filters')) + ':</span>' +
      '<label class="ks-sr-only" for="ksMinPrice">' + esc(t('minPrice')) + '</label><input id="ksMinPrice" class="ks-select ks-filter-input" type="number" min="0" placeholder="' + esc(t('minPrice')) + '" value="' + esc(f.minPrice) + '" />' +
      '<label class="ks-sr-only" for="ksMaxPrice">' + esc(t('maxPrice')) + '</label><input id="ksMaxPrice" class="ks-select ks-filter-input" type="number" min="0" placeholder="' + esc(t('maxPrice')) + '" value="' + esc(f.maxPrice) + '" />' +
      '<label class="ks-sr-only" for="ksMinRating">' + esc(t('minRating')) + '</label><input id="ksMinRating" class="ks-select ks-filter-input" type="number" min="0" max="5" step="0.1" placeholder="' + esc(t('minRating')) + '" value="' + esc(f.minRating) + '" />' +
      '<label class="ks-sr-only" for="ksMaxDistance">' + esc(t('maxDistance')) + '</label><input id="ksMaxDistance" class="ks-select ks-filter-input" type="number" min="0" placeholder="' + esc(t('maxDistance')) + '" value="' + esc(f.maxDistance) + '" />' +
      '<button type="button" class="ks-btn ks-btn-sm" data-ks="apply-filters">' + esc(t('apply')) + '</button><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="reset-filters">' + esc(t('reset')) + '</button></div>' +
      '<label><span class="ks-sr-only">' + esc(t('sortRecommended')) + '</span><select id="ksSort" class="ks-select" aria-label="정렬"><option value="recommended"' + (state.sort === 'recommended' ? ' selected' : '') + '>' + esc(t('sortRecommended')) + '</option><option value="price"' + (state.sort === 'price' ? ' selected' : '') + '>' + esc(t('sortPrice')) + '</option><option value="rating"' + (state.sort === 'rating' ? ' selected' : '') + '>' + esc(t('sortRating')) + '</option><option value="distance"' + (state.sort === 'distance' ? ' selected' : '') + '>' + esc(t('sortDistance')) + '</option><option value="schedule"' + (state.sort === 'schedule' ? ' selected' : '') + '>' + esc(t('sortSchedule')) + '</option></select></label></div>';
  }
  function offersHtml() {
    var offers = filteredOffers();
    return '<section class="ks-section" aria-labelledby="ksOfferTitle"><div class="ks-section-head"><h3 id="ksOfferTitle">' + esc(t('compare')) + '</h3><span class="ks-section-note">' + esc(t('sampleNote')) + '</span></div>' +
      '<div class="ks-filter-bar"><div class="ks-filter-chips">' + [['all', t('all')]].concat(META.categories.map(function (c) { return [c.id, loc(c.name)]; })).map(function (x) { return '<button type="button" class="ks-chip' + (state.domain === x[0] ? ' is-active' : '') + '" data-ks="domain" data-domain="' + x[0] + '">' + esc(x[1]) + '</button>'; }).join('') + '</div></div>' + filtersHtml() +
      (offers.length ? '<div class="ks-offer-grid">' + offers.map(function (o) {
        var selected = state.compare.indexOf(o.id) >= 0; var fav = state.favorites.indexOf(o.id) >= 0; var total = totalOf(o); var over = state.parsed && state.parsed.maxBudget && total !== null && total > state.parsed.maxBudget;
        return '<article class="ks-offer' + (selected ? ' is-selected' : '') + '" data-offer="' + esc(o.id) + '"><div class="ks-offer-head"><h4>' + esc(o.title) + '</h4><span class="ks-badge ks-badge-sample">' + esc(t('sampleNote')) + '</span></div>' +
          '<div class="ks-offer-price">' + esc(won(o.price)) + ' <span class="ks-muted" style="font-weight:400">+ ' + esc(t('extra')) + ' ' + esc(o.extraFee === null || o.extraFee === undefined ? t('unknownCost') : won(o.extraFee)) + '</span></div>' +
          '<div class="ks-offer-facts"><span>★ ' + o.rating + ' (' + (o.reviews || 0) + ')</span><span>' + esc(o.distanceKm) + 'km</span><span>' + esc(o.schedule) + '</span>' + badge(o.priceStatus === 'needs_quote' ? 'inquiry' : 'available', o.priceStatus === 'needs_quote' ? t('quoteNeeded') : (o.priceStatus === 'estimated' ? t('estimated') : t('confirmed'))) + '</div>' +
          '<div class="ks-offer-facts"><span>' + esc(t('total')) + ': <strong>' + (total === null ? esc(t('unknownCost')) : esc(won(total))) + '</strong></span>' + (over ? '<span class="ks-badge ks-badge-sample">' + esc(t('budgetExceeded')) + ' ' + esc(won(total - state.parsed.maxBudget)) + '</span>' : '') + '</div>' +
          '<div class="ks-offer-reason"><span class="ks-muted">' + esc(t('recommendationReason')) + '</span> ' + esc(o._score.reasons.join(' · ') || t('needCheck')) + ' <span class="ks-badge ks-badge-neutral">' + esc(t('score')) + ' ' + o._score.score + '</span></div>' +
          '<div class="ks-offer-actions"><button class="ks-btn ks-btn-sm" type="button" data-ks="compare" data-offer="' + esc(o.id) + '">' + esc(selected ? t('inCompare') : t('addCompare')) + '</button>' +
          '<button class="ks-btn ks-btn-ghost ks-btn-sm ks-fav' + (fav ? ' is-active' : '') + '" type="button" data-ks="fav" data-offer="' + esc(o.id) + '" aria-pressed="' + (fav ? 'true' : 'false') + '">' + (fav ? '♥' : '♡') + ' ' + esc(t('favorites')) + '</button>' +
          '<button class="ks-btn ks-btn-ghost ks-btn-sm" type="button" data-ks="offer-request" data-offer="' + esc(o.id) + '">' + esc(t('request')) + '</button></div></article>';
      }).join('') + '</div>' : '<div class="ks-empty">' + esc(t('confirmNeeded')) + ' · ' + esc(t('sampleNote')) + '<div style="margin-top:10px"><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="clear-parsed">' + esc(t('reset')) + '</button></div></div>') + '</section>';
  }
  function personalHtml() {
    return '<section class="ks-section ks-two-col" aria-label="' + esc(t('personalization')) + '"><div class="ks-panel" id="ksFavoritesPanel"><h3>' + esc(t('favorites')) + '</h3>' +
      (state.savedConditions.length ? '<div class="ks-chips" style="margin-bottom:10px">' + state.savedConditions.map(function (s, i) { return '<button type="button" class="ks-chip" data-ks="saved-condition" data-idx="' + i + '">' + esc(s.raw.slice(0, 42)) + '</button>'; }).join('') + '</div>' : '') +
      (state.favorites.length ? '<ul class="ks-list">' + state.favorites.map(function (id) { var off = META.sampleOffers.filter(function (o) { return o.id === id; })[0]; var svc = service(id); var label = off ? off.title : (svc ? svcName(svc) : id); return '<li><span>' + esc(label) + '</span><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="fav" data-offer="' + esc(id) + '">' + esc(t('remove')) + '</button></li>'; }).join('') + '</ul>' : '<div class="ks-empty">' + esc(t('emptyFavorites')) + '</div>') + '</div>' +
      '<div class="ks-panel"><h3>' + esc(t('recent')) + '</h3>' + (state.recent.length ? '<div class="ks-chips">' + state.recent.map(function (q) { return '<button type="button" class="ks-chip" data-ks="recent" data-q="' + esc(q) + '">' + esc(q) + '</button>'; }).join('') + '</div>' : '<div class="ks-empty">' + esc(t('emptyRecent')) + '</div>') +
      (state.viewed.length ? '<p class="ks-muted" style="margin-top:10px">' + t('personalization') + ': ' + state.viewed.slice(-3).map(function (id) { var o = META.sampleOffers.filter(function (x) { return x.id === id; })[0]; return esc(o ? o.title : id); }).join(' · ') + '</p>' : '') + '</div></section>';
  }
  function requestsHtml() {
    return '<section class="ks-section ks-two-col"><div class="ks-panel"><h3>' + esc(t('myRequests')) + '</h3>' +
      (state.drafts.length ? '<ul class="ks-list">' + state.drafts.map(function (d) { return '<li><span>' + esc(d.title) + ' <span class="ks-muted">· ' + esc(statusLabel(d.status)) + ' · ' + esc(d.at) + '</span></span><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="open-screen" data-screen="bookings">' + esc(t('myRequests')) + '</button></li>'; }).join('') + '</ul>' : '<div class="ks-empty">' + esc(t('emptyRequests')) + '</div>') +
      '<div style="margin-top:10px"><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="open-screen" data-screen="bookings">' + esc(t('myRequests')) + '</button></div></div>' +
      '<div class="ks-panel"><h3>' + esc(t('membership')) + '</h3><div class="ks-membership-grid">' + META.membership.tiers.map(function (tier) { return '<div class="ks-tier"><strong>' + esc(tier.name) + '</strong><p>' + esc(tier.label + ' · ' + tier.discountPct + '% · ' + tier.benefit) + '</p></div>'; }).join('') + '</div><p class="ks-notice" style="margin-top:10px">' + esc(META.membership.note) + '</p></div></section>';
  }
  function statusHtml() {
    var labels = CFG.STATUS_LABELS || {};
    return '<section class="ks-section ks-two-col"><div class="ks-panel"><h3>' + esc(t('apiStatus')) + '</h3><div id="ksApiStatus"></div><p class="ks-section-note" style="margin-top:10px">' + esc(t('integrations')) + '</p><div class="ks-integration-list">' +
      META.integrations.map(function (it) { var cls = it.status === 'CONNECTED' ? 'ks-badge-available' : (it.status === 'DISCONNECTED' || it.status === 'AUTH_REQUIRED' || it.status === 'NOT_CONFIGURED' ? 'ks-badge-planned' : 'ks-badge-inquiry'); var label = labels[it.status] || t('needsCheck'); return '<div class="ks-integration" title="' + esc(it.note || '') + '"><span>' + esc(it.name) + '</span><span class="ks-badge ' + cls + '">' + esc(label) + '</span></div>'; }).join('') + '</div></div>' +
      '<div class="ks-panel"><h3>' + esc(t('business')) + '</h3><div class="ks-entry-grid">' + META.menus.business.map(function (m) { return '<a class="ks-entry" href="' + esc(m.href) + '"><strong>' + esc(m.label) + '</strong><span>' + esc(m.href) + '</span></a>'; }).join('') + '</div>' +
      '<div style="margin-top:12px"><label class="ks-muted" for="ksRole">' + esc(t('role')) + '</label><select id="ksRole" class="ks-select" style="margin-top:6px;width:100%">' + META.roles.map(function (r) { return '<option value="' + r.id + '"' + (state.role === r.id ? ' selected' : '') + '>' + esc(r.id === 'user' ? t('roleUser') : (r.id === 'business' ? t('roleBusiness') : t('roleAdmin'))) + '</option>'; }).join('') + '</select>' +
      '<p class="ks-notice" style="margin-top:8px">' + esc(t('serverVerify')) + ' · ' + esc(t('serverNote')) + '</p>' +
      ((state.role === 'admin' || state.role === 'business') ? '<div class="ks-admin-layout" style="margin-top:12px"><nav class="ks-sidebar" aria-label="관리자 메뉴"><a href="/cc/">대시보드</a><a href="/operator.html">운영 콘솔</a><a href="/product.html">상품 페이지</a></nav><div class="ks-notice">화면 역할은 표시 전환용이며 실제 접근 권한은 서버에서 검증합니다.</div></div>' : '') + '</div></section>';
  }
  function compareIds() { return state.compare.map(function (id) { return META.sampleOffers.filter(function (o) { return o.id === id; })[0]; }).filter(Boolean); }
  function compareBarHtml() {
    var items = compareIds(); if (!items.length) return '';
    return '<div class="ks-compare-bar" role="region" aria-label="' + esc(t('compareTitle')) + '"><strong>' + esc(t('compareTitle')) + ' · ' + items.length + '/3</strong><div class="ks-compare-actions"><button class="ks-btn ks-btn-sm" type="button" data-ks="open-compare">' + esc(t('compare')) + '</button><button class="ks-btn ks-btn-ghost ks-btn-sm" type="button" data-ks="clear-compare">' + esc(t('clear')) + '</button></div></div>';
  }
  function compareModalHtml() {
    if (!state.compareOpen) return '';
    var items = compareIds();
    var known = items.map(totalOf).filter(function (v) { return typeof v === 'number'; });
    var lowest = known.length ? Math.min.apply(null, known) : null;
    var rows = [
      [t('base'), function (o) { return won(o.price); }, function (o) { return o.price; }],
      [t('extra'), function (o) { return o.extraFee === null || o.extraFee === undefined ? t('unknownCost') : won(o.extraFee); }, function (o) { return o.extraFee; }],
      [t('total'), function (o) { var v = totalOf(o); return v === null ? t('unknownCost') : '<strong>' + won(v) + '</strong>'; }, function (o) { return totalOf(o); }],
      [(state.lang === 'ko' ? '총비용 계산식' : 'Total formula'), function (o) { var v = totalOf(o); return v === null ? won(o.price) + ' + ' + t('unknownCost') : won(o.price) + ' + ' + won(o.extraFee || 0) + ' = ' + won(v); }, function (o) { return totalOf(o); }],
      [t('priceStatus'), function (o) { return o.priceStatus === 'needs_quote' ? t('quoteNeeded') : (o.priceStatus === 'estimated' ? t('estimated') : t('confirmed')); }, function (o) { return o.priceStatus; }],
      [t('sortRating'), function (o) { return '★ ' + o.rating + ' (' + (o.reviews || 0) + ')'; }, function (o) { return o.rating; }],
      [t('sortDistance'), function (o) { return o.distanceKm + 'km'; }, function (o) { return o.distanceKm; }],
      [t('sortSchedule'), function (o) { return o.schedule; }, function (o) { return o.schedule; }],
      ['취소 가능', function (o) { return o.cancellable ? '가능' : '확인 필요'; }, function (o) { return o.cancellable; }],
      ['검증', function (o) { return o.verified ? '검증됨' : '검증 필요'; }, function (o) { return o.verified; }],
    ];
    var shown = state.diffOnly ? rows.filter(function (r) { var vals = items.map(function (o) { return JSON.stringify(r[2](o)); }); return new Set(vals).size > 1; }) : rows;
    return '<div class="ks-modal-backdrop" id="ksCompareModal" role="dialog" aria-modal="true" aria-labelledby="ksCompareTitle"><div class="ks-modal"><div class="ks-modal-head"><h3 id="ksCompareTitle">' + esc(t('compareTitle')) + '</h3><button type="button" class="ks-icon-btn" data-ks="close-compare" aria-label="' + esc(t('close')) + '">×</button></div>' +
      (items.length ? '<div class="ks-table-wrap"><table class="ks-compare-table"><thead><tr><th>항목</th>' + items.map(function (o) { return '<th>' + esc(o.title) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        shown.map(function (r) { return '<tr><th>' + esc(r[0]) + '</th>' + items.map(function (o) { return '<td>' + r[1](o) + '</td>'; }).join('') + '</tr>'; }).join('') +
        '<tr><th>' + esc(t('remove')) + '</th>' + items.map(function (o) { return '<td><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="compare" data-offer="' + esc(o.id) + '">' + esc(t('remove')) + '</button></td>'; }).join('') + '</tr></tbody></table></div>' +
        '<div class="ks-compare-summary"><span>' + esc(t('lowestTotal')) + ': <strong>' + (lowest === null ? esc(t('needCheck')) : esc(won(lowest))) + '</strong></span><label class="ks-check"><input type="checkbox" id="ksDiffOnly" ' + (state.diffOnly ? 'checked' : '') + ' /> ' + esc(t('diffOnly')) + '</label></div>' +
        '<p class="ks-notice" style="margin-top:10px">' + esc(t('sampleNote')) + ' · ' + esc(t('updatedAt')) + ' ' + esc(nowLabel()) + '</p>' +
        '<div class="ks-promo-actions" style="margin-top:12px"><button type="button" class="ks-btn" data-ks="compare-request">' + esc(t('compareAction')) + '</button><button type="button" class="ks-btn ks-btn-ghost" data-ks="close-compare">' + esc(t('close')) + '</button></div>' : '<div class="ks-empty">' + esc(t('compareEmpty')) + '</div>') + '</div></div>';
  }
  function notifHtml() {
    if (!state.notifOpen) return '';
    return '<div id="ksNotifPanel" class="ks-notif-panel" role="dialog" aria-label="' + esc(t('notifications')) + '"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><strong>' + esc(t('notifications')) + '</strong><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="read-all">' + esc(t('markAllRead')) + '</button></div>' +
      (state.notifications.length ? '<ul class="ks-list" style="margin-top:8px">' + state.notifications.map(function (n) { return '<li><span>' + esc(n.text) + '</span><span class="ks-muted">' + esc(n.at) + '</span></li>'; }).join('') + '</ul>' : '<div class="ks-empty" style="margin-top:8px">' + esc(t('emptyNotifications')) + '</div>') + '</div>';
  }
  function footerHtml() {
    return '<footer class="ks-footer"><div><strong>' + esc(t('footer')) + '</strong><p class="ks-muted">' + esc(t('noFooterInfo')) + '</p></div><div class="ks-footer-links">' +
      '<a href="/product.html">' + esc(t('shopEntry')) + '</a><a href="/operator.html">' + esc(t('operatorEntry')) + '</a><a href="/cc/">' + esc(t('adminEntry')) + '</a><a href="/simulator.html">LAB</a><a href="/privacy.js" onclick="return false" title="준비 중">' + esc(t('privacy')) + '</a><button type="button" class="ks-btn ks-btn-ghost ks-btn-sm" data-ks="open-screen" data-screen="profile">' + esc(t('support')) + '</button></div></footer>';
  }

  function renderAll() {
    var focusId = document.activeElement && document.activeElement.id;
    root.innerHTML = headerHtml() + notifHtml() + quickCategoriesHtml() + promoHtml() + parsedHtml() + categoriesHtml() + offersHtml() + personalHtml() + requestsHtml() + statusHtml() + compareBarHtml() + compareModalHtml() + footerHtml();
    renderApi(); bind();
    if (focusId === 'ksSearchInput') { var inp = document.getElementById('ksSearchInput'); if (inp) { inp.focus(); try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {} } }
  }
  function bind() {
    var lang = document.getElementById('ksLang'); if (lang) lang.addEventListener('change', function () { state.lang = lang.value; write('ks_lang', state.lang); document.documentElement.lang = state.lang; renderAll(); });
    var role = document.getElementById('ksRole'); if (role) role.addEventListener('change', function () { state.role = role.value; write('ks_role', state.role); renderAll(); });
    var sort = document.getElementById('ksSort'); if (sort) sort.addEventListener('change', function () { state.sort = sort.value; renderAll(); });
    var diff = document.getElementById('ksDiffOnly'); if (diff) diff.addEventListener('change', function () { state.diffOnly = diff.checked; renderAll(); });
    var form = document.getElementById('ksSearchForm'); var input = document.getElementById('ksSearchInput'); var sug = document.getElementById('ksSuggest');
    if (input && sug) {
      input.addEventListener('input', function () {
        state.query = input.value;
        clearTimeout(suggestTimer);
        suggestTimer = setTimeout(function () {
          if (!document.body.contains(input)) return;
          var items = suggestions(input.value);
          if (!items.length) { sug.hidden = true; sug.innerHTML = ''; return; }
          sug.hidden = false;
          sug.innerHTML = items.map(function (s, i) { return '<button type="button" class="ks-suggest-btn" data-ks="suggest" data-idx="' + i + '"><span>' + esc(s.label) + '</span><span class="ks-suggest-meta">' + esc(s.meta) + '</span></button>'; }).join('');
          sug._items = items;
        }, 120);
      });
      input.addEventListener('keydown', function (e) { if (e.key === 'Escape') sug.hidden = true; });
    }
    if (form && input) form.addEventListener('submit', function (e) {
      e.preventDefault();
      var q = input.value.trim(); if (!q) { input.focus(); return; }
      state.query = q; addRecent(q);
      state.parsed = parseQuery(q);
      if (SCHEMA && !SCHEMA.validateParsedCondition(state.parsed).ok) { state.parsed = null; toast(t('confirmNeeded')); }
      state.parsedSource = 'rule-based';
      write('ks_parsed', state.parsed);
      if (state.parsed.category) state.domain = 'all';
      renderAll();
      if (sug) sug.hidden = true;
      if (state.parsed.missing && state.parsed.missing.length) toast(t('confirmNeeded') + ': ' + state.parsed.missing.join(', '));
    });
    $$('[data-ks]', root).forEach(function (el) {
      el.addEventListener('click', function () {
        var act = el.getAttribute('data-ks');
        if (act === 'promo-next') { state.promoIndex = (state.promoIndex + 1) % META.banners.length; renderAll(); }
        if (act === 'promo-prev') { state.promoIndex = (state.promoIndex - 1 + META.banners.length) % META.banners.length; renderAll(); }
        if (act === 'promo-go') { var p = META.banners[state.promoIndex % META.banners.length]; if (p.query) { state.query = p.query; state.parsed = parseQuery(p.query); write('ks_parsed', state.parsed); fillRequest(p.query, state.parsed); renderAll(); } if (p.screen) openScreen(p.screen); }
        if (act === 'save-condition') { if (state.parsed && state.parsed.raw) { state.savedConditions = [state.parsed].concat(state.savedConditions.filter(function (x) { return x.raw !== state.parsed.raw; })).slice(0, 6); write('ks_saved_conditions', state.savedConditions); toast(state.lang === 'ko' ? '검색 조건을 저장했어요.' : 'Search condition saved.'); renderAll(); } }
        if (act === 'saved-condition') { var sc = state.savedConditions[Number(el.getAttribute('data-idx'))]; if (sc) { state.parsed = sc; state.query = sc.raw || ''; state.domain = 'all'; renderAll(); } }
        if (act === 'clear-parsed') { state.parsed = null; state.query = ''; write('ks_parsed', null); renderAll(); }
        if (act === 'domain') { state.domain = el.getAttribute('data-domain'); state.parsed = null; state.query = ''; renderAll(); }
        if (act === 'service') { var svc = service(el.getAttribute('data-service')); if (!svc) return; if (svc.status === 'planned') { toast(t('plannedToast')); notify(t('plannedToast') + ' · ' + svcName(svc)); return; } addRecent(svcName(svc)); if (svc.href) { location.href = svc.href; return; } fillRequest(svc.prompt || svcName(svc)); }
        if (act === 'compare') { var id = el.getAttribute('data-offer'); var i = state.compare.indexOf(id); if (i >= 0) { state.compare.splice(i, 1); toast(t('removedCompare')); } else if (state.compare.length >= 3) { toast(t('compareFull')); return; } else { state.compare.push(id); toast(t('addedCompare')); notify(t('addedCompare') + ' · ' + id); } write('ks_compare', state.compare); renderAll(); }
        if (act === 'fav') { var fid = el.getAttribute('data-offer'); var fi = state.favorites.indexOf(fid); if (fi >= 0) { state.favorites.splice(fi, 1); toast(t('removedFavorite')); } else { state.favorites.push(fid); toast(t('savedFavorite')); notify(t('savedFavorite') + ' · ' + fid); } write('ks_favorites', state.favorites); renderAll(); }
        if (act === 'offer-request') { var offer = META.sampleOffers.filter(function (o) { return o.id === el.getAttribute('data-offer'); })[0]; if (offer) { state.viewed = state.viewed.concat([offer.id]).slice(-10); write('ks_viewed', state.viewed); fillRequest('[' + t('sampleNote') + '] ' + offer.title + ' 조건으로 견적을 요청합니다.', { location: offer.location, date: null, maxBudget: null }); saveDraft(offer.title); renderAll(); } }
        if (act === 'recent') { state.query = el.getAttribute('data-q'); state.domain = 'all'; state.parsed = parseQuery(state.query); renderAll(); }
        if (act === 'quick-search') { state.query = el.getAttribute('data-q'); state.parsed = parseQuery(state.query); addRecent(state.query); renderAll(); }
        if (act === 'apply-filters') { state.filters = { minPrice: ($('#ksMinPrice') || {}).value || '', maxPrice: ($('#ksMaxPrice') || {}).value || '', minRating: ($('#ksMinRating') || {}).value || '', maxDistance: ($('#ksMaxDistance') || {}).value || '' }; write('ks_filters', state.filters); renderAll(); }
        if (act === 'reset-filters') { state.filters = { minPrice: '', maxPrice: '', minRating: '', maxDistance: '' }; write('ks_filters', state.filters); renderAll(); }
        if (act === 'retry-api') checkApi();
        if (act === 'open-screen') openScreen(el.getAttribute('data-screen'));
        if (act === 'jump') { var target = document.getElementById(el.getAttribute('data-target')); if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
        if (act === 'open-compare') { state.compareOpen = true; renderAll(); }
        if (act === 'close-compare') { state.compareOpen = false; renderAll(); }
        if (act === 'clear-compare') { state.compare = []; write('ks_compare', state.compare); renderAll(); }
        if (act === 'compare-request') { var items = compareIds(); if (items.length) { var text = items.map(function (o) { var tot = totalOf(o); return o.title + ' (' + (tot === null ? t('unknownCost') : won(tot)) + ')'; }).join(' / '); fillRequest('[' + t('sampleNote') + '] 다음 항목을 비교 중입니다: ' + text, state.parsed); saveDraft(text); } state.compareOpen = false; renderAll(); }
        if (act === 'read-all') { state.notifications = state.notifications.map(function (n) { n.read = true; return n; }); write('ks_notifications', state.notifications); renderAll(); }
        if (act === 'suggest') { var list = (document.getElementById('ksSuggest') || {})._items || []; var item = list[Number(el.getAttribute('data-idx'))]; if (item) { pickSuggestion(item); } }
      });
    });
    var notifBtn = document.getElementById('ksNotifBtn'); if (notifBtn) notifBtn.addEventListener('click', function () { state.notifOpen = !state.notifOpen; renderAll(); });
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && (state.compareOpen || state.notifOpen)) { state.compareOpen = false; state.notifOpen = false; renderAll(); } });

  window.KORUAL_SUPERAPP_CORE = { parseQuery: parseQuery, scoreOffer: scoreOffer, totalOf: totalOf, filteredOffers: filteredOffers, saveDraft: saveDraft };
  root.innerHTML = '<div class="ks-skeleton" style="height:44px;margin:16px 0"></div><div class="ks-skeleton" style="height:150px;margin-bottom:20px"></div><div class="ks-skeleton" style="height:220px"></div>';
  setTimeout(function () {
    try { renderAll(); } catch (e) {
      if (window.console) console.error('[KORUAL render]', e);
      root.innerHTML = '<div class="ks-empty">KORUAL 서비스를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.</div>';
    }
    try { checkApi(); } catch (e2) { if (window.console) console.error('[KORUAL api]', e2); }
  }, 0);
})();
