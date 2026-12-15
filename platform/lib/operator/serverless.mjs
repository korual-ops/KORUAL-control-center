/* /api/operator/* on Vercel — the serverless counterpart of the Express mount
 * in server.js:287.
 *
 * The BFF pipeline (flag → origin → header → session → CSRF → rate limit →
 * policy → audit → gateway) is platform/lib/operator/operator-router.mjs, an
 * Express router on purpose: "the same module runs inside Express or a thin
 * serverless adapter". This module is that adapter and adds nothing of its own,
 * so a rule cannot hold on one host and not the other.
 *
 * Routing: Vercel gives a non-Next project **one function per file** and a Hobby
 * deployment may hold at most 12 functions, so the operator routes share two
 * entry files instead of one per route:
 *
 *   api/operator/[path].js          → session, capabilities, catalog, b2b-quotes, orders
 *   api/operator/[path]/[tail].js   → records/:entity, automation/:action
 *
 * A single dynamic segment is supported outside Next.js (`req.query.path`); the
 * catch-all form (`api/operator/[...path].js`) belongs to Next.js only and Vercel
 * silently ignores it — while that was the only entry file, every
 * /api/operator/* call fell through to the SPA rewrite and answered HTTP 200 with
 * index.html (measured on dpl_8QRj88otYoRdMmjrZGMYG9rUALFy, 2026-12-15). Vercel
 * passes the original URL to the function, so both mounts below keep working and
 * the `/operator/api/*` rewrite in platform/vercel.json still reaches them.
 *
 * The catch-all rewrite to index.html must stay after the `/operator/api` one,
 * or a failed operator call would answer HTTP 200 with an HTML page (the bug
 * PR #37 fixed in the client).
 *
 * Tests import this module directly; nothing lives in `api/` that is not a
 * function, because a bracket-named file there is a function or an error.
 *
 * Environment: SUPABASE_URL, SUPABASE_SECRET_KEY, JWT_SECRET,
 * KORUAL_OPERATOR_BFF_ENABLED, KORUAL_OPERATOR_RATE_LIMIT (postgres on Vercel),
 * KORUAL_INTERNAL_API_TOKEN, KORUAL_PLATFORM_BASE_URL, ALLOWED_ORIGINS.
 */

import express from 'express';
import cookieParser from 'cookie-parser';
import { createOperatorRouter } from './operator-router.mjs';
import { createOperatorService } from './operator-service.mjs';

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
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(['/operator/api', '/api/operator'], createOperatorRouter({
    db: service.db,
    env: env,
    authenticate: service.authenticate,
    getProfileById: service.getProfileById,
    ...(config.router || {})
  }));
  app.use(function notFound(_req, res) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).json({ ok: false, error: 'NOT_FOUND' });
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
