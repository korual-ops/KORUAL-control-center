/** GET /api/catalog/feed — 공개 상품 피드(읽기 전용, JSON).
 *
 * `/api/catalog`과 같은 가격 소스(`platform/lib/catalog.mjs`)와 같은 재고 오버레이
 * (`catalog_inventory`, 800ms 타임아웃 fail-safe)를 쓰는 표준 JSON 피드다.
 * 원가·수수료·마진·내부 플래그는 싣지 않는다 — `platform/lib/catalog-feed.mjs`가
 * 허용된 공개 필드만 조립한다.
 *
 * 라우트: Vercel은 `platform/api/catalog/feed.js`를 `/api/catalog/feed`로 잇는다
 * (`/api/catalog`은 `platform/api/catalog.js`). vercel.json에 이 경로를 가로채는
 * rewrite는 없다. Express(`server.js`)에도 같은 경로가 마운트되어 있다.
 *
 * 쿼리: `?format=json`(기본값). 모르는 형식은 400 `UNSUPPORTED_FORMAT`.
 * 캐시: `/api/catalog`과 같은 `public, max-age=60, s-maxage=300`.
 */

import { loadCatalogFeed, FEED_SUPPORTED_FORMATS } from '../../lib/catalog-feed.mjs';

function queryValue(query, name) {
  if (!query || typeof query !== 'object') return undefined;
  if (!Object.prototype.hasOwnProperty.call(query, name)) return undefined;
  const value = query[name];
  return Array.isArray(value) ? value[0] : value;
}

function urlValue(url, name) {
  if (typeof url !== 'string') return undefined;
  const mark = url.indexOf('?');
  if (mark < 0) return undefined;
  const value = new URLSearchParams(url.slice(mark + 1)).get(name);
  return value === null ? undefined : value;
}

/**
 * 요청의 `format` 쿼리. 없거나 비면 `json`.
 * Express·Vercel은 `req.query`를 채우고, 테스트/원시 Node는 `req.url`만 줄 수 있어
 * 둘 다 읽는다.
 */
export function requestedFeedFormat(req) {
  if (!req || typeof req !== 'object') return 'json';
  const fromQuery = queryValue(req.query, 'format');
  const raw = fromQuery !== undefined ? fromQuery : urlValue(req.url, 'format');
  if (raw === undefined || raw === null) return 'json';
  const format = String(raw).trim().toLowerCase();
  return format || 'json';
}

/**
 * @param {object} [options] { env, fetchImpl, timeoutMs, now } — 테스트가 주입한다.
 */
export function createCatalogFeedHandler(options) {
  return async function handler(req, res) {
    res.setHeader?.('Cache-Control', 'public, max-age=60, s-maxage=300');

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
    }

    const format = requestedFeedFormat(req);
    if (FEED_SUPPORTED_FORMATS.indexOf(format) === -1) {
      res.setHeader?.('Cache-Control', 'no-store');
      return res.status(400).json({
        ok: false,
        error: 'UNSUPPORTED_FORMAT',
        format: format.slice(0, 20),
        supported: FEED_SUPPORTED_FORMATS.slice()
      });
    }

    const payload = await loadCatalogFeed(options);
    return res.status(200).json(payload);
  };
}

export default createCatalogFeedHandler();
