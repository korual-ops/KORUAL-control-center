/* /api/operator/* — the serverless counterpart of the Express mount in
 * server.js, and the only entry point the control center (`/cc`) talks to.
 *
 * The BFF pipeline (flag → origin → header → session → CSRF → rate limit →
 * policy → audit → gateway) is platform/lib/operator/operator-router.mjs, an
 * Express router on purpose: "the same module runs inside Express or a thin
 * serverless adapter". platform/lib/operator/serverless.mjs is that adapter and
 * adds nothing of its own, so a rule cannot hold on one host and not the other.
 *
 * Why one static file instead of a route per file: Vercel gives a non-Next
 * project one function per file, a Hobby deployment may hold at most 12
 * functions, and its dynamic file names (`[path].js`) did not resolve for this
 * project at all — measured 2026-12-15, `GET /api/operator/session` answered
 * `200 text/html` (the SPA rewrite) both with the Next-only catch-all
 * `[...path].js` and with `[path].js` (deployments dpl_8QRj88otYoRdMmjrZGMYG9rUALFy,
 * dpl_8Wz4djmrTLKBC3hMgXBfywwwSPm5). A static file is matched for certain.
 *
 * So platform/vercel.json rewrites the sub-path into the query string
 * (`/api/operator/session` → `/api/operator?route=session`) and `restoreRoute()`
 * puts it back before the Express app sees the request. Vercel passes the
 * original path in `req.url` on some plans and the destination on others;
 * restoreRoute() handles the rewrite case and leaves an untouched URL alone.
 *
 * The `/api/operator/(.*)` rewrite above must stay in platform/vercel.json as
 * long as no catch-all rewrite exists: an unmatched /api path now answers HTTP
 * 404 (404.html) instead of HTTP 200 with an HTML page (the client bug PR #37
 * fixed behind the old catch-all to index.html, removed 2026-12-31).
 *
 * Environment: SUPABASE_URL, SUPABASE_SECRET_KEY, JWT_SECRET,
 * KORUAL_OPERATOR_BFF_ENABLED, KORUAL_OPERATOR_RATE_LIMIT (postgres on Vercel),
 * KORUAL_INTERNAL_API_TOKEN, KORUAL_PLATFORM_BASE_URL, ALLOWED_ORIGINS.
 */

import { createHandler } from '../lib/operator/serverless.mjs';

/** Query parameter the rewrite in platform/vercel.json uses to carry the tail. */
export const ROUTE_PARAM = 'route';

/**
 * Puts the rewritten sub-path back into req.url so the Express mounts below
 * match: `/api/operator?route=session` becomes `/api/operator/session`, and the
 * caller's own query parameters (status, limit) are kept.
 * @param {{url?: string}} req
 * @returns {string} the effective url (also written back onto req.url)
 */
export function restoreRoute(req) {
  const original = String((req && req.url) || '');
  const at = original.indexOf('?');
  if (at === -1) return original;
  const params = new URLSearchParams(original.slice(at + 1));
  if (!params.has(ROUTE_PARAM)) return original;
  const route = String(params.get(ROUTE_PARAM) || '').replace(/^\/+/, '');
  params.delete(ROUTE_PARAM);
  const rest = params.toString();
  const restored = '/api/operator/' + route + (rest ? '?' + rest : '');
  if (req) req.url = restored;
  return restored;
}

const handler = createHandler();

export default function operatorHandler(req, res) {
  restoreRoute(req);
  return handler(req, res);
}
