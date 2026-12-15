/* Vercel entry point: GET /records/:entity → listRecords (단일 동적 세그먼트까지
 * Vercel이 지원한다. catch-all은 Next.js 전용이다).
 */
import { createHandler } from '../../../lib/operator/serverless.mjs';

export default createHandler();
