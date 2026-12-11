/* KST calendar helpers — one place, because a Korean business day starts at
 * 15:00 UTC and every identifier we print (order id, quote code, sheet 주문일)
 * has to agree with the date the operator sees on the sheet. A UTC slice would
 * label a 00:30 KST order as the previous day.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

function shifted(now) {
  const date = now instanceof Date ? now : new Date(now === undefined ? Date.now() : now);
  return new Date(date.getTime() + KST_OFFSET_MS).toISOString();
}

/** `2026-12-12` */
export function kstDate(now) {
  return shifted(now).slice(0, 10);
}

/** `20261212` — the form used inside order ids and quote codes. */
export function kstStamp(now) {
  return kstDate(now).replace(/-/g, '');
}

export { DAY_MS };
