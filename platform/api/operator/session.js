/* Vercel entry point: POST / login, GET / 내 세션, DELETE / 로그아웃.
 * One function per file — a non-Next project has no catch-all routes, so the
 * implementation in ../../lib/operator/serverless.mjs is mounted once per path.
 */
import { createHandler } from '../../lib/operator/serverless.mjs';

export default createHandler();
