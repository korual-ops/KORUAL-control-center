/* Vercel entry point: two-segment operator routes —
 *   /api/operator/records/<entity>      (GET listRecords)
 *   /api/operator/automation/<action>   (POST createRecord·updateRecord·deleteRecord·sync*)
 *
 * Same reason as ../[path].js: one function per file, single dynamic segments
 * only, original URL preserved.
 */
import { createHandler } from '../../../lib/operator/serverless.mjs';

export default createHandler();
