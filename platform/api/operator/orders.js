/* Vercel entry point: POST / 확정 판매 1건 → Orders createRecord(ADMIN).
 * One function per file — a non-Next project has no catch-all routes, so the
 * implementation in ../../lib/operator/serverless.mjs is mounted once per path.
 */
import { createHandler } from '../../lib/operator/serverless.mjs';

export default createHandler();
