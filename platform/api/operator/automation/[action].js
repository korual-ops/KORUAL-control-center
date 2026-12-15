/* Vercel entry point: POST /automation/:action → createRecord·updateRecord·
 * deleteRecord·sync*(정책·감사·멱등 게이트를 그대로 통과한다).
 */
import { createHandler } from '../../../lib/operator/serverless.mjs';

export default createHandler();
