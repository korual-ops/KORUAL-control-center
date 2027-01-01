/* 플랫폼 연동 현황 — 운영자가 /cc에서 AI·메신저·데이터 연결 설정 여부를 본다.
 *
 * 이 모듈은 "연결됐다"고 과장하지 않는다. 비밀값의 존재 여부만 확인해
 * CONNECTED(필수 환경변수가 모두 있음) 또는 NOT_CONFIGURED로 답하고,
 * 값 자체(키·토큰·비밀번호)는 절대 응답에 싣지 않는다.
 * 외부 API를 직접 호출해 유효성을 검증하지는 않으므로 note에 그 한계를 적는다.
 */

export const INTEGRATION_GROUP_DEFS = Object.freeze([
  Object.freeze({
    id: 'ai',
    label: 'AI',
    items: Object.freeze([
      Object.freeze({ id: 'openai', name: 'ChatGPT (OpenAI)', all: Object.freeze(['OPENAI_API_KEY']), note: '운영 AI 라우터와 플랫폼이 같은 키를 쓰도록 등록' }),
      Object.freeze({ id: 'gemini', name: 'Gemini (Google)', all: Object.freeze(['GEMINI_API_KEY']), note: '무료 등급 키 · 운영 AI 라우터 연결' }),
      Object.freeze({ id: 'anthropic', name: 'Claude (Anthropic)', all: Object.freeze(['ANTHROPIC_API_KEY']), note: '운영 AI 라우터 연결 키' }),
    ]),
  }),
  Object.freeze({
    id: 'messaging',
    label: '메시지',
    items: Object.freeze([
      Object.freeze({
        id: 'telegram',
        name: '텔레그램',
        all: Object.freeze(['TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET']),
        note: '웹훅 /api/telegram 수신 · 5분 주문·견적 워커',
      }),
      Object.freeze({
        id: 'wecom',
        name: '기업위챗',
        all: Object.freeze(['WECOM_CALLBACK_TOKEN', 'WECOM_ENCODING_AES_KEY', 'WECOM_ALLOWED_USERID']),
        note: '콜백 /api/wecom 등록 · 상시 수신은 외부 장기 연결 리스너가 담당',
      }),
    ]),
  }),
  Object.freeze({
    id: 'public_api',
    label: '공개 API',
    items: Object.freeze([
      Object.freeze({ id: 'remote_mcp', name: '원격 MCP', all: Object.freeze([]), note: 'Claude 원격 커넥터 /api/mcp · 읽기 전용 도구' }),
      Object.freeze({ id: 'public_catalog', name: '공개 카탈로그', all: Object.freeze([]), note: '/api/catalog · /api/catalog/feed' }),
      Object.freeze({ id: 'korual_ai', name: 'KORUAL AI 상담', all: Object.freeze([]), any: Object.freeze(['OPENAI_API_KEY', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY']), note: '/api/ai · 외부 AI 제공자 1개 이상' }),
    ]),
  }),
  Object.freeze({
    id: 'data',
    label: '데이터',
    items: Object.freeze([
      Object.freeze({
        id: 'google_sheets',
        name: 'Google Sheets · Apps Script',
        all: Object.freeze(['KORUAL_GAS_URL', 'KORUAL_GAS_SECRET']),
        note: '운영시트 요약·자동화 게이트웨이',
      }),
      Object.freeze({
        id: 'supabase',
        name: 'Supabase',
        all: Object.freeze(['SUPABASE_URL']),
        any: Object.freeze(['SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_KEY']),
        note: '운영자 BFF 세션·파일럿 로그·인박스 저장소',
      }),
    ]),
  }),
  Object.freeze({
    id: 'sourcing',
    label: '소싱',
    items: Object.freeze([
      Object.freeze({
        id: 'alibaba',
        name: 'Alibaba.com Open Platform',
        all: Object.freeze(['ALIBABA_APP_KEY', 'ALIBABA_APP_SECRET']),
        note: 'Buyer Procurement Solution · 콜백 /api/alibaba/callback · 프로필 심사(2~5영업일) 후 App Key 발급',
      }),
    ]),
  }),
]);

function isIso(value) {
  if (typeof value === 'string') return value;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
  return new Date().toISOString();
}

function isSet(env, key) {
  const value = env && typeof env === 'object' ? env[key] : '';
  return typeof value === 'string' && value.trim().length > 0;
}

/** 필수 키가 모두 있고 any가 있으면 그중 하나 이상이 있는지. */
export function integrationConfigured(def, env) {
  if (!def || typeof def !== 'object') return false;
  const all = Array.isArray(def.all) ? def.all : [];
  const any = Array.isArray(def.any) ? def.any : [];
  if (!all.every(function (key) { return isSet(env, key); })) return false;
  if (any.length > 0 && !any.some(function (key) { return isSet(env, key); })) return false;
  return true;
}

/**
 * 연동 현황을 만든다. 응답에는 불리언·상태·설명만 들어가고 비밀값은 없다.
 * @param {object} env 환경변수 객체
 * @param {Date|number|string} [now]
 */
export function buildIntegrationStatusView(env, now) {
  const checkedAt = isIso(now);
  let connected = 0;
  let total = 0;
  const groups = INTEGRATION_GROUP_DEFS.map(function (group) {
    const items = group.items.map(function (item) {
      total += 1;
      const configured = integrationConfigured(item, env);
      if (configured) connected += 1;
      return {
        id: item.id,
        name: item.name,
        status: configured ? 'CONNECTED' : 'NOT_CONFIGURED',
        configured: configured,
        note: item.note || '',
      };
    });
    return { id: group.id, label: group.label, items: items };
  });
  return {
    ok: true,
    checked_at: checkedAt,
    groups: groups,
    summary: { connected: connected, total: total, not_configured: total - connected },
  };
}

/** 로더가 없거나 실패했을 때의 빈 상태. */
export function emptyIntegrationStatusView(reason, now) {
  const checkedAt = isIso(now);
  return {
    ok: false,
    reason: typeof reason === 'string' && reason ? reason : 'INTEGRATION_STATUS_UNAVAILABLE',
    checked_at: checkedAt,
    groups: [],
    summary: { connected: 0, total: 0, not_configured: 0 },
  };
}

/** 운영자 라우트에서 부르는 로더. */
export async function loadIntegrationStatusView(options) {
  const config = options || {};
  return buildIntegrationStatusView(config.env || process.env, config.now);
}
