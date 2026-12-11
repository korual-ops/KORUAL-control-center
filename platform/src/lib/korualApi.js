/* Operator UI API client.
 * The browser never talks to /api/korual and never holds the internal token:
 * every call goes through the authenticated BFF (#28), which re-checks the
 * operator session, role, CSRF token and audit trail on the server.
 */

const API_BASE = import.meta.env.VITE_KORUAL_API_BASE_URL || '';
// Must match the mount point in server.js (`app.use('/operator/api', ...)`) and
// the paths asserted by test/operator-api.test.js. The earlier value
// '/api/operator' 404s (and, behind the platform catch-all rewrite, silently
// returns index.html with HTTP 200), which is why the operator UI never linked up.
const OPERATOR_PREFIX = '/operator/api';

function readCookie(name) {
  if (typeof document === 'undefined' || !document.cookie) return '';
  const match = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(name + '='));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : '';
}

function operatorHeaders(extra) {
  const headers = Object.assign({ 'x-korual-operator': '1' }, extra || {});
  const csrfName = import.meta.env.PROD ? '__Host-korual_csrf' : 'korual_csrf_dev';
  const csrf = readCookie(csrfName);
  if (csrf) headers['x-korual-csrf'] = csrf;
  return headers;
}

async function request(path, options) {
  const response = await fetch(`${API_BASE}${path}`, Object.assign({ credentials: 'include' }, options));
  const data = await response.json().catch(() => ({ ok: false, error: 'INVALID_RESPONSE' }));
  if (!response.ok) {
    const error = new Error(data.error || `HTTP_${response.status}`);
    error.status = response.status;
    error.code = data.error;
    throw error;
  }
  return data;
}

export function getPlatformHealth() {
  return request('/api/health');
}

export function loginOperator(username, password) {
  return request(`${OPERATOR_PREFIX}/session`, {
    method: 'POST',
    headers: operatorHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ username, password })
  });
}

export function getOperatorSession() {
  return request(`${OPERATOR_PREFIX}/session`, { headers: operatorHeaders() });
}

export function logoutOperator() {
  return request(`${OPERATOR_PREFIX}/session`, { method: 'DELETE', headers: operatorHeaders() });
}

export function getOperatorCapabilities() {
  return request(`${OPERATOR_PREFIX}/capabilities`, { headers: operatorHeaders() });
}

// A write retried after a timeout must not reach Apps Script twice. Each call
// carries its own key, so the BFF can replay the first answer instead of
// creating a second sheet row (see platform/lib/idempotency.mjs).
const IDEMPOTENT_ACTIONS = new Set(['createRecord', 'updateRecord', 'deleteRecord']);

function newIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID().replace(/-/g, '');
  return 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
}

export function runKorualAction(action, payload = {}, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  // Callers that retry on purpose (a user pressing 저장 twice, a network retry)
  // pass the same key back in; a fresh action gets a fresh key.
  if (IDEMPOTENT_ACTIONS.has(action)) headers['Idempotency-Key'] = options.idempotencyKey || newIdempotencyKey();
  return request(`${OPERATOR_PREFIX}/automation/${encodeURIComponent(action)}`, {
    method: 'POST',
    headers: operatorHeaders(headers),
    body: JSON.stringify({ payload })
  });
}

export function listRecords(entity) {
  return request(`${OPERATOR_PREFIX}/records/${encodeURIComponent(entity)}`, { headers: operatorHeaders() });
}
