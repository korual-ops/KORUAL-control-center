/* /api/operator/* on Vercel — the serverless counterpart of the Express mount
 * in server.js:287.
 *
 * The BFF pipeline (flag → origin → header → session → CSRF → rate limit →
 * policy → audit → gateway) is platform/lib/operator/operator-router.mjs, an
 * Express router on purpose: "the same module runs inside Express or a thin
 * serverless adapter". This module is that adapter and adds nothing of its own,
 * so a rule cannot hold on one host and not the other.
 *
 * Routing: Vercel gives a non-Next project **one function per file**, a Hobby
 * deployment may hold at most 12 functions, and this project's dynamic file
 * names did not resolve at all — `/api/operator/session` answered the SPA page
 * (`200 text/html`) with the Next-only catch-all `[...path].js` and again with
 * `[path].js` (dpl_8QRj88otYoRdMmjrZGMYG9rUALFy, dpl_8Wz4djmrTLKBC3hMgXBfywwwSPm5).
 * So there is exactly one static entry, `platform/api/operator.js`, which is
 * matched for certain; platform/vercel.json rewrites the sub-path into the query
 * (`/api/operator/session` → `/api/operator?route=session`) and the entry puts it
 * back before this app sees the request. Vercel passes the original URL on some
 * plans and the destination on others, and both cases work.
 *
 * An unmatched /api path now answers HTTP 404 (404.html): the catch-all rewrite
 * to index.html that used to turn it into HTTP 200 with an HTML page (the bug
 * PR #37 fixed in the client) was removed on 2026-12-31.
 *
 * Tests import this module directly; nothing lives in `api/` that is not a
 * function.
 *
 * Environment: SUPABASE_URL, SUPABASE_SECRET_KEY, JWT_SECRET,
 * KORUAL_OPERATOR_BFF_ENABLED, KORUAL_OPERATOR_RATE_LIMIT (postgres on Vercel),
 * KORUAL_INTERNAL_API_TOKEN, KORUAL_PLATFORM_BASE_URL, ALLOWED_ORIGINS.
 */

import express from 'express';
import cookieParser from 'cookie-parser';
import { createOperatorRouter, isInvalidJsonBodyError } from './operator-router.mjs';
import { createOperatorService } from './operator-service.mjs';
import { loadOperatorCatalog } from '../catalog-inventory.mjs';
import { loadPilotLogView } from '../pilot-log.mjs';
import { loadAuditLogView } from '../audit-log.mjs';
import { loadShopifyStatusView } from '../shopify-status.mjs';
import { loadMarketSnapshotsView } from '../market-snapshots.mjs';
import { loadRestockWaitlistView } from '../restock-waitlist.mjs';
import { loadIntegrationStatusView } from '../integration-status.mjs';

/**
 * Builds the Express app. Exported so a test can inject a fake service instead
 * of a live Supabase project.
 * @param {object} [overrides] { service?, env?, router? }
 */
export function createOperatorApp(overrides) {
  const config = overrides || {};
  const env = config.env || process.env;
  const service = config.service || createOperatorService({ env: env });

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());
  app.use(['/operator/api', '/api/operator'], createOperatorRouter({
    db: service.db,
    env: env,
    authenticate: service.authenticate,
    getProfileById: service.getProfileById,
    // Same inventory overlay as the public /api/catalog; static on any failure.
    loadCatalog: function () { return loadOperatorCatalog({ env: env }); },
    // 자동화 파일럿 기록 — 최근 20건, 테이블·환경이 없으면 빈 목록(fail-safe).
    loadPilotLog: function () { return loadPilotLogView({ env: env }); },
    // 운영자 활동 로그 — operator_audit_log 최근 20건(민감 열 미SELECT), 환경이 없으면 빈 목록(fail-safe).
    loadAuditLog: function () { return loadAuditLogView({ env: env }); },
    // Shopify 연동 현황 — shopify_status 한 행, 테이블·환경이 없으면 숫자 없음(fail-safe).
    loadShopifyStatus: function () { return loadShopifyStatusView({ env: env }); },
    // 외부 자료·환율·공개 피드 상태 — market_snapshots 최근 7일, 테이블·환경이 없으면 빈 목록(fail-safe).
    loadMarketSnapshots: function () { return loadMarketSnapshotsView({ env: env }); },
    // 재입고 알림 대기 — restock_waitlist 대기 현황(연락처 마스킹), 테이블·환경이 없으면 available:false 빈 상태(fail-safe).
    loadRestockWaitlist: function () { return loadRestockWaitlistView({ env: env }); },
    // AI·메신저·데이터 연동 설정 현황 — 환경변수 존재 여부만 판정하고 값은 싣지 않는다.
    loadIntegrationStatus: function () { return loadIntegrationStatusView({ env: env }); },
    ...(config.router || {})
  }));
  app.use(function notFound(_req, res) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).json({ ok: false, error: 'NOT_FOUND' });
  });
  // eslint-disable-next-line no-unused-vars
  app.use(function onError(err, _req, res, _next) {
    res.setHeader('Cache-Control', 'no-store');
    if (res.headersSent) return;
    // Body-parser's own shape, the drained-stream shape Vercel leaves, and the
    // runtime's lazy `req.body` ApiError — see isInvalidJsonBodyError.
    if (isInvalidJsonBodyError(err)) {
      return res.status(400).json({ ok: false, error: 'INVALID_JSON' });
    }
    if (err && (err.type === 'entity.too.large' || err.status === 413)) {
      return res.status(413).json({ ok: false, error: 'PAYLOAD_TOO_LARGE' });
    }
    return res.status(500).json({ ok: false, error: 'OPERATOR_INTERNAL_ERROR' });
  });
  return { app: app, service: service };
}

/**
 * Handler factory (each Vercel entry file exports one instance of it). The app
 * is built on the first request so a cold start does not read a
 * half-initialised env.
 */
export function createHandler(overrides) {
  let built = null;
  return function handler(req, res) {
    if (!built) built = createOperatorApp(overrides);
    if (!built.service.configured) {
      // Vercel hands the handler a plain ServerResponse, so no res.status().
      const payload = JSON.stringify({ ok: false, error: 'SERVICE_NOT_CONFIGURED', missing: built.service.missing });
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(payload);
      return;
    }
    return built.app(req, res);
  };
}

export default createHandler();
