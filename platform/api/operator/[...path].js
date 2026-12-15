/* Shared import path for the operator serverless adapter.
 *
 * The implementation lives in `platform/lib/operator/serverless.mjs`. This file
 * keeps the historical path working for the tests and for anyone reading
 * `docs/operator-bff.md` — but it is NOT the Vercel entry point: a catch-all
 * filename is a Next.js feature and a non-Next project ignores it (every
 * /api/operator/* call fell through to index.html until 2026-12-15). The real
 * entry points are the sibling files in this directory — see
 * `platform/lib/operator/serverless.mjs` for the whole explanation.
 */

export { createOperatorApp, createHandler, default } from '../../lib/operator/serverless.mjs';
