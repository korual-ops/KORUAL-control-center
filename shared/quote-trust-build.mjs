/* Turns the canonical ESM quote-trust engine into a classic <script> artifact.
 * Kept in one place so build.mjs and the parity test cannot drift apart.
 */

export const PUBLIC_API = Object.freeze([
  'FLAG', 'evaluate', 'feeSummary', 'feeLineText', 'cardCopy', 'comparableTotal',
  'comparisonGroup', 'rankByTotal', 'validateUnique', 'money', 'present'
]);

export function toBrowserModule(source, options) {
  const config = options || {};
  const namespace = config.namespace || 'KorualQuoteTrust';
  const stripped = String(source).replace(/^export\s+/gm, '');
  return stripped +
    '\nif (typeof globalThis !== "undefined") {\n' +
    '  globalThis.' + namespace + ' = Object.freeze({ ' + PUBLIC_API.join(', ') + ' });\n' +
    '}\n';
}
