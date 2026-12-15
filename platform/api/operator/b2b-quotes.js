/* Vercel entry point: GET / B2B 견적 요청 목록(ADMIN·MANAGER).
 * One function per file — a non-Next project has no catch-all routes, so the
 * implementation in ../../lib/operator/serverless.mjs is mounted once per path.
 */
import { createHandler } from '../../lib/operator/serverless.mjs';

export default createHandler();
