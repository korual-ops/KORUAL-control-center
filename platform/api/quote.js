/**
 * /api/quote — 견적 조회 API (동일 출처)
 *
 * 옛 Supabase Edge Function(korual-public-api)을 대체한다.
 * 클라이언트 계약은 work/api_quote_구현명세.md 참고.
 *
 * 응답: { ok, quotes[], intent_quality, notice? }
 *   notice: NEEDS_SERVICE_CLARIFICATION(서비스 문구 없음) · SERVICE_NOT_COVERED(지원하지 않는
 *   서비스 — quotes 없이 supported_services) · NO_ELIGIBLE_PROVIDER(서비스는 맞지만 조건을
 *   채우는 업체가 없음).
 * 실패: { ok:false, code, error } — 모양은 platform/lib/api-contract.mjs 하나로 정한다.
 *   잘못된 JSON 400 INVALID_JSON, 다른 content-type 415, 형식 오류 422
 *   VALIDATION_FAILED(fields[]), 한도 초과 429 RATE_LIMITED(+Retry-After).
 */

import {
  apiError,
  clientIp,
  contentTypeProblem,
  fail,
  readJsonBody,
  validationFailure
} from '../lib/api-contract.mjs';
import { createApiRateLimiter } from '../lib/api-rate-limit.mjs';
import {
  providerOffersCategory,
  resolveServiceCategory,
  serviceCategoryFilter,
  supportedServiceNames
} from '../lib/service-matching.mjs';
import { createKorualAiHandler } from '../lib/korual-ai.mjs';
import { createDefaultMcpHandler } from '../lib/korual-mcp.mjs';
import { createTikTokHandler } from '../lib/korual-tiktok.mjs';
import { createSmartLinkHandler } from '../lib/korual-smart-link.mjs';

const MAX_EXCLUDES = 8;
const MAX_BUNDLE = 8;
const MAX_REGIONS = 3;
/** How long one PostgREST read may take before the endpoint gives up.
 *
 * The reads used to have no ceiling at all: an unresponsive Supabase kept the
 * function alive until the platform killed it, and the caller received the
 * platform's timeout page instead of the JSON error shape this endpoint
 * promises. quote-store.mjs already caps its insert at 5s; the reads now use
 * the same budget and answer 502 UPSTREAM_TIMEOUT. */
const UPSTREAM_TIMEOUT_MS = 5000;
const PRIORITY = new Set(['balanced', 'price', 'trust', 'speed']);
/** Characters PostgREST's `or=(...)` logic tree treats as syntax. A value that
 * holds one has to be double-quoted (with `\` and `"` escaped) or the parser
 * splits the group at the comma / closes it at the parenthesis — PGRST100. */
const LOGIC_TREE_RESERVED = /[,().:"\\]/;
/** A region that may also go into `regions.cs.{...}`: that literal has its own
 * separators (`,` `{` `}` `"` `\`), so only plain words are put in it. */
const ARRAY_LITERAL_SAFE = /^[\p{L}\p{N} -]+$/u;
/** The quote statuses a customer may be shown. Keep in step with the CHECK on
 * public.provider_quotes (INVITED, SUBMITTED, SHORTLISTED, ACCEPTED, REJECTED,
 * EXPIRED): a submitted or shortlisted quote is one the customer can compare,
 * while INVITED/ACCEPTED/REJECTED/EXPIRED are not for comparison. */
export const QUOTABLE_STATUSES = Object.freeze(['SUBMITTED', 'SHORTLISTED']);

function cfg(env) {
  const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error('SUPABASE_NOT_CONFIGURED');
  return { url: url.replace(/\/$/, ''), key };
}

function str(v, max = 120) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function list(v, max = MAX_EXCLUDES) {
  if (!Array.isArray(v)) return [];
  return v.map((x) => str(x, 60)).filter(Boolean).slice(0, max);
}

/** Quote one value for a PostgREST logic tree when it holds reserved characters. */
function logicValue(value) {
  const text = String(value);
  if (!LOGIC_TREE_RESERVED.test(text)) return text;
  return '"' + text.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

/**
 * The `or=` filter for a requested region, or null when no region was asked for.
 *
 * The region is typed by a customer (`#homeRequestRegion`, free text), so it used
 * to be interpolated straight into the logic tree: "인천(중구)" closed the group
 * and PostgREST answered PGRST100 (the endpoint then said 502 for a request that
 * was merely punctuated), while "인천*,id.not.is.null" added a condition that was
 * true for every row and dropped the region filter altogether. Values are now
 * quoted as data, and a comma means "these regions" instead of "one more
 * condition": a provider in either named region is a candidate.
 *
 * @param {string} region
 * @returns {string|null} e.g. `(region.ilike.*인천 중구*,regions.cs.{인천 중구})`
 */
export function regionOrFilter(region) {
  const parts = String(region || '')
    .split(',')
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, MAX_REGIONS);
  if (parts.length === 0) return null;

  const conditions = [];
  for (const part of parts) {
    conditions.push(`region.ilike.${logicValue('*' + part + '*')}`);
    if (ARRAY_LITERAL_SAFE.test(part)) conditions.push(`regions.cs.{${part}}`);
  }
  return '(' + conditions.join(',') + ')';
}

async function rest(env, fetchImpl, path, params = {}, timeoutMs = UPSTREAM_TIMEOUT_MS) {
  const { url, key } = cfg(env);
  const q = new URLSearchParams(params);
  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
  let res;
  try {
    res = await fetchImpl(`${url}/rest/v1/${path}${q.toString() ? '?' + q : ''}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal,
    });
  } catch (error) {
    const name = String(error?.name || '');
    if (name === 'TimeoutError' || name === 'AbortError') throw new Error('UPSTREAM_TIMEOUT');
    throw new Error('UPSTREAM_UNAVAILABLE');
  }
  if (!res.ok) throw new Error(`UPSTREAM_${res.status}`);
  return res.json();
}

function normalizeRequest(body) {
  const r = body?.request || {};
  return {
    raw: str(r.raw, 400),
    service: str(r.service, 80),
    region: str(r.region, 80),
    bundle: list(r.bundle, MAX_BUNDLE),
    priority_mode: PRIORITY.has(str(r.priority_mode, 20)) ? str(r.priority_mode, 20) : 'balanced',
    budget_cap: num(r.budget_cap),
    desired_date: str(r.desired_date, 20) || null,
    exclude_provider_keys: list(r.exclude_provider_keys),
  };
}

function ranked(quotes, mode) {
  const by = {
    price: (a, b) => (a.total_amount ?? 1e12) - (b.total_amount ?? 1e12),
    trust: (a, b) => (b.trust ?? 0) - (a.trust ?? 0),
    speed: (a, b) => (a.response_minutes ?? 1e9) - (b.response_minutes ?? 1e9),
    balanced: (a, b) => (b.final_score ?? 0) - (a.final_score ?? 0),
  }[mode] || ((a, b) => (b.final_score ?? 0) - (a.final_score ?? 0));
  return [...quotes].sort(by);
}

async function handleQuotes(env, fetchImpl, body, timeoutMs = UPSTREAM_TIMEOUT_MS) {
  const request = normalizeRequest(body);

  if (!request.service && !request.raw) {
    return { ok: true, quotes: [], intent_quality: 'needs_info', notice: 'NEEDS_SERVICE_CLARIFICATION' };
  }

  // 1) 요청이 가리키는 서비스 카테고리 (D13)
  // 예전에는 지역만 보고 업체를 골랐다 — request.service는 응답에 쓰이지 않아서
  // "입주청소" 요청에 어떤 업체든(타월 B2B 업체까지) 비교 후보가 될 수 있었다.
  // 카테고리를 먼저 정하고, 정해지지 않으면 업체를 조회하지 않는다.
  const categories = await rest(env, fetchImpl, 'service_categories', {
    select: 'id,slug,name,active',
    active: 'eq.true',
    limit: '50',
  }, timeoutMs);
  // 자유 문장(raw)만 온 경우("20평 아파트 입주청소 견적")에도 서비스를 찾는다.
  const category =
    resolveServiceCategory(request.service, categories) ||
    (request.raw ? resolveServiceCategory(request.raw, categories) : null);
  if (!category) {
    // 지역만 맞는 무관 업체를 보여주지 않는다. 문구 매핑은 platform/site.js의
    // SERVICE_NOT_COVERED 분기 — "아직 지원하지 않는 서비스"로 말한다.
    return {
      ok: true,
      quotes: [],
      intent_quality: 'needs_info',
      notice: 'SERVICE_NOT_COVERED',
      supported_services: supportedServiceNames(categories),
    };
  }

  // 2) 활성·검증 + 이 서비스를 맡는 업체
  const params = {
    select: '*',
    active: 'eq.true',
    verified: 'eq.true',
    service_category_ids: serviceCategoryFilter(category.id),
    limit: '50',
  };
  const regionFilter = regionOrFilter(request.region);
  if (regionFilter) params.or = regionFilter;
  const rows = await rest(env, fetchImpl, 'providers', params, timeoutMs);
  // 서버 필터가 그대로 먹지 않는 경우(연산자·인코딩)에도 무관 업체가 새지 않도록 한 번 더 거른다.
  const providers = (Array.isArray(rows) ? rows : []).filter((p) => providerOffersCategory(p, category.id));
  if (providers.length === 0) {
    return { ok: true, quotes: [], intent_quality: 'ok', notice: 'NO_ELIGIBLE_PROVIDER' };
  }

  const ids = providers.map((p) => p.id).filter(Boolean);
  if (ids.length === 0) {
    return { ok: true, quotes: [], intent_quality: 'ok', notice: 'NO_ELIGIBLE_PROVIDER' };
  }

  // 3) 유효한 견적
  // provider_quotes.status는 INVITED/SUBMITTED/SHORTLISTED/ACCEPTED/REJECTED/EXPIRED만
  // 허용된다(platform/db/marketplace-schema.sql). 예전 필터는 'available'을 요구했는데,
  // 그 값은 CHECK 제약에 없으므로 저장될 수조차 없고 어떤 행과도 일치하지 않았다
  // (2026-12-15 실측: 조건을 채운 업체가 있어도 항상 NO_ELIGIBLE_PROVIDER).
  // 고객이 비교할 수 있는 견적 = 업체가 제출했거나 우리가 후보로 올린 견적이다.
  const quotesRows = await rest(env, fetchImpl, 'provider_quotes', {
    select: '*',
    provider_id: `in.(${ids.join(',')})`,
    status: `in.(${QUOTABLE_STATUSES.join(',')})`,
    quote_expires_at: `gt.${new Date().toISOString()}`,
    limit: '100',
  }, timeoutMs);

  const exclude = new Set(request.exclude_provider_keys);
  const byId = new Map(providers.map((p) => [p.id, p]));

  const quotes = (Array.isArray(quotesRows) ? quotesRows : [])
    .map((q) => {
      const p = byId.get(q.provider_id) || {};
      const key = q.provider_key || q.id;
      const total = num(q.total_amount) ?? num(q.amount) ?? num(q.quoted_price);
      if (total === null) return null;
      if (request.budget_cap && total > request.budget_cap) return null;
      if (exclude.has(key) || exclude.has(q.provider_key)) return null;
      return {
        key,
        provider_key: q.provider_key || null,
        provider_name: p.business_name || '파트너',
        total_amount: total,
        amount: total,
        base_amount: num(q.base_amount),
        mandatory_fees: num(q.mandatory_fees),
        currency: q.currency || 'KRW',
        tax_included: q.tax_included === true,
        trust: num(q.quality_score),
        rating: num(p.rating),
        review_count: p.review_count ?? null,
        response_minutes: num(q.estimated_duration_minutes),
        verified: p.verified === true,
        // The comparison screen hides unverified quotes by default and blocks
        // demo providers from selection; both decisions key on these fields.
        demo: q.is_demo === true || p.is_demo === true
          || String(q.source_type || '').toLowerCase() === 'sample',
        source_type: q.source_type || 'provider',
        valid_until: q.quote_expires_at || null,
        final_score: num(q.final_score),
        recommendation_run_id: q.recommendation_run_id || null,
        trust_flags: q.trust_flags || [],
      };
    })
    .filter(Boolean);

  if (quotes.length === 0) {
    return { ok: true, quotes: [], intent_quality: 'ok', notice: 'NO_ELIGIBLE_PROVIDER' };
  }

  const ordered = ranked(quotes, request.priority_mode).map((q, i) => ({ ...q, presentation_order: i + 1 }));

  return {
    ok: true,
    quotes: ordered,
    intent_quality: 'ok',
    pricing_basis: 'VAT 포함 여부는 견적별 표기',
    quote_expires_in_seconds: 3600,
  };
}

/**
 * The handler, with its inputs injectable so the boundary (limits, malformed
 * input, upstream failure) can be tested without a network or a clock.
 *
 * @param {object} [options] { env, fetchImpl, limiter, now }
 */
export function createQuoteHandler(options) {
  const input = options || {};
  const env = input.env || process.env;
  const fetchImpl = input.fetchImpl || function () { return globalThis.fetch.apply(null, arguments); };
  const upstreamTimeoutMs = Number.isFinite(input.upstreamTimeoutMs) && input.upstreamTimeoutMs > 0
    ? input.upstreamTimeoutMs : UPSTREAM_TIMEOUT_MS;
  const limiter = input.limiter || createApiRateLimiter({
    env: env,
    surface: 'quote',
    fetchImpl: input.rateFetchImpl,
    log: input.log,
    now: typeof input.now === 'function' ? input.now : undefined
  });

  const mcpHandler = createDefaultMcpHandler({ env, fetchImpl });
  const tiktokHandler = createTikTokHandler({ env, fetchImpl });
  const smartLinkHandler = createSmartLinkHandler({ env });

  const aiHandler = createKorualAiHandler({
    env: env,
    generate: input.generateAi,
    limiter: input.aiLimiter,
    rateFetchImpl: input.rateFetchImpl,
    log: input.log,
    now: typeof input.now === 'function' ? input.now : undefined,
  });

  async function handle(req, res) {
    res.setHeader?.('Cache-Control', 'no-store');

    // /api/ai rewrite → /api/quote?mode=ai. One serverless function hosts both
    // surfaces so the Hobby project stays within its 12-function ceiling.
    if (String(req.query?.mode || '') === 'ai') return aiHandler.handle(req, res);
    if (String(req.query?.mode || '') === 'mcp') return mcpHandler.handle(req, res);
    if (String(req.query?.mode || '') === 'tiktok') return tiktokHandler.handle(req, res);
    // /g/:slug · /g?u=... rewrite → /api/quote?mode=smartlink
    if (String(req.query?.mode || '') === 'smartlink') return smartLinkHandler.handle(req, res);

    if (req.method === 'GET' && req.query?.action === 'ping') {
      return res.status(200).json({
        ok: true,
        service: 'korual-quote',
        configured: Boolean(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL),
        rate_limit: limiter.mode,
      });
    }
    if (req.method !== 'POST') {
      return fail(res, 405, apiError('METHOD_NOT_ALLOWED'), { Allow: 'POST' });
    }

    const mediaType = contentTypeProblem(req);
    if (mediaType) return fail(res, 415, apiError(mediaType));

    // Counted before the body is parsed: a flood of broken requests should not
    // pay for a JSON parse and an upstream call each time.
    const verdict = await limiter.hit('quote:' + clientIp(req), 1);
    if (!verdict.allowed) {
      return fail(res, 429, apiError('RATE_LIMITED', { retry_after: verdict.retryAfterSeconds }), {
        'Retry-After': verdict.retryAfterSeconds,
      });
    }

    const body = readJsonBody(req);
    if (body.code) return fail(res, body.code === 'BODY_TOO_LARGE' ? 413 : 400, apiError(body.code));

    const action = str(body.value?.action, 40);
    if (action !== 'quotes' && action !== 'ping') return fail(res, 400, apiError('UNSUPPORTED_ACTION'));

    const wrapped = body.value?.request;
    if (wrapped !== undefined && wrapped !== null && (typeof wrapped !== 'object' || Array.isArray(wrapped))) {
      return fail(res, 422, validationFailure('INVALID_REQUEST', [{ field: 'request', code: 'INVALID_REQUEST' }]));
    }

    try {
      if (action === 'quotes') return res.status(200).json(await handleQuotes(env, fetchImpl, body.value, upstreamTimeoutMs));
      return res.status(200).json({ ok: true, service: 'korual-quote' });
    } catch (error) {
      const code = String(error?.message || 'QUOTE_FAILED');
      if (code === 'SUPABASE_NOT_CONFIGURED') return fail(res, 503, apiError(code));
      return fail(res, 502, apiError(code.startsWith('UPSTREAM_') ? code : 'QUOTE_FAILED'));
    }
  }

  return { handle: handle, limiter: limiter };
}

let defaultHandler = null;

/** Built on first request so the environment is the one the process runs with. */
export default function handler(req, res) {
  if (!defaultHandler) defaultHandler = createQuoteHandler();
  return defaultHandler.handle(req, res);
}

export { UPSTREAM_TIMEOUT_MS };
