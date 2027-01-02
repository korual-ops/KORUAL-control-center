import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  AI_MAX_MESSAGES,
  buildCatalogFacts,
  buildKorualAiSystemPrompt,
  normalizeAiMessages,
  generateKorualAiReply,
  createKorualAiHandler
} from '../lib/korual-ai.mjs';
import { createQuoteHandler } from '../api/quote.js';

const NOW = Date.parse('2027-01-01T00:00:00Z');

function fakeRes() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}
function fakeReq({ method = 'POST', body, headers = {}, query = {} } = {}) {
  return { method, body, query, headers: Object.assign({ 'content-type': 'application/json', 'x-forwarded-for': '1.2.3.4' }, headers) };
}
function jsonResponse(status, data) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(data) };
}

test('korual-ai: catalog facts contain public prices/stock and no cost fields', () => {
  const facts = buildCatalogFacts();
  assert.match(facts, /42,000원/);
  assert.match(facts, /80,000|800,000원/);
  assert.match(facts, /품절|판매 중/);
  const prompt = buildKorualAiSystemPrompt();
  assert.match(prompt, /KORUAL 사실/);
  assert.match(prompt, /추측하거나 만들어 내지 않는다/);
});

test('korual-ai: facts include the policy/FAQ block behind the /ai suggested questions', () => {
  const facts = buildCatalogFacts();
  const prompt = buildKorualAiSystemPrompt();
  // 환불·교환 (platform/refund.html)
  assert.match(facts, /7일 이내 청약철회/);
  assert.match(facts, /이용자 부담/);
  assert.match(facts, /3개월 이내 또는 그 사실을 알게 된 날부터 30일 이내/);
  assert.match(facts, /배송비는 판매자 부담/);
  assert.match(facts, /3영업일 이내에 결제에 사용한 수단과 같은 방법/);
  assert.match(facts, /출고 전에는 구매 채널 또는 문의처로 취소/);
  assert.match(facts, /B2B 견적 주문은 견적서와 계약에서 정한/);
  assert.match(facts, /korual@naver\.com · 0507-1342-7713/);
  // 재입고 알림 (platform/privacy.html·product.html)
  assert.match(facts, /재입고 알림 신청/);
  assert.match(facts, /이메일 또는 휴대폰 번호/);
  assert.match(facts, /접수일부터 180일 보관 후 파기/);
  assert.match(facts, /알림 발송을 마치거나 신청을 취소하면 그때 바로 삭제/);
  // 구매·배송·B2B 견적 (platform/product.md·llms.txt)
  assert.match(facts, /이 사이트에서는 결제가 이루어지지 않습니다/);
  assert.match(facts, /https:\/\/korual\.cafe24\.com\/product\/detail\.html\?product_no=13/);
  assert.match(facts, /\/product#quoteForm/);
  assert.match(facts, /3영업일 출고/);
  assert.match(facts, /VAT 별도·배송비 포함/);
  assert.match(facts, /대한민국 브랜드/);
  // 사실 밖 추측 금지·개인정보 규칙은 그대로 남는다.
  assert.match(prompt, /추측하거나 만들어 내지 않는다/);
  assert.match(prompt, /확인이 필요합니다/);
  assert.match(prompt, /개인정보/);
});

test('ai page nav links to the real B2B quote form, not the hidden home match screen', async () => {
  const aiHtml = await readFile(new URL('../ai.html', import.meta.url), 'utf8');
  const productHtml = await readFile(new URL('../product.html', import.meta.url), 'utf8');
  const metaJs = await readFile(new URL('../meta.js', import.meta.url), 'utf8');
  assert.equal(aiHtml.includes('/#match'), false);
  assert.match(aiHtml, /<a href="\/product#quoteForm">B2B 견적<\/a>/);
  assert.match(productHtml, /id="quoteForm"/);
  assert.equal(metaJs.includes("href: '/#match'"), false);
  assert.match(metaJs, /\{ id: 'quote', label: 'B2B 견적', href: '\/product#quoteForm' \}/);
});

test('korual-ai: normalizeAiMessages validates shape, length, role and last message', () => {
  assert.equal(normalizeAiMessages({}).error, 'MESSAGES_REQUIRED');
  assert.equal(normalizeAiMessages({ messages: [] }).error, 'MESSAGES_REQUIRED');
  assert.equal(normalizeAiMessages({ messages: new Array(AI_MAX_MESSAGES + 1).fill({ role: 'user', content: 'x' }) }).error, 'TOO_MANY_MESSAGES');
  assert.equal(normalizeAiMessages({ messages: [{ role: 'system', content: 'x' }] }).error, 'INVALID_ROLE');
  assert.equal(normalizeAiMessages({ messages: [{ role: 'user', content: ' ' }] }).error, 'EMPTY_CONTENT');
  assert.equal(normalizeAiMessages({ messages: [{ role: 'user', content: 'x'.repeat(801) }] }).error, 'CONTENT_TOO_LONG');
  assert.equal(normalizeAiMessages({ messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'y' }] }).error, 'LAST_MESSAGE_MUST_BE_USER');
  const ok = normalizeAiMessages({ messages: [{ role: 'user', content: ' 안녕 ' }, { role: 'assistant', content: '네' }, { role: 'user', content: '가격?' }] });
  assert.equal(ok.value.messages.length, 3);
  assert.equal(ok.value.messages[0].content, '안녕');
});

test('korual-ai: provider fallback tries gemini then openai and returns the first reply', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push(url);
    if (url.includes('generativelanguage')) return jsonResponse(500, { error: 'down' });
    if (url.includes('openai.com')) return jsonResponse(200, { choices: [{ message: { content: '42,000원입니다.' } }] });
    throw new Error('should not reach anthropic');
  };
  const result = await generateKorualAiReply({
    messages: [{ role: 'user', content: '가격?' }],
    env: { GEMINI_API_KEY: 'g', OPENAI_API_KEY: 'o', ANTHROPIC_API_KEY: 'a' },
    fetchImpl,
  });
  assert.equal(result.ok, true);
  assert.equal(result.provider, 'openai');
  assert.match(result.reply, /42,000/);
  assert.equal(calls.some((u) => u.includes('anthropic')), false);
});

test('korual-ai: no keys returns AI_NOT_CONFIGURED; all failures return AI_UNAVAILABLE', async () => {
  const none = await generateKorualAiReply({ messages: [{ role: 'user', content: 'x' }], env: {}, fetchImpl: async () => jsonResponse(200, {}) });
  assert.equal(none.ok, false);
  assert.equal(none.error, 'AI_NOT_CONFIGURED');
  const failed = await generateKorualAiReply({
    messages: [{ role: 'user', content: 'x' }],
    env: { ANTHROPIC_API_KEY: 'a' },
    fetchImpl: async () => jsonResponse(503, { error: 'down' }),
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'AI_UNAVAILABLE');
});

test('korual-ai: handler rejects non-POST, bad content-type, invalid body, and answers 200', async () => {
  const handler = createKorualAiHandler({
    env: {},
    generate: async ({ messages }) => ({ ok: true, reply: '답변: ' + messages[0].content, provider: 'fake' }),
  });
  let res = fakeRes();
  await handler.handle(fakeReq({ method: 'GET' }), res);
  assert.equal(res.statusCode, 405);
  res = fakeRes();
  await handler.handle(fakeReq({ headers: { 'content-type': 'text/plain' }, body: { messages: [] } }), res);
  assert.equal(res.statusCode, 415);
  res = fakeRes();
  await handler.handle(fakeReq({ body: { messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'y' }] } }), res);
  assert.equal(res.statusCode, 422);
  res = fakeRes();
  await handler.handle(fakeReq({ body: { messages: [{ role: 'user', content: '가격?' }] } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.match(res.body.reply, /가격/);
  assert.equal(res.body.provider, 'fake');
});

test('korual-ai: handler returns 503 when the generator fails', async () => {
  const handler = createKorualAiHandler({ env: {}, generate: async () => ({ ok: false, error: 'AI_UNAVAILABLE' }) });
  const res = fakeRes();
  await handler.handle(fakeReq({ body: { messages: [{ role: 'user', content: 'x' }] } }), res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, 'AI_UNAVAILABLE');
});

test('/api/ai rewrite dispatches through /api/quote to the AI handler', async () => {
  const quote = createQuoteHandler({
    env: {},
    generateAi: async () => ({ ok: true, reply: '견적 안내입니다.', provider: 'fake' }),
    now: () => NOW,
  });
  const res = fakeRes();
  await quote.handle(fakeReq({ query: { mode: 'ai' }, body: { messages: [{ role: 'user', content: 'B2B 100장?' }] } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.match(res.body.reply, /견적/);
});

test('korual-ai UI ships on product and home pages, with build and rewrite wiring', async () => {
  const product = await readFile(new URL('../product.html', import.meta.url), 'utf8');
  const index = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const script = await readFile(new URL('../korual-ai.js', import.meta.url), 'utf8');
  const build = await readFile(new URL('../build.mjs', import.meta.url), 'utf8');
  const vercel = await readFile(new URL('../vercel.json', import.meta.url), 'utf8');
  assert.match(product, /\/korual-ai\.js/);
  assert.match(index, /\/korual-ai\.js/);
  assert.match(script, /fetch\(ENDPOINT/);
  assert.match(script, /korual_ai_messages_v1/);
  assert.match(build, /'korual-ai\.js'/);
  assert.match(vercel, /"source": "\/api\/ai"/);
  assert.match(vercel, /\/api\/quote\?mode=ai/);
  const aiHtml = await readFile(new URL('../ai.html', import.meta.url), 'utf8');
  const aiJs = await readFile(new URL('../ai.js', import.meta.url), 'utf8');
  const aiCss = await readFile(new URL('../ai.css', import.meta.url), 'utf8');
  assert.match(aiHtml, /\/ai\.css/);
  assert.match(aiHtml, /\/ai\.js/);
  assert.match(aiHtml, /id="aiMessages"/);
  assert.match(aiJs, /fetch\(ENDPOINT/);
  assert.match(aiJs, /다시 시도/);
  assert.match(aiCss, /@media\(max-width:640px\)/);
  assert.match(vercel, /"source": "\/ai"/);
});

test('AI blocks sensitive PII before external provider', async () => {
  const { normalizeAiMessages, containsSensitivePii } = await import('../lib/korual-ai.mjs');
  assert.equal(containsSensitivePii('제 번호는 010-1234-5678입니다'), true);
  assert.equal(containsSensitivePii('test@example.com'), true);
  assert.equal(containsSensitivePii('호텔 타월 B2B 100장 단가'), false);
  const r = normalizeAiMessages({ messages: [{ role: 'user', content: '주민번호 900101-1234567' }] });
  assert.equal(r.error, 'PII_BLOCKED');
});
