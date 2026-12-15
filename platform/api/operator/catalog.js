/* Vercel entry point: GET / 상품 13 카탈로그(원가·공헌이익, ADMIN·MANAGER).
 * One function per file — a non-Next project has no catch-all routes, so the
 * implementation in ../../lib/operator/serverless.mjs is mounted once per path.
 */
import { createHandler } from '../../lib/operator/serverless.mjs';

export default createHandler();
