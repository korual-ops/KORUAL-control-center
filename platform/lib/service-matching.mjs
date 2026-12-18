/* 요청 문장 → service_categories 한 건 (진단 D13).
 *
 * 왜 필요한가: /api/quote는 오래 지역만 보고 업체를 골랐다(active·verified·region).
 * request.service는 응답 어디에도 쓰이지 않았으므로, 업체가 등록되는 순간
 * "입주청소" 요청에 이사 업체나 타월 B2B 업체가 비교 후보로 나올 수 있었다
 * (work/플랫폼_전구간_진단_20261215.md D13).
 *
 * 규칙은 여기 한 곳에 두고 순수 함수로 내보낸다 — 시험이 네트워크 없이 규칙만 고정한다.
 *
 * 매칭은 세 단계다.
 *   1) 정규화: NFKC → 소문자 → 공백·구두점 제거. '인터넷/TV'와 '에어컨 청소'가 각각
 *      '인터넷tv', '에어컨청소'가 되어 슬러그·이름과 같은 자리에서 비교된다.
 *   2) 별칭 표: 카테고리별 strong(그 서비스만 가리키는 말) / weak(문맥이 있어야 그
 *      서비스인 말 — '청소', '코팅'). 정확 일치가 부분 포함보다, strong이 weak보다 세고,
 *      가장 긴 별칭이 이긴다. 그래서 '에어컨청소'는 '청소'(입주청소)를 이기고
 *      '이사청소'는 '이사'(이사)를 이긴다.
 *   3) 오탐 차단: '청소기', '공기청정기', '자동차', '이사회'처럼 다른 사물을 가리키는
 *      말이 들어 있으면 그 안에 걸린 별칭은 버리고, weak 별칭은 통째로 버린다.
 *
 * 서비스가 매칭되지 않으면 호출자는 지역만 맞는 업체를 보여주지 말아야 한다 —
 * 그게 이 모듈의 목적이다.
 */

/** 카테고리 슬러그별 별칭. 이름·슬러그 자체는 자동으로 strong 별칭이 되므로 여기 없다. */
const SERVICE_ALIASES = Object.freeze({
  'move-in-cleaning': Object.freeze({
    strong: Object.freeze(['입주청소', '이사청소', '입주클리닝']),
    weak: Object.freeze(['청소', '집청소', '청소대행', '홈클리닝']),
  }),
  moving: Object.freeze({
    strong: Object.freeze(['이사', '포장이사', '원룸이사', '투룸이사', '사무실이사', '이사짐', '용달']),
    weak: Object.freeze(['이삿짐센터']),
  }),
  'water-purifier': Object.freeze({
    strong: Object.freeze(['정수기', '정수기렌탈', '정수기설치']),
    weak: Object.freeze(['렌탈']),
  }),
  'aircon-cleaning': Object.freeze({
    strong: Object.freeze(['에어컨청소', '에어콘청소', '에어컨', '에어콘']),
    weak: Object.freeze([]),
  }),
  'internet-tv': Object.freeze({
    strong: Object.freeze(['인터넷', '인터넷tv', '인터넷티비', 'iptv', 'tv', '티비', '케이블', '인터넷설치', '와이파이', 'wifi']),
    weak: Object.freeze([]),
  }),
  'grout-coating': Object.freeze({
    strong: Object.freeze(['줄눈', '줄눈코팅', '욕실코팅', '타일코팅']),
    weak: Object.freeze(['코팅']),
  }),
});

/** 이 말이 들어 있으면 요청은 다른 사물에 관한 것이다 — 그 안의 글자로 서비스를 고르지 않는다. */
const NON_SERVICE_COMPOUNDS = Object.freeze(['청소기', '공기청정기', '자동차', '이사회']);

/** 소문자·구두점·공백을 걷어낸 비교용 문자열. '줄눈/코팅'과 '줄눈 코팅'이 같은 값이 된다. */
export function normalizeServiceText(value) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** needle 안에서 오탐 차단어가 차지하는 구간들. */
function vetoSpans(needle) {
  const spans = [];
  for (const compound of NON_SERVICE_COMPOUNDS) {
    let from = 0;
    for (;;) {
      const index = needle.indexOf(compound, from);
      if (index < 0) break;
      spans.push([index, index + compound.length]);
      from = index + 1;
    }
  }
  return spans;
}

function overlaps(spans, start, length) {
  const end = start + length;
  return spans.some(([from, to]) => start < to && from < end);
}

/** 카테고리 하나의 비교 대상: 이름·슬러그(strong) + 별칭 표. */
function aliasesFor(category) {
  const out = [];
  const seen = new Set();
  const push = (value, strength) => {
    const alias = normalizeServiceText(value);
    if (!alias || seen.has(alias)) return;
    seen.add(alias);
    out.push({ alias, strength });
  };
  push(category.name, 'strong');
  push(category.slug, 'strong');
  const table = SERVICE_ALIASES[category.slug] || {};
  for (const alias of table.strong || []) push(alias, 'strong');
  for (const alias of table.weak || []) push(alias, 'weak');
  return out;
}

/** 카테고리 하나에서 가장 센 별칭 하나. 정확 일치 > 부분 포함, strong > weak, 긴 별칭 > 짧은 별칭. */
function bestAlias(needle, aliases, spans, lowerText) {
  const vetoed = spans.length > 0;
  let best = null;
  for (const { alias, strength } of aliases) {
    if (alias === needle) {
      const score = (strength === 'strong' ? 2000 : 900) + alias.length;
      if (!best || score > best.score) best = { alias, strength, score };
      continue;
    }
    // 다른 사물을 가리키는 말이 섞여 있으면 일반어(weak)는 믿지 않는다: '공기청정기 렌탈'.
    if (vetoed && strength === 'weak') continue;
    // 짧은 라틴 약어는 통째로 친 덩어리일 때만이 아니라 **단어 경계에 선 자리**에서도 인정한다:
    // 'TV 설치'·'TV교체'는 인터넷/TV 요청이고 'iptv' 안의 'tv' 같은 우연은 막는다.
    // (예전에는 3자 미만 라틴 별칭을 부분 일치에서 통째로 뺐더니 'TV 설치'가
    //  SERVICE_NOT_COVERED로 떨어졌다.)
    if (/^[a-z0-9]+$/.test(alias) && alias.length < 3) {
      if (alias.length < 2) continue;
      const atBoundary = new RegExp('(^|[^a-z0-9])' + alias + '([^a-z0-9]|$)');
      if (atBoundary.test(lowerText)) {
        const score = (strength === 'strong' ? 1000 : 400) + alias.length;
        if (!best || score > best.score) best = { alias, strength, score };
      }
      continue;
    }
    if (alias.length < 2) continue;
    for (let index = needle.indexOf(alias); index >= 0; index = needle.indexOf(alias, index + 1)) {
      // '청소기' 안의 '청소', '이사회' 안의 '이사'는 그 서비스가 아니다.
      if (overlaps(spans, index, alias.length)) continue;
      const score = (strength === 'strong' ? 1000 : 400) + alias.length;
      if (!best || score > best.score) best = { alias, strength, score };
      break;
    }
  }
  return best;
}

/**
 * 요청 텍스트가 가리키는 활성 카테고리.
 *
 * @param {string} text 요청의 service 또는 raw
 * @param {Array<{id:string,slug?:string,name?:string,active?:boolean}>} categories service_categories 행
 * @returns {{id:string,slug:string|null,name:string|null,matched:string,strength:'strong'|'weak',score:number}|null}
 *          null이면 이 텍스트는 어떤 카테고리도 가리키지 않는다(= 지원하지 않는 서비스로 다룬다).
 */
export function resolveServiceCategory(text, categories) {
  const needle = normalizeServiceText(text);
  if (!needle) return null;
  // 짧은 라틴 약어의 단어 경계 판정은 공백·구두점이 남아 있는 원문에 대고 한다.
  const lowerText = typeof text === 'string' ? text.normalize('NFKC').toLowerCase() : '';
  const rows = (Array.isArray(categories) ? categories : []).filter(
    (category) => category && typeof category === 'object' && category.id && category.active !== false
  );
  if (rows.length === 0) return null;

  const spans = vetoSpans(needle);
  const candidates = [];
  for (const category of rows) {
    const found = bestAlias(needle, aliasesFor(category), spans, lowerText);
    if (found) candidates.push({ category, ...found });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  // 두 카테고리가 같은 세기로 걸리면 어느 쪽인지 정할 근거가 없다 — 고르지 않는다.
  if (candidates.length > 1 && candidates[1].score === candidates[0].score) return null;

  const [winner] = candidates;
  return {
    id: winner.category.id,
    slug: winner.category.slug || null,
    name: winner.category.name || null,
    matched: winner.alias,
    strength: winner.strength,
    score: winner.score,
  };
}

/** 이 업체가 그 카테고리를 맡는가. service_category_ids가 비어 있으면 어떤 서비스도 맡지 않는다. */
export function providerOffersCategory(provider, categoryId) {
  if (!provider || typeof categoryId !== 'string' || !categoryId) return false;
  const ids = Array.isArray(provider.service_category_ids) ? provider.service_category_ids : [];
  return ids.some((id) => typeof id === 'string' && id.toLowerCase() === categoryId.toLowerCase());
}

/** PostgREST 배열 포함 필터 값: service_category_ids=cs.{<uuid>}. */
export function serviceCategoryFilter(categoryId) {
  return `cs.{${categoryId}}`;
}

/** 지원 서비스 안내에 쓸 이름 목록. */
export function supportedServiceNames(categories, limit = 8) {
  return (Array.isArray(categories) ? categories : [])
    .filter((category) => category && category.active !== false && typeof category.name === 'string' && category.name)
    .map((category) => category.name)
    .slice(0, limit);
}
