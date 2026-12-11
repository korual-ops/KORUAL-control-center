/* A confirmed sale → one `KORUAL_Operations!Orders` row (draft 06).
 *
 * `catalog.orderRecord()` already knows how a sale maps onto the sheet and
 * refuses one it cannot justify (price not the catalogue price, channel the
 * sheet does not have, quantity that is not a SKU). What was missing is the
 * path: nothing called it, and the operator BFF only accepts `orders` records
 * whose keys are in its allowlist.
 *
 * This module is that path and nothing more:
 *   - it never talks to Apps Script itself. The router hands the payload to the
 *     same audited, rate-limited, idempotent `createRecord` pipeline every other
 *     operator write uses, so a sale cannot bypass the flag, session, CSRF,
 *     policy or audit checks.
 *   - it decides no price. The amount in the row is the amount the catalogue
 *     says for that SKU and quantity, or the write is refused.
 *   - it adds no column the sheet does not have (orderRecord checks that).
 *
 * Payment, by design, is not here: a row is written for a sale that already
 * happened in a channel with a PG contract.
 */

import { orderRecord, orderId } from '../catalog.mjs';
import { kstDate } from '../kst.mjs';

export { kstDate };

/**
 * @param {object} input  {order_id?, ordered_at?, channel, sku?, quantity, amount,
 *                         shipping_state?, contact?, tracking_number?, memo?, external_id?}
 * @param {object} [options] {now?, random?}
 * @returns {{ok:true, order_id:string, payload:{entity:'orders', record:object}, record:object, kind:string}
 *          | {ok:false, code:string, expected?:number}}
 */
export function buildOrderPayload(input, options) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const config = options || {};
  const now = config.now instanceof Date ? config.now : new Date(config.now || Date.now());

  // The sheet id is ours, not the channel's; the channel's own number travels in
  // the memo as `채널주문 …` so a row can always be traced back.
  const id = source.order_id
    ? source.order_id
    : orderId({ now: now, random: config.random, kind: source.channel === 'B2B' ? 'b2b' : 'ord' });

  const mapped = orderRecord(Object.assign({}, source, {
    order_id: id,
    ordered_at: source.ordered_at || kstDate(now)
  }));
  if (!mapped.ok) {
    const failure = { ok: false, code: mapped.code };
    if (mapped.expected !== undefined) failure.expected = mapped.expected;
    if (mapped.columns !== undefined) failure.columns = mapped.columns;
    return failure;
  }
  return {
    ok: true,
    order_id: id,
    payload: { entity: 'orders', record: mapped.record },
    record: mapped.record,
    kind: mapped.kind
  };
}
