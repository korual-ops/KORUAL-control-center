/* KORUAL operator BFF (#28).
 * Host-agnostic router: the same module runs inside Express (server.js) or a
 * thin serverless adapter. It owns the only path that may read
 * KORUAL_INTERNAL_API_TOKEN and call /api/korual on behalf of a browser.
 *
 * Request pipeline for every operator call:
 *   feature flag → origin → custom header → session → CSRF → rate limit
 *   → policy → payload allowlist → audit → gateway → response allowlist
 */

import express from 'express';
import {
  cookieName, csrfCookieName, cookieOptions, csrfCookieOptions, clearCookieOptions,
  createSession, loadSession, touchSession, revokeSession, csrfMatches
} from './operator-session.mjs';
import { authorize, capabilitiesFor, maskRecords, isOperatorRole, maskPhone } from './operator-policy.mjs';
import { writeAudit, requireAudit, completeAudit } from './operator-audit.mjs';
import { createOperatorLimiters, OPERATOR_LIMITS } from './operator-rate-limit.mjs';
import { createSupabaseIdempotencyStore, createMemoryIdempotencyStore } from '../idempotency-store.mjs';
import { idempotency } from '../idempotency-middleware.mjs';
import { normalizeKey } from '../idempotency.mjs';
import { sanitizeAutomationPayload, callAutomationGateway, whitelistResponse } from './operator-gateway.mjs';
import { buildOrderPayload } from './order-intake.mjs';
import { QUOTE_STATUSES, isQuoteCode, parseQuoteUpdate, planQuoteUpdate } from './quote-reply.mjs';
import { operatorCatalog } from '../catalog.mjs';
import { emptyPilotLogView } from '../pilot-log.mjs';
import { emptyAuditLogView } from '../audit-log.mjs';
import { emptyShopifyStatusView } from '../shopify-status.mjs';
import { emptyMarketSnapshotsView } from '../market-snapshots.mjs';
import {
  emptyRestockWaitlistView,
  parseRestockId,
  parseRestockActionBody,
  planRestockTransition,
  normalizeRestockRows,
  RESTOCK_WAITLIST_TABLE,
  RESTOCK_WAITLIST_SELECT
} from '../restock-waitlist.mjs';
import { emptyIntegrationStatusView } from '../integration-status.mjs';

const MAX_BODY_BYTES = 64 * 1024;
const MAX_SESSION_BODY_BYTES = 8 * 1024;

/**
 * Whether a thrown error means "the body was not JSON the caller promised".
 *
 * Express body-parser says so with `entity.parse.failed`; on Vercel the runtime
 * has already read the body before the handler (PR #69) and, when the stream is
 * left drained, body-parser throws `stream.not.readable` (PR #71). The live
 * check after #71 (2026-12-18) showed a third shape: the runtime defines
 * `req.body` as a lazy getter and malformed JSON throws its `ApiError` out of
 * it. That class is `class ApiError extends Error { constructor(s, m) { super(m);
 * this.statusCode = s; } }` — it sets no `name` (so `name === 'Error'`), and has
 * no `status`, no `type`, and is not a SyntaxError. Matching on `name` missed it
 * (PR #73), so the shape is matched by what the runtime actually sets: a 400
 * `statusCode` with a JSON-parse message. body-parser touches the getter
 * (`req.body = req.body || {}`) and the throw lands in our error handler, so it
 * must be recognised here or it answers 500.
 */
export function isInvalidJsonBodyError(error) {
  if (!error) return false;
  if (error.type === 'entity.parse.failed' || (error instanceof SyntaxError && error.status === 400)) return true;
  if (error.type === 'stream.not.readable' || error.code === 'ERR_STREAM_PREMATURE_CLOSE' || error.code === 'ERR_STREAM_DESTROYED') return true;
  const statusCode = Number(error.statusCode ?? error.status);
  if (statusCode === 400) {
    return /invalid json|unexpected token|unexpected end of json/i.test(String(error.message || ''));
  }
  return false;
}

function parsedBodyBytes(req) {
  if (req.body === undefined || req.body === null) return 0;
  try {
    return Buffer.byteLength(JSON.stringify(req.body), 'utf8');
  } catch (error) {
    return MAX_BODY_BYTES + 1;
  }
}

// Writes that reach Apps Script twice would duplicate a sheet row. Reads and the
// sync actions are naturally repeatable, so the header is optional there.
const MUTATING_ACTIONS = Object.freeze(['createRecord', 'updateRecord', 'deleteRecord']);

function listFromEnv(value) {
  return String(value || '').split(',').map(function (item) { return item.trim(); }).filter(Boolean);
}

/**
 * `https://admin.example/x?y` → `https://admin.example`. Null for anything that is
 * not an http(s) URL, including the `null` origin a sandboxed frame sends.
 */
function originOf(value) {
  try {
    const parsed = new URL(String(value));
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch (error) {
    return null;
  }
}

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length) return forwarded.split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function publicUser(profile) {
  return {
    id: profile.id,
    username: profile.display_name || profile.email,
    display_name: profile.display_name || profile.email,
    role: String(profile.role || '').toUpperCase()
  };
}

/**
 * @param {object} options
 * @param {object} options.db                     Supabase service-role client.
 * @param {Function} options.authenticate         async ({username,password,ip,userAgent}) => {ok, profile} | {ok:false,status,code,extra}
 * @param {Function} options.getProfileById       async (id) => profile | null
 * @param {object} [options.env]                  Environment source (default process.env).
 * @param {Function} [options.now]                Clock, ms.
 * @param {Function} [options.gateway]            Upstream caller (default callAutomationGateway).
 * @param {object} [options.limits]               Limiter overrides (tests).
 * @param {string} [options.rateLimitMode]        'postgres' for the shared counter, otherwise process-local.
 * @param {object} [options.limiters]             Pre-built limiter set (tests).
 * @param {Function} [options.log]                Logger (default console).
 * @param {Function} [options.loadCatalog]        async () => operator catalogue payload. Defaults to the static catalogue;
 *                                                hosts pass the inventory-overlay loader (catalog-inventory.mjs).
 * @param {Function} [options.loadPilotLog]       async () => pilot log payload (최근 20건 + 이유 코드).
 *                                                Hosts pass pilot-log.mjs's loadPilotLogView; missing = empty list.
 * @param {Function} [options.loadAuditLog]       async () => operator audit log payload (최근 20건 + 이유 코드).
 *                                                Hosts pass audit-log.mjs's loadAuditLogView; missing = empty list.
 * @param {Function} [options.loadShopifyStatus]  async () => Shopify 연동 현황 스냅샷 + 이유 코드.
 *                                                Hosts pass shopify-status.mjs's loadShopifyStatusView; missing = 숫자 없음.
 * @param {Function} [options.loadMarketSnapshots] async () => 외부 자료 스냅샷 최근 7일 + 이유 코드.
 *                                                Hosts pass market-snapshots.mjs's loadMarketSnapshotsView; missing = 빈 목록.
 * @param {Function} [options.loadRestockWaitlist] async () => 재입고 알림 대기 현황 + 이유 코드.
 *                                                Hosts pass restock-waitlist.mjs's loadRestockWaitlistView; missing = available:false 빈 상태.
 * @param {Function} [options.loadIntegrationStatus] async () => AI·메신저·데이터 연동 설정 현황.
 *                                                Hosts pass integration-status.mjs's loadIntegrationStatusView; missing = ok:false 빈 상태.
 */
export function createOperatorRouter(options) {
  const config = options || {};
  const db = config.db;
  const loadCatalog = typeof config.loadCatalog === 'function' ? config.loadCatalog : null;
  const loadPilotLog = typeof config.loadPilotLog === 'function' ? config.loadPilotLog : null;
  const loadAuditLog = typeof config.loadAuditLog === 'function' ? config.loadAuditLog : null;
  const loadShopifyStatus = typeof config.loadShopifyStatus === 'function' ? config.loadShopifyStatus : null;
  const loadMarketSnapshots = typeof config.loadMarketSnapshots === 'function' ? config.loadMarketSnapshots : null;
  const loadRestockWaitlist = typeof config.loadRestockWaitlist === 'function' ? config.loadRestockWaitlist : null;
  const loadIntegrationStatus = typeof config.loadIntegrationStatus === 'function' ? config.loadIntegrationStatus : null;
  const env = config.env || process.env;
  const clock = config.now || function () { return Date.now(); };
  const gateway = config.gateway || callAutomationGateway;
  const log = config.log || console;
  const authenticate = config.authenticate;
  const getProfileById = config.getProfileById;
  const limits = Object.assign({}, OPERATOR_LIMITS, config.limits || {});

  // A serverless deployment has many instances, so the default (process-local)
  // bucket cannot hold a quota. KORUAL_OPERATOR_RATE_LIMIT=postgres moves the
  // counters into public.operator_rate_windows; the router awaits either kind.
  const limiterSet = config.limiters || createOperatorLimiters({
    db: db,
    mode: config.rateLimitMode || env.KORUAL_OPERATOR_RATE_LIMIT,
    limits: limits,
    log: log
  });
  const ipLimiter = limiterSet.ip;
  const operatorLimiter = limiterSet.operator;
  const sessionLimiter = limiterSet.session;
  const accountLimiter = limiterSet.account;
  const syncLimiter = limiterSet.sync;

  const idempotencyStore = config.idempotencyStore || (db
    ? createSupabaseIdempotencyStore({ db: db, log: log })
    : createMemoryIdempotencyStore());
  const requireIdempotency = String(env.KORUAL_OPERATOR_REQUIRE_IDEMPOTENCY || '') === 'true';
  const mutationGuard = idempotency({
    scope: function (req) {
      const target = String(req.params.action || req.path || '');
      return 'operator:' + (req.operator ? req.operator.session.id : 'anonymous') + ':' + target;
    },
    store: idempotencyStore
  });

  const router = express.Router();

  function enabled() {
    return String(env.KORUAL_OPERATOR_BFF_ENABLED || '') === 'true';
  }

  // Hits may come from a process-local Map (sync) or a shared Postgres counter
  // (promise). Always awaiting keeps one call site for both.
  async function takeHit(limiter, key, cost) {
    return limiter.hit(key, cost);
  }

  function sendLimited(res, hit) {
    res.set('Retry-After', String(hit.retryAfterSeconds));
    return res.status(429).json({ ok: false, error: 'RATE_LIMITED', retry_after_seconds: hit.retryAfterSeconds });
  }

  function originAllowed(req) {
    // Compared as origins, never as string prefixes: ALLOWED_ORIGINS
    // `https://admin.example` must not admit a Referer from
    // `https://admin.example.evil.test`, which `referer.indexOf(item) === 0`
    // accepted (2026-12-17). An entry with a path is reduced to its origin too.
    const allowed = listFromEnv(env.ALLOWED_ORIGINS).map(function (item) {
      return originOf(item) || item.replace(/\/+$/, '');
    });
    const sameHost = function (value) {
      try {
        const parsed = new URL(value);
        return parsed.host === req.get('host');
      } catch (error) {
        return false;
      }
    };
    const origin = req.get('origin');
    if (origin) {
      const resolved = originOf(origin);
      if (!resolved) return false;
      return allowed.indexOf(resolved) !== -1 || sameHost(origin);
    }
    const referer = req.get('referer');
    if (referer) {
      const resolved = originOf(referer);
      if (!resolved) return false;
      return allowed.indexOf(resolved) !== -1 || sameHost(referer);
    }
    // No browser origin context (server-to-server, curl, smoke test). CSRF still applies.
    return true;
  }

  async function auditDenied(req, action, entity, recordId, outcome, statusCode, payload) {
    return writeAudit(db, {
      actorUserId: req.operator ? req.operator.user.id : null,
      actorRole: req.operator ? req.operator.role : null,
      sessionRowId: req.operator ? req.operator.session.id : null,
      action: action,
      entity: entity,
      recordId: recordId,
      outcome: outcome,
      statusCode: statusCode,
      payload: payload,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || null
    });
  }

  async function executeAutomation(req, res, action, payloadInput, envelope) {
    const sanitized = sanitizeAutomationPayload(action, payloadInput);
    if (!sanitized.ok) {
      await auditDenied(req, action, null, null, 'invalid', 400, payloadInput);
      return res.status(400).json({ ok: false, error: sanitized.code });
    }
    const guard = authorize({ role: req.operator.role, op: action, entity: sanitized.entity });
    if (!guard.ok) {
      await auditDenied(req, action, sanitized.entity, sanitized.recordId, 'denied', 403, sanitized.payload);
      return res.status(403).json({ ok: false, error: guard.code });
    }
    if (action.indexOf('sync') === 0) {
      const hit = await takeHit(syncLimiter, req.operator.session.id);
      if (!hit.allowed) {
        await auditDenied(req, action, null, null, 'denied', 429, sanitized.payload);
        return sendLimited(res, hit);
      }
    }

    const destructive = action === 'deleteRecord';
    const auditInput = {
      actorUserId: req.operator.user.id,
      actorRole: req.operator.role,
      sessionRowId: req.operator.session.id,
      action: action,
      entity: sanitized.entity,
      recordId: sanitized.recordId,
      outcome: 'allowed',
      payload: sanitized.payload,
      changedKeys: sanitized.changedKeys,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || null
    };

    let audit;
    try {
      audit = destructive ? await requireAudit(db, auditInput) : await writeAudit(db, auditInput);
    } catch (error) {
      return res.status(503).json({ ok: false, error: 'AUDIT_UNAVAILABLE' });
    }
    const auditId = audit && audit.ok ? audit.id : null;

    try {
      const upstream = await gateway(action, sanitized.payload, { env: env });
      await completeAudit(db, auditId, {
        statusCode: upstream.status,
        upstreamStatus: upstream.status,
        latencyMs: upstream.latencyMs,
        outcome: upstream.status >= 500 ? 'upstream_error' : 'allowed'
      });
      if (upstream.status === 401) {
        return res.status(502).json({ ok: false, error: 'GATEWAY_UNAUTHORIZED' });
      }
      const body = whitelistResponse(upstream.body);
      // `envelope` is built by this router (never by the browser): the order id
      // it wrote, for the caller to quote back. Every other field still comes
      // from the upstream allowlist only.
      if (envelope && body && typeof body === 'object' && !Array.isArray(body)) {
        Object.assign(body, envelope);
      }
      if (sanitized.entity && guard.mask.length) {
        if (Array.isArray(body.records)) body.records = maskRecords(sanitized.entity, body.records, guard.mask);
        if (Array.isArray(body.data)) body.data = maskRecords(sanitized.entity, body.data, guard.mask);
      }
      const status = upstream.status >= 500 ? 502 : upstream.status;
      return res.status(status).json(body);
    } catch (error) {
      await completeAudit(db, auditId, { statusCode: 502, outcome: 'upstream_error', latencyMs: error && error.latencyMs });
      if (error && error.code === 'INTERNAL_AUTH_NOT_CONFIGURED') {
        return res.status(503).json({ ok: false, error: 'INTERNAL_AUTH_NOT_CONFIGURED' });
      }
      return res.status(502).json({ ok: false, error: (error && error.code) || 'UPSTREAM_UNAVAILABLE' });
    }
  }

  router.use(function noStore(_req, res, next) {
    res.set('Cache-Control', 'private, no-store');
    res.set('Pragma', 'no-cache');
    next();
  });

  router.use(function featureFlag(_req, res, next) {
    if (!enabled()) return res.status(503).json({ ok: false, error: 'BFF_DISABLED' });
    return next();
  });

  router.use(function originGuard(req, res, next) {
    if (!originAllowed(req)) return res.status(403).json({ ok: false, error: 'ORIGIN_NOT_ALLOWED' });
    return next();
  });

  router.use(function operatorHeader(req, res, next) {
    if (req.get('x-korual-operator') !== '1') return res.status(403).json({ ok: false, error: 'OPERATOR_HEADER_REQUIRED' });
    if (Number(req.get('content-length') || 0) > MAX_BODY_BYTES || parsedBodyBytes(req) > MAX_BODY_BYTES) {
      return res.status(413).json({ ok: false, error: 'PAYLOAD_TOO_LARGE' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'DELETE' && !req.is('application/json')) {
      return res.status(415).json({ ok: false, error: 'JSON_REQUIRED' });
    }
    return next();
  });

  router.use(async function ipLimit(req, res, next) {
    let hit;
    try {
      hit = await takeHit(ipLimiter, 'ip:' + clientIp(req));
    } catch (error) {
      return next(error);
    }
    if (!hit.allowed) return sendLimited(res, hit);
    return next();
  });

  router.post('/session', express.json({ limit: '8kb' }), async function login(req, res) {
    if (parsedBodyBytes(req) > MAX_SESSION_BODY_BYTES) {
      return res.status(413).json({ ok: false, error: 'PAYLOAD_TOO_LARGE' });
    }
    const ip = clientIp(req);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const username = String(body.username || '').trim().slice(0, 200);
    const password = typeof body.password === 'string' ? body.password : '';
    const ipHit = await takeHit(sessionLimiter, 'session:' + ip);
    if (!ipHit.allowed) return sendLimited(res, ipHit);
    if (!username || !password) return res.status(400).json({ ok: false, error: 'MISSING_CREDENTIALS' });

    let result;
    try {
      result = await authenticate({ username: username, password: password, ip: ip, userAgent: req.get('user-agent') || null });
    } catch (error) {
      log.error('KORUAL operator login failed:', error && error.message ? error.message : 'unknown');
      return res.status(500).json({ ok: false, error: 'LOGIN_FAILED' });
    }
    if (!result || !result.ok) {
      const accountHit = await takeHit(accountLimiter, 'account:' + username.toLowerCase());
      if (!accountHit.allowed) return sendLimited(res, accountHit);
      const failure = result || { status: 401, code: 'LOGIN_FAILED' };
      return res.status(failure.status || 401).json(Object.assign({ ok: false, error: failure.code || 'LOGIN_FAILED' }, failure.extra || {}));
    }

    const profile = result.profile;
    if (!profile || !profile.active) return res.status(403).json({ ok: false, error: 'ACCOUNT_INACTIVE' });
    if (!isOperatorRole(profile.role)) return res.status(403).json({ ok: false, error: 'ROLE_NOT_OPERATOR' });

    let issued;
    try {
      issued = await createSession(db, {
        userId: profile.id,
        role: profile.role,
        ip: ip,
        userAgent: req.get('user-agent') || null,
        now: clock()
      });
    } catch (error) {
      log.error('KORUAL operator session issue failed:', error && error.message ? error.message : 'unknown');
      return res.status(503).json({ ok: false, error: 'SESSION_STORE_FAILED' });
    }

    res.cookie(cookieName(env), issued.token, cookieOptions(issued.idleSeconds, env));
    res.cookie(csrfCookieName(env), issued.csrf, csrfCookieOptions(issued.idleSeconds, env));
    const capabilities = capabilitiesFor(profile.role);
    return res.json({
      ok: true,
      user: Object.assign(publicUser(profile), { capabilities: capabilities.actions }),
      csrf_token: issued.csrf,
      // The same object GET /session reads. Without it a login answer says which
      // actions a role has but not which entities, and the console cannot tell
      // an ADMIN from a role that may only read (2026-12-15).
      capabilities: capabilities,
      expires_at: new Date(clock() + issued.idleSeconds * 1000).toISOString()
    });
  });

  router.use(async function requireSession(req, res, next) {
    const cookies = req.cookies || {};
    let loaded;
    try {
      loaded = await loadSession(db, cookies[cookieName(env)], clock());
    } catch (error) {
      log.error('KORUAL operator session lookup failed:', error && error.message ? error.message : 'unknown');
      return res.status(503).json({ ok: false, error: 'SESSION_LOOKUP_FAILED' });
    }
    if (!loaded.ok) {
      const status = loaded.code === 'SESSION_LOOKUP_FAILED' ? 503 : 401;
      return res.status(status).json({ ok: false, error: loaded.code });
    }
    let profile;
    try {
      profile = await getProfileById(loaded.session.user_id);
    } catch (error) {
      return res.status(503).json({ ok: false, error: 'PROFILE_LOOKUP_FAILED' });
    }
    if (!profile || !profile.active) {
      await revokeSession(db, loaded.session.id, 'account_inactive', clock());
      return res.status(403).json({ ok: false, error: 'ACCOUNT_INACTIVE' });
    }
    if (!isOperatorRole(profile.role)) {
      await revokeSession(db, loaded.session.id, 'role_unknown', clock());
      return res.status(403).json({ ok: false, error: 'ROLE_UNKNOWN' });
    }
    req.operator = { session: loaded.session, user: profile, role: String(profile.role).toUpperCase() };
    try {
      await touchSession(db, loaded.session, clock());
    } catch (error) {
      // A failed last-seen write must not fail the request; expiry still applies.
    }
    return next();
  });

  router.use(function csrfGuard(req, res, next) {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (!csrfMatches(req.operator.session, req.get('x-korual-csrf'))) {
      return res.status(403).json({ ok: false, error: 'CSRF_INVALID' });
    }
    return next();
  });

  router.use(async function sessionLimit(req, res, next) {
    let hit;
    try {
      hit = await takeHit(operatorLimiter, 'session-row:' + req.operator.session.id);
    } catch (error) {
      return next(error);
    }
    if (!hit.allowed) return sendLimited(res, hit);
    return next();
  });

  router.get('/session', function readSession(req, res) {
    const capabilities = capabilitiesFor(req.operator.role);
    return res.json({
      ok: true,
      user: Object.assign(publicUser(req.operator.user), { capabilities: capabilities.actions }),
      expires_at: req.operator.session.absolute_expires_at,
      idle_expires_at: req.operator.session.idle_expires_at,
      capabilities: capabilities
    });
  });

  router.delete('/session', async function logout(req, res, next) {
    try {
      await revokeSession(db, req.operator.session.id, 'logout', clock());
    } catch (error) {
      return next(error);
    }
    res.clearCookie(cookieName(env), clearCookieOptions(env));
    res.clearCookie(csrfCookieName(env), clearCookieOptions(env));
    return res.json({ ok: true });
  });

  router.get('/capabilities', function capabilities(req, res) {
    const caps = capabilitiesFor(req.operator.role);
    return res.json({
      ok: caps.ok,
      bff_enabled: enabled(),
      role: caps.role,
      actions: caps.actions,
      entities: caps.entities,
      admin_users: caps.adminUsers,
      sessions: caps.sessions
    });
  });

  router.get('/records/:entity', function records(req, res, next) {
    return executeAutomation(req, res, 'listRecords', { entity: String(req.params.entity || '') }).catch(next);
  });

  /* ---- The sales surface (draft 06) -------------------------------------
   * Three reads and one write that the operator console (platform/operator.html)
   * needs. All of them sit behind the same pipeline as everything else: BFF
   * flag, origin, operator header, session, CSRF (writes), rate limit and audit.
   */

  // 실원가·공헌이익 are in this payload, so it is not a read for every operator
  // role: GUEST may list products but must not see margin.
  const COST_ROLES = ['ADMIN', 'MANAGER'];

  router.get('/catalog', async function catalog(req, res) {
    if (COST_ROLES.indexOf(String(req.operator.role)) === -1) {
      return res.status(403).json({ ok: false, error: 'ROLE_FORBIDDEN' });
    }
    if (!loadCatalog) return res.json(operatorCatalog());
    // The overlay is an enhancement: if its loader throws, the operator still
    // gets the approved static catalogue instead of a 500 on the sales screen.
    try {
      return res.json(await loadCatalog());
    } catch (error) {
      if (log && typeof log.warn === 'function') log.warn('operator catalogue overlay failed; serving static catalogue');
      return res.json(operatorCatalog());
    }
  });

  /* 자동화 파일럿 보드 (2026-12-25) — Supabase `pilot_log`의 최근 20건.
   * 읽기 전용이고, 테이블·환경이 없거나 로더가 실패해도 빈 목록으로 답한다.
   * pilot_board는 운영 판단 보조라 GUEST는 막고 ADMIN·MANAGER만 읽는다. */
  router.get('/pilot-log', async function pilotLog(req, res) {
    if (COST_ROLES.indexOf(String(req.operator.role)) === -1) {
      return res.status(403).json({ ok: false, error: 'ROLE_FORBIDDEN' });
    }
    if (!loadPilotLog) return res.json(emptyPilotLogView('PILOT_LOG_NOT_CONFIGURED', clock()));
    try {
      const payload = await loadPilotLog();
      if (!payload || typeof payload !== 'object' || payload.ok !== true) {
        const reason = payload && typeof payload.reason === 'string' ? payload.reason : 'PILOT_LOG_UNAVAILABLE';
        return res.json(emptyPilotLogView(reason, clock()));
      }
      return res.json(payload);
    } catch (error) {
      if (log && typeof log.warn === 'function') log.warn('operator pilot log loader failed; serving empty list');
      return res.json(emptyPilotLogView('PILOT_LOG_UNAVAILABLE', clock()));
    }
  });

  /* 운영자 활동 로그 (2026-12-26) — Supabase `operator_audit_log`의 최근 20건.
   * 읽기 전용이고, 테이블·환경이 없거나 로더가 실패해도 빈 목록으로 답한다.
   * actor_user_id·session_hash·ip·user_agent·request_id·payload_hash는 SELECT하지
   * 않으며, 응답에는 역할·동작·대상·결과·상태코드·지연시간만 싣는다. 운영 감사
   * 기록이라 GUEST는 막고 ADMIN·MANAGER만 읽는다. */
  router.get('/audit-log', async function auditLog(req, res) {
    if (COST_ROLES.indexOf(String(req.operator.role)) === -1) {
      return res.status(403).json({ ok: false, error: 'ROLE_FORBIDDEN' });
    }
    if (!loadAuditLog) return res.json(emptyAuditLogView('AUDIT_LOG_NOT_CONFIGURED', clock()));
    try {
      const payload = await loadAuditLog();
      if (!payload || typeof payload !== 'object' || payload.ok !== true) {
        const reason = payload && typeof payload.reason === 'string' ? payload.reason : 'AUDIT_LOG_UNAVAILABLE';
        return res.json(emptyAuditLogView(reason, clock()));
      }
      return res.json(payload);
    } catch (error) {
      if (log && typeof log.warn === 'function') log.warn('operator audit log loader failed; serving empty list');
      return res.json(emptyAuditLogView('AUDIT_LOG_UNAVAILABLE', clock()));
    }
  });

  /* Shopify 연동 현황 (2026-12-25) — Supabase `shopify_status` 단일 행 스냅샷.
   * 상품 수·공개 상품(Shopify Admin API), 위탁 대기열 pending·마진 가드 마지막
   * 실행·마지막 주문 폴링 시각(state 파일)을 work/sync_shopify_status.py가 한
   * 행으로 upsert한다. 읽기 전용이고, 테이블·환경이 없거나 로더가 실패해도
   * 숫자 없음('—')과 이유 코드로 답한다. 채널 매출·마진 정보라 GUEST는 막고
   * ADMIN·MANAGER만 읽는다. */
  router.get('/shopify-status', async function shopifyStatus(req, res) {
    if (COST_ROLES.indexOf(String(req.operator.role)) === -1) {
      return res.status(403).json({ ok: false, error: 'ROLE_FORBIDDEN' });
    }
    if (!loadShopifyStatus) return res.json(emptyShopifyStatusView('SHOPIFY_STATUS_NOT_CONFIGURED', clock()));
    try {
      const payload = await loadShopifyStatus();
      if (!payload || typeof payload !== 'object' || payload.ok !== true) {
        const reason = payload && typeof payload.reason === 'string' ? payload.reason : 'SHOPIFY_STATUS_UNAVAILABLE';
        return res.json(emptyShopifyStatusView(reason, clock()));
      }
      return res.json(payload);
    } catch (error) {
      if (log && typeof log.warn === 'function') log.warn('operator shopify status loader failed; serving empty status');
      return res.json(emptyShopifyStatusView('SHOPIFY_STATUS_UNAVAILABLE', clock()));
    }
  });

  /* 외부 자료·환율·공개 피드 상태 (2026-12-27) — Supabase `market_snapshots` 최근 7일.
   * 워크스페이스 `work/collect_external.py`가 남긴 market_YYYY-MM-DD.json을
   * `work/sync_market_snapshot.py`가 하루 한 행으로 upsert한다. 읽기 전용이고,
   * 테이블·환경이 없거나 로더가 실패해도 빈 목록과 이유 코드로 답한다.
   * 환율·공개 피드·X 집계는 운영 판단 보조라 GUEST는 막고 ADMIN·MANAGER만 읽는다. */
  router.get('/market-snapshots', async function marketSnapshots(req, res) {
    if (COST_ROLES.indexOf(String(req.operator.role)) === -1) {
      return res.status(403).json({ ok: false, error: 'ROLE_FORBIDDEN' });
    }
    if (!loadMarketSnapshots) return res.json(emptyMarketSnapshotsView('MARKET_SNAPSHOTS_NOT_CONFIGURED', clock()));
    try {
      const payload = await loadMarketSnapshots();
      if (!payload || typeof payload !== 'object' || payload.ok !== true) {
        const reason = payload && typeof payload.reason === 'string' ? payload.reason : 'MARKET_SNAPSHOTS_UNAVAILABLE';
        return res.json(emptyMarketSnapshotsView(reason, clock()));
      }
      return res.json(payload);
    } catch (error) {
      if (log && typeof log.warn === 'function') log.warn('operator market snapshots loader failed; serving empty list');
      return res.json(emptyMarketSnapshotsView('MARKET_SNAPSHOTS_UNAVAILABLE', clock()));
    }
  });
  // GET만 허용 — 다른 메서드는 같은 인증 파이프라인을 지난 뒤 405로 답한다.
  router.all('/market-snapshots', function marketSnapshotsMethodNotAllowed(_req, res) {
    res.set('Allow', 'GET');
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED', allow: ['GET'] });
  });

  /* 재입고 알림 대기 (2026-12-27) — Supabase `restock_waitlist`의 대기 현황.
   * 상품 페이지(product.html)의 품절 SKU 3종 「재입고 알림 신청」이 쌓이는 곳이다.
   * 읽기 전용이고, 연락처는 로더(restock-waitlist.mjs)가 마스킹한 뒤에만 싣는다
   * (원문 연락처는 응답에 없다). 고객 연락처가 담기므로 GUEST는 막고 ADMIN·MANAGER만
   * 읽는다. 테이블·환경이 없거나 로더가 실패해도 available:false 빈 상태로 답한다. */
  router.get('/restock-waitlist', async function restockWaitlist(req, res) {
    if (COST_ROLES.indexOf(String(req.operator.role)) === -1) {
      return res.status(403).json({ ok: false, error: 'ROLE_FORBIDDEN' });
    }
    if (!loadRestockWaitlist) return res.json(emptyRestockWaitlistView('RESTOCK_WAITLIST_NOT_CONFIGURED', clock()));
    try {
      const payload = await loadRestockWaitlist();
      if (!payload || typeof payload !== 'object' || payload.ok !== true) {
        const reason = payload && typeof payload.reason === 'string' ? payload.reason : 'RESTOCK_WAITLIST_UNAVAILABLE';
        return res.json(emptyRestockWaitlistView(reason, clock()));
      }
      return res.json(payload);
    } catch (error) {
      if (log && typeof log.warn === 'function') log.warn('operator restock waitlist loader failed; serving empty state');
      return res.json(emptyRestockWaitlistView('RESTOCK_WAITLIST_UNAVAILABLE', clock()));
    }
  });
  // GET만 허용 — 다른 메서드는 같은 인증 파이프라인을 지난 뒤 405로 답한다.
  router.all('/restock-waitlist', function restockWaitlistMethodNotAllowed(_req, res) {
    res.set('Allow', 'GET');
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED', allow: ['GET'] });
  });

  /* 재입고 알림 대기 상태 변경 (2027-01-02) — PATCH /api/operator/restock-waitlist/:id
   * The console's follow-up for a waiting row. Body is exactly `{ status }`:
   *   - `notified`  : waiting → notified (kept until the 180-day purge).
   *   - `cancelled` : the row is deleted immediately — the privacy notice promises
   *                   that a cancelled request is erased right away, so no
   *                   'cancelled' row is left behind by this route.
   * Same pipeline as every other operator write (flag → origin → header → session
   * → CSRF → rate limit), ADMIN·MANAGER only (GUEST 403). Only the transitions in
   * restock-waitlist.mjs's planRestockTransition are allowed; notified→notified is
   * a no-op retry. The response carries the masked row only (normalizeRestockRows),
   * never the raw contact, and every outcome — allowed, denied, invalid — writes an
   * operator_audit_log row. A delete is fail-closed: it does not run unless the
   * audit row was stored first (like deleteRecord).
   */
  const RESTOCK_WAITLIST_ACTION = 'updateRestockWaitlist';
  const RESTOCK_WAITLIST_ENTITY = RESTOCK_WAITLIST_TABLE;

  router.patch('/restock-waitlist/:id', async function updateRestockWaitlist(req, res, next) {
    try {
      const rawId = String(req.params.id || '');
      const id = parseRestockId(rawId);
      const auditBase = {
        actorUserId: req.operator.user.id,
        actorRole: req.operator.role,
        sessionRowId: req.operator.session.id,
        action: RESTOCK_WAITLIST_ACTION,
        entity: RESTOCK_WAITLIST_ENTITY,
        recordId: id === null ? null : String(id),
        ip: clientIp(req),
        userAgent: req.get('user-agent') || null
      };

      function deny(outcome, statusCode, payload, changedKeys) {
        return writeAudit(db, Object.assign({}, auditBase, {
          outcome: outcome, statusCode: statusCode, payload: payload, changedKeys: changedKeys || []
        }));
      }

      if (COST_ROLES.indexOf(String(req.operator.role)) === -1) {
        await deny('denied', 403, { role: req.operator.role });
        return res.status(403).json({ ok: false, error: 'ROLE_FORBIDDEN' });
      }
      if (!db) return res.status(503).json({ ok: false, error: 'RESTOCK_WAITLIST_NOT_CONFIGURED' });
      if (id === null) {
        await deny('invalid', 400, { id: rawId.slice(0, 40) });
        return res.status(400).json({ ok: false, error: 'INVALID_ID' });
      }

      const parsed = parseRestockActionBody(req.body);
      if (!parsed.ok) {
        const failure = { ok: false, error: parsed.code };
        if (parsed.accepted) failure.accepted = parsed.accepted;
        if (parsed.allowed) failure.allowed = parsed.allowed;
        if (parsed.fields) failure.fields = parsed.fields;
        await deny('invalid', 400, { error: parsed.code });
        return res.status(400).json(failure);
      }

      let currentResult;
      try {
        currentResult = await db.from(RESTOCK_WAITLIST_TABLE).select(RESTOCK_WAITLIST_SELECT).eq('id', id).maybeSingle();
      } catch (error) {
        log.error('KORUAL restock waitlist action read failed:', error && error.message ? error.message : 'unknown');
        return res.status(503).json({ ok: false, error: 'RESTOCK_WAITLIST_UNAVAILABLE' });
      }
      if (currentResult.error) {
        log.error('KORUAL restock waitlist action read failed:', currentResult.error.message || 'unknown');
        return res.status(503).json({ ok: false, error: 'RESTOCK_WAITLIST_UNAVAILABLE' });
      }
      const current = currentResult.data;
      if (!current) {
        await deny('invalid', 404, { status: parsed.status });
        return res.status(404).json({ ok: false, error: 'RESTOCK_WAITLIST_NOT_FOUND' });
      }

      const plan = planRestockTransition(current.status, parsed.status);
      if (!plan.ok) {
        await deny('invalid', 409, { from: plan.from, to: plan.to });
        return res.status(409).json({
          ok: false, error: plan.code, from: plan.from, to: plan.to, allowed: plan.allowed || []
        });
      }

      // The audit row carries only the target status and whether the row was deleted —
      // the contact and the rest of the row are never handed to the audit.
      const auditInput = Object.assign({}, auditBase, {
        outcome: 'allowed',
        statusCode: 200,
        payload: { status: plan.status, action: plan.action },
        changedKeys: plan.action === 'noop' ? [] : (plan.action === 'delete' ? ['deleted'] : ['status'])
      });

      if (plan.action === 'noop') {
        // Already notified: an idempotent retry, not a second write.
        await writeAudit(db, auditInput);
        return res.json({
          ok: true, id: id, status: 'notified', action: 'noop', changed: false,
          item: normalizeRestockRows([current])[0] || null
        });
      }

      if (plan.action === 'delete') {
        // Deleting a contact is irreversible: it must not happen unless the audit row is stored.
        let audit;
        try {
          audit = await requireAudit(db, auditInput);
        } catch (error) {
          return res.status(503).json({ ok: false, error: 'AUDIT_UNAVAILABLE' });
        }
        const auditId = audit && audit.ok ? audit.id : null;
        let deleteResult;
        try {
          deleteResult = await db.from(RESTOCK_WAITLIST_TABLE).delete().eq('id', id).select(RESTOCK_WAITLIST_SELECT);
        } catch (error) {
          log.error('KORUAL restock waitlist delete failed:', error && error.message ? error.message : 'unknown');
          await completeAudit(db, auditId, { statusCode: 503, outcome: 'upstream_error' });
          return res.status(503).json({ ok: false, error: 'RESTOCK_WAITLIST_DELETE_FAILED' });
        }
        if (deleteResult.error) {
          log.error('KORUAL restock waitlist delete failed:', deleteResult.error.message || 'unknown');
          await completeAudit(db, auditId, { statusCode: 503, outcome: 'upstream_error' });
          return res.status(503).json({ ok: false, error: 'RESTOCK_WAITLIST_DELETE_FAILED' });
        }
        const removed = Array.isArray(deleteResult.data) ? deleteResult.data : (deleteResult.data ? [deleteResult.data] : []);
        if (!removed.some(function (row) { return row && String(row.id) === String(id); })) {
          await completeAudit(db, auditId, { statusCode: 404, outcome: 'invalid' });
          return res.status(404).json({ ok: false, error: 'RESTOCK_WAITLIST_NOT_FOUND' });
        }
        await completeAudit(db, auditId, { statusCode: 200, outcome: 'allowed' });
        // Success is only claimed for the row the database actually removed; no contact is echoed.
        return res.json({ ok: true, id: id, status: 'cancelled', action: 'delete', changed: true, deleted: true });
      }

      // notified — only a row still waiting may change; if it was cancelled meanwhile nothing is updated.
      const audit = await writeAudit(db, auditInput);
      const auditId = audit && audit.ok ? audit.id : null;
      let updateResult;
      try {
        updateResult = await db.from(RESTOCK_WAITLIST_TABLE)
          .update({ status: 'notified' })
          .eq('id', id)
          .eq('status', 'waiting')
          .select(RESTOCK_WAITLIST_SELECT);
      } catch (error) {
        log.error('KORUAL restock waitlist update failed:', error && error.message ? error.message : 'unknown');
        await completeAudit(db, auditId, { statusCode: 503, outcome: 'upstream_error' });
        return res.status(503).json({ ok: false, error: 'RESTOCK_WAITLIST_UPDATE_FAILED' });
      }
      if (updateResult.error) {
        log.error('KORUAL restock waitlist update failed:', updateResult.error.message || 'unknown');
        await completeAudit(db, auditId, { statusCode: 503, outcome: 'upstream_error' });
        return res.status(503).json({ ok: false, error: 'RESTOCK_WAITLIST_UPDATE_FAILED' });
      }
      const updatedRows = Array.isArray(updateResult.data) ? updateResult.data : (updateResult.data ? [updateResult.data] : []);
      const updated = updatedRows.find(function (row) { return row && String(row.id) === String(id); });
      if (!updated) {
        // Someone else cancelled (deleted) the row between the read and this update.
        await completeAudit(db, auditId, { statusCode: 409, outcome: 'invalid' });
        return res.status(409).json({ ok: false, error: 'RESTOCK_WAITLIST_CHANGED', allowed: ['cancelled'] });
      }
      // Claim success only for the row the database returned with the status that was asked for.
      if (String(updated.status || '').toLowerCase() !== 'notified') {
        log.error('KORUAL restock waitlist action verification failed');
        await completeAudit(db, auditId, { statusCode: 503, outcome: 'upstream_error' });
        return res.status(503).json({ ok: false, error: 'RESTOCK_WAITLIST_UPDATE_UNCONFIRMED' });
      }
      await completeAudit(db, auditId, { statusCode: 200, outcome: 'allowed' });
      return res.json({
        ok: true, id: id, status: 'notified', action: 'update', changed: true,
        item: normalizeRestockRows([updated])[0] || null
      });
    } catch (error) {
      return next(error);
    }
  });
  // 이 경로는 PATCH만 받는다 — 다른 메서드는 같은 인증 파이프라인을 지난 뒤 405로 답한다.
  router.all('/restock-waitlist/:id', function restockWaitlistItemMethodNotAllowed(_req, res) {
    res.set('Allow', 'PATCH');
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED', allow: ['PATCH'] });
  });

  /* AI·메신저·데이터 연동 현황 (2027-01-01) — 비밀값이 아닌 "설정 여부"만 읽는다.
   * AI 제공자(OpenAI·Gemini·Anthropic), 텔레그램·기업위챗 콜백, Apps Script·Supabase의
   * 필수 환경변수가 모두 있는지만 서버에서 판정한다. 응답에는 키·토큰 값이 없다.
   * 운영 설정 정보라 GUEST는 막고 ADMIN·MANAGER만 읽는다. */
  router.get('/integrations', async function integrationStatus(req, res) {
    if (String(req.operator.role) !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'ROLE_FORBIDDEN' });
    }
    if (!loadIntegrationStatus) return res.json(emptyIntegrationStatusView('INTEGRATION_STATUS_NOT_CONFIGURED', clock()));
    try {
      const payload = await loadIntegrationStatus();
      if (!payload || typeof payload !== 'object' || payload.ok !== true) {
        const reason = payload && typeof payload.reason === 'string' ? payload.reason : 'INTEGRATION_STATUS_UNAVAILABLE';
        return res.json(emptyIntegrationStatusView(reason, clock()));
      }
      return res.json(payload);
    } catch (error) {
      if (log && typeof log.warn === 'function') log.warn('operator integration status loader failed; serving empty state');
      return res.json(emptyIntegrationStatusView('INTEGRATION_STATUS_UNAVAILABLE', clock()));
    }
  });
  router.all('/integrations', function integrationStatusMethodNotAllowed(_req, res) {
    res.set('Allow', 'GET');
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED', allow: ['GET'] });
  });

  const QUOTE_COLUMNS = [
    'request_code', 'status', 'company', 'contact_name', 'phone', 'region', 'quantity', 'sku',
    'unit_amount', 'total_amount', 'vat', 'shipping', 'lead_time_business_days', 'desired_date',
    'memo', 'consent_version', 'consented_at', 'valid_until', 'purge_after', 'created_at'
  ].join(',');

  // 견적 요청 목록. The phone is the reason the row exists (someone has to call
  // the hotel back), so MANAGER sees it masked and only ADMIN sees it whole.
  router.get('/b2b-quotes', async function b2bQuotes(req, res, next) {
    if (COST_ROLES.indexOf(String(req.operator.role)) === -1) {
      return res.status(403).json({ ok: false, error: 'ROLE_FORBIDDEN' });
    }
    if (!db) return res.status(503).json({ ok: false, error: 'QUOTE_STORE_NOT_CONFIGURED' });

    const requested = Number.parseInt(String(req.query.limit || '50'), 10);
    const limit = Math.min(Math.max(Number.isFinite(requested) ? requested : 50, 1), 100);
    const status = String(req.query.status || '').toUpperCase();
    if (status && QUOTE_STATUSES.indexOf(status) === -1) {
      return res.status(400).json({ ok: false, error: 'INVALID_STATUS', accepted: QUOTE_STATUSES });
    }

    let query = db.from('b2b_quote_requests').select(QUOTE_COLUMNS);
    if (status) query = query.eq('status', status);
    let result;
    try {
      result = await query.order('created_at', { ascending: false }).limit(limit);
    } catch (error) {
      log.error('KORUAL b2b quote list failed:', error && error.message ? error.message : 'unknown');
      return res.status(503).json({ ok: false, error: 'B2B_QUOTES_UNAVAILABLE' });
    }
    if (result.error) {
      log.error('KORUAL b2b quote list failed:', result.error.message || 'unknown');
      return res.status(503).json({ ok: false, error: 'B2B_QUOTES_UNAVAILABLE' });
    }

    const quotes = (result.data || []).map(function (row) {
      if (req.operator.role === 'ADMIN') return row;
      return Object.assign({}, row, { phone: maskPhone(row.phone) });
    });
    return res.json({ ok: true, count: quotes.length, limit: limit, status: status || 'ALL', quotes: quotes });
  });

  /* ---- B2B 견적 회신 (2026-12-16) ----------------------------------------
   * The list route above shows what came in; this is the reply the console was
   * missing. Only two columns are editable — `status` along the transition
   * table in quote-reply.mjs, and `memo` (≤300 chars). Phone, consent values,
   * amounts and every other column are never read from the body and never
   * written; a body that names them is refused with 400 FIELD_NOT_ALLOWED.
   * ADMIN only: a manager may read the masked list but may not decide that a
   * lead was contacted or quoted. The response is `{ok:false,error}` on every
   * failure, and success is only claimed from the row the update returned.
   */
  const QUOTE_UPDATE_ACTION = 'updateB2BQuote';
  const QUOTE_ENTITY = 'b2b_quote_requests';

  router.patch('/b2b-quotes/:request_code', async function replyToB2BQuote(req, res, next) {
    try {
      const code = String(req.params.request_code || '');
      const auditBase = {
        actorUserId: req.operator.user.id,
        actorRole: req.operator.role,
        sessionRowId: req.operator.session.id,
        action: QUOTE_UPDATE_ACTION,
        entity: QUOTE_ENTITY,
        recordId: isQuoteCode(code) ? code : null,
        ip: clientIp(req),
        userAgent: req.get('user-agent') || null
      };

      function deny(outcome, statusCode, payload, changedKeys) {
        return writeAudit(db, Object.assign({}, auditBase, {
          outcome: outcome, statusCode: statusCode, payload: payload, changedKeys: changedKeys || []
        }));
      }

      if (String(req.operator.role) !== 'ADMIN') {
        await deny('denied', 403, { role: req.operator.role });
        return res.status(403).json({ ok: false, error: 'ROLE_FORBIDDEN' });
      }
      if (!db) return res.status(503).json({ ok: false, error: 'QUOTE_STORE_NOT_CONFIGURED' });
      if (!isQuoteCode(code)) {
        await deny('invalid', 400, { request_code: code.slice(0, 60) });
        return res.status(400).json({ ok: false, error: 'INVALID_REQUEST_CODE' });
      }

      const parsed = parseQuoteUpdate(req.body);
      if (!parsed.ok) {
        const failure = { ok: false, error: parsed.code };
        if (parsed.accepted) failure.accepted = parsed.accepted;
        if (parsed.allowed) failure.allowed = parsed.allowed;
        if (parsed.fields) failure.fields = parsed.fields;
        if (parsed.max !== undefined) failure.max = parsed.max;
        await deny('invalid', 400, { error: parsed.code });
        return res.status(400).json(failure);
      }

      let currentResult;
      try {
        currentResult = await db.from(QUOTE_ENTITY).select(QUOTE_COLUMNS).eq('request_code', code).maybeSingle();
      } catch (error) {
        log.error('KORUAL b2b quote reply read failed:', error && error.message ? error.message : 'unknown');
        return res.status(503).json({ ok: false, error: 'B2B_QUOTES_UNAVAILABLE' });
      }
      if (currentResult.error) {
        log.error('KORUAL b2b quote reply read failed:', currentResult.error.message || 'unknown');
        return res.status(503).json({ ok: false, error: 'B2B_QUOTES_UNAVAILABLE' });
      }
      const current = currentResult.data;
      if (!current) {
        await deny('invalid', 404, { status: parsed.hasStatus ? parsed.status : undefined });
        return res.status(404).json({ ok: false, error: 'QUOTE_NOT_FOUND' });
      }

      const plan = planQuoteUpdate(current, parsed);
      if (!plan.ok) {
        await deny('invalid', 409, { from: plan.from, to: plan.to });
        return res.status(409).json({ ok: false, error: plan.code, from: plan.from, to: plan.to, allowed: plan.allowed });
      }

      // The audit row carries only the sha256 of {status, memo} and the changed
      // key names (operator-audit.mjs) — the phone and the rest of the row are
      // never handed to the audit at all.
      const auditInput = Object.assign({}, auditBase, {
        outcome: 'allowed',
        statusCode: 200,
        payload: {
          status: plan.changedKeys.indexOf('status') !== -1 ? parsed.status : undefined,
          memo: plan.changedKeys.indexOf('memo') !== -1 ? parsed.memo : undefined
        },
        changedKeys: plan.changedKeys
      });

      if (!plan.changedKeys.length) {
        // Same status and same memo: an idempotent retry, not a second write.
        await writeAudit(db, auditInput);
        return res.json({ ok: true, changed: false, changed_keys: [], quote: current });
      }

      // No updated_at trigger exists on b2b_quote_requests (20261211 migration),
      // so the route stamps it from the router clock.
      const patch = Object.assign({}, plan.patch, { updated_at: new Date(clock()).toISOString() });
      const audit = await writeAudit(db, auditInput);
      const auditId = audit && audit.ok ? audit.id : null;

      let updateResult;
      try {
        updateResult = await db.from(QUOTE_ENTITY).update(patch).eq('request_code', code).select(QUOTE_COLUMNS);
      } catch (error) {
        log.error('KORUAL b2b quote reply write failed:', error && error.message ? error.message : 'unknown');
        await completeAudit(db, auditId, { statusCode: 503, outcome: 'upstream_error' });
        return res.status(503).json({ ok: false, error: 'B2B_QUOTE_UPDATE_FAILED' });
      }
      if (updateResult.error) {
        log.error('KORUAL b2b quote reply write failed:', updateResult.error.message || 'unknown');
        await completeAudit(db, auditId, { statusCode: 503, outcome: 'upstream_error' });
        return res.status(503).json({ ok: false, error: 'B2B_QUOTE_UPDATE_FAILED' });
      }
      const returned = Array.isArray(updateResult.data) ? updateResult.data : (updateResult.data ? [updateResult.data] : []);
      const updated = returned[0];
      if (!updated) {
        await completeAudit(db, auditId, { statusCode: 404, outcome: 'invalid' });
        return res.status(404).json({ ok: false, error: 'QUOTE_NOT_FOUND' });
      }
      // Claim success only for the row the database returned with the values
      // that were asked for; a mismatch is an unconfirmed write, not a success.
      const expectedStatus = plan.patch.status !== undefined ? plan.patch.status : String(current.status || '').toUpperCase();
      const expectedMemo = plan.patch.memo !== undefined ? plan.patch.memo : (current.memo === undefined ? null : current.memo);
      const returnedMemo = updated.memo === undefined ? null : updated.memo;
      if (String(updated.status || '').toUpperCase() !== expectedStatus || returnedMemo !== expectedMemo) {
        log.error('KORUAL b2b quote reply verification failed');
        await completeAudit(db, auditId, { statusCode: 503, outcome: 'upstream_error' });
        return res.status(503).json({ ok: false, error: 'B2B_QUOTE_UPDATE_UNCONFIRMED' });
      }
      await completeAudit(db, auditId, { statusCode: 200, outcome: 'allowed' });
      return res.json({ ok: true, changed: true, changed_keys: plan.changedKeys, quote: updated });
    } catch (error) {
      return next(error);
    }
  });

  // 확정 판매 1건 → Orders 행 1개. The body is the sale, not a sheet record: the
  // router maps it with catalog.orderRecord() so the amount can only be the
  // catalogue amount, then sends it through the normal createRecord pipeline
  // (policy: ADMIN only for orders; MANAGER is refused there, not here).
  router.post('/orders', function orderIdempotency(req, res, next) {
    const key = normalizeKey(req.get('idempotency-key'));
    if (!key.ok && !requireIdempotency) return next();
    return mutationGuard(req, res, next);
  }, function createOrder(req, res, next) {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const sale = body.order && typeof body.order === 'object' && !Array.isArray(body.order) ? body.order : body;
    const built = buildOrderPayload(sale, { now: new Date(clock()) });
    if (!built.ok) {
      const failure = { ok: false, error: built.code };
      if (built.expected !== undefined) failure.expected = built.expected;
      if (built.columns !== undefined) failure.columns = built.columns;
      return res.status(400).json(failure);
    }
    return executeAutomation(req, res, 'createRecord', built.payload, { order_id: built.order_id }).catch(next);
  });

  router.post('/automation/:action', function mutationIdempotency(req, res, next) {
    // The payload is rebuilt from an allowlist, so the key can only travel in
    // the header. Honoured when present; required when the flag says so.
    if (MUTATING_ACTIONS.indexOf(String(req.params.action || '')) === -1) return next();
    const key = normalizeKey(req.get('idempotency-key'));
    if (!key.ok && !requireIdempotency) return next();
    return mutationGuard(req, res, next);
  }, function automation(req, res, next) {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    return executeAutomation(req, res, String(req.params.action || ''), body.payload).catch(next);
  });

  router.use(function notFound(_req, res) {
    return res.status(404).json({ ok: false, error: 'NOT_FOUND' });
  });

  // eslint-disable-next-line no-unused-vars
  router.use(function failure(error, _req, res, _next) {
    if (res.headersSent) return;
    if (isInvalidJsonBodyError(error)) {
      return res.status(400).json({ ok: false, error: 'INVALID_JSON' });
    }
    if (error && (error.type === 'entity.too.large' || error.status === 413)) {
      return res.status(413).json({ ok: false, error: 'PAYLOAD_TOO_LARGE' });
    }
    log.error('KORUAL operator router error:', error && error.message ? error.message : 'unknown');
    return res.status(500).json({ ok: false, error: 'OPERATOR_INTERNAL_ERROR' });
  });

  return router;
}
