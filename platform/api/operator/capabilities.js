/* Vercel entry point: GET / 역할별 허용 액션·엔티티.
 * One function per file — a non-Next project has no catch-all routes, so the
 * implementation in ../../lib/operator/serverless.mjs is mounted once per path.
 */
import { createHandler } from '../../lib/operator/serverless.mjs';

export default createHandler();
