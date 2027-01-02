/**
 * KORUAL remote MCP endpoint — Streamable-HTTP style JSON-RPC for Claude connectors.
 * Read-only tools only; no secrets, writes, or outbound user data.
 */
import { loadPublicCatalog } from './catalog-inventory.mjs';
import { createApiRateLimiter } from './api-rate-limit.mjs';
import { clientIp } from './api-contract.mjs';

export const MCP_SERVER = Object.freeze({ name: 'korual-mcp', version: '1.0.0' });
export const SITE_URL = 'https://korual-control-center.vercel.app';

export const MCP_TOOLS = Object.freeze([
  {
    name: 'korual_catalog',
    description: 'KORUAL 호텔 타월의 공개 카탈로그(구성·가격·재고·B2B 안내)를 조회한다. sku를 주면 해당 구성만 필터한다.',
    inputSchema: { type: 'object', properties: { sku: { type: 'string', description: '예: P000000N 또는 P000000N-2' } } },
  },
  {
    name: 'korual_site_status',
    description: 'KORUAL 플랫폼의 공개 상태와 버전을 확인한다.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'korual_b2b_guide',
    description: 'KORUAL B2B 호텔·숙소 납품의 안내와 견적 요청 방법을 확인한다. 수량별 예상 금액은 korual_quote_estimate로 계산할 수 있다.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'korual_quote_estimate',
    description: '수량(장)을 주면 공개 B2B 단가표에서 해당 수량의 단가·총액을 계산해 준다. 단가표에 없는 수량은 가까운 아래·위 단가표 수량(lower_tier·higher_tier)을 참고로 알려 주고 견적 요청을 안내한다.',
    inputSchema: {
      type: 'object',
      properties: { quantity: { type: 'integer', minimum: 1, description: '호텔 타월 수량(장). 예: 100' } },
      required: ['quantity'],
    },
  },
]);

function textResult(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    isError,
  };
}

function pickCatalog(catalog) {
  // Public catalog only; strip internal/source fields defensively.
  const copy = JSON.parse(JSON.stringify(catalog || {}));
  delete copy.price_source;
  delete copy.economics;
  delete copy.margin;
  delete copy.cost;
  return copy;
}

const QUOTE_URL = SITE_URL + '/product#quoteForm';
const QUOTE_NOTICE = '정확한 견적·납기는 담당자 확인 후 확정됩니다.';

/** [quantity, amount]만 양의 정수로 추린 공개 B2B 단가표. 원가·마진은 읽지 않는다. */
function publicTiers(catalog) {
  const raw = Array.isArray(catalog?.b2b?.tiers) ? catalog.b2b.tiers : [];
  const tiers = [];
  for (const tier of raw) {
    if (!tier || typeof tier !== 'object') continue;
    const quantity = Number(tier.quantity);
    const amount = Number(tier.amount);
    if (!Number.isSafeInteger(quantity) || quantity < 1) continue;
    if (!Number.isSafeInteger(amount) || amount < 1) continue;
    tiers.push({ quantity, amount });
  }
  return tiers;
}

export function createKorualMcpHandler(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || ((...a) => globalThis.fetch(...a));
  const loadCatalog = options.loadCatalog || (() => loadPublicCatalog({ env, fetchImpl }));
  const limiter = options.limiter || createApiRateLimiter({ env, surface: 'mcp', fetchImpl });

  async function callTool(name, args = {}) {
    if (name === 'korual_catalog') {
      const catalog = pickCatalog(await loadCatalog());
      const sku = typeof args.sku === 'string' ? args.sku.trim() : '';
      if (sku) {
        if (Array.isArray(catalog.variants)) {
          const filtered = catalog.variants.filter((v) => v && v.sku === sku);
          catalog.variants = filtered;
          if (filtered.length === 0 && Array.isArray(catalog.b2b?.tiers)) {
            catalog.b2b = Object.assign({}, catalog.b2b, { sku_matched: false });
          }
        }
        catalog.filter = { sku };
      }
      return textResult({ ok: true, catalog });
    }
    if (name === 'korual_quote_estimate') {
      const quantity = args.quantity;
      if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1) {
        return textResult({ ok: false, error: 'INVALID_QUANTITY' }, true);
      }
      const catalog = pickCatalog(await loadCatalog());
      const tiers = publicTiers(catalog);
      const match = tiers.find((tier) => tier.quantity === quantity);
      if (match) {
        return textResult({
          ok: true,
          matched: true,
          quantity: match.quantity,
          amount: match.amount,
          per_unit: Math.round(match.amount / match.quantity),
          vat: '별도',
          shipping: '포함',
          notice: QUOTE_NOTICE,
          quote_url: QUOTE_URL,
        });
      }
      // 단가표 밖 수량: 가까운 아래·위 단가표 수량을 참고로만 알려 주고, 이 수량의
      // 금액은 임의로 계산하지 않는다(가까운 수량으로 올리거나 내리지 않음).
      const sorted = tiers.slice().sort((a, b) => a.quantity - b.quantity);
      let lower = null;
      let higher = null;
      for (const tier of sorted) {
        if (tier.quantity < quantity) lower = tier;
        else if (tier.quantity > quantity && higher === null) higher = tier;
      }
      const tierRef = (tier) => (tier ? { quantity: tier.quantity, amount: tier.amount, per_unit: Math.round(tier.amount / tier.quantity) } : null);
      const tierTable = sorted.map((tier) => tier.quantity).join('·');
      const message = tierTable
        ? '단가표(' + tierTable + '장)에 없는 수량입니다. 임의로 가까운 수량의 단가를 적용하지 않으며, 견적은 B2B 견적 요청으로 접수해 주세요.'
        : '단가표를 불러오지 못해 이 수량의 단가를 계산할 수 없습니다. B2B 견적 요청으로 접수해 주세요.';
      return textResult({
        ok: true,
        matched: false,
        quantity,
        lower_tier: tierRef(lower),
        higher_tier: tierRef(higher),
        available_tiers: tiers,
        message,
        quote_url: QUOTE_URL,
      });
    }
    if (name === 'korual_b2b_guide') {
      const catalog = pickCatalog(await loadCatalog());
      return textResult({
        ok: true,
        brand: 'KORUAL',
        summary: '호텔·숙소용 호텔 타월 B2B 납품. 수량별 단가표와 견적 접수는 공식 사이트의 B2B 견적 폼을 이용합니다. 수량별 예상 금액은 korual_quote_estimate 도구로 계산할 수 있습니다.',
        b2b: catalog.b2b || null,
        url: SITE_URL + '/product#quoteForm',
        notice: '정확한 단가·납기·재고는 담당자 확인 후 확정됩니다.',
      });
    }
    if (name === 'korual_site_status') {
      return textResult({
        ok: true,
        service: 'korual',
        url: SITE_URL + '/',
        pages: {
          product: SITE_URL + '/product',
          ai: SITE_URL + '/ai',
          llms: SITE_URL + '/llms.txt',
        },
        endpoints: {
          catalog: SITE_URL + '/api/catalog',
          feed: SITE_URL + '/api/catalog/feed',
          ai: SITE_URL + '/api/ai',
        },
      });
    }
    throw new Error('UNKNOWN_TOOL');
  }

  async function handle(req, res) {
    res.setHeader?.('Cache-Control', 'no-store');
    res.setHeader?.('Access-Control-Allow-Origin', '*');
    res.setHeader?.('Access-Control-Allow-Headers', 'content-type, authorization, mcp-session-id');
    res.setHeader?.('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (req.method === 'GET') {
      return res.status(200).json({ ok: true, service: 'korual-mcp', transport: 'streamable-http', tools: MCP_TOOLS.map((t) => t.name) });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'METHOD_NOT_ALLOWED' });

    const verdict = await limiter.hit('mcp:' + clientIp(req), 1);
    if (!verdict.allowed) {
      res.setHeader?.('Retry-After', String(verdict.retryAfterSeconds));
      return res.status(429).json({ jsonrpc: '2.0', error: { code: -32000, message: 'RATE_LIMITED' }, id: null });
    }

    const msg = typeof req.body === 'object' && req.body && !Array.isArray(req.body) ? req.body : null;
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return res.status(400).json({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null });
    }
    let serialized = '';
    try { serialized = JSON.stringify(msg); } catch { serialized = ''; }
    if (serialized.length > 32768) {
      return res.status(413).json({ jsonrpc: '2.0', error: { code: -32001, message: 'REQUEST_TOO_LARGE' }, id: msg.id ?? null });
    }
    const { id, method, params = {} } = msg;
    if (params !== null && (typeof params !== 'object' || Array.isArray(params))) {
      return res.status(400).json({ jsonrpc: '2.0', error: { code: -32602, message: 'INVALID_PARAMS' }, id: id ?? null });
    }

    if (method === 'initialize') {
      return res.status(200).json({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params.protocolVersion || '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: MCP_SERVER,
        },
      });
    }
    if (method === 'notifications/initialized') return res.status(202).end();
    if (method === 'ping') return res.status(200).json({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') {
      return res.status(200).json({ jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } });
    }
    if (method === 'tools/call') {
      if (typeof params.name !== 'string' || !MCP_TOOLS.some((t) => t.name === params.name)) {
        return res.status(200).json({ jsonrpc: '2.0', id, result: textResult({ ok: false, error: 'UNKNOWN_TOOL' }, true) });
      }
      if (params.arguments !== undefined && params.arguments !== null && (typeof params.arguments !== 'object' || Array.isArray(params.arguments))) {
        return res.status(200).json({ jsonrpc: '2.0', id, result: textResult({ ok: false, error: 'INVALID_ARGUMENTS' }, true) });
      }
      try {
        const result = await callTool(params.name, params.arguments || {});
        return res.status(200).json({ jsonrpc: '2.0', id, result });
      } catch (error) {
        return res.status(200).json({
          jsonrpc: '2.0', id,
          result: textResult({ ok: false, error: String(error?.message || 'TOOL_FAILED') }, true),
        });
      }
    }
    if (id === undefined) return res.status(202).end();
    return res.status(200).json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  }

  return { handle };
}

export function createDefaultMcpHandler(options = {}) {
  return createKorualMcpHandler(options);
}
