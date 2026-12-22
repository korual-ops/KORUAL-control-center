/* KORUAL Platform — runtime schema validators (schema.js)
 * Validates public config, offers, search conditions, filters and stored state.
 * Conventions are data-only; secrets and server-side authorization stay outside.
 */
(function (global) {
  'use strict';

  var STATUS = ['available', 'inquiry', 'planned'];
  var INTEGRATION = ['CONNECTED', 'DISCONNECTED', 'PENDING', 'ERROR', 'RATE_LIMITED', 'STALE', 'NOT_CONFIGURED', 'AUTH_REQUIRED'];
  var PRICE_STATUS = ['confirmed', 'estimated', 'needs_quote'];
  var LEGACY_IDS = ['home', 'aircon', 'move', 'repair', 'interior', 'moving', 'travel', 'charter', 'business'];

  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function isStr(v) { return typeof v === 'string' && v.trim().length > 0; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function isStrArray(v) { return Array.isArray(v) && v.every(function (x) { return typeof x === 'string'; }); }

  function validateConfig(meta) {
    var errors = [];
    if (!isObj(meta)) return { ok: false, errors: ['meta must be an object'] };
    ['brand', 'seo', 'locales', 'categories', 'banners', 'filters', 'recommendationWeights', 'sampleOffers', 'membership', 'roles', 'menus', 'integrations', 'statusLabels', 'featureFlags', 'api', 'validationRules'].forEach(function (k) {
      if (meta[k] === undefined) errors.push('missing meta.' + k);
    });
    if (!isObj(meta.brand) || meta.brand.name !== 'KORUAL' || !isStr(meta.brand.version)) errors.push('brand.name/version invalid');
    if (!Array.isArray(meta.categories) || meta.categories.length !== 7) errors.push('categories must have 7 groups');
    var catIds = {}, serviceIds = {};
    (meta.categories || []).forEach(function (c) {
      ['id', 'slug', 'name', 'description', 'image', 'icon', 'keywords', 'sortOrder', 'enabled', 'availabilityStatus', 'actionType', 'route'].forEach(function (f) { if (c[f] === undefined) errors.push('category ' + (c.id || '?') + ' missing ' + f); });
      if (catIds[c.id]) errors.push('duplicate category id ' + c.id);
      catIds[c.id] = true;
      if (STATUS.indexOf(c.availabilityStatus) < 0) errors.push('category ' + c.id + ' invalid status');
      if (!Array.isArray(c.services) || !c.services.length) errors.push('category ' + c.id + ' has no services');
      (c.services || []).forEach(function (s) {
        if (!isStr(s.id) || !isStr(s.ko) || !isStr(s.en) || !isStr(s.prompt)) errors.push('service shape invalid in ' + c.id);
        if (!s.id || serviceIds[s.id]) errors.push('duplicate service id ' + s.id);
        serviceIds[s.id] = { category: c.id, status: s.status };
        if (STATUS.indexOf(s.status) < 0) errors.push('service ' + s.id + ' invalid status');
      });
    });
    LEGACY_IDS.forEach(function (id) { if (!serviceIds[id]) errors.push('legacy service id missing: ' + id); });
    var langs = Object.keys(meta.locales || {});
    if (langs.join(',') !== 'ko,en,zh,ja,vi') errors.push('locales must be ko,en,zh,ja,vi');
    var koKeys = Object.keys((meta.locales && meta.locales.ko && meta.locales.ko.strings) || {}).sort();
    langs.forEach(function (l) { var k = Object.keys(meta.locales[l].strings || {}).sort(); if (k.join('|') !== koKeys.join('|')) errors.push('locale keys mismatch: ' + l); });
    var weights = meta.recommendationWeights || [];
    var sum = weights.reduce(function (a, w) { return a + (isNum(w.weight) ? w.weight : NaN); }, 0);
    if (sum !== 100 || weights.length !== 8) errors.push('recommendation weights must be 8 items summing to 100');
    if (!isObj(meta.membership) || !Array.isArray(meta.membership.tiers) || meta.membership.tiers.map(function (t) { return t.name + ':' + t.discountPct; }).join(',') !== 'BRZ:3,SLV:5,GLD:7,BLK:10') errors.push('membership tiers invalid');
    if (!meta.membership || meta.membership.requiresServerVerification !== true) errors.push('membership must require server verification');
    (meta.integrations || []).forEach(function (it) { if (!isStr(it.id) || !isStr(it.name) || INTEGRATION.indexOf(it.status) < 0) errors.push('integration invalid: ' + (it && it.id)); });
    var ff = meta.featureFlags || {};
    ['realCheckout', 'realBooking', 'realPayments'].forEach(function (k) { if (ff[k] !== false) errors.push('featureFlags.' + k + ' must stay false'); });
    (meta.sampleOffers || []).forEach(function (o) { var r = validateOffer(o); if (!r.ok) errors.push.apply(errors, r.errors.map(function (e) { return 'offer ' + (o && o.id) + ': ' + e; })); });
    if (!meta.validationRules || meta.validationRules.serverSideAuthorizationRequired !== true) errors.push('validationRules.serverSideAuthorizationRequired must be true');
    return { ok: errors.length === 0, errors: errors };
  }

  function validateOffer(o) {
    var errors = [];
    if (!isObj(o)) return { ok: false, errors: ['offer must be an object'] };
    ['id', 'category', 'serviceId', 'title', 'location', 'priceStatus'].forEach(function (f) { if (!isStr(o[f])) errors.push('missing ' + f); });
    if (!isNum(o.price) || o.price < 0) errors.push('price must be >= 0');
    if (o.extraFee !== null && o.extraFee !== undefined && (!isNum(o.extraFee) || o.extraFee < 0)) errors.push('extraFee must be null or >= 0');
    if (PRICE_STATUS.indexOf(o.priceStatus) < 0) errors.push('invalid priceStatus');
    if (!isNum(o.rating) || o.rating < 0 || o.rating > 5) errors.push('rating must be 0..5');
    if (!isNum(o.reviews) || o.reviews < 0) errors.push('reviews must be >= 0');
    if (!isNum(o.distanceKm) || o.distanceKm < 0) errors.push('distanceKm must be >= 0');
    if (typeof o.cancellable !== 'boolean' || typeof o.verified !== 'boolean') errors.push('cancellable/verified must be boolean');
    if (!isNum(o.responseMinutes) || o.responseMinutes < 0) errors.push('responseMinutes invalid');
    if (!isNum(o.completeness) || o.completeness < 0 || o.completeness > 100) errors.push('completeness must be 0..100');
    if (o.sample !== true) errors.push('sample offer must be marked sample:true');
    return { ok: errors.length === 0, errors: errors };
  }

  function validateParsedCondition(p) {
    var errors = [];
    if (p === null || p === undefined) return { ok: true, errors: [] };
    if (!isObj(p)) return { ok: false, errors: ['parsed must be an object'] };
    if (!Array.isArray(p.missing) || !p.missing.every(function (x) { return isStr(x); })) errors.push('missing must be string array');
    if (p.maxBudget !== null && p.maxBudget !== undefined && (!isNum(p.maxBudget) || p.maxBudget < 0 || p.maxBudget > 100000000)) errors.push('maxBudget out of range');
    if (p.date !== null && p.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(p.date))) errors.push('date must be YYYY-MM-DD');
    if (p.time !== null && p.time !== undefined && ['오전', '오후', '저녁'].indexOf(p.time) < 0) errors.push('invalid time');
    if (p.intent && ['search', 'compare'].indexOf(p.intent) < 0) errors.push('invalid intent');
    if (!isStr(p.raw || '')) errors.push('raw required');
    return { ok: errors.length === 0, errors: errors };
  }

  function validateFilters(f) {
    var out = { minPrice: '', maxPrice: '', minRating: '', maxDistance: '' };
    if (!isObj(f)) return { ok: true, value: out, errors: [] };
    var errors = [];
    var rules = { minPrice: [0, 100000000], maxPrice: [0, 100000000], minRating: [0, 5], maxDistance: [0, 1000] };
    Object.keys(rules).forEach(function (k) {
      var v = f[k];
      if (v === '' || v === null || v === undefined) return;
      var n = Number(v);
      if (!isFinite(n) || n < rules[k][0] || n > rules[k][1]) { errors.push(k + ' out of range'); return; }
      out[k] = String(n);
    });
    if (out.minPrice !== '' && out.maxPrice !== '' && Number(out.minPrice) > Number(out.maxPrice)) errors.push('minPrice > maxPrice');
    return { ok: errors.length === 0, value: out, errors: errors };
  }

  function sanitizeStoredState(meta, raw) {
    raw = isObj(raw) ? raw : {};
    var validOfferIds = (meta.sampleOffers || []).map(function (o) { return o.id; });
    var validSvcIds = [];
    (meta.categories || []).forEach(function (c) { (c.services || []).forEach(function (s) { validSvcIds.push(s.id); }); });
    var validIds = validOfferIds.concat(validSvcIds);
    function idList(v, max) { return Array.isArray(v) ? v.filter(function (x, i) { return typeof x === 'string' && validIds.indexOf(x) >= 0 && v.indexOf(x) === i; }).slice(0, max) : []; }
    function textList(v, max, len) { return Array.isArray(v) ? v.filter(function (x) { return typeof x === 'string' && x.trim(); }).map(function (x) { return x.slice(0, len); }).slice(0, max) : []; }
    var f = validateFilters(raw.filters);
    var parsed = raw.parsed && validateParsedCondition(raw.parsed).ok ? raw.parsed : null;
    var saved = Array.isArray(raw.savedConditions) ? raw.savedConditions.filter(function (p) { return p && validateParsedCondition(p).ok; }).slice(0, 6) : [];
    var lang = typeof raw.lang === 'string' && meta.locales[raw.lang] ? raw.lang : (meta.regional && meta.regional.defaultLang) || 'ko';
    var role = ['user', 'business', 'admin'].indexOf(raw.role) >= 0 ? raw.role : 'user';
    return { ok: true, value: { lang: lang, role: role, filters: f.value, filterErrors: f.errors, favorites: idList(raw.favorites, 50), compare: idList(raw.compare, 3), recent: textList(raw.recent, 8, 120), savedConditions: saved, parsed: parsed } };
  }

  var SCHEMA = {
    version: '1.0.0',
    statuses: STATUS,
    integrationStatuses: INTEGRATION,
    priceStatuses: PRICE_STATUS,
    legacyServiceIds: LEGACY_IDS,
    validateConfig: validateConfig,
    validateOffer: validateOffer,
    validateParsedCondition: validateParsedCondition,
    validateFilters: validateFilters,
    sanitizeStoredState: sanitizeStoredState,
  };
  global.KORUAL_SCHEMA = SCHEMA;
})(window);
