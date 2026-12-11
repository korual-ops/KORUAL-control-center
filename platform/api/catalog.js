/** Public product catalogue — the sales surface the platform never had.
 *
 * Read-only by design: prices come from `platform/lib/catalog.mjs`, which the
 * Express host (`GET /api/catalog` in server.js) serves from the same module, so
 * a Vercel deployment and the Node server cannot quote different prices.
 *
 * What this endpoint deliberately does not do: take an order, take a card, or
 * reveal cost and margin. Payment stays with the channel that has a PG contract
 * (Cafe24 / 스마트스토어); the Control Center links to it, it does not replace it.
 */

import { publicCatalog } from '../lib/catalog.mjs';

export default function handler(req, res) {
  res.setHeader?.('Cache-Control', 'public, max-age=60, s-maxage=300');

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  return res.status(200).json(publicCatalog());
}
