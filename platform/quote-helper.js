/* AI 견적 도우미 — 대화에서 읽은 B2B 견적 의도·수량·용도를 상품 페이지의
 * 기존 B2B 견적 폼(/product#quoteForm)으로 잇는다.
 *
 *  - /ai(ai.js)는 이 파일로 대화 아래에 "B2B 견적 폼 열기" 링크를 띄울지 판단하고,
 *  - /product(storefront.js)는 링크의 query(quantity, memo)를 견적 폼에 미리 채운다.
 * 두 화면이 같은 규칙을 쓰도록 한 파일에 둔다. 서버 호출도, 저장도 없다.
 *
 * 만드는 URL에는 아래 허용 목록(MEMO_TERMS)의 낱말, 단가표 수량과 정확히 같은 수량,
 * 그리고 대화에서 읽은 숫자로만 만든 "요청 수량 N장" 문구만 들어간다.
 * 이메일·전화번호·이름처럼 대화에 섞일 수 있는 내용은 URL로 옮기지 않으며,
 * 받는 쪽(parseQuotePrefill)도 같은 허용 목록으로 다시 검증한다.
 *
 * 정직한 수량 규칙:
 *  - 단가표에 정확히 있는 수량(10·30·50·100장) → 그 수량을 선택하고 단가표 금액만 보여 준다.
 *  - 단가표 밖 수량(75장, 120장, 1000장 …) → 가까운 수량으로 바꾸지 않는다. 수량을
 *    선택하지 않고 금액도 보여 주지 않으며, "요청 수량 N장"만 메모에 적어 보낸다.
 *  - 가장 작은 단가표 수량(10장) 미만 → 수량 선택도 금액도 없이 견적 폼만 연다.
 */
(function (root, factory) {
  var api = factory();
  if (root) root.KorualQuoteHelper = Object.freeze(api);
})(typeof globalThis !== 'undefined' ? globalThis : null, function () {
  'use strict';

  /* platform/lib/catalog.mjs의 B2B_TIERS 수량과 같아야 한다(테스트가 대조한다).
   * product.html #quoteQuantity의 선택지도 카탈로그의 이 수량들로 채워진다. */
  var QUOTE_QUANTITIES = Object.freeze([10, 30, 50, 100]);
  var MIN_TIER_QUANTITY = Math.min.apply(null, QUOTE_QUANTITIES);
  var MAX_REQUEST_QUANTITY = 1000000;

  /* 요청 메모로 미리 채워도 되는 낱말 — 대화에 이 낱말이 있을 때만 쓴다.
   * 대화에 나온 순서대로 최대 3개까지 고르고, 대화에 "납품"이 있으면 뒤에 붙인다. */
  var MEMO_TERMS = Object.freeze(['호텔', '숙소', '모텔', '펜션', '게스트하우스', '리조트', '호스텔', '로비', '객실', '흰색', '무자수']);
  var MEMO_SUFFIX = '납품';
  var MEMO_MAX_TERMS = 3;
  var MEMO_MAX_LENGTH = 300;
  /* 단가표 밖 요청 수량을 메모에 옮길 때 쓰는 유일한 문구. 숫자는 대화에서 읽은
   * 값(정수)만 쓰고, 대화의 다른 글자는 절대 붙이지 않는다. */
  var REQUEST_QTY_LABEL = '요청 수량';
  var REQUEST_QTY_TAIL = /(?:^|\s)요청 수량 ([1-9]\d{0,6})장$/;

  var QUOTE_INTENT = /견적|납품|도매|대량|벌크|b2b|wholesale|bulk|quote/i;
  var STAY_CONTEXT = /호텔|숙소|모텔|펜션|게스트하우스|리조트|호스텔|객실/;

  /* "100장", "500 장", "1,000장", "1000pcs", "30 PCS" 같은 숫자+단위.
   * 단위 뒤에 영문이 더 붙으면(pieces 등) 수량으로 보지 않는다. */
  var DIGIT_QTY = /(\d[\d,]*)\s*(장|개|매|pcs|pc|ea)(?![a-z])/gi;
  var KOREAN_UNITS = {
    '십': 10, '이십': 20, '삼십': 30, '사십': 40, '오십': 50, '육십': 60, '칠십': 70, '팔십': 80, '구십': 90,
    '백': 100, '이백': 200, '삼백': 300, '사백': 400, '오백': 500, '육백': 600, '칠백': 700, '팔백': 800, '구백': 900,
    '천': 1000, '이천': 2000
  };
  var KOREAN_UNIT_WORDS = Object.keys(KOREAN_UNITS).sort(function (a, b) { return b.length - a.length; });
  /* "천장", "백 장", "오백장" 같은 한글 수사+단위. */
  var KOREAN_QTY = new RegExp('(' + KOREAN_UNIT_WORDS.join('|') + ')\\s*(장|개|매)', 'g');

  /** 대화 한 줄에서 수량을 읽는다. 여러 개면 마지막에 말한 수량("30장 말고 100장")을 쓴다.
   * @returns {{number:number, raw:string}|null} raw는 "100장", "1,000장", "1000pcs"처럼
   *   숫자와 단위만 남긴 표시용 문자열이다(대화의 다른 글자는 옮기지 않는다). */
  function parseQuantity(text) {
    var source = typeof text === 'string' ? text : '';
    if (!source) return null;
    var best = null;
    var match;
    DIGIT_QTY.lastIndex = 0;
    while ((match = DIGIT_QTY.exec(source)) !== null) {
      var digits = match[1].replace(/,/g, '');
      if (!/^\d+$/.test(digits)) continue;
      var number = Number(digits);
      if (!(number >= 1 && number <= MAX_REQUEST_QUANTITY)) continue;
      best = { number: number, raw: match[1] + match[2].toLowerCase(), index: match.index };
    }
    KOREAN_QTY.lastIndex = 0;
    while ((match = KOREAN_QTY.exec(source)) !== null) {
      if (!best || match.index >= best.index) {
        best = { number: KOREAN_UNITS[match[1]], raw: match[1] + match[2], index: match.index };
      }
    }
    return best ? { number: best.number, raw: best.raw } : null;
  }

  /** 요청 수량이 단가표의 선택지와 정확히 같으면 그 수량을, 아니면 null을 돌려준다.
   *  예전처럼 요청보다 작은 수량으로 바꾸지 않는다(75 → 50 같은 반올림 없음). */
  function tierQuantity(requested) {
    var number = Number(requested);
    if (!Number.isSafeInteger(number) || number < 1) return null;
    return QUOTE_QUANTITIES.indexOf(number) !== -1 ? number : null;
  }

  /** 단가표에는 없지만 가장 작은 단가표 수량 이상인 요청인가(75, 120, 1000장 …).
   *  이런 수량은 수량 선택도 금액도 없이 "요청 수량 N장" 메모로만 견적 폼에 옮긴다. */
  function isOffTierRequest(requested) {
    var number = Number(requested);
    if (!Number.isSafeInteger(number)) return false;
    if (number < MIN_TIER_QUANTITY || number > MAX_REQUEST_QUANTITY) return false;
    return QUOTE_QUANTITIES.indexOf(number) === -1;
  }

  /** B2B 견적을 찾는 대화인가. 견적·납품·도매·대량·B2B 같은 말이 있거나,
   *  호텔·숙소 같은 숙박 맥락에 수량이 함께 있을 때만 참이다. */
  function hasQuoteIntent(text) {
    var source = typeof text === 'string' ? text : '';
    if (!source) return false;
    if (QUOTE_INTENT.test(source)) return true;
    return STAY_CONTEXT.test(source) && parseQuantity(source) !== null;
  }

  /** 대화에 실제로 있는 허용 낱말만으로 짧은 요청 메모를 만든다(없으면 null). */
  function memoHint(text) {
    var source = typeof text === 'string' ? text : '';
    if (!source) return null;
    var found = [];
    for (var i = 0; i < MEMO_TERMS.length; i++) {
      var at = source.indexOf(MEMO_TERMS[i]);
      if (at !== -1) found.push({ term: MEMO_TERMS[i], at: at });
    }
    found.sort(function (a, b) { return a.at - b.at; });
    var terms = found.slice(0, MEMO_MAX_TERMS).map(function (item) { return item.term; });
    if (!terms.length) return null;
    var phrase = terms.join('·');
    if (source.indexOf(MEMO_SUFFIX) !== -1) phrase += ' ' + MEMO_SUFFIX;
    return phrase;
  }

  /** 허용 낱말만으로 된 메모 부분(예: "호텔·숙소 납품")을 검증해 표준 문구로 만든다.
   *  허용 낱말이 아닌 것이 하나라도 섞여 있으면 통째로 버린다(null). */
  function sanitizeTermPhrase(raw) {
    if (typeof raw !== 'string') return null;
    var tokens = raw.trim().split(/[·\s]+/).filter(Boolean);
    if (!tokens.length || tokens.length > MEMO_MAX_TERMS + 1) return null;
    var terms = [];
    var suffix = false;
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      if (token === MEMO_SUFFIX) { suffix = true; continue; }
      if (MEMO_TERMS.indexOf(token) === -1) return null;
      if (terms.indexOf(token) === -1) terms.push(token);
    }
    if (!terms.length || terms.length > MEMO_MAX_TERMS) return null;
    var phrase = terms.join('·');
    if (suffix) phrase += ' ' + MEMO_SUFFIX;
    return phrase;
  }

  /** URL·폼으로 들어온 메모를 허용 목록으로 다시 검증해 표준 문구로 만든다.
   *  메모는 "허용 낱말 문구" 또는 그 뒤에 붙는 "요청 수량 N장"(단가표 밖 수량)뿐이다.
   *  허용 밖 낱말·개인정보·임의 문장이 섞여 있으면 통째로 버린다(null). */
  function sanitizeMemo(raw) {
    if (typeof raw !== 'string') return null;
    var text = raw.trim();
    if (!text || text.length > 80) return null;
    var quantityPhrase = null;
    var match = text.match(REQUEST_QTY_TAIL);
    if (match) {
      var number = Number(match[1]);
      // 단가표 밖 수량만 "요청 수량 N장" 문구로 옮긴다(단가표 수량·10장 미만은 거절).
      if (!isOffTierRequest(number)) return null;
      quantityPhrase = REQUEST_QTY_LABEL + ' ' + number + '장';
      text = text.slice(0, match.index).trim();
      if (!text) return quantityPhrase;
    }
    var terms = sanitizeTermPhrase(text);
    if (!terms) return null;
    return quantityPhrase ? terms + ' ' + quantityPhrase : terms;
  }

  /** 단가표 밖 요청 수량을 견적 폼 메모에 적을 표준 문구로 만든다.
   *  예: 요청 수량 75장 → "요청 수량 75장", 메모 낱말이 있으면 "호텔 요청 수량 75장".
   *  숫자는 정수만 쓰고 대화의 다른 글자는 붙이지 않는다. 단가표 수량이면 null. */
  function requestMemo(requested, hint) {
    if (!isOffTierRequest(requested)) return null;
    var phrase = REQUEST_QTY_LABEL + ' ' + Number(requested) + '장';
    var terms = typeof hint === 'string' ? sanitizeTermPhrase(hint) : null;
    return terms ? terms + ' ' + phrase : phrase;
  }

  /** 견적 폼으로 가는 상대 경로. 수량은 단가표 값과 정확히 같을 때만 quantity로 싣고,
   *  단가표 밖 수량(10장 이상)은 수량을 선택하지 않는 대신 "요청 수량 N장"을 메모로 싣는다.
   *  메모는 검증을 통과할 때만 싣는다. */
  function buildQuoteUrl(options) {
    var input = options || {};
    var parts = [];
    var requested = Number(input.quantity);
    var memo = null;
    if (tierQuantity(requested) !== null) {
      parts.push('quantity=' + requested);
      memo = sanitizeMemo(input.memo);
    } else if (isOffTierRequest(requested)) {
      memo = requestMemo(requested, input.memo);
    } else {
      memo = sanitizeMemo(input.memo);
    }
    if (memo) parts.push('memo=' + encodeURIComponent(memo));
    return '/product' + (parts.length ? '?' + parts.join('&') : '') + '#quoteForm';
  }

  /** 상품 페이지가 location.search에서 읽은 값을 검증한다.
   *  수량은 단가표 선택지와 정확히 같을 때만, 메모는 허용 문구(요청 수량 문구 포함)일 때만 남는다. */
  function parseQuotePrefill(search) {
    var text = typeof search === 'string' ? search : '';
    var hash = text.indexOf('#');
    if (hash !== -1) text = text.slice(0, hash);
    if (text.charAt(0) === '?') text = text.slice(1);
    var params = new URLSearchParams(text);
    var quantity = null;
    var rawQuantity = params.get('quantity');
    if (rawQuantity !== null && /^\d{1,4}$/.test(rawQuantity)) {
      var number = Number(rawQuantity);
      if (QUOTE_QUANTITIES.indexOf(number) !== -1) quantity = number;
    }
    return { quantity: quantity, memo: sanitizeMemo(params.get('memo')) };
  }

  /* ---- 2단계: 견적 도우미 링크에 예상 단가 표시 --------------------------
   * 금액은 페이지가 /api/catalog에서 한 번 불러온 공개 B2B 단가표(b2b.tiers)에서만
   * 읽는다. 이 파일에는 단가 숫자가 없고, 단가표에 정확히 있는 수량일 때만 금액을
   * 붙인다. 단가표 밖 수량은 금액 대신 "별도 견적"이라고만 적는다. */

  var QUOTE_CTA_BASE = 'B2B 견적 폼 열기';
  /* 표준 숫자 서식(Intl)으로 천 단위 쉼표를 넣는다 — 800000 → "800,000". */
  var WON_FORMAT = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });

  /** 원 단위 금액에 천 단위 쉼표를 넣는다(800000 → "800,000"). 양의 정수가 아니면 null. */
  function formatWon(amount) {
    var number = Number(amount);
    if (!Number.isSafeInteger(number) || number < 1) return null;
    return WON_FORMAT.format(number);
  }

  /** /api/catalog 공개 응답에서 B2B 단가표만 [{quantity, amount}]로 추린다.
   *  배열이 아니거나 모양이 맞지 않으면 null(단가 없음으로 취급).
   *  금액·수량은 양의 정수만 남기고, 원가·마진 같은 내부 필드는 아예 읽지 않는다. */
  function extractQuoteTiers(catalog) {
    if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) return null;
    var tiers = catalog.b2b && Array.isArray(catalog.b2b.tiers) ? catalog.b2b.tiers : null;
    if (!tiers) return null;
    var out = [];
    for (var i = 0; i < tiers.length; i++) {
      var tier = tiers[i];
      if (!tier || typeof tier !== 'object') continue;
      var quantity = Number(tier.quantity);
      var amount = Number(tier.amount);
      if (!Number.isSafeInteger(quantity) || quantity < 1) continue;
      if (!Number.isSafeInteger(amount) || amount < 1) continue;
      out.push({ quantity: quantity, amount: amount });
    }
    return out;
  }

  /** 견적 도우미 링크 문구를 만든다.
   *  @param {{quantity:number|null, requested:number|null}} opportunity detectQuoteOpportunity 결과
   *    (requested가 없으면 quantity를 요청 수량으로 본다)
   *  @param {Array<{quantity:number, amount:number}>|null} tiers 공개 단가표(없으면 null)
   *  @returns {string}
   *    - 단가표에 정확히 있는 수량: "B2B 견적 폼 열기 — 100장 · 800,000원 (VAT 별도)"
   *      (단가표를 못 불러왔으면 금액 없이 "B2B 견적 폼 열기 — 100장 선택됨")
   *    - 단가표 밖 수량(10장 이상): "B2B 견적 폼 열기 — 75장 · 별도 견적" (금액 없음)
   *    - 10장 미만 또는 수량 없음: "B2B 견적 폼 열기" */
  function formatQuoteCtaLabel(opportunity, tiers) {
    var offer = opportunity && typeof opportunity === 'object' ? opportunity : null;
    var requested = offer ? Number(offer.requested) : NaN;
    if (!Number.isSafeInteger(requested) || requested < 1) requested = offer ? Number(offer.quantity) : NaN;
    if (!Number.isSafeInteger(requested) || requested < 1 || requested > MAX_REQUEST_QUANTITY) return QUOTE_CTA_BASE;
    if (isOffTierRequest(requested)) return QUOTE_CTA_BASE + ' — ' + requested + '장 · 별도 견적';
    var tier = tierQuantity(requested);
    if (tier === null) return QUOTE_CTA_BASE;
    var list = Array.isArray(tiers) ? tiers : [];
    for (var i = 0; i < list.length; i++) {
      var row = list[i];
      if (!row || typeof row !== 'object') continue;
      if (Number(row.quantity) !== tier) continue;
      var won = formatWon(row.amount);
      if (won !== null) return QUOTE_CTA_BASE + ' — ' + tier + '장 · ' + won + '원 (VAT 별도)';
    }
    return QUOTE_CTA_BASE + ' — ' + tier + '장 선택됨';
  }

  /** 대화의 사용자 메시지들에서 견적 도우미 제안을 만든다.
   *  B2B 견적 의도가 없으면 null.
   *  @param {string[]} userMessages 사용자가 보낸 메시지 내용(시간순)
   *  @returns {{quantity:number|null, requested:number|null, quantity_raw:string|null, memo_hint:string|null, url:string}|null}
   *    quantity는 견적 폼에서 선택할 단가표 수량(정확히 같은 수량일 때만, 아니면 null),
   *    requested는 대화에서 읽은 요청 수량 원값(단가표 밖이어도 그대로 둔다). */
  function detectQuoteOpportunity(userMessages) {
    var texts = [];
    if (Array.isArray(userMessages)) {
      for (var i = 0; i < userMessages.length; i++) {
        if (typeof userMessages[i] === 'string' && userMessages[i].trim()) texts.push(userMessages[i]);
      }
    }
    if (!texts.length) return null;
    var joined = texts.join('\n');
    if (!hasQuoteIntent(joined)) return null;
    var requested = null;
    var raw = null;
    for (var j = texts.length - 1; j >= 0; j--) {
      var found = parseQuantity(texts[j]);
      if (found) { requested = found.number; raw = found.raw; break; }
    }
    var memo = memoHint(joined);
    return {
      quantity: tierQuantity(requested),
      requested: requested,
      quantity_raw: raw,
      memo_hint: memo,
      url: buildQuoteUrl({ quantity: requested, memo: memo })
    };
  }

  return {
    QUOTE_QUANTITIES: QUOTE_QUANTITIES,
    MEMO_TERMS: MEMO_TERMS,
    MEMO_MAX_LENGTH: MEMO_MAX_LENGTH,
    parseQuantity: parseQuantity,
    tierQuantity: tierQuantity,
    isOffTierRequest: isOffTierRequest,
    hasQuoteIntent: hasQuoteIntent,
    memoHint: memoHint,
    sanitizeMemo: sanitizeMemo,
    requestMemo: requestMemo,
    buildQuoteUrl: buildQuoteUrl,
    parseQuotePrefill: parseQuotePrefill,
    detectQuoteOpportunity: detectQuoteOpportunity,
    formatWon: formatWon,
    extractQuoteTiers: extractQuoteTiers,
    formatQuoteCtaLabel: formatQuoteCtaLabel
  };
});
