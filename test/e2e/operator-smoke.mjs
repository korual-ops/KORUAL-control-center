#!/usr/bin/env node
/* Production/staging smoke test for the operator BFF (#28).
 *
 * Not part of `npm test`: it talks to a deployed host and needs a real operator
 * account. Run it after deploying with the feature flag set, before turning the
 * management UI back on.
 *
 *   KORUAL_E2E_BASE=https://<host> \
 *   KORUAL_E2E_ORIGIN=https://<host> \
 *   KORUAL_E2E_USERNAME=<operator> \
 *   KORUAL_E2E_PASSWORD=<password> \
 *   node test/e2e/operator-smoke.mjs
 *
 * Exit code 0 means every check passed. Each step prints PASS/FAIL with the
 * observed status so the output can be pasted into a PR.
 */

const BASE = process.env.KORUAL_E2E_BASE;
const ORIGIN = process.env.KORUAL_E2E_ORIGIN || BASE;
const USERNAME = process.env.KORUAL_E2E_USERNAME;
const PASSWORD = process.env.KORUAL_E2E_PASSWORD;

if (!BASE || !USERNAME || !PASSWORD) {
  console.error('SKIP: set KORUAL_E2E_BASE, KORUAL_E2E_USERNAME and KORUAL_E2E_PASSWORD to run the smoke test.');
  process.exit(0);
}

const results = [];
let cookies = {};

function cookieHeader() {
  return Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; ');
}

async function call(path, options = {}) {
  const headers = Object.assign({
    origin: ORIGIN,
    'x-korual-operator': '1'
  }, options.headers || {});
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (Object.keys(cookies).length) headers.cookie = cookieHeader();
  const response = await fetch(new URL(path, BASE), {
    method: options.method || 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    redirect: 'manual'
  });
  if (response.headers.getSetCookie) {
    for (const header of response.headers.getSetCookie()) {
      const [pair] = header.split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index);
      const value = pair.slice(index + 1);
      if (value === '') delete cookies[name];
      else cookies[name] = value;
    }
  }
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch (error) { body = text; }
  return { status: response.status, body, headers: response.headers };
}

function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

async function main() {
  const anonymousGateway = await fetch(new URL('/api/korual', BASE), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'listRecords', payload: { entity: 'products' } })
  });
  check('anonymous /api/korual is refused', anonymousGateway.status === 401 || anonymousGateway.status === 403, `status ${anonymousGateway.status}`);

  const health = await fetch(new URL('/api/health', BASE));
  const healthText = await health.text();
  check('/api/health leaks no spreadsheet id', healthText.toLowerCase().indexOf('spreadsheet') === -1, `status ${health.status}`);

  const anonymousOperator = await call('/operator/api/capabilities');
  check('anonymous operator call is 401', anonymousOperator.status === 401, `status ${anonymousOperator.status} ${JSON.stringify(anonymousOperator.body)}`);

  const login = await call('/operator/api/session', { method: 'POST', body: { username: USERNAME, password: PASSWORD } });
  check('operator login succeeds', login.status === 200 && login.body && login.body.ok === true, `status ${login.status} ${JSON.stringify(login.body)}`);
  const csrf = cookies[Object.keys(cookies).find((name) => name.indexOf('csrf') !== -1) || ''] || login.body.csrf_token;
  check('session cookie and CSRF token exist', Boolean(csrf && Object.keys(cookies).length >= 1), `cookies ${Object.keys(cookies).join(', ')}`);

  const session = await call('/operator/api/session');
  check('session endpoint returns the role', session.status === 200 && session.body && session.body.user, `role ${session.body && session.body.user && session.body.user.role}`);

  const list = await call('/operator/api/automation/listRecords', {
    method: 'POST',
    headers: { 'x-korual-csrf': csrf },
    body: { payload: { entity: 'products' } }
  });
  check('authorised listRecords passes', list.status === 200, `status ${list.status} ${JSON.stringify(list.body).slice(0, 160)}`);

  const withoutCsrf = await call('/operator/api/automation/listRecords', { method: 'POST', body: { payload: { entity: 'products' } } });
  check('a missing CSRF header is refused', withoutCsrf.status === 403 && withoutCsrf.body.error === 'CSRF_INVALID', `status ${withoutCsrf.status}`);

  const logout = await call('/operator/api/session', { method: 'DELETE', headers: { 'x-korual-csrf': csrf } });
  check('logout succeeds', logout.status === 200, `status ${logout.status}`);

  const reused = await call('/operator/api/capabilities');
  check('the revoked cookie is refused', reused.status === 401, `status ${reused.status} ${JSON.stringify(reused.body)}`);

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error('SMOKE ERROR:', error && error.message ? error.message : error);
  process.exit(1);
});
