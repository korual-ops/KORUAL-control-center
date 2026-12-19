/* KORUAL Superapp — pure search, scoring and filtering module (superapp-core.js)
 * No DOM, storage or network. Pure functions are unit-tested independently.
 */
(function (global) {
  'use strict';

  function nextWeekday(target) {
    var now = new Date(); var day = now.getDay(); var diff = (target - day + 7) % 7; if (diff === 0) diff = 7;
    var d = new Date(now.getTime()); d.setDate(now.getDate() + diff);
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }

  function parseQuery(text, meta, lang) {
    meta = meta || {};
    lang = lang || 'ko';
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
      if (cand.getMonth() === mm - 1 && cand.getDate() === dd) {
        if (cand.getTime() < new Date(yy, nowD.getMonth(), nowD.getDate()).getTime()) cand = new Date(yy + 1, mm - 1, dd);
        out.date = cand.getFullYear() + '-' + ('0' + (cand.getMonth() + 1)).slice(-2) + '-' + ('0' + cand.getDate()).slice(-2);
      }
    }
    if (/오전|아침|am\b/i.test(q)) out.time = '오전';
    else if (/오후|낮|pm\b/i.test(q)) out.time = '오후';
    else if (/저녁|night/i.test(q)) out.time = '저녁';
    var m = q.match(/(\d[\d,]*)\s*만\s*원/); if (m) out.maxBudget = Number(m[1].replace(/,/g, '')) * 10000;
    if (!out.maxBudget && (m = q.match(/(\d[\d,]*)\s*원/))) out.maxBudget = Number(m[1].replace(/,/g, ''));
    var locs = ['영종도', '인천', '서울', '부산', '제주', '송도', '해운대', '운서동', '중산동', '영종동'];
    for (var i = 0; i < locs.length; i += 1) {
      if (q.indexOf(locs[i]) >= 0) { out.location = ['운서동', '중산동', '영종동', '영종도'].indexOf(locs[i]) >= 0 ? '인천 영종도' : locs[i]; break; }
    }
    if (!out.location) {
      var lm = q.match(/([가-힣A-Za-z]{2,8}(?:시|도|구|동))\s*(?:에서|근처|주변)?/);
      if (lm && !/서비스|가능한|토요일|일요일/.test(lm[1])) out.location = lm[1];
    }
    function nameOf(obj) { return obj && (obj[lang] || obj.ko || obj.en || '') || ''; }
    var matchedService = null, bestScore = 0;
    (meta.categories || []).forEach(function (c) {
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
      (meta.categories || []).forEach(function (cat) {
        var score = 0;
        if (q.indexOf(nameOf(cat.name)) >= 0) score += 50;
        (cat.keywords || []).forEach(function (k) { if (k && q.indexOf(k) >= 0) score += k.length; });
        if (score > bestKw) { bestKw = score; matchedService = { cat: cat, svc: null }; }
      });
    }
    if (matchedService) { out.category = matchedService.cat.id; out.serviceId = matchedService.svc ? matchedService.svc.id : null; }
    if (/비교|견적|찾아|추천|알려|가능한/.test(q)) out.intent = 'compare';
    if (!out.category) out.missing.push('category');
    if (!out.location) out.missing.push('location');
    if (!out.date) out.missing.push('date');
    return out;
  }

  function totalOf(o) {
    if (!o) return null;
    return (o.extraFee === null || o.extraFee === undefined) ? null : Number(o.price || 0) + Number(o.extraFee || 0);
  }

  function scoreOffer(o, parsed, meta, catalog) {
    meta = meta || {};
    var all = catalog || meta.sampleOffers || [];
    var totals = all.map(totalOf).filter(function (v) { return typeof v === 'number'; });
    var minT = totals.length ? Math.min.apply(null, totals) : 0, maxT = totals.length ? Math.max.apply(null, totals) : 0;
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
    (meta.recommendationWeights || []).forEach(function (w) { var v = normalized[w.id] || 0; totalScore += v * w.weight; if (v >= 0.75) reasons.push(w.label); });
    return { score: Math.round(totalScore), reasons: reasons.slice(0, 3), normalized: normalized };
  }

  function filterOffers(offers, opts) {
    opts = opts || {};
    var meta = opts.meta || {};
    var parsed = opts.parsed || null;
    var f = opts.filters || {};
    var domain = opts.domain || 'all';
    var sort = opts.sort || 'recommended';
    var schema = opts.schema || null;
    var list = (offers || []).filter(function (o) {
      if (schema && !schema.validateOffer(o).ok) return false;
      if (domain !== 'all' && o.category !== domain) return false;
      if (parsed && parsed.category && o.category !== parsed.category) return false;
      if (parsed && parsed.serviceId && o.serviceId && parsed.serviceId !== o.serviceId && o.serviceId !== 'hotelgoods') return false;
      if (f.minPrice !== '' && f.minPrice !== undefined && Number(o.price) < Number(f.minPrice)) return false;
      if (f.maxPrice !== '' && f.maxPrice !== undefined && Number(o.price) > Number(f.maxPrice)) return false;
      if (f.minRating !== '' && f.minRating !== undefined && Number(o.rating) < Number(f.minRating)) return false;
      if (f.maxDistance !== '' && f.maxDistance !== undefined && Number(o.distanceKm) > Number(f.maxDistance)) return false;
      return true;
    }).map(function (o) { return Object.assign({}, o, { _score: scoreOffer(o, parsed, meta, offers) }); });
    return list.sort(function (a, b) {
      if (sort === 'price') return (totalOf(a) === null ? Infinity : totalOf(a)) - (totalOf(b) === null ? Infinity : totalOf(b));
      if (sort === 'rating') return b.rating - a.rating;
      if (sort === 'distance') return a.distanceKm - b.distanceKm;
      if (sort === 'schedule') return String(a.schedule).localeCompare(String(b.schedule));
      return b._score.score - a._score.score;
    });
  }

  global.KORUAL_SUPERAPP_CORE = { version: '1.0.0', nextWeekday: nextWeekday, parseQuery: parseQuery, totalOf: totalOf, scoreOffer: scoreOffer, filterOffers: filterOffers };
})(window);
