/** Public product catalogue — the sales surface the platform never had.
 *
 * Read-only by design: prices come from `platform/lib/catalog.mjs`, which the
 * Express host (`GET /api/catalog` in server.js) serves from the same module, so
 * a Vercel deployment and the Node server cannot quote different prices.
 *
 * Stock comes from `catalog_inventory` (the operating sheet's `Inventory` tab,
 * synced by `work/sync_catalog_inventory.py`) through
 * `platform/lib/catalog-inventory.mjs`: a short (800 ms) read overlays only
 * availability / buy state / the stock note. If the table, the DB or the
 * timeout is missing, the static catalogue is answered unchanged — a database
 * problem must never take prices off the page.
 *
 * What this endpoint deliberately does not do: take an order, take a card, or
 * reveal cost and margin. Payment stays with the channel that has a PG contract
 * (Cafe24 / 스마트스토어); the Control Center links to it, it does not replace it.
 */

import { loadPublicCatalog } from '../lib/catalog-inventory.mjs';

/**
 * @param {object} [options] { env, fetchImpl, timeoutMs } — tests inject these.
 */
export function createCatalogHandler(options) {
  return async function handler(req, res) {
    res.setHeader?.('Cache-Control', 'public, max-age=60, s-maxage=300');

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
    }

    const payload = await loadPublicCatalog(options);
    return res.status(200).json(payload);
  };
}

export default createCatalogHandler();
