/* KORUAL AI — 상품·B2B 정보를 근거로 답하는 대화형 비서 API.
 *
 * 피클처럼 대화를 이어 가되, 사실은 publicCatalog()의 현재 카탈로그와 B2B 단가표만
 * 근거로 쓴다. 비밀값(API 키)은 서버 환경변수에서만 읽고 응답에 싣지 않는다.
 * 제공자는 Gemini → OpenAI → Anthropic 순으로 준비된 키만 시도하며, 모두 실패하면
 * AI_UNAVAILABLE로 답해 프런트가 규칙 기반 탐색으로 남을 수 있게 한다.
 */

import { createHash } from 'node:crypto';
import { publicCatalog } from './catalog.mjs';
import { apiError, clientIp, contentTypeProblem, fail, readJsonBody, validationFailure } from './api-contract.mjs';
import { createApiRateLimiter } from './api-rate-limit.mjs';

export const AI_MAX_MESSAGES = 12;
export const AI_MAX_CONTENT_CHARS = 800;
export const AI_MAX_TOTAL_CHARS = 4000;
export const AI_MAX_OUTPUT_TOKENS = 500;
export const AI_PROVIDER_TIMEOUT_MS = 9000;
export const AI_CACHE_TTL_MS = 10 * 60 * 1000;
const replyCache = new Map();

export function clearKorualAiCache() { replyCache.clear(); }
function cacheKey(messages, system) {
  const convo = JSON.stringify(messages.map((m) => [m.role, m.content]));
  return createHash('sha256').update(convo + '\n' + createHash('sha256').update(system).digest('hex')).digest('hex');
}
function cacheGet(key, now) {
  const hit = replyCache.get(key);
  if (!hit) return null;
  if (hit.expires <= now) { replyCache.delete(key); return null; }
  return hit.value;
}
function cacheSet(key, value, now) {
  if (replyCache.size >= 120) replyCache.delete(replyCache.keys().next().value);
  replyCache.set(key, { value, expires: now + AI_CACHE_TTL_MS });
}

const DEFAULT_MODELS = Object.freeze({
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-haiku-latest',
});

/** 카탈로그의 공개 사실만 짧은 텍스트로 만든다(원가·마진 없음).
 * 정책 문구는 platform/refund.html·privacy.html·product.md·llms.txt의 실제 문구를 그대로 옮긴다.
 */
export function buildCatalogFacts(catalog) {
  const c = catalog || publicCatalog();
  const lines = [];
  lines.push('브랜드: KORUAL(코루알) — 코마 40수 무지 180g 백색 호텔 타월(KORUAL BATH TOWEL, 40×80cm, KORUAL 텍스트 자수)을 만드는 대한민국 브랜드입니다.');
  lines.push('상품: ' + (c.product && c.product.name ? c.product.name : 'KORUAL BATH TOWEL') + ' — ' + (c.product && c.product.spec ? c.product.spec : '코마 40수 180g 백색 호텔 타월'));
  lines.push('구성·가격·재고:');
  for (const v of (c.variants || [])) {
    if (v.availability === 'quote_only') continue;
    lines.push('- ' + v.name + ' / ' + Number(v.price).toLocaleString('ko-KR') + '원 / ' + (v.availability === 'on_sale' ? '판매 중' : '품절') + ' (' + v.sku + ')');
  }
  lines.push('B2B 단가(VAT 별도·배송비 포함·결제 후 3영업일 출고, 흰색·무자수 구성이라 자수·케이스가 포함된 B2C 상품과 다름):');
  for (const t of (c.b2b?.tiers || [])) {
    lines.push('- ' + t.quantity + '장 ' + Number(t.amount).toLocaleString('ko-KR') + '원');
  }
  lines.push('결제·구매: 이 사이트에서는 결제가 이루어지지 않습니다. 실제 판매는 공식 스토어(카페24, https://korual.cafe24.com/product/detail.html?product_no=13)에서 합니다.');
  lines.push('재입고 알림: 품절 구성은 상품 페이지(/product)의 "재입고 알림 신청"에서 원하는 구성과 연락처(이메일 또는 휴대폰 번호)를 남기면 재입고되는 날 알림을 보내드립니다. 연락처는 접수일부터 180일 보관 후 파기하며, 알림 발송을 마치거나 신청을 취소하면 그때 바로 삭제합니다.');
  lines.push('B2B 견적 접수: 상품 페이지(/product#quoteForm)의 "B2B 견적 요청" 폼에서 회사·숙소명, 담당자 성명, 연락처, 납품 지역, 요청 수량 등을 남기면 담당자가 납품 일정을 확인한 뒤 연락드립니다. 단가표에 없는 수량은 임의의 단가를 제시하지 않고 견적 요청으로 접수합니다.');
  lines.push('배송·출고: B2B는 결제 후 3영업일 출고입니다. B2C 배송 기간은 사이트에 안내된 값이 없어 판매 채널(카페24 공식 스토어) 안내를 확인해야 합니다.');
  lines.push('환불·교환: 단순 변심은 상품을 받은 날부터 7일 이내 청약철회이며 반품·교환 배송비는 이용자 부담입니다. 하자·오배송은 상품을 받은 날부터 3개월 이내 또는 그 사실을 알게 된 날부터 30일 이내 교환·환불이며 배송비는 판매자 부담입니다. 환불은 반환받은 상품을 확인한 날부터 3영업일 이내에 결제에 사용한 수단과 같은 방법으로 처리합니다. 출고 전에는 구매 채널 또는 문의처로 취소할 수 있습니다. 교환은 같은 상품·같은 구성 원칙이며 재고가 없으면 환불합니다. 자수(주문제작) 상품은 제작 착수 전에는 취소할 수 있으나 제작이 시작된 뒤에는 청약철회가 제한될 수 있습니다. B2B 견적 주문은 견적서와 계약에서 정한 납기·취소·반품 조건이 우선합니다.');
  lines.push('표시하지 않는 것: 무료 샘플, 타사보다 저렴, 세탁 50회 검증.');
  lines.push('문의: korual@naver.com · 0507-1342-7713');
  return lines.join('\n');
}

export function buildKorualAiSystemPrompt(catalog) {
  return [
    '너는 KORUAL(코루알)의 AI 상담 비서다. 친절하고 간결한 한국어 존댓말로 답한다.',
    '아래 [KORUAL 사실]에 있는 내용만 사실로 말하고, 가격·재고·단가·납기를 추측하거나 만들어 내지 않는다.',
    '사실에 없는 내용은 "확인이 필요합니다"라고 말하고 상품 페이지(/product)나 B2B 견적 요청을 안내한다.',
    '개인정보(주민번호·비밀번호·카드번호)를 요구하거나 저장하지 않는다. 결제·주문·환불을 대신 처리했다고 말하지 않는다.',
    '답변은 5문장 이내로, 필요한 경우에만 짧은 목록을 쓴다.',
    '',
    '[KORUAL 사실]',
    buildCatalogFacts(catalog),
  ].join('\n');
}

/** 외부 AI로 보내기 전 민감정보 패턴을 차단한다. */
export const AI_PII_PATTERN = /(?:\b\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[- ]?\d{7}\b)|(?:\b(?:\d[ -]?){13,19}\b)|(?:\b01[016789][- ]?\d{3,4}[- ]?\d{4}\b)|(?:[\w.+-]+@[\w-]+\.[\w.-]+)/;
export function containsSensitivePii(text) { return AI_PII_PATTERN.test(String(text || '')); }

/** 요청의 messages를 검증·정규화한다. 실패하면 { error }. */
export function normalizeAiMessages(body) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const raw = input.messages;
  if (!Array.isArray(raw) || raw.length === 0) return { error: 'MESSAGES_REQUIRED' };
  if (raw.length > AI_MAX_MESSAGES) return { error: 'TOO_MANY_MESSAGES' };
  const messages = [];
  let total = 0;
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { error: 'INVALID_MESSAGE' };
    const role = item.role === 'assistant' ? 'assistant' : item.role === 'user' ? 'user' : '';
    if (!role) return { error: 'INVALID_ROLE' };
    const content = typeof item.content === 'string' ? item.content.trim() : '';
    if (!content) return { error: 'EMPTY_CONTENT' };
    if (content.length > AI_MAX_CONTENT_CHARS) return { error: 'CONTENT_TOO_LONG' };
    if (containsSensitivePii(content)) return { error: 'PII_BLOCKED' };
    total += content.length;
    if (total > AI_MAX_TOTAL_CHARS) return { error: 'CONVERSATION_TOO_LONG' };
    messages.push({ role, content });
  }
  const last = messages[messages.length - 1];
  if (last.role !== 'user') return { error: 'LAST_MESSAGE_MUST_BE_USER' };
  return { value: { messages } };
}

function providerConfig(env, fetchImpl, timeoutMs) {
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : function () { return globalThis.fetch.apply(null, arguments); };
  const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : AI_PROVIDER_TIMEOUT_MS;
  return { env: env || {}, doFetch, timeout };
}

function signalOf(timeout) {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(timeout) : undefined;
}

async function readProviderText(response, extract) {
  const raw = await response.text();
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error('AI_BAD_RESPONSE'); }
  if (!response.ok) throw new Error('AI_HTTP_' + response.status);
  const text = extract(data);
  if (typeof text !== 'string' || !text.trim()) throw new Error('AI_EMPTY_RESPONSE');
  return text.trim().slice(0, 2000);
}

async function callGemini(cfg, messages, system) {
  const key = String(cfg.env.GEMINI_API_KEY || '').trim();
  if (!key) throw new Error('AI_NOT_CONFIGURED');
  const models = [String(cfg.env.GEMINI_MODEL || '').trim(), DEFAULT_MODELS.gemini, 'gemini-3.1-flash-lite', 'gemini-flash-latest'].filter((m, i, arr) => m && arr.indexOf(m) === i);
  let lastError = new Error('AI_GEMINI_FAILED');
  for (const model of models) {
    try {
      const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(key);
      const response = await cfg.doFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: system }] },
          contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
          generationConfig: { temperature: 0.2, maxOutputTokens: AI_MAX_OUTPUT_TOKENS },
        }),
        signal: signalOf(cfg.timeout),
      });
      return await readProviderText(response, (data) => {
        const parts = data?.candidates?.[0]?.content?.parts || [];
        return parts.map((p) => p && p.text ? p.text : '').join('');
      });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function callOpenAi(cfg, messages, system) {
  const key = String(cfg.env.OPENAI_API_KEY || '').trim();
  if (!key) throw new Error('AI_NOT_CONFIGURED');
  const model = String(cfg.env.OPENAI_MODEL || '').trim() || DEFAULT_MODELS.openai;
  const response = await cfg.doFetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: system }].concat(messages),
      temperature: 0.2,
      max_tokens: AI_MAX_OUTPUT_TOKENS,
    }),
    signal: signalOf(cfg.timeout),
  });
  return readProviderText(response, (data) => data?.choices?.[0]?.message?.content || '');
}

async function callAnthropic(cfg, messages, system) {
  const key = String(cfg.env.ANTHROPIC_API_KEY || '').trim();
  if (!key) throw new Error('AI_NOT_CONFIGURED');
  const model = String(cfg.env.ANTHROPIC_MODEL || '').trim() || DEFAULT_MODELS.anthropic;
  const response = await cfg.doFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model,
      system,
      messages,
      max_tokens: AI_MAX_OUTPUT_TOKENS,
      temperature: 0.2,
    }),
    signal: signalOf(cfg.timeout),
  });
  return readProviderText(response, (data) => (data?.content || []).map((part) => part && part.text ? part.text : '').join(''));
}

/** 준비된 제공자부터 순서대로 시도한다. */
export async function generateKorualAiReply(options) {
  const input = options || {};
  const cfg = providerConfig(input.env, input.fetchImpl, input.timeoutMs);
  const messages = input.messages || [];
  const system = buildKorualAiSystemPrompt(input.catalog);
  const cacheOn = cfg.env.AI_CACHE_DISABLED !== '1';
  const cacheNow = typeof input.now === 'function' ? input.now() : Date.now();
  const key = cacheOn ? cacheKey(messages, system) : '';
  if (cacheOn) {
    const cached = cacheGet(key, cacheNow);
    if (cached) return { ok: true, reply: cached.reply, provider: cached.provider, cached: true };
  }
  const providers = [
    { id: 'gemini', enabled: Boolean(String(cfg.env.GEMINI_API_KEY || '').trim()), call: callGemini },
    { id: 'openai', enabled: Boolean(String(cfg.env.OPENAI_API_KEY || '').trim()), call: callOpenAi },
    { id: 'anthropic', enabled: Boolean(String(cfg.env.ANTHROPIC_API_KEY || '').trim()), call: callAnthropic },
  ].filter((p) => p.enabled);
  if (!providers.length) return { ok: false, error: 'AI_NOT_CONFIGURED' };
  for (const provider of providers) {
    try {
      const reply = await provider.call(cfg, messages, system);
      if (cacheOn) cacheSet(key, { reply, provider: provider.id }, cacheNow);
      return { ok: true, reply, provider: provider.id };
    } catch (error) {
      // 다음 제공자로 넘어간다. 오류 본문에 비밀값이 들어오지 않게 코드만 남긴다.
    }
  }
  return { ok: false, error: 'AI_UNAVAILABLE' };
}

/** 공개 POST /api/ai (Vercel rewrite → /api/quote?mode=ai). */
export function createKorualAiHandler(options) {
  const input = options || {};
  const env = input.env || process.env;
  const generate = typeof input.generate === 'function' ? input.generate : generateKorualAiReply;
  const limiter = input.limiter || createApiRateLimiter({
    env,
    surface: 'ai',
    fetchImpl: input.rateFetchImpl,
    log: input.log,
    now: typeof input.now === 'function' ? input.now : undefined,
  });

  async function handle(req, res) {
    res.setHeader?.('Cache-Control', 'no-store');
    if (req.method !== 'POST') return fail(res, 405, apiError('METHOD_NOT_ALLOWED'), { Allow: 'POST' });
    const mediaType = contentTypeProblem(req);
    if (mediaType) return fail(res, 415, apiError(mediaType));
    const verdict = await limiter.hit('ai:' + clientIp(req), 1);
    if (!verdict.allowed) {
      return fail(res, 429, apiError('RATE_LIMITED', { retry_after: verdict.retryAfterSeconds }), { 'Retry-After': verdict.retryAfterSeconds });
    }
    const body = readJsonBody(req);
    if (body.code) return fail(res, body.code === 'BODY_TOO_LARGE' ? 413 : 400, apiError(body.code));
    const parsed = normalizeAiMessages(body.value);
    if (parsed.error) return fail(res, 422, validationFailure(parsed.error, [{ field: 'messages', code: parsed.error }]));
    try {
      const result = await generate({ messages: parsed.value.messages, env });
      if (!result || result.ok !== true || !result.reply) {
        const code = result && result.error === 'AI_NOT_CONFIGURED' ? 'AI_NOT_CONFIGURED' : 'AI_UNAVAILABLE';
        return fail(res, 503, apiError(code));
      }
      if (body.value && body.value.stream === true && typeof res.write === 'function') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('X-Accel-Buffering', 'no');
        res.write('data: ' + JSON.stringify({ provider: result.provider || 'unknown', cached: Boolean(result.cached) }) + '\n\n');
        const text = String(result.reply);
        for (let i = 0; i < text.length; i += 28) {
          res.write('data: ' + JSON.stringify({ delta: text.slice(i, i + 28) }) + '\n\n');
        }
        res.write('data: ' + JSON.stringify({ done: true }) + '\n\n');
        res.end();
        return;
      }
      return res.status(200).json({ ok: true, reply: result.reply, provider: result.provider || 'unknown', cached: Boolean(result.cached) });
    } catch (error) {
      return fail(res, 502, apiError('AI_FAILED'));
    }
  }

  return { handle: handle, limiter: limiter };
}
