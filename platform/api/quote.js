/**
 * /api/quote — 견적 조회 API (동일 출처)
 *
 * 옛 Supabase Edge Function(korual-public-api)을 대체한다.
 * 클라이언트 계약은 work/api_quote_구현명세.md 참고.
 *
 * 응답: { ok, quotes[], intent_quality, notice? }
 * 실패: { ok:false, error }
 */

const MAX_EXCLUDES = 8;
const MAX_BUNDLE = 8;
const PRIORITY = new Set(['balanced', 'price', 'trust', 'speed']);
/** The quote statuses a customer may be shown. Keep in step with the CHECK on
 * public.provider_quotes (INVITED, SUBMITTED, SHORTLISTED, ACCEPTED, REJECTED,
 * EXPIRED): a submitted or shortlisted quote is one the customer can compare,
 * while INVITED/ACCEPTED/REJECTED/EXPIRED are not for comparison. */
export const QUOTABLE_STATUSES = Object.freeze(['SUBMITTED', 'SHORTLISTED']);

function cfg() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_KEY;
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

async function rest(path, params = {}) {
  const { url, key } = cfg();
  const q = new URLSearchParams(params);
  const res = await fetch(`${url}/rest/v1/${path}${q.toString() ? '?' + q : ''}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/json' },
  });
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

async function handleQuotes(body) {
  const request = normalizeRequest(body);

  if (!request.service && !request.raw) {
    return { ok: true, quotes: [], intent_quality: 'needs_info', notice: 'NEEDS_SERVICE_CLARIFICATION' };
  }

  // 1) 활성·검증 업체
  const params = { select: '*', active: 'eq.true', verified: 'eq.true', limit: '50' };
  if (request.region) params.or = `(region.ilike.*${request.region}*,regions.cs.{${request.region}})`;
  const providers = await rest('providers', params);
  if (!Array.isArray(providers) || providers.length === 0) {
    return { ok: true, quotes: [], intent_quality: 'ok', notice: 'NO_ELIGIBLE_PROVIDER' };
  }

  const ids = providers.map((p) => p.id).filter(Boolean);
  if (ids.length === 0) {
    return { ok: true, quotes: [], intent_quality: 'ok', notice: 'NO_ELIGIBLE_PROVIDER' };
  }

  // 2) 유효한 견적
  // provider_quotes.status는 INVITED/SUBMITTED/SHORTLISTED/ACCEPTED/REJECTED/EXPIRED만
  // 허용된다(platform/db/marketplace-schema.sql). 예전 필터는 'available'을 요구했는데,
  // 그 값은 CHECK 제약에 없으므로 저장될 수조차 없고 어떤 행과도 일치하지 않았다
  // (2026-12-15 실측: 조건을 채운 업체가 있어도 항상 NO_ELIGIBLE_PROVIDER).
  // 고객이 비교할 수 있는 견적 = 업체가 제출했거나 우리가 후보로 올린 견적이다.
  const quotesRows = await rest('provider_quotes', {
    select: '*',
    provider_id: `in.(${ids.join(',')})`,
    status: `in.(${QUOTABLE_STATUSES.join(',')})`,
    quote_expires_at: `gt.${new Date().toISOString()}`,
    limit: '100',
  });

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

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'GET' && req.query?.action === 'ping') {
    return res.status(200).json({ ok: true, service: 'korual-quote', configured: Boolean(process.env.SUPABASE_URL) });
  }
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST_REQUIRED' });

  const action = str(req.body?.action, 40);
  try {
    if (action === 'quotes') return res.status(200).json(await handleQuotes(req.body));
    if (action === 'ping') return res.status(200).json({ ok: true, service: 'korual-quote' });
    return res.status(400).json({ ok: false, error: 'UNSUPPORTED_ACTION' });
  } catch (error) {
    const code = String(error?.message || 'QUOTE_FAILED');
    if (code === 'SUPABASE_NOT_CONFIGURED') return res.status(503).json({ ok: false, error: code });
    return res.status(502).json({ ok: false, error: code.startsWith('UPSTREAM_') ? code : 'QUOTE_FAILED' });
  }
}
