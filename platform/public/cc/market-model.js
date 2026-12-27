/* /cc 외부 자료·환율·공개 피드 상태 — 순수 변환 (DOM·네트워크·저장소 없음)
 *
 * `GET /api/operator/market-snapshots`가 돌려준 최근 7일 스냅샷(CNY→KRW 환율·출처,
 * X 공개 검색 중복 제거 건수·검색어별 건수, 공개 카탈로그 피드 상태, 수집 시각)을
 * 04 채널·마케팅의 「외부 자료 · 환율 · 피드 상태」 블록이 그대로 그릴 수 있는 값으로
 * 바꾼다.
 *
 * 원칙:
 * - 응답이 없거나 ok !== true면 '불러오지 못했습니다'로 구분한다.
 * - 스냅샷이 없으면(테이블 미적용·동기화 전) 0을 채우지 않고 빈 상태 문구와
 *   이유 코드 메모를 낸다.
 * - 없는 값(null)은 null 그대로 두고 화면이 '—'로 그린다. 환율 0 이하·음수 건수처럼
 *   있을 수 없는 값도 null로 바꾼다.
 * - 모르는 환율 출처 문자열은 화면에 그대로 내보내지 않고 안전한 안내
 *   ('출처 확인 필요')로 대신한다.
 * - 검색어별 건수는 많은 순(같으면 이름순)으로 정렬하고 최대 20개만 싣는다.
 */

export const MARKET_UNAVAILABLE_MESSAGE = '외부 자료·환율·피드 상태를 불러오지 못했습니다.';
export const MARKET_EMPTY_MESSAGE = '아직 동기화된 외부 자료 스냅샷이 없습니다.';
export const MARKET_FX_SOURCE_UNKNOWN = '출처 확인 필요';
export const MARKET_QUERIES_EMPTY = '검색어별 집계 없음';
export const MARKET_ROWS_LIMIT = 7;

/** 알려진 환율 출처 → 화면 라벨. 모르는 값은 MARKET_FX_SOURCE_UNKNOWN. */
export const MARKET_FX_SOURCE_LABELS = Object.freeze({
  'open.er-api.com': 'open.er-api.com (무료 환율 API)',
  'api.frankfurter.app': 'api.frankfurter.app (ECB 기준)'
});

function text(value, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (!max || s.length <= max) return s;
  return s.slice(0, max);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isoOrEmpty(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw || raw.length > 40) return '';
  const time = Date.parse(raw);
  if (!Number.isFinite(time)) return '';
  return new Date(time).toISOString();
}

function countOrNull(value) {
  if (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0 && value <= 1000000) return value;
  return null;
}

function rateOrNull(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value >= 100000) return null;
  return value;
}

function formatRate(rate) {
  return rate.toFixed(2) + '원';
}

/** `{검색어: 건수}`(또는 배열)를 많은 순 목록으로. 잘못된 값은 버리고 20개에서 멈춘다. */
function queryList(queries) {
  const pairs = [];
  if (isPlainObject(queries)) {
    for (const key of Object.keys(queries)) {
      const query = text(key, 60);
      const count = countOrNull(queries[key]);
      if (query && count !== null) pairs.push({ query: query, count: count });
    }
  } else if (Array.isArray(queries)) {
    for (const row of queries) {
      if (!isPlainObject(row)) continue;
      const query = text(row.query, 60);
      const count = countOrNull(row.count);
      if (query && count !== null) pairs.push({ query: query, count: count });
    }
  }
  pairs.sort(function (a, b) {
    if (b.count !== a.count) return b.count - a.count;
    return a.query < b.query ? -1 : (a.query > b.query ? 1 : 0);
  });
  return pairs.slice(0, 20);
}

/** 실패·빈 상태의 이유 코드를 사람이 읽는 메모로 바꾼다. 모르는 코드는 빈 문자열. */
export function marketReasonNote(reason) {
  switch (text(reason, 60)) {
    case 'MARKET_SNAPSHOTS_TABLE_MISSING':
      return 'Supabase market_snapshots 테이블이 아직 없습니다 — 마이그레이션 SQL 적용·동기화 후 표시됩니다.';
    case 'MARKET_SNAPSHOTS_NOT_CONFIGURED':
      return 'Supabase 환경변수가 없어 외부 자료 스냅샷을 읽지 못했습니다.';
    case 'MARKET_SNAPSHOTS_TIMEOUT':
      return 'Supabase 응답이 늦어 외부 자료 스냅샷을 읽지 못했습니다.';
    case 'MARKET_SNAPSHOTS_UNAVAILABLE':
      return 'Supabase에 연결하지 못해 외부 자료 스냅샷을 읽지 못했습니다.';
    case 'MARKET_SNAPSHOTS_INVALID':
      return '외부 자료 스냅샷 응답을 해석하지 못했습니다.';
    case 'MARKET_SNAPSHOTS_EMPTY':
      return '아직 동기화된 외부 자료 스냅샷이 없습니다.';
    default:
      return '';
  }
}

function snapshotView(raw) {
  if (!isPlainObject(raw)) return null;
  const date = text(raw.date, 64);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const dayTime = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(dayTime) || new Date(dayTime).toISOString().slice(0, 10) !== date) return null;
  const fxIn = isPlainObject(raw.fx) ? raw.fx : {};
  const xIn = isPlainObject(raw.x) ? raw.x : {};
  const feedIn = isPlainObject(raw.feed) ? raw.feed : {};

  const fxRate = rateOrNull(fxIn.cny_krw);
  const sourceRaw = text(fxIn.source, 80).toLowerCase();
  const knownSource = Object.prototype.hasOwnProperty.call(MARKET_FX_SOURCE_LABELS, sourceRaw) ? sourceRaw : '';
  const fxSourceLabel = knownSource
    ? MARKET_FX_SOURCE_LABELS[knownSource]
    : (sourceRaw ? MARKET_FX_SOURCE_UNKNOWN : '');

  return {
    date: date,
    collectedAt: isoOrEmpty(raw.collected_at),
    fxRate: fxRate,
    fxLabel: fxRate === null ? '' : formatRate(fxRate),
    fxSource: knownSource,
    fxSourceLabel: fxSourceLabel,
    xUniquePosts: countOrNull(xIn.unique_posts),
    xQueries: queryList(xIn.queries),
    feedCheckedAt: isoOrEmpty(feedIn.checked_at),
    feedSyncedAt: isoOrEmpty(feedIn.synced_at),
    feedItemsCount: countOrNull(feedIn.items_count),
    feedSoldOutCount: countOrNull(feedIn.sold_out_count)
  };
}

function emptyView(available, message, note) {
  return {
    available: available,
    hasData: false,
    message: message,
    note: note,
    checkedAt: '',
    latest: null,
    trend: [],
    stats: null
  };
}

/**
 * @param {object|null|undefined} body `GET /api/operator/market-snapshots` 응답
 * @returns {{available:boolean, hasData:boolean, message:string, note:string,
 *            checkedAt:string,
 *            latest:{date:string, collectedAt:string, fxRate:number|null, fxLabel:string,
 *                    fxSource:string, fxSourceLabel:string, xUniquePosts:number|null,
 *                    xQueries:Array<{query:string, count:number}>, xQueriesNote:string,
 *                    feedCheckedAt:string, feedSyncedAt:string,
 *                    feedItemsCount:number|null, feedSoldOutCount:number|null}|null,
 *            trend:Array<object>,
 *            stats:{days:number, firstDate:string, lastDate:string}|null}}
 */
export function marketSnapshotsView(body) {
  const unusable = !isPlainObject(body) || body.ok !== true || !Array.isArray(body.items);
  if (unusable) {
    const reason = isPlainObject(body) ? body.reason : '';
    return emptyView(false, MARKET_UNAVAILABLE_MESSAGE, marketReasonNote(reason));
  }

  const items = [];
  for (const raw of body.items) {
    const view = snapshotView(raw);
    if (view) items.push(view);
    if (items.length >= MARKET_ROWS_LIMIT) break;
  }

  const latest = items.length ? items[0] : null;
  if (!latest) {
    const note = marketReasonNote(body.reason) || MARKET_EMPTY_MESSAGE;
    const empty = emptyView(true, MARKET_EMPTY_MESSAGE, note);
    empty.checkedAt = isoOrEmpty(body.checked_at);
    return empty;
  }

  latest.xQueriesNote = latest.xQueries.length ? '' : MARKET_QUERIES_EMPTY;
  return {
    available: true,
    hasData: true,
    message: '',
    note: '',
    checkedAt: isoOrEmpty(body.checked_at),
    latest: latest,
    trend: items,
    stats: {
      days: items.length,
      firstDate: items[items.length - 1].date,
      lastDate: latest.date
    }
  };
}
