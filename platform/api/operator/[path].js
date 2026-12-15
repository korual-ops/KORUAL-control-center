/* Vercel entry point: one-segment operator routes —
 *   /api/operator/session      (POST login, GET 내 세션, DELETE 로그아웃)
 *   /api/operator/capabilities (GET 역할별 허용 액션·엔티티)
 *   /api/operator/catalog      (GET 상품 13 카탈로그, ADMIN·MANAGER)
 *   /api/operator/b2b-quotes   (GET B2B 견적 요청, ADMIN·MANAGER)
 *   /api/operator/orders       (POST 확정 판매 1건)
 *
 * Vercel gives a non-Next project one function per file and limits a Hobby
 * deployment to 12 functions, so the routes share this entry instead of one
 * file each. A single dynamic segment is supported (`req.query.path`); a
 * catch-all filename is Next.js only and is silently ignored, which is why
 * /api/operator/* used to answer index.html with HTTP 200. Vercel passes the
 * original URL, so the app below routes exactly as it does on Express.
 */
import { createHandler } from '../../lib/operator/serverless.mjs';

export default createHandler();
